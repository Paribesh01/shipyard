import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClaudeCodeParser } from "../src/agents/claude-code.js";
import { buildAgentCommand } from "../src/agents/command.js";
import { groupAlive, killOrphan, runAgent } from "../src/agents/runner.js";
import { cards, repos } from "../src/db/schema.js";
import { listEvents } from "../src/events/store.js";
import { createWorktree } from "../src/git/worktrees.js";
import { startTestDb, type TestDb } from "./helpers/db.js";
import { makeRepo } from "./helpers/repo.js";

const FAKE_AGENT = fileURLToPath(new URL("../bin/fake-agent.mjs", import.meta.url));
const env = { ...process.env, FAKE_AGENT_DELAY_MS: "10" };

let t: TestDb;
let repo: Awaited<ReturnType<typeof makeRepo>>;
let repoId: string;

beforeAll(async () => {
  t = await startTestDb();
  repo = await makeRepo();
  const [r] = await t.db.insert(repos).values({ name: "r", path: repo.path }).returning();
  repoId = r!.id;
}, 120_000);
afterAll(async () => {
  await t?.stop();
  await repo?.cleanup();
});

async function newCard(prompt: string) {
  const [card] = await t.db
    .insert(cards)
    .values({ repoId, title: prompt, prompt, agent: "claude_code", baseBranch: "main" })
    .returning();
  const wt = await createWorktree(repo.path, card!.id, "main");
  return { card: card!, wt };
}

describe("runAgent", () => {
  it("runs the agent in the worktree and streams its events into Postgres", async () => {
    const { card, wt } = await newCard("add a greeting [file:hello.txt]");
    const cmd = buildAgentCommand("claude_code", { prompt: card.prompt, bin: FAKE_AGENT });
    const res = await runAgent({ db: t.db, cardId: card.id, cwd: wt.path, ...cmd, env, flushMs: 20 });

    expect(res).toMatchObject({ exitCode: 0, aborted: false, costUsd: 0.03, final: { isError: false, summary: "Updated hello.txt." } });
    expect(readFileSync(path.join(wt.path, "hello.txt"), "utf8")).toContain("add a greeting");

    const events = await listEvents(t.db, card.id);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.map((e) => e.kind)).toContain("file_change");
    expect(events.at(-1)!.payload).toMatchObject({ state: "process_exited", exitCode: 0 });

    const [saved] = await t.db.select().from(cards).where(eq(cards.id, card.id));
    expect(saved!.sessionId).toBe(res.sessionId);
    expect(saved!.costUsd).toBe(0.03);
  });

  it("passes the saved session id back with --resume", async () => {
    const { card, wt } = await newCard("again [file:again.txt]");
    const cmd = buildAgentCommand("claude_code", { prompt: card.prompt, bin: FAKE_AGENT, sessionId: "sess-123" });
    const res = await runAgent({ db: t.db, cardId: card.id, cwd: wt.path, ...cmd, env });
    expect(res.sessionId).toBe("sess-123");
    const logs = (await listEvents(t.db, card.id)).filter((e) => e.kind === "log").map((e) => e.payload);
    expect(logs[0]).toMatchObject({ text: "Resuming session sess-123." });
  });

  it("stops a looping agent with SIGINT when aborted", async () => {
    const { card, wt } = await newCard("forever [fake:loop]");
    const cmd = buildAgentCommand("claude_code", { prompt: card.prompt, bin: FAKE_AGENT });
    const ac = new AbortController();
    // Abort once the agent is up, so its SIGINT handler is in place.
    const res = await runAgent({
      db: t.db, cardId: card.id, cwd: wt.path, ...cmd, env, signal: ac.signal,
      onLine: (l) => l.events.some((e) => e.kind === "log") && ac.abort(),
    });
    expect(res.aborted).toBe(true);
    expect(res.exitCode).toBe(130);
    expect(res.final).toBeNull();
  });

  it("SIGKILLs the process group when the agent ignores SIGINT", async () => {
    const { card, wt } = await newCard("stubborn");
    const ac = new AbortController();
    const started = Date.now();
    const res = await runAgent({
      db: t.db,
      cardId: card.id,
      cwd: wt.path,
      command: process.execPath,
      args: ["-e", "process.on('SIGINT', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
      parser: new ClaudeCodeParser(),
      signal: ac.signal,
      onLine: () => ac.abort(),
      graceMs: 300,
    });
    expect(res.signal).toBe("SIGKILL");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("records a crashed agent's stderr", async () => {
    const { card, wt } = await newCard("boom [fake:crash]");
    const cmd = buildAgentCommand("claude_code", { prompt: card.prompt, bin: FAKE_AGENT });
    const res = await runAgent({ db: t.db, cardId: card.id, cwd: wt.path, ...cmd, env });
    expect(res.exitCode).toBe(1);
    expect(res.final).toBeNull();
    const stderr = (await listEvents(t.db, card.id)).filter((e) => e.payload.stream === "stderr");
    expect(stderr[0]!.payload).toMatchObject({ text: "fake-agent: simulated crash" });
  });

  it("fails clearly when the binary is missing", async () => {
    const { card, wt } = await newCard("missing");
    await expect(
      runAgent({ db: t.db, cardId: card.id, cwd: wt.path, command: "no-such-agent-bin", args: [], parser: new ClaudeCodeParser() }),
    ).rejects.toThrow(/could not start no-such-agent-bin/);
  });
});

describe("killOrphan", () => {
  const sleeper = (cwd: string) => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd, detached: true, stdio: "ignore" });
    child.unref();
    return child.pid!;
  };

  it("kills an orphan that still runs in the card's worktree", async () => {
    const pid = sleeper(repo.path);
    await new Promise((r) => setTimeout(r, 200));
    expect(await killOrphan(pid, repo.path)).toBe(true);
    expect(groupAlive(pid)).toBe(false);
  });

  it("leaves a process alone when its pid now belongs to something else", async () => {
    const other = mkdtempSync(path.join(tmpdir(), "not-a-worktree-"));
    const pid = sleeper(other);
    await new Promise((r) => setTimeout(r, 200));
    try {
      expect(await killOrphan(pid, repo.path)).toBe(false);
      expect(groupAlive(pid)).toBe(true);
    } finally {
      process.kill(-pid, "SIGKILL");
      rmSync(other, { recursive: true, force: true });
    }
  });
});
