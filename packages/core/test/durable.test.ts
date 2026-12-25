import { existsSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approveCard, cancelCard, retryCard, sendBackCard, addDependency, queueCard, CardStateError } from "../src/cards/actions.js";
import { cards, repos } from "../src/db/schema.js";
import { startRuntime, type ShipyardRuntime } from "../src/durable/service.js";
import { listEvents } from "../src/events/store.js";
import { git } from "../src/git/exec.js";
import { startTestDb, type TestDb } from "./helpers/db.js";
import { card, fakeBins, newCard, waitFor, waitForStatus } from "./helpers/flow.js";
import { makeRepo } from "./helpers/repo.js";

let t: TestDb;
let repo: Awaited<ReturnType<typeof makeRepo>>;
let repoId: string;
let rt: ShipyardRuntime;
const logs: string[] = [];

const env = { ...process.env, FAKE_AGENT_DELAY_MS: "20" };

beforeAll(async () => {
  t = await startTestDb();
  repo = await makeRepo();
  const [r] = await t.db.insert(repos).values({ name: "r", path: repo.path }).returning();
  repoId = r!.id;
  rt = await startRuntime({
    db: t.db,
    databaseUrl: t.url,
    maxConcurrent: 3,
    // codex points at a binary that does not exist, to test a card whose agent cannot start.
    bins: { ...fakeBins, codex: "/nonexistent/codex" },
    env,
    pollMs: 50,
    leaseMs: 5000,
    heartbeatMs: 1000,
    graceMs: 1000,
    cancelPollMs: 100,
    log: (m) => logs.push(m),
  });
}, 120_000);

afterAll(async () => {
  await rt?.stop();
  await t?.stop();
  await repo?.cleanup();
});

const mainLog = async () => (await git(repo.path, ["log", "--format=%s", "main"])).trim().split("\n");

