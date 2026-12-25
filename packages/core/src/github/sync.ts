import { and, eq, isNotNull } from "drizzle-orm";
import { transition } from "../cards/transitions.js";
import type { Db } from "../db/client.js";
import { cards, repos } from "../db/schema.js";
import { removeWorktree } from "../git/worktrees.js";
import type { GitHub } from "./client.js";

export interface PullSyncResult {
  cardId: string;
  pr: number;
  result: "merged" | "closed" | "open";
}

/**
 * Check every card waiting on an open pull request. Merged on GitHub → Done (worktree and local
 * branch removed); closed without merging → Failed, so Retry can try again. Safe to run from any
 * number of processes: each move is a guarded transition, so only one of them makes it.
 */
export async function syncPullRequests(db: Db, gh: GitHub): Promise<PullSyncResult[]> {
  const waiting = await db
    .select({ id: cards.id, prNumber: cards.prNumber, baseBranch: cards.baseBranch, repoPath: repos.path, github: repos.github })
    .from(cards)
    .innerJoin(repos, eq(repos.id, cards.repoId))
    .where(and(eq(cards.status, "needs_review"), eq(cards.prState, "open"), isNotNull(repos.github), isNotNull(cards.prNumber)));

  const out: PullSyncResult[] = [];
  for (const c of waiting) {
    const pr = await gh.getPull(c.github!, c.prNumber!);
    if (pr.merged) {
      const moved = await transition(db, c.id, ["needs_review"], "done", { prState: "merged", finishedAt: "now" }, {
        merged: pr.mergeSha,
        into: c.baseBranch,
        pr: pr.number,
        url: pr.url,
      });
      if (moved) {
        await removeWorktree(c.repoPath, c.id, { deleteBranch: true }).catch(() => {});
        await db.update(cards).set({ worktreePath: null }).where(eq(cards.id, c.id));
      }
      out.push({ cardId: c.id, pr: pr.number, result: "merged" });
    } else if (pr.state === "closed") {
      await transition(
        db,
        c.id,
        ["needs_review"],
        "failed",
        { prState: "closed", finishedAt: "now", failureReason: `pull request #${pr.number} was closed without merging` },
        { pr: pr.number, closed: true },
      );
      out.push({ cardId: c.id, pr: pr.number, result: "closed" });
    } else {
      out.push({ cardId: c.id, pr: pr.number, result: "open" });
    }
  }
  return out;
}
