import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { cards, type Card, type CardStatus } from "../db/schema.js";
import { appendEvents } from "../events/store.js";

export const CARDS_CHANNEL = "cards";

export type CardPatch = Partial<
  Pick<
    Card,
    | "branch"
    | "worktreePath"
    | "failureReason"
    | "sessionId"
    | "runId"
    | "summary"
    | "conflictFiles"
    | "feedback"
    | "costUsd"
    | "agentPid"
    | "prState"
  >
> & {
  startedAt?: "now" | null;
  finishedAt?: "now" | null;
};

/**
 * Move a card to `to` only if it is currently in one of `from`. Returns the updated card, or null
 * if another process got there first. Writes a status event and tells board listeners.
 */
export async function transition(
  db: Db,
  cardId: string,
  from: CardStatus[],
  to: CardStatus,
  patch: CardPatch = {},
  detail: Record<string, unknown> = {},
): Promise<Card | null> {
  const { startedAt, finishedAt, ...rest } = patch;
  const [row] = await db
    .update(cards)
    .set({
      ...rest,
      status: to,
      updatedAt: sql`now()`,
      ...(startedAt !== undefined ? { startedAt: startedAt === "now" ? sql`now()` : null } : {}),
      ...(finishedAt !== undefined ? { finishedAt: finishedAt === "now" ? sql`now()` : null } : {}),
    })
    .where(and(eq(cards.id, cardId), inArray(cards.status, from)))
    .returning();
  if (!row) return null;
  await appendEvents(db, cardId, [{ kind: "status", payload: { state: to, ...detail } }]);
  await notifyCardChanged(db, cardId);
  return row;
}

export async function notifyCardChanged(db: Db, cardId: string): Promise<void> {
  await db.execute(sql`select pg_notify(${CARDS_CHANNEL}, ${cardId})`);
}

export async function getCard(db: Db, cardId: string): Promise<Card | null> {
  const [row] = await db.select().from(cards).where(eq(cards.id, cardId));
  return row ?? null;
}
