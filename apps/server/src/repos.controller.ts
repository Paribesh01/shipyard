import { BadRequestException, Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { git, repos, type Db } from "@shipyard/core";
import path from "node:path";
import { z } from "zod";
import { DB } from "./db.module.js";
import { parse } from "./validation.js";

const AddRepo = z.object({
  path: z.string().min(1),
  name: z.string().min(1).optional(),
});

@Controller("repos")
export class ReposController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get()
  list() {
    return this.db.select().from(repos).orderBy(repos.createdAt);
  }

  /** Register a local git repo. Its current branch becomes the default base branch. */
  @Post()
  async add(@Body() body: unknown) {
    const input = parse(AddRepo, body);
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
}
