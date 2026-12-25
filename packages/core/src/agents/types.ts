import type { EventKind } from "../db/schema.js";

/** One normalized event, ready to become a card_events row. */
export interface AgentEvent {
  kind: EventKind;
  payload: Record<string, unknown>;
}

/** What a parser learned from one line, besides the events to store. */
export interface ParsedLine {
  events: AgentEvent[];
  /** Agent session id (Claude Code session_id, Codex thread_id), for resume after a crash. */
  sessionId?: string;
  /** Cumulative cost reported by the agent, in USD. */
  costUsd?: number;
  /** Set on the final line of a run. */
  final?: { isError: boolean; summary: string };
}

export interface StreamParser {
  parse(line: string): ParsedLine;
}

const MAX_TEXT = 4000;

export function truncate(value: unknown, max = MAX_TEXT): unknown {
  if (typeof value === "string" && value.length > max) {
    return `${value.slice(0, max)}… [${value.length - max} more chars]`;
  }
  return value;
}

/** Lines that are not JSON (a crash trace, a banner) are kept as plain logs. */
export function plainLog(line: string, stream: "stdout" | "stderr" = "stdout"): ParsedLine {
  return { events: [{ kind: "log", payload: { stream, text: truncate(line) } }] };
}
