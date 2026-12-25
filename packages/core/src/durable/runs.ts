import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";

/**
 * Shipyard writes AgentOS's tables directly instead of going through the AgentOS HTTP API, so
 * one Postgres and one process is enough. These statements mirror @agentos/engine's Store
 * (createRun, requestCancel, decideApproval) for the schema in drizzle/0001_agentos_schema.sql.
 */
export const AGENTOS_PROJECT_ID = "00000000-0000-0000-0000-000000000001";
export const CARD_QUEUE = "shipyard";
export const CARD_WORKFLOW = "shipyard-card";

export interface CardRunInput {
  cardId: string;
  attempt: number;
  /** Reviewer comment from a "send back", given to the agent on this attempt. */
  feedback?: string | null;
}

type Executor = { execute: Db["execute"] };

async function appendRunEvent(tx: Executor, runId: string, type: string, payload: unknown): Promise<void> {
  await tx.execute(sql`
    INSERT INTO run_events (run_id, seq, type, payload)
    SELECT ${runId}::uuid, COALESCE(MAX(seq), 0) + 1, ${type}, ${JSON.stringify(payload)}::jsonb
      FROM run_events WHERE run_id = ${runId}::uuid`);
  await tx.execute(sql`SELECT pg_notify('run_events', ${JSON.stringify({ runId, type })})`);
}

/** Create the durable run for one attempt of a card. Same card + attempt returns the same run. */
export async function createCardRun(tx: Executor, input: CardRunInput): Promise<string> {
  const key = `card:${input.cardId}:${input.attempt}`;
  const res = await tx.execute<{ id: string }>(sql`
    INSERT INTO runs (project_id, workflow, input, idempotency_key, queue)
    VALUES (${AGENTOS_PROJECT_ID}::uuid, ${CARD_WORKFLOW}, ${JSON.stringify(input)}::jsonb, ${key}, ${CARD_QUEUE})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id`);
  const created = res.rows[0]?.id;
  if (created) {
    await appendRunEvent(tx, created, "run_created", { workflow: CARD_WORKFLOW, queue: CARD_QUEUE });
    return created;
  }
  const existing = await tx.execute<{ id: string }>(sql`SELECT id FROM runs WHERE idempotency_key = ${key}`);
  return existing.rows[0]!.id;
}

async function lockedRun<T>(
  db: Db,
  runId: string,
  fn: (tx: Executor, run: { status: string }) => Promise<T>,
): Promise<T | null> {
  return db.transaction(async (tx) => {
    const res = await tx.execute<{ status: string }>(sql`SELECT status FROM runs WHERE id = ${runId}::uuid FOR UPDATE`);
    const run = res.rows[0];
    if (!run) return null;
    return fn(tx, run);
  });
}

/**
 * Cancel a run. A parked run (queued, waiting for review) ends now; a running one is flagged
 * and stops at its next step boundary (the agent itself is stopped by the card watcher).
 */
export function cancelRun(db: Db, runId: string, by = "shipyard"): Promise<string | null> {
  return lockedRun(db, runId, async (tx, run) => {
    if (["completed", "failed", "cancelled"].includes(run.status)) return run.status;
    if (run.status === "running") {
      await tx.execute(sql`UPDATE runs SET cancel_requested = true, updated_at = now() WHERE id = ${runId}::uuid`);
      await appendRunEvent(tx, runId, "cancel_requested", { by });
      return "cancelling";
    }
    await tx.execute(sql`
      UPDATE runs SET status = 'cancelled', cancel_requested = true, lease_owner = NULL, lease_expires_at = NULL,
             next_wake_at = NULL, finished_at = now(), updated_at = now()
       WHERE id = ${runId}::uuid`);
    await tx.execute(sql`
      UPDATE approvals SET status = 'expired', reason = 'run cancelled' WHERE run_id = ${runId}::uuid AND status = 'pending'`);
    await appendRunEvent(tx, runId, "run_cancelled", { by });
    return "cancelled";
  });
}

/**
 * Answer the run's pending review: approve, or reject (send back) with a reason.
 * Returns false if there is no pending review (already decided, expired, or not there yet).
 */
export function decideReview(
  db: Db,
  runId: string,
  decision: "approve" | "reject",
  reason: string | null,
  by = "reviewer",
): Promise<boolean | null> {
  return lockedRun(db, runId, async (tx, run) => {
    const status = decision === "approve" ? "approved" : "rejected";
    const upd = await tx.execute<{ id: string }>(sql`
      UPDATE approvals SET status = ${status}::approval_status, reason = ${reason}, decided_by = ${by}, decided_at = now()
       WHERE run_id = ${runId}::uuid AND status = 'pending' AND (expires_at IS NULL OR expires_at > now())
       RETURNING id`);
    const approvalId = upd.rows[0]?.id;
    if (!approvalId) return false;
    if (run.status === "waiting_approval") {
      await tx.execute(sql`UPDATE runs SET status = 'queued', next_wake_at = NULL, updated_at = now() WHERE id = ${runId}::uuid`);
    }
    await appendRunEvent(tx, runId, decision === "approve" ? "approval_granted" : "approval_rejected", {
      approvalId,
      by,
      reason,
    });
    return true;
  });
}

export async function runStatus(db: Db, runId: string): Promise<string | null> {
  const res = await db.execute<{ status: string }>(sql`SELECT status FROM runs WHERE id = ${runId}::uuid`);
  return res.rows[0]?.status ?? null;
}

/** Does the run have a review waiting for a decision? */
export async function hasPendingReview(db: Db, runId: string): Promise<boolean> {
  const res = await db.execute(sql`SELECT 1 FROM approvals WHERE run_id = ${runId}::uuid AND status = 'pending'`);
  return res.rows.length > 0;
}

