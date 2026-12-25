import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { GitHub, GitHubError } from "@shipyard/core";
import { GITHUB } from "./db.module.js";

@Controller("github")
export class GitHubController {
  constructor(@Inject(GITHUB) private readonly gh: GitHub) {}

  /** Whether a GitHub token is set (GITHUB_TOKEN or `gh auth login`) and whose it is. */
  @Get("status")
  status() {
    return this.gh.status();
  }

  /** The user's repos, for the "Add repo" picker. */
  @Get("repos")
  async repos() {
    try {
      return await this.gh.listRepos();
    } catch (err) {
      if (err instanceof GitHubError) throw new ServiceUnavailableException(err.message);
      throw err;
    }
  }
}