describe("durable card runs", () => {
  it("runs a card to review, then merges it into main exactly once on approve", async () => {
    const c = await newCard(t.db, repoId, "add notes [file:notes.md]");
    const reviewed = await waitForStatus(t.db, c.id, "needs_review");
    expect(reviewed.summary).toBe("Updated notes.md.");
    expect(reviewed.runId).toBeTruthy();

    await approveCard(t.db, c.id);
    await waitForStatus(t.db, c.id, "done");
    expect(await mainLog()).toContain("add notes");
    // The cleanup step runs right after the merge.
    await waitFor("cleanup", async () => (await card(t.db, c.id)).worktreePath === null);
    expect(existsSync(`${repo.path}/.shipyard/${c.id}`)).toBe(false);
    expect(await git(repo.path, ["branch", "--list", `agent/${c.id}`])).toBe("");

    const merges = (await listEvents(t.db, c.id)).filter((e) => e.payload.state === "done");
    expect(merges).toHaveLength(1);
    await expect(approveCard(t.db, c.id)).rejects.toThrow(CardStateError);
  });

  it("send back re-queues the card and resumes the agent session with the comment", async () => {
    const c = await newCard(t.db, repoId, "write docs [file:docs.md]");
    const first = await waitForStatus(t.db, c.id, "needs_review");
    await sendBackCard(t.db, c.id, "Add an example section.");
    const second = await waitFor("second review", async () => {
      const row = await card(t.db, c.id);
      return row.status === "needs_review" && row.attempt === 2 ? row : null;
    });
    expect(second.sessionId).toBe(first.sessionId);
    const logLines = (await listEvents(t.db, c.id)).filter((e) => e.kind === "log").map((e) => String(e.payload.text));
    expect(logLines).toContain(`Resuming session ${first.sessionId}.`);
    expect((await listEvents(t.db, c.id)).some((e) => e.payload.sentBack === true)).toBe(true);
  });

  it("never runs more than the concurrency limit", async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, (_, i) => newCard(t.db, repoId, `batch ${i} [file:batch${i}.txt]`).then((c) => c.id)));
    let peak = 0;
    const sampler = setInterval(async () => {
      const r = await t.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM cards WHERE status = 'running'`);
      peak = Math.max(peak, r.rows[0]!.n);
    }, 10);
    for (const id of ids) await waitForStatus(t.db, id, "needs_review", 60_000);
    clearInterval(sampler);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("does not start a card before the card it depends on is done", async () => {
    const a = await newCard(t.db, repoId, "write the api [file:api.ts]");
    const b = await newCard(t.db, repoId, "write the tests [file:api.test.ts]", { status: "backlog" });
    await addDependency(t.db, b.id, a.id);
    await t.db.update(cards).set({ status: "queued" }).where(eq(cards.id, b.id));

    await waitForStatus(t.db, a.id, "needs_review");
    await new Promise((r) => setTimeout(r, 500));
    expect((await card(t.db, b.id)).status).toBe("queued");

    await approveCard(t.db, a.id);
    const aDone = await waitForStatus(t.db, a.id, "done");
    const bStarted = await waitForStatus(t.db, b.id, ["running", "needs_review"]);
    expect(bStarted.startedAt!.getTime()).toBeGreaterThanOrEqual(aDone.finishedAt!.getTime());
    await expect(addDependency(t.db, a.id, b.id)).rejects.toThrow(/cycle/);
  });

  it("cancels a running agent, and retry resumes it", async () => {
    const c = await newCard(t.db, repoId, "never ends [fake:loop]");
    const running = await waitFor("agent pid", async () => {
      const row = await card(t.db, c.id);
      return row.agentPid && row.sessionId ? row : null;
    });
    await cancelCard(t.db, c.id);
    await waitFor("agent stopped", async () => {
      try {
        process.kill(-running.agentPid!, 0);
        return false;
      } catch {
        return true;
      }
    });
    expect((await card(t.db, c.id)).status).toBe("cancelled");

    await retryCard(t.db, c.id);
    const again = await waitFor("second attempt running", async () => {
      const row = await card(t.db, c.id);
      return row.attempt === 2 && row.agentPid ? row : null;
    });
    expect(again.sessionId).toBe(running.sessionId);
    await cancelCard(t.db, c.id);
    await waitForStatus(t.db, c.id, "cancelled");
  });

  it("holds the second of two conflicting approvals with a conflict badge", async () => {
    const a = await newCard(t.db, repoId, "first readme edit [file:README.md]");
    const b = await newCard(t.db, repoId, "second readme edit [file:README.md]");
    await waitForStatus(t.db, a.id, "needs_review");
    await waitForStatus(t.db, b.id, "needs_review");

    await approveCard(t.db, a.id);
    await waitForStatus(t.db, a.id, "done");
    await approveCard(t.db, b.id);
    const held = await waitFor("conflict badge", async () => {
      const row = await card(t.db, b.id);
      return row.conflictFiles?.length ? row : null;
    });
    expect(held.status).toBe("needs_review");
    expect(held.conflictFiles).toEqual(["README.md"]);
    // The branch is untouched and main has only the first edit.
    const readme = await git(repo.path, ["show", "main:README.md"]);
    expect(readme).toContain("first readme edit");
    expect(readme).not.toContain("second readme edit");

    // Sending it back tells the agent about the conflict and clears the badge.
    await sendBackCard(t.db, b.id, "please rebase");
    const sent = await card(t.db, b.id);
    expect(sent.conflictFiles).toBeNull();
    expect(sent.feedback).toContain("please rebase");
    expect(sent.feedback).toContain("conflicts in README.md");
  });
});

describe("agent that cannot start", () => {
  it("fails the card with the reason, and the runtime keeps going", async () => {
    const c = await newCard(t.db, repoId, "codex card", { status: "backlog" });
    await t.db.update(cards).set({ agent: "codex" }).where(eq(cards.id, c.id));
    await queueCard(t.db, c.id);
    rt.poke();
    const failed = await waitForStatus(t.db, c.id, "failed");
    expect(failed.failureReason).toContain("could not start /nonexistent/codex");
    // Still alive: the next card runs.
    const ok = await newCard(t.db, repoId, "after the bad one");
    await waitForStatus(t.db, ok.id, "needs_review");
  });
});

describe("budgets", () => {
  it("stops an agent that goes over its cost budget", async () => {
    // Each fake message reports 1000 output tokens at Opus 5.5 prices (~$0.02); the cap is $0.05.
    const c = await newCard(t.db, repoId, "expensive [fake:loop] [model:claude-opus-5-5] [tokens:1000]", { maxCostUsd: 0.05 });
    const failed = await waitForStatus(t.db, c.id, "failed");
    expect(failed.failureReason).toMatch(/cost budget of \$0\.05 exceeded/);
    expect(failed.costUsd).toBeGreaterThanOrEqual(0.05);
    expect(failed.costUsd).toBeLessThan(0.1);
    expect((await listEvents(t.db, c.id)).some((e) => e.payload.state === "budget_exceeded")).toBe(true);
  });

  it("stops an agent that runs past max_minutes", async () => {
    const c = await newCard(t.db, repoId, "slow [fake:loop]", { maxMinutes: 1 });
    await waitFor("agent running", async () => (await card(t.db, c.id)).agentPid);
    // Pretend it started 59.5 s ago instead of waiting a minute.
    await t.db.update(cards).set({ startedAt: sql`now() - interval '59.5 seconds'` }).where(eq(cards.id, c.id));
    const failed = await waitForStatus(t.db, c.id, "failed");
    expect(failed.failureReason).toMatch(/time budget of 1 min exceeded/);
  });
});
