import { git } from "./exec.js";

export interface ChangedFile {
  status: string; // A, M, D, R100, ...
  path: string;
}

/**
 * Commit everything the agent left in its worktree, so the branch holds the diff.
 * Returns the new commit sha, or null if there was nothing to commit.
 */
export async function commitAll(worktreePath: string, message: string): Promise<string | null> {
  await git(worktreePath, ["add", "-A"]);
  const staged = (await git(worktreePath, ["diff", "--cached", "--name-only"])).trim();
  if (!staged) return null;
  const identity = await hasIdentity(worktreePath)
    ? []
    : ["-c", "user.name=Shipyard", "-c", "user.email=shipyard@localhost"];
  await git(worktreePath, [...identity, "commit", "-q", "--no-verify", "-m", message]);
  return (await git(worktreePath, ["rev-parse", "HEAD"])).trim();
}

/** Files changed on `branch` since it left `base`. */
export async function changedFiles(repoPath: string, base: string, branch: string): Promise<ChangedFile[]> {
  const out = await git(repoPath, ["diff", "--name-status", `${base}...${branch}`]);
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [status, ...rest] = l.split("\t");
      return { status: status!, path: rest.at(-1)! };
    });
}

/** Unified diff of `branch` against the point where it left `base`. */
export function branchDiff(repoPath: string, base: string, branch: string): Promise<string> {
  return git(repoPath, ["diff", `${base}...${branch}`]);
}

async function hasIdentity(cwd: string): Promise<boolean> {
  try {
    return (await git(cwd, ["config", "user.email"])).trim() !== "";
  } catch {
    return false;
  }
}
