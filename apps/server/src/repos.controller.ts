import { BadRequestException, Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { cloneRepo, git, GitHub, GitHubError, isFullName, repos, type Db } from "@shipyard/core";
import path from "node:path";
import { z } from "zod";
import { config } from "./config.js";
import { DB, GITHUB } from "./db.module.js";
import { parse } from "./validation.js";

const AddRepo = z.union([
  z.object({ path: z.string().min(1), name: z.string().min(1).optional() }),
  z.object({ github: z.string().refine(isFullName, "expected owner/name") }),
]);

@Controller("repos")
export class ReposController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GITHUB) private readonly gh: GitHub,
  ) {}

  @Get()
  list() {
    return this.db.select().from(repos).orderBy(repos.createdAt);
  }

  /**
   * Register a repo: a local git checkout (its current branch becomes the default base), or a
   * GitHub repo ("owner/name"), cloned into the data dir. Approving a card in a GitHub repo
   * opens a pull request instead of merging locally.
   */
  @Post()
  async add(@Body() body: unknown) {
    const input = parse(AddRepo, body);
    if ("github" in input) return this.addGitHub(input.github);

    let root: string;
    let branch: string;
    try {
      root = (await git(input.path, ["rev-parse", "--show-toplevel"])).trim();
      branch = (await git(root, ["symbolic-ref", "--short", "HEAD"])).trim();
    } catch {
      throw new BadRequestException(`${input.path} is not a git repository with a checked-out branch`);
    }
    const [row] = await this.db
      .insert(repos)
      .values({ path: root, name: input.name ?? path.basename(root), defaultBranch: branch })
      .onConflictDoUpdate({ target: repos.path, set: { name: input.name ?? path.basename(root) } })
      .returning();
    return row;
  }

  private async addGitHub(fullName: string) {
    let clonePath: string;
    let info;
    try {
      info = await this.gh.getRepo(fullName);
      clonePath = await cloneRepo(this.gh, info, config.dataDir);
    } catch (err) {
      if (err instanceof GitHubError) throw new BadRequestException(err.message);
      throw new BadRequestException(`could not clone ${fullName}: ${err instanceof Error ? err.message : err}`);
    }
    const [row] = await this.db
      .insert(repos)
      .values({ path: clonePath, name: info.fullName, defaultBranch: info.defaultBranch, github: info.fullName })
      .onConflictDoUpdate({ target: repos.path, set: { defaultBranch: info.defaultBranch, github: info.fullName } })
      .returning();
    return row;
  }
}
