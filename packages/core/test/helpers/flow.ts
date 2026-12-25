import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import type { Db } from "../../src/db/client.js";
import { cardDeps, cards, type Card, type CardStatus } from "../../src/db/schema.js";

export const FAKE_AGENT = fileURLToPath(new URL("../../bin/fake-agent.mjs", import.meta.url));
export const fakeBins = { claude_code: FAKE_AGENT };

export async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function card(db: Db, id: string): Promise<Card> {
  const [row] = await db.select().from(cards).where(eq(cards.id, id));
  return row!;
}

export function waitForStatus(db: Db, id: string, status: CardStatus | CardStatus[], ms?: number): Promise<Card> {
  const want = Array.isArray(status) ? status : [status];
  return waitFor(`card ${id} → ${want.join("|")}`, async () => {
    const c = await card(db, id);
    return want.includes(c.status) ? c : null;
  }, ms);
}

export async function newCard(
  db: Db,
  repoId: string,
  prompt: string,
  opts: { status?: CardStatus; maxMinutes?: number; maxCostUsd?: number; dependsOn?: string[] } = {},
): Promise<Card> {
  const [c] = await db
    .insert(cards)
    .values({
      repoId,
      title: prompt.replace(/\[[^\]]*\]/g, "").trim() || prompt,
      prompt,
      agent: "claude_code",
      baseBranch: "main",
      status: opts.status ?? "queued",
      maxMinutes: opts.maxMinutes,
      maxCostUsd: opts.maxCostUsd,
    })
    .returning();
  for (const d of opts.dependsOn ?? []) await db.insert(cardDeps).values({ cardId: c!.id, dependsOnId: d });
  return c!;
}
