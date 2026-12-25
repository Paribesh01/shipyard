import { git, GitError } from "./exec.js";
import { listWorktrees } from "./worktrees.js";

export type RebaseResult = { ok: true; head: string } | { ok: false; conflicts: string[] };

/**
 * Rebase the card's branch (checked out in its worktree) onto the latest `base`.
 * On conflict the rebase is aborted, leaving the branch as it was, and the conflicting files are returned.
 */
export async function rebaseOnto(worktreePath: string, base: string): Promise<RebaseResult> {
  try {
    await git(worktreePath, ["-c", "core.editor=true", "rebase", base]);
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    const unmerged = await git(worktreePath, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "");
    await git(worktreePath, ["rebase", "--abort"]).catch(() => {});
    const conflicts = unmerged.trim().split("\n").filter(Boolean);
    if (conflicts.length === 0) throw err; // failed for another reason
    return { ok: false, conflicts };
  }
  return { ok: true, head: (await git(worktreePath, ["rev-parse", "HEAD"])).trim() };
}

export class NotFastForwardError extends Error {
  readonly retryable = false;
  constructor(base: string, branch: string) {
    super(`${base} moved since ${branch} was rebased; approve again to rebase onto it`);
    this.name = "NotFastForwardError";
  }
}

/**
 * Move `base` forward to `branch`. Idempotent: if base already contains the branch head
 * (a retry after a crash that happened after the merge), it does nothing.
 * If `base` is checked out somewhere, that checkout is fast-forwarded with `merge --ff-only`
 * (git refuses if it would overwrite local changes); otherwise the ref is moved with a
 * compare-and-swap `update-ref`.
 */
export async function fastForward(
  repoPath: string,
  base: string,
  branch: string,
): Promise<{ sha: string; alreadyMerged: boolean }> {
  const head = (await git(repoPath, ["rev-parse", `refs/heads/${branch}`])).trim();
  if (await isAncestor(repoPath, head, `refs/heads/${base}`)) {
    return { sha: (await git(repoPath, ["rev-parse", `refs/heads/${base}`])).trim(), alreadyMerged: true };
  }
  const oldBase = (await git(repoPath, ["rev-parse", `refs/heads/${base}`])).trim();
  if (!(await isAncestor(repoPath, oldBase, head))) throw new NotFastForwardError(base, branch);

  const checkout = (await listWorktrees(repoPath)).find((w) => w.branch === base);
  if (checkout) {
    await git(checkout.path, ["merge", "--ff-only", "-q", branch]);
  } else {
    await git(repoPath, ["update-ref", `refs/heads/${base}`, head, oldBase]);
  }
  return { sha: head, alreadyMerged: false };
}

async function isAncestor(repoPath: string, a: string, b: string): Promise<boolean> {
  try {
    await git(repoPath, ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch {
    return false;
  }
}
