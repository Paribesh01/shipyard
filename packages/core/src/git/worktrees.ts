import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { git } from "./exec.js";

/** Folder inside the repo that holds one worktree per card. */
export const WORKTREE_DIR = ".shipyard";

export interface Worktree {
  path: string;
  branch: string | null;
  head: string;
}

export function worktreePathFor(repoPath: string, cardId: string): string {
  return path.join(repoPath, WORKTREE_DIR, cardId);
}

export function branchFor(cardId: string): string {
  return `agent/${cardId}`;
}

/**
 * Create the card's worktree on a new branch `agent/<card-id>` from `baseBranch`.
 * Idempotent: if the worktree already exists (a replay after a crash), it is returned as is.
 */
export async function createWorktree(
  repoPath: string,
  cardId: string,
  baseBranch: string,
): Promise<{ path: string; branch: string }> {
  const wtPath = worktreePathFor(repoPath, cardId);
  const branch = branchFor(cardId);
  await ignoreWorktreeDir(repoPath);

  const existing = (await listWorktrees(repoPath)).find((w) => samePath(w.path, wtPath));
  if (existing && existsSync(wtPath)) return { path: wtPath, branch };

  // A crash between `worktree add` and its bookkeeping can leave a stale entry or a branch behind.
  await git(repoPath, ["worktree", "prune"]);
  await mkdir(path.dirname(wtPath), { recursive: true });
  const branchExists = await hasBranch(repoPath, branch);
  const args = branchExists
    ? ["worktree", "add", wtPath, branch]
    : ["worktree", "add", "-b", branch, wtPath, baseBranch];
  await git(repoPath, args);
  return { path: wtPath, branch };
}

export async function listWorktrees(repoPath: string): Promise<Worktree[]> {
  const out = await git(repoPath, ["worktree", "list", "--porcelain"]);
  const result: Worktree[] = [];
  for (const block of out.trim().split(/\n\n+/)) {
    if (!block) continue;
    const lines = block.split("\n");
    const get = (k: string) => lines.find((l) => l.startsWith(`${k} `))?.slice(k.length + 1);
    const branchRef = get("branch");
    result.push({
      path: get("worktree") ?? "",
      head: get("HEAD") ?? "",
      branch: branchRef ? branchRef.replace(/^refs\/heads\//, "") : null,
    });
  }
  return result;
}

/** Remove the card's worktree (force: the agent may have left changes) and optionally its branch. */
export async function removeWorktree(
  repoPath: string,
  cardId: string,
  opts: { deleteBranch?: boolean } = {},
): Promise<void> {
  const wtPath = worktreePathFor(repoPath, cardId);
  const exists = (await listWorktrees(repoPath)).some((w) => samePath(w.path, wtPath));
  if (exists) await git(repoPath, ["worktree", "remove", "--force", wtPath]);
  await git(repoPath, ["worktree", "prune"]);
  if (opts.deleteBranch && (await hasBranch(repoPath, branchFor(cardId)))) {
    await git(repoPath, ["branch", "-D", branchFor(cardId)]);
  }
}

/** Drop bookkeeping for worktrees whose folders are gone. Run on startup. */
export async function pruneWorktrees(repoPath: string): Promise<void> {
  await git(repoPath, ["worktree", "prune"]);
}

async function hasBranch(repoPath: string, branch: string): Promise<boolean> {
  try {
    await git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/** Keep `.shipyard/` out of the main checkout's `git status` without touching its .gitignore. */
async function ignoreWorktreeDir(repoPath: string): Promise<void> {
  const gitDir = (await git(repoPath, ["rev-parse", "--git-common-dir"])).trim();
  const exclude = path.resolve(repoPath, gitDir, "info", "exclude");
  const line = `/${WORKTREE_DIR}/`;
  const current = existsSync(exclude) ? await readFile(exclude, "utf8") : "";
  if (current.split("\n").includes(line)) return;
  await mkdir(path.dirname(exclude), { recursive: true });
  await appendFile(exclude, `${current && !current.endsWith("\n") ? "\n" : ""}${line}\n`);
}

export function samePath(a: string, b: string): boolean {
  // macOS: /tmp is /private/tmp, and git reports the resolved path.
  const norm = (p: string) => path.resolve(p).replace(/^\/private\//, "/");
  return norm(a) === norm(b);
}
