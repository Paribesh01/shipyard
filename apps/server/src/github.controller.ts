import { BadRequestException, Controller, Delete, Get, Inject, Post, ServiceUnavailableException } from "@nestjs/common";
import { DeviceFlowError, GitHub, GitHubError, pollDeviceToken, requestDeviceCode } from "@shipyard/core";
import { config } from "./config.js";
import { GITHUB } from "./db.module.js";

type Login =
  | { state: "pending"; userCode: string; verificationUri: string; expiresAt: number }
  | { state: "done"; login: string }
  | { state: "failed"; error: string };

@Controller("github")
export class GitHubController {
  /** The sign-in in progress (one at a time: this is a single-user app). */
  private login: Login | null = null;
  private abort: AbortController | null = null;

  constructor(@Inject(GITHUB) private readonly gh: GitHub) {}

  /** Whether GitHub is connected, whose account it is, and whether "Sign in with GitHub" is offered. */
  @Get("status")
  async status() {
    return { ...(await this.gh.status()), canSignIn: Boolean(config.githubClientId) && this.gh.canSignIn };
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

  /**
   * Start "Sign in with GitHub" (device flow): returns a code for the user to enter on GitHub.
   * The server polls GitHub in the background; GET /github/login reports how it went.
   */
  @Post("login")
  async startLogin() {
    if (!config.githubClientId || !this.gh.canSignIn) throw new BadRequestException("GitHub sign-in is not set up (GITHUB_CLIENT_ID)");
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    let code;
    try {
      code = await requestDeviceCode(config.githubClientId, { webUrl: config.githubWebUrl });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err));
    }
    this.login = {
      state: "pending",
      userCode: code.userCode,
      verificationUri: code.verificationUri,
      expiresAt: Date.now() + code.expiresIn * 1000,
    };
    void pollDeviceToken(config.githubClientId, code, { webUrl: config.githubWebUrl, signal: ac.signal }).then(
      async (token) => {
        if (ac.signal.aborted) return;
        await this.gh.setStoredToken(token);
        const status = await this.gh.status();
        this.login = status.connected
          ? { state: "done", login: status.login! }
          : { state: "failed", error: status.error ?? "the new token does not work" };
      },
      (err) => {
        if (ac.signal.aborted) return;
        this.login = { state: "failed", error: err instanceof DeviceFlowError || err instanceof Error ? err.message : String(err) };
      },
    );
    return this.login;
  }

  @Get("login")
  loginState() {
    return this.login ?? { state: "idle" };
  }

  /** Sign out: forget the stored token (GITHUB_TOKEN or a `gh` login, if any, still apply). */
  @Delete("login")
  async logout() {
    this.abort?.abort();
    this.login = null;
    await this.gh.setStoredToken(null);
    return this.status();
  }
}
