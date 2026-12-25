import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cards, repos } from "../src/db/schema.js";
import { appendEvents, CARD_EVENTS_CHANNEL, listEvents } from "../src/events/store.js";
import { startTestDb, type TestDb } from "./helpers/db.js";

let t: TestDb;
let cardId: string;

beforeAll(async () => {
  t = await startTestDb();
  const [repo] = await t.db.insert(repos).values({ name: "r", path: "/tmp/r" }).returning();
  const [card] = await t.db
    .insert(cards)
    .values({ repoId: repo!.id, title: "t", prompt: "p", agent: "claude_code", baseBranch: "main" })
    .returning();
  cardId = card!.id;
}, 120_000);
afterAll(async () => t?.stop());

describe("event store", () => {
  it("gives gap-free seqs even when batches are written concurrently", async () => {
    const batch = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "log" as const, payload: { i } }));
    await Promise.all([appendEvents(t.db, cardId, batch(5)), appendEvents(t.db, cardId, batch(7)), appendEvents(t.db, cardId, batch(3))]);
    const all = await listEvents(t.db, cardId);
    expect(all.map((e) => e.seq)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it("replays only events after a given seq", async () => {
    const after = await listEvents(t.db, cardId, 12);
    expect(after.map((e) => e.seq)).toEqual([13, 14, 15]);
  });

  it("notifies listeners with the card id, the last seq and the activity", async () => {
    const listener = new pg.Client({ connectionString: t.url });
    await listener.connect();
    await listener.query(`LISTEN ${CARD_EVENTS_CHANNEL}`);
    const got = new Promise<string>((resolve) => listener.on("notification", (n) => resolve(n.payload ?? "")));
    await appendEvents(t.db, cardId, [
      { kind: "tool_call", payload: { phase: "call", name: "Edit" } },
      { kind: "status", payload: { state: "x" } },
    ]);
    try {
      // The newest event that shows an activity rides along, for the avatars on the board.
      expect(JSON.parse(await got)).toEqual({ cardId, seq: 17, activity: "writing" });
    } finally {
      await listener.end();
    }
  });
});
