import type { AgentKind } from "../db/schema.js";
import { ClaudeCodeParser } from "./claude-code.js";
import { CodexParser } from "./codex.js";
import type { StreamParser } from "./types.js";

export interface AgentCommand {
  command: string;
  args: string[];
  parser: StreamParser;
}

export interface AgentCommandOptions {
  prompt: string;
  /** Saved session id from an earlier attempt: resume it instead of starting fresh. */
  sessionId?: string | null;
  /** Override the binary (tests point this at bin/fake-agent.mjs). */
  bin?: string;
  /**
   * Claude Code permission mode. `acceptEdits` lets the agent edit files in its worktree but not
   * run arbitrary shell commands; `bypassPermissions` allows everything. Sandboxing comes later.
   */
  claudePermissionMode?: string;
  /** Claude Code stops itself past this spend (`--max-budget-usd`); Shipyard also enforces it. */
  maxBudgetUsd?: number;
}

export function buildAgentCommand(agent: AgentKind, opts: AgentCommandOptions): AgentCommand {
  if (agent === "claude_code") {
    const args = [
      "-p",
      opts.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      opts.claudePermissionMode ?? process.env.SHIPYARD_CLAUDE_PERMISSION_MODE ?? "acceptEdits",
    ];
    if (opts.sessionId) args.push("--resume", opts.sessionId);
    if (opts.maxBudgetUsd !== undefined) args.push("--max-budget-usd", opts.maxBudgetUsd.toFixed(2));
    return { command: opts.bin ?? process.env.SHIPYARD_CLAUDE_BIN ?? "claude", args, parser: new ClaudeCodeParser() };
  }

  // Codex: `codex exec --json [resume <id>] <prompt>`, sandboxed to the worktree.
  // TODO: confirm the resume form against the installed Codex version.
  const args = ["exec", "--json", "--sandbox", "workspace-write"];
  if (opts.sessionId) args.push("resume", opts.sessionId);
  args.push(opts.prompt);
  return { command: opts.bin ?? process.env.SHIPYARD_CODEX_BIN ?? "codex", args, parser: new CodexParser() };
}
