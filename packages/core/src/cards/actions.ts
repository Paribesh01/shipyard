import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { cardDeps, repos, reviews, type Card } from "../db/schema.js";
import { cancelRun, decideReview, runStatus } from "../durable/runs.js";
import { removeWorktree } from "../git/worktrees.js";
import { wouldCycle } from "./scheduler.js";
import { getCard, transition } from "./transitions.js";

/** A request that does not fit the card's current state. The API turns it into a 409. */
export class CardStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CardStateError";
  }
}

/** Backlog → Queued: the scheduler starts it when there is room and its dependencies are done. */
export async function queueCard(db: Db, id: string): Promise<Card> {
  const card = await transition(db, id, ["backlog"], "queued");
  if (!card) throw new CardStateError("only backlog cards can be queued");
  return card;
}

/** Queued → Backlog (dragged back before it started). */
export async function unqueueCard(db: Db, id: string): Promise<Card> {
  const card = await transition(db, id, ["queued"], "backlog");
  if (!card) throw new CardStateError("only queued cards can go back to the backlog");
  return card;
}

/**
 * Cancel a card in any active state. A running agent notices within a second, is stopped
 * (SIGINT, then SIGKILL) and cleans its worktree; otherwise the worktree is removed here.
 * The branch is kept, so Retry can continue from what the agent did.
 */
export async function cancelCard(db: Db, id: string): Promise<Card> {
  const before = await getCard(db, id);
  if (!before) throw new CardStateError("card not found");
  const card = await transition(db, id, ["backlog", "queued", "running", "needs_review"], "cancelled", {
    finishedAt: "now",
  });
  if (!card) throw new CardStateError(`a ${before.status} card cannot be cancelled`);
  if (card.runId) await cancelRun(db, card.runId);
  if (before.status !== "running") {
    const [repo] = await db.select().from(repos).where(eq(repos.id, card.repoId));
    if (repo) await removeWorktree(repo.path, card.id).catch(() => {});
  }
  return card;
}

/** Failed or cancelled → Queued for a new attempt. The agent session and branch carry over. */
export async function retryCard(db: Db, id: string): Promise<Card> {
  const card = await transition(db, id, ["failed", "cancelled"], "queued", {
    failureReason: null,
    conflictFiles: null,
    finishedAt: null,
  });
  if (!card) throw new CardStateError("only failed or cancelled cards can be retried");
  return card;
}

/** Approve the diff: the card's run wakes up, rebases onto the latest base and merges. */
export async function approveCard(db: Db, id: string): Promise<Card> {
  const card = await getCard(db, id);
  if (!card || card.status !== "needs_review" || !card.runId) throw new CardStateError("card is not waiting for review");
  if (card.prState === "open") throw new CardStateError(`pull request #${card.prNumber} is open: merge it on GitHub`);
  const ok = await decideWhenReady(db, card.runId, "approve", null);
  if (!ok) throw new CardStateError("no review is pending for this card (already decided?)");
  await db.insert(reviews).values({ cardId: id, decision: "approve" });
  return card;
}

/** Send back with a comment: the card re-queues and the agent resumes its session with the comment. */
export async function sendBackCard(db: Db, id: string, comment: string): Promise<Card> {
  const card = await getCard(db, id);
  if (!card || card.status !== "needs_review") throw new CardStateError("card is not waiting for review");
  if (card.runId) await decideWhenReady(db, card.runId, "reject", comment);
  await db.insert(reviews).values({ cardId: id, decision: "send_back", comment });
  // After a failed merge the agent also needs to know the branch no longer rebases cleanly.
  const feedback = card.conflictFiles?.length
    ? `${comment}\n\nAlso: rebasing this branch onto ${card.baseBranch} conflicts in ${card.conflictFiles.join(", ")}. ` +
      `Run \`git rebase ${card.baseBranch}\`, resolve the conflicts, and finish the rebase.`
    : comment;
  // An open PR stays open; the next approve pushes the new work to it.
  const queued = await transition(db, id, ["needs_review"], "queued", { feedback, conflictFiles: null, prState: null }, {
    sentBack: true,
    comment,
  });
  if (!queued) throw new CardStateError("card changed state while sending it back");
  return queued;
}

/** `cardId` waits for `dependsOnId` to be done. Cycles are rejected. */
export async function addDependency(db: Db, cardId: string, dependsOnId: string): Promise<void> {
  if (await wouldCycle(db, cardId, dependsOnId)) throw new CardStateError("that dependency would create a cycle");
  await db.insert(cardDeps).values({ cardId, dependsOnId }).onConflictDoNothing();
}

/**
 * The card shows "needs review" a moment before its run parks on the review step. A decision
 * made in that gap waits (briefly) for the review to exist instead of failing.
 */
async function decideWhenReady(
  db: Db,
  runId: string,
  decision: "approve" | "reject",
  reason: string | null,
  waitMs = 10_000,
): Promise<boolean> {
  const until = Date.now() + waitMs;
  for (;;) {
    if (await decideReview(db, runId, decision, reason)) return true;
    const status = await runStatus(db, runId);
    if (status !== "running" && status !== "queued") return false;
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, 100));
  }
}
