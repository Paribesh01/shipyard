import { execFile } from "node:child_process";
import type { TokenStore } from "./device.js";

export interface GitHubOptions {
  /** A token to use. Without one: the signed-in token in `store`, GITHUB_TOKEN / GH_TOKEN, then `gh auth token`. */
  token?: string;
  /** Where "Sign in with GitHub" keeps its token. */
  store?: TokenStore;
  /** REST API root. Default https://api.github.com (set it for GitHub Enterprise). */
  apiUrl?: string;
  /** Fall back to the `gh` CLI's login. Default true. */
  useGhCli?: boolean;
  env?: NodeJS.ProcessEnv;
}

export type TokenSource = "option" | "app" | "env" | "gh";

export interface GitHubRepo {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  cloneUrl: string;
  pushedAt: string | null;
}

export interface PullRequest {
  number: number;
  url: string;
  state: "open" | "closed";
  merged: boolean;
  mergeSha: string | null;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/** A small GitHub REST client for what Shipyard needs: list and clone repos, open and watch PRs. */
export class GitHub {
  readonly apiUrl: string;
  private cached: { token: string; source: TokenSource; at: number } | null = null;

  constructor(private readonly opts: GitHubOptions = {}) {
    this.apiUrl = (opts.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
  }

  /** The token to use and where it came from, or null if GitHub is not connected. */
  async token(): Promise<{ token: string; source: TokenSource } | null> {
    if (this.opts.token) return { token: this.opts.token, source: "option" };
    const stored = await this.opts.store?.get();
    if (stored) return { token: stored, source: "app" };
    const env = this.opts.env ?? process.env;
    const fromEnv = env.GITHUB_TOKEN || env.GH_TOKEN;
    if (fromEnv) return { token: fromEnv, source: "env" };
    if (this.opts.useGhCli === false) return null;
    // `gh auth token` is a subprocess: remember its answer for a minute.
    if (this.cached && Date.now() - this.cached.at < 60_000) return this.cached;
    const token = await ghToken();
    this.cached = token ? { token, source: "gh", at: Date.now() } : null;
    return this.cached;
  }

  /** Whether "Sign in with GitHub" is possible (a store to keep the token in). */
  get canSignIn(): boolean {
    return Boolean(this.opts.store);
  }

  /** Keep a token from "Sign in with GitHub", or forget it (null). */
  async setStoredToken(token: string | null): Promise<void> {
    if (!this.opts.store) throw new Error("no token store configured");
    await this.opts.store.set(token);
  }

  /** Whether a token is set and works, and whose it is. */
  async status(): Promise<{ connected: boolean; login?: string; source?: TokenSource; error?: string }> {
    const t = await this.token();
    if (!t) return { connected: false };
    try {
      const me = await this.request<{ login: string }>("GET", "/user");
      return { connected: true, login: me.login, source: t.source };
    } catch (err) {
      return { connected: false, source: t.source, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Repos the user owns, collaborates on or can see through an org, most recently pushed first. */
  async listRepos(maxPages = 5): Promise<GitHubRepo[]> {
    const out: GitHubRepo[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const rows = await this.request<RawRepo[]>(
        "GET",
        `/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page=${page}`,
      );
      out.push(...rows.map(toRepo));
      if (rows.length < 100) break;
    }
    return out;
  }

  async getRepo(fullName: string): Promise<GitHubRepo> {
    return toRepo(await this.request<RawRepo>("GET", `/repos/${fullName}`));
  }

  /** The open PR from `branch` in the same repo, if there is one. */
  async findOpenPull(fullName: string, branch: string): Promise<PullRequest | null> {
    const owner = fullName.split("/")[0];
    const rows = await this.request<RawPull[]>(
      "GET",
      `/repos/${fullName}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    );
    return rows[0] ? toPull(rows[0]) : null;
  }

  async createPull(
    fullName: string,
    pr: { head: string; base: string; title: string; body: string },
  ): Promise<PullRequest> {
    return toPull(await this.request<RawPull>("POST", `/repos/${fullName}/pulls`, pr));
  }

  async getPull(fullName: string, number: number): Promise<PullRequest> {
    return toPull(await this.request<RawPull>("GET", `/repos/${fullName}/pulls/${number}`));
  }

  /**
   * Env for a git command that talks to `remoteUrl`: the token goes in an HTTP header through
   * GIT_CONFIG_* (git ≥ 2.31), so it is never written to .git/config or shown in `ps`.
   */
  async gitEnv(remoteUrl: string): Promise<NodeJS.ProcessEnv> {
    const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: "0" };
    const t = await this.token();
    if (!t || !/^https?:\/\//.test(remoteUrl)) return env;
    const basic = Buffer.from(`x-access-token:${t.token}`).toString("base64");
    return {
      ...env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `http.${new URL(remoteUrl).origin}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const t = await this.token();
    if (!t) throw new GitHubError("GitHub is not connected: set GITHUB_TOKEN or run `gh auth login`", 401);
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${t.token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "shipyard",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as { message?: string; errors?: { message?: string }[] } | null;
    if (!res.ok) {
      const detail = data?.errors?.map((e) => e.message).filter(Boolean).join("; ");
      const message = [data?.message ?? res.statusText, detail].filter(Boolean).join(": ");
      throw new GitHubError(`GitHub ${method} ${path.split("?")[0]} failed (${res.status}): ${message}`, res.status);
    }
    return data as T;
  }
}

interface RawRepo {
  full_name: string;
  name: string;
  owner: { login: string };
  private: boolean;
  description: string | null;
  default_branch: string;
  clone_url: string;
  pushed_at: string | null;
}

interface RawPull {
  number: number;
  html_url: string;
  state: "open" | "closed";
  merged?: boolean;
  merged_at?: string | null;
  merge_commit_sha?: string | null;
}

function toRepo(r: RawRepo): GitHubRepo {
  return {
    fullName: r.full_name,
    name: r.name,
    owner: r.owner.login,
    private: r.private,
    description: r.description,
    defaultBranch: r.default_branch,
    cloneUrl: r.clone_url,
    pushedAt: r.pushed_at,
  };
}

function toPull(p: RawPull): PullRequest {
  const merged = Boolean(p.merged ?? p.merged_at);
  return { number: p.number, url: p.html_url, state: p.state, merged, mergeSha: merged ? (p.merge_commit_sha ?? null) : null };
}

function ghToken(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("gh", ["auth", "token"], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : stdout.trim() || null);
    });
  });
}
