import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git } from "../src/git/exec.js";
import { createWorktree, listWorktrees, pruneWorktrees, removeWorktree } from "../src/git/worktrees.js";
import { makeRepo } from "./helpers/repo.js";

let repo: Awaited<ReturnType<typeof makeRepo>>;
beforeEach(async () => {
  repo = await makeRepo();
});
afterEach(async () => repo.cleanup());

describe("worktrees", () => {
  it("creates a worktree on agent/<card-id> from the base branch", async () => {
    const wt = await createWorktree(repo.path, "card-1", "main");
    expect(wt.branch).toBe("agent/card-1");
    expect(existsSync(path.join(wt.path, "README.md"))).toBe(true);

    const list = await listWorktrees(repo.path);
    expect(list.map((w) => w.branch)).toContain("agent/card-1");

    // The main checkout does not see the worktree folder.
    expect((await git(repo.path, ["status", "--porcelain"])).trim()).toBe("");
  });

  it("is idempotent, so a replayed step reuses the worktree and keeps its edits", async () => {
    const a = await createWorktree(repo.path, "card-2", "main");
    await writeFile(path.join(a.path, "wip.txt"), "half done");
    const b = await createWorktree(repo.path, "card-2", "main");
    expect(b).toEqual(a);
    expect(await readFile(path.join(b.path, "wip.txt"), "utf8")).toBe("half done");
  });

  it("recovers when the folder was deleted but the branch survived", async () => {
    const a = await createWorktree(repo.path, "card-3", "main");
    await writeFile(path.join(a.path, "x.txt"), "x");
    await git(a.path, ["add", "."]);
    await git(a.path, ["commit", "-q", "-m", "x"]);
    await rm(a.path, { recursive: true, force: true });

    const b = await createWorktree(repo.path, "card-3", "main");
    expect(existsSync(path.join(b.path, "x.txt"))).toBe(true);
  });

  it("removes the worktree and, if asked, its branch", async () => {
    await createWorktree(repo.path, "card-4", "main");
    await removeWorktree(repo.path, "card-4", { deleteBranch: true });
    expect((await listWorktrees(repo.path)).some((w) => w.branch === "agent/card-4")).toBe(false);
    expect(await git(repo.path, ["branch", "--list", "agent/card-4"])).toBe("");
    await removeWorktree(repo.path, "card-4"); // second call is a no-op
  });

  it("prune drops worktrees whose folders are gone", async () => {
    const a = await createWorktree(repo.path, "card-5", "main");
    await rm(a.path, { recursive: true, force: true });
    await pruneWorktrees(repo.path);
    expect((await listWorktrees(repo.path)).length).toBe(1);
  });
});
