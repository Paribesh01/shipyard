import { execFile } from "node:child_process";
import type { AgentKind } from "../db/schema.js";

export interface ToolCheck {
  installed: boolean;
  version: string | null;
  /** Only for agents: null when it cannot be told (an older CLI, or a custom binary). */
  loggedIn?: boolean | null;
  /** How it is logged in, e.g. "claude.ai" or "api key". Never the account itself. */
  authMethod?: string | null;
  /** What is wrong, in a sentence, when something is. */
  problem?: string;
}

export interface SystemCheck {
  /** Everything needed to run a card is there. */
  ok: boolean;
  git: ToolCheck;
  claude: ToolCheck;
  codex: ToolCheck;
}

/** git ≥ 2.31 passes the GitHub token through GIT_CONFIG_* env vars. */
const MIN_GIT: [number, number] = [2, 31];

/**
 * What a first run needs: git, and an agent CLI that is installed and logged in. Runs each tool's
 * own status command, which costs no tokens.
 */
export async function checkSystem(bins: Partial<Record<AgentKind, string>> = {}): Promise<SystemCheck> {
  const [git, claude, codex] = await Promise.all([checkGit(), checkClaude(bins.claude_code ?? "claude"), checkCodex(bins.codex ?? "codex")]);
  return { ok: git.installed && !git.problem && claude.installed && claude.loggedIn !== false, git, claude, codex };
}

async function checkGit(): Promise<ToolCheck> {
  const out = await run("git", ["--version"]);
  if (out === null) return { installed: false, version: null, problem: "git is not installed" };
  const version = out.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  const v = version ? version[0] : out.trim();
  if (version && (Number(version[1]) < MIN_GIT[0] || (Number(version[1]) === MIN_GIT[0] && Number(version[2]) < MIN_GIT[1]))) {
    return { installed: true, version: v, problem: `git ${v} is too old; Shipyard needs ${MIN_GIT.join(".")} or newer` };
  }
  return { installed: true, version: v };
}

async function checkClaude(bin: string): Promise<ToolCheck> {
  const out = await run(bin, ["--version"]);
  if (out === null) return { installed: false, version: null, loggedIn: null, problem: "Claude Code is not installed" };
  const version = versionOf(out);
  const status = await run(bin, ["auth", "status", "--json"]);
  let loggedIn: boolean | null = null;
  let authMethod: string | null = null;
  try {
    const parsed = JSON.parse(status ?? "") as { loggedIn?: unknown; authMethod?: unknown };
    if (typeof parsed.loggedIn === "boolean") loggedIn = parsed.loggedIn;
    if (typeof parsed.authMethod === "string") authMethod = parsed.authMethod;
  } catch {
    // An older CLI without `auth status`, or a stand-in binary: unknown, not a failure.
  }
  return {
    installed: true,
    version,
    loggedIn,
    authMethod,
    ...(loggedIn === false ? { problem: "Claude Code is not logged in" } : {}),
  };
}

async function checkCodex(bin: string): Promise<ToolCheck> {
  const out = await run(bin, ["--version"]);
  if (out === null) return { installed: false, version: null, loggedIn: null };
  return { installed: true, version: versionOf(out), loggedIn: null };
}

function versionOf(out: string): string | null {
  return out.match(/\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?/)?.[0] ?? null;
}

/** stdout, or null if the command is missing or fails. */
function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15_000, env: { ...process.env, NO_COLOR: "1" } }, (err, stdout) => {
      // `auth status` exits non-zero when logged out but still prints its JSON.
      if (err && !stdout) return resolve(null);
      resolve(stdout);
    });
  });
}
