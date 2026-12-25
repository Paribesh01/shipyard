import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { git } from "../git/exec.js";
import type { GitHub, GitHubRepo } from "./client.js";

const FULL_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isFullName(s: string): boolean {
  return FULL_NAME.test(s) && !s.split("/").some((p) => p === "." || p === "..");
}

/** Where a GitHub repo is cloned: `<dataDir>/repos/<owner>/<name>.git` (a bare clone). */
export function clonePathFor(dataDir: string, fullName: string): string {
  if (!isFullName(fullName)) throw new Error(`not a GitHub repo name: ${fullName}`);
  const [owner, name] = fullName.split("/") as [string, string];
  return path.join(dataDir, "repos", owner, `${name}.git`);
}

/**
 * Bare-clone the repo (cards get worktrees off it, so nothing is ever checked out in it).
 * Idempotent: an existing clone is fetched instead.
 */
export async function cloneRepo(gh: GitHub, repo: GitHubRepo, dataDir: string): Promise<string> {
  const dest = clonePathFor(dataDir, repo.fullName);
  if (existsSync(path.join(dest, "HEAD"))) {
    await fetchBranch(gh, dest, repo.defaultBranch);
    return dest;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  // Clone next to the destination and move it in, so a half-done clone is never mistaken for one.
  const tmp = `${dest}.partial-${process.pid}`;
  await rm(tmp, { recursive: true, force: true });
  try {
    await git(path.dirname(dest), ["clone", "--bare", "--quiet", repo.cloneUrl, tmp], { env: await gh.gitEnv(repo.cloneUrl) });
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
  return dest;
}

/** Make the clone's `branch` match GitHub's (the remote is the source of truth). */
export async function fetchBranch(gh: GitHub, repoPath: string, branch: string): Promise<void> {
  const url = await remoteUrl(repoPath);
  await git(repoPath, ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/heads/${branch}`], {
    env: await gh.gitEnv(url),
  });
}

/** Push the card's branch (rebased, so forced: Shipyard owns `agent/*` branches). */
export async function pushBranch(gh: GitHub, worktreePath: string, branch: string): Promise<void> {
  const url = await remoteUrl(worktreePath);
  await git(worktreePath, ["push", "--quiet", "--force", "origin", `refs/heads/${branch}:refs/heads/${branch}`], {
    env: await gh.gitEnv(url),
  });
}

async function remoteUrl(cwd: string): Promise<string> {
  return (await git(cwd, ["remote", "get-url", "origin"])).trim();
}
