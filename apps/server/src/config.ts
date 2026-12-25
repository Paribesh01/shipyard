import type { TokenStore } from "@shipyard/core";

/** Shipyard's own GitHub OAuth app. Empty until one is registered: sign-in is then hidden. */
const DEFAULT_GITHUB_CLIENT_ID = "";

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? "postgresql://shipyard:shipyard@localhost:5433/shipyard",
  /** SHIPYARD_DB=embedded: run a Postgres of our own in `<dataDir>/pg` instead of DATABASE_URL. */
  embeddedDb: process.env.SHIPYARD_DB === "embedded",
  port: Number(process.env.PORT ?? 4100),
  /** The board's static export (apps/web/out) to serve next to the API, as the desktop app does. */
  webDir: process.env.SHIPYARD_WEB_DIR || undefined,
  /** Interface to listen on. The desktop app sets 127.0.0.1. */
  host: process.env.HOST || undefined,
  /** Run the card worker inside the API process (set to 0 to run `worker.ts` separately). */
  embedWorker: process.env.SHIPYARD_EMBED_WORKER !== "0",
  maxConcurrentAgents: Number(process.env.MAX_CONCURRENT_AGENTS ?? 3),
  /** A crashed process's cards are resumed this long after it died. */
  leaseMs: Number(process.env.SHIPYARD_LEASE_MS ?? 15_000),
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
  /** Where repos cloned from GitHub live. */
  dataDir: process.env.SHIPYARD_DATA_DIR || `${process.env.HOME ?? "."}/.shipyard`,
  /** GitHub REST root; change it for GitHub Enterprise. The token comes from GITHUB_TOKEN or `gh`. */
  githubApiUrl: process.env.GITHUB_API_URL || undefined,
  /**
   * Public client id of the GitHub OAuth app used for "Sign in with GitHub" (device flow, so no
   * secret). Register one at github.com/settings/developers with "Enable Device Flow" ticked.
   */
  githubClientId: process.env.GITHUB_CLIENT_ID || DEFAULT_GITHUB_CLIENT_ID,
  /** Fall back to the `gh` CLI's login when not signed in. SHIPYARD_GH_CLI=0 turns it off. */
  githubUseGhCli: process.env.SHIPYARD_GH_CLI !== "0",
  /** github.com, or your GitHub Enterprise host, for the sign-in pages. */
  githubWebUrl: process.env.GITHUB_WEB_URL || undefined,
  /** How often open pull requests are checked for merges. */
  prPollMs: Number(process.env.SHIPYARD_PR_POLL_MS || 30_000),
  /** Point agents at another binary, e.g. the fake agent for demos without tokens. */
  bins: {
    claude_code: process.env.SHIPYARD_CLAUDE_BIN || undefined,
    codex: process.env.SHIPYARD_CODEX_BIN || undefined,
  },
};

/** Set by whoever embeds the server (the desktop app) before it starts. */
export const hooks: {
  /** Where the signed-in GitHub token is kept. Default: `<dataDir>/github-token` (0600). */
  tokenStore?: TokenStore;
} = {};
