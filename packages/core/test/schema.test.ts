import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cardDeps, cards, repos } from "../src/db/schema.js";
import { startTestDb, type TestDb } from "./helpers/db.js";

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => t?.stop());

describe("schema", () => {
  it("creates a card in backlog with default budgets", async () => {
    const [repo] = await t.db.insert(repos).values({ name: "demo", path: "/tmp/demo" }).returning();
    const [card] = await t.db
      .insert(cards)
      .values({ repoId: repo!.id, title: "t", prompt: "p", agent: "claude_code", baseBranch: "main" })
      .returning();
    expect(card).toMatchObject({ status: "backlog", maxMinutes: 30, maxCostUsd: 5, costUsd: 0, eventSeq: 0 });

    const [read] = await t.db.select().from(cards).where(eq(cards.id, card!.id));
    expect(read!.title).toBe("t");
  });

  it("rejects a card that depends on itself", async () => {
    const [repo] = await t.db.insert(repos).values({ name: "d2", path: "/tmp/d2" }).returning();
    const [card] = await t.db
      .insert(cards)
      .values({ repoId: repo!.id, title: "t", prompt: "p", agent: "codex", baseBranch: "main" })
      .returning();
    await expect(t.db.insert(cardDeps).values({ cardId: card!.id, dependsOnId: card!.id })).rejects.toThrow();
  });
});
