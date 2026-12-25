import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { AgentEvent } from "../agents/types.js";
import type { Db } from "../db/client.js";
import { cardEvents, cards, type CardEvent } from "../db/schema.js";
import { latestActivity } from "./activity.js";

export const CARD_EVENTS_CHANNEL = "card_events";

/**
 * Append events to a card's log in one transaction. Sequence numbers come from an atomic
 * bump of cards.event_seq, so seq is gap-free per card even with concurrent writers.
 * Listeners on `card_events` are told the card id and the new last seq.
 */
export async function appendEvents(db: Db, cardId: string, events: AgentEvent[]): Promise<number> {
  if (events.length === 0) return 0;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(cards)
      .set({ eventSeq: sql`${cards.eventSeq} + ${events.length}` })
      .where(eq(cards.id, cardId))
      .returning({ last: cards.eventSeq });
    if (!row) throw new Error(`card ${cardId} not found`);
    const first = row.last - events.length + 1;
    await tx.insert(cardEvents).values(
      events.map((e, i) => ({ cardId, seq: first + i, kind: e.kind, payload: e.payload })),
    );
    await tx.execute(
      sql`select pg_notify(${CARD_EVENTS_CHANNEL}, ${JSON.stringify({ cardId, seq: row.last, activity: latestActivity(events) })})`,
    );
    return row.last;
  });
}

/** Events after `afterSeq`, oldest first: used for the first load and for SSE replay. */
export function listEvents(db: Db, cardId: string, afterSeq = 0, limit = 1000): Promise<CardEvent[]> {
  return db
    .select()
    .from(cardEvents)
    .where(and(eq(cardEvents.cardId, cardId), gt(cardEvents.seq, afterSeq)))
    .orderBy(asc(cardEvents.seq))
    .limit(limit);
}
