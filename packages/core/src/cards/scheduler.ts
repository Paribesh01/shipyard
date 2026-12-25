import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { createCardRun } from "../durable/runs.js";
import { appendEvents } from "../events/store.js";
import { notifyCardChanged } from "./transitions.js";

/** Any constant works: it only has to be the same for every scheduler sharing the database. */
const SCHEDULER_LOCK = 0x5348_4950; // "SHIP"

export interface Scheduled {
  cardId: string;
  runId: string;
  attempt: number;
}

/**
 * Start as many queued cards as the concurrency limit allows.
 *
 * - One scheduler at a time: a transaction-scoped advisory lock serializes the count-then-claim,
 *   so two API processes can never both see "2 running, room for 1" and start two.
 * - Dependencies: a card is eligible only when every card it depends on is done (NOT EXISTS).
 * - The card moving to running and its durable run being created commit together, so a crash
 *   cannot leave a running card without a run (or a run for a card that is still queued).
 */
export async function scheduleCards(db: Db, maxRunning: number): Promise<Scheduled[]> {
  const started = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SCHEDULER_LOCK})`);
    const running = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM cards WHERE status = 'running'`);
    const free = maxRunning - (running.rows[0]?.n ?? 0);
    if (free <= 0) return [];

    const eligible = await tx.execute<{ id: string }>(sql`
      SELECT c.id FROM cards c
       WHERE c.status = 'queued'
         AND NOT EXISTS (
           SELECT 1 FROM card_deps d JOIN cards dep ON dep.id = d.depends_on_id
            WHERE d.card_id = c.id AND dep.status <> 'done')
       ORDER BY c.updated_at, c.created_at
       LIMIT ${free}
       FOR UPDATE OF c SKIP LOCKED`);

    const out: Scheduled[] = [];
    for (const { id } of eligible.rows) {
      const upd = await tx.execute<{ attempt: number; feedback: string | null }>(sql`
        UPDATE cards SET status = 'running', attempt = attempt + 1, started_at = now(), finished_at = NULL,
               cost_usd = 0, failure_reason = NULL, conflict_files = NULL, summary = NULL, updated_at = now()
         WHERE id = ${id}
         RETURNING attempt, feedback`);
      const { attempt, feedback } = upd.rows[0]!;
      const runId = await createCardRun(tx, { cardId: id, attempt, feedback });
      await tx.execute(sql`UPDATE cards SET run_id = ${runId} WHERE id = ${id}`);
      out.push({ cardId: id, runId, attempt });
    }
    return out;
  });

  for (const s of started) {
    await appendEvents(db, s.cardId, [{ kind: "status", payload: { state: "running", attempt: s.attempt, runId: s.runId } }]);
    await notifyCardChanged(db, s.cardId);
  }
  return started;
}

/** Card ids that `cardId` depends on, directly or not. Used to reject dependency cycles. */
export async function wouldCycle(db: Db, cardId: string, dependsOnId: string): Promise<boolean> {
  if (cardId === dependsOnId) return true;
  const res = await db.execute(sql`
    WITH RECURSIVE up(id) AS (
      SELECT depends_on_id FROM card_deps WHERE card_id = ${dependsOnId}
      UNION
      SELECT d.depends_on_id FROM card_deps d JOIN up ON d.card_id = up.id
    )
    SELECT 1 FROM up WHERE id = ${cardId} LIMIT 1`);
  return res.rows.length > 0;
}
