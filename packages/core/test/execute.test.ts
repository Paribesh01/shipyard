import { fileURLToPath } from "node:url";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeCard } from "../src/cards/execute.js";
import { CardWorker, claimNextCard } from "../src/cards/worker.js";
import { cards, repos } from "../src/db/schema.js";
import { listEvents } from "../src/events/store.js";
import { changedFiles } from "../src/git/diff.js";
import { startTestDb, type TestDb } from "./helpers/db.js";
import { makeRepo } from "./helpers/repo.js";

const bins = { claude_code: fileURLToPath(new URL("../bin/fake-agent.mjs", import.meta.url)) };
const env = { ...process.env, FAKE_AGENT_DELAY_MS: "5" };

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

const queue = async (prompt: string) => {
  const [c] = await t.db
    .insert(cards)
    .values({ repoId, title: prompt, prompt, agent: "claude_code", baseBranch: "main", status: "queued" })
    .returning();
  return c!;
};

describe("executeCard", () => {
  it("takes a queued card to needs_review with the agent's edit committed on its branch", async () => {
    const queued = await queue("write notes [file:notes.md]");
    const claimed = await claimNextCard(t.db);
    expect(claimed?.id).toBe(queued.id);
    expect(claimed?.status).toBe("running");

    const done = await executeCard(t.db, claimed!, { bins, env });
    expect(done?.status).toBe("needs_review");
    expect(await changedFiles(repo.path, "main", `agent/${queued.id}`)).toEqual([{ status: "A", path: "notes.md" }]);

    const states = (await listEvents(t.db, queued.id)).filter((e) => e.kind === "status").map((e) => e.payload.state);
    expect(states).toEqual(["running", "agent_started", "agent_finished", "process_exited", "needs_review"]);
  });

  it("marks the card failed when the agent reports an error", async () => {
    await queue("nope [fake:fail]");
    const card = await claimNextCard(t.db);
    const done = await executeCard(t.db, card!, { bins, env });
    expect(done).toMatchObject({ status: "failed", failureReason: expect.stringContaining("could not finish") });
  });

  it("marks the card failed when the agent dies without a result", async () => {
    await queue("boom [fake:crash]");
    const card = await claimNextCard(t.db);
    const done = await executeCard(t.db, card!, { bins, env });
    expect(done).toMatchObject({ status: "failed", failureReason: expect.stringContaining("without a result") });
  });
});

describe("CardWorker", () => {
  it("never runs more cards than its concurrency limit", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, (_, i) => queue(`job ${i} [file:job${i}.txt]`).then((c) => c.id)));
    const worker = new CardWorker({ db: t.db, bins, env: { ...env, FAKE_AGENT_DELAY_MS: "40" }, concurrency: 2, pollMs: 20 });
    let peak = 0;
    const sampler = setInterval(() => (peak = Math.max(peak, worker.active)), 5);
    await worker.start();

    const statuses = async () =>
      (await t.db.select({ id: cards.id, status: cards.status }).from(cards).where(inArray(cards.id, ids))).map((c) => c.status);
    const deadline = Date.now() + 20_000;
    while ((await statuses()).some((s) => s !== "needs_review") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    clearInterval(sampler);
    await worker.stop();

    expect(await statuses()).toEqual(Array(5).fill("needs_review"));
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBeGreaterThan(0);
  });
});

describe("CardWorker shutdown", () => {
  it("puts a running card back in the queue and keeps its session id", async () => {
    const card = await queue("long job [fake:loop]");
    const worker = new CardWorker({ db: t.db, bins, env, concurrency: 1, pollMs: 20 });
    await worker.start();
    const deadline = Date.now() + 10_000;
    let row = card;
    while (!row.sessionId && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
      row = (await t.db.query.cards.findFirst({ where: (c, { eq }) => eq(c.id, card.id) }))!;
    }
    await worker.stop();
    row = (await t.db.query.cards.findFirst({ where: (c, { eq }) => eq(c.id, card.id) }))!;
    expect(row.status).toBe("queued");
    expect(row.sessionId).toBeTruthy();
  });
});
