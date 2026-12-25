import { codexCost } from "./pricing.js";
import { plainLog, truncate, type AgentEvent, type ParsedLine, type StreamParser } from "./types.js";

/**
 * Parses `codex exec --json` lines (thread.started, item.*, turn.completed).
 * Codex reports tokens, not dollars, so `costUsd` is left to the caller's pricing.
 * fixtures/codex.exec.jsonl is hand-written from the docs: check against real output.
 */
export class CodexParser implements StreamParser {
  private lastMessage = "";
  private turns = 0;

  parse(line: string): ParsedLine {
    let e: Record<string, any>;
    try {
      e = JSON.parse(line);
    } catch {
      return plainLog(line);
    }

    switch (e.type) {
      case "thread.started":
        return {
          sessionId: e.thread_id,
          events: [{ kind: "status", payload: { state: "agent_started", sessionId: e.thread_id } }],
        };

      case "item.completed":
        return { events: this.item(e.item ?? {}) };

      case "turn.completed": {
        const cost = codexCost(e.usage ?? {});
        return {
          ...(cost !== undefined ? { usage: { kind: "total" as const, key: `turn-${++this.turns}`, costUsd: cost } } : {}),
          final: { isError: false, summary: this.lastMessage },
          events: [
            { kind: "cost", payload: { usage: e.usage } },
            { kind: "status", payload: { state: "agent_finished", isError: false, summary: truncate(this.lastMessage) } },
          ],
        };
      }

      case "turn.failed":
      case "error": {
        const message = e.error?.message ?? e.message ?? "codex error";
        return {
          final: { isError: true, summary: message },
          events: [{ kind: "status", payload: { state: "agent_finished", isError: true, summary: truncate(message) } }],
        };
      }

      default:
        // turn.started, item.started, item.updated: the completed item carries everything.
        return { events: [] };
    }
  }

  private item(item: Record<string, any>): AgentEvent[] {
    switch (item.type) {
      case "agent_message":
        this.lastMessage = item.text ?? "";
        return [{ kind: "log", payload: { role: "assistant", text: truncate(item.text ?? "") } }];
      case "reasoning":
        return [{ kind: "log", payload: { role: "thinking", text: truncate(item.text ?? "") } }];
      case "command_execution":
        return [
          {
            kind: "tool_call",
            payload: {
              phase: "call",
              id: item.id,
              name: "shell",
              input: { command: item.command },
              exitCode: item.exit_code,
              output: truncate(item.aggregated_output ?? "", 2000),
            },
          },
        ];
      case "file_change":
        return (item.changes ?? []).map((c: { path: string; kind: string }) => ({
          kind: "file_change" as const,
          payload: { path: c.path, change: c.kind, tool: "codex" },
        }));
      case "mcp_tool_call":
      case "web_search":
        return [{ kind: "tool_call", payload: { phase: "call", id: item.id, name: item.type, input: item } }];
      default:
        return [];
    }
  }
}
