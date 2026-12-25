import { plainLog, truncate, type AgentEvent, type ParsedLine, type StreamParser } from "./types.js";

/** Tools whose input names a file the agent changes. */
const FILE_TOOLS: Record<string, string> = {
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
};

interface ContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

/**
 * Parses `claude -p --output-format stream-json --verbose` lines.
 * See fixtures/claude-code.stream.jsonl for a real sample.
 */
export class ClaudeCodeParser implements StreamParser {
  parse(line: string): ParsedLine {
    let e: Record<string, any>;
    try {
      e = JSON.parse(line);
    } catch {
      return plainLog(line);
    }
    const sessionId = typeof e.session_id === "string" ? e.session_id : undefined;

    switch (e.type) {
      case "system":
        if (e.subtype === "init") {
          return {
            sessionId,
            events: [{ kind: "status", payload: { state: "agent_started", sessionId, model: e.model, cwd: e.cwd } }],
          };
        }
        return { sessionId, events: [] };

      case "assistant": {
        const m = e.message ?? {};
        const usage = m.usage && m.id ? { kind: "claude" as const, messageId: m.id, model: m.model, usage: m.usage } : undefined;
        return { sessionId, usage, events: this.assistant(m.content ?? []) };
      }

      case "user":
        return { sessionId, events: this.toolResults(e.message?.content ?? []) };

      case "result": {
        const isError = Boolean(e.is_error) || e.subtype !== "success";
        const summary = typeof e.result === "string" ? e.result : (e.subtype ?? "");
        const costUsd = typeof e.total_cost_usd === "number" ? e.total_cost_usd : undefined;
        return {
          sessionId,
          costUsd,
          final: { isError, summary },
          events: [
            {
              kind: "cost",
              payload: { totalUsd: costUsd, turns: e.num_turns, durationMs: e.duration_ms, usage: e.usage },
            },
            { kind: "status", payload: { state: "agent_finished", isError, subtype: e.subtype, summary: truncate(summary) } },
          ],
        };
      }

      default:
        // rate_limit_event and other bookkeeping lines are not shown on the card.
        return { sessionId, events: [] };
    }
  }

  private assistant(content: ContentBlock[]): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === "text" && block.text) {
        events.push({ kind: "log", payload: { role: "assistant", text: truncate(block.text) } });
      } else if (block.type === "thinking" && block.thinking) {
        events.push({ kind: "log", payload: { role: "thinking", text: truncate(block.thinking) } });
      } else if (block.type === "tool_use" && block.name) {
        const input = block.input ?? {};
        events.push({
          kind: "tool_call",
          payload: { phase: "call", id: block.id, name: block.name, input: truncateInput(input) },
        });
        const pathKey = FILE_TOOLS[block.name];
        const filePath = pathKey ? input[pathKey] : undefined;
        if (typeof filePath === "string") {
          events.push({ kind: "file_change", payload: { path: filePath, tool: block.name } });
        }
      }
    }
    return events;
  }

  private toolResults(content: ContentBlock[]): AgentEvent[] {
    if (!Array.isArray(content)) return [];
    return content
      .filter((b) => b.type === "tool_result")
      .map((b) => ({
        kind: "tool_call" as const,
        payload: { phase: "result", id: b.tool_use_id, isError: Boolean(b.is_error), output: truncate(textOf(b.content), 2000) },
      }));
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n");
  }
  return "";
}

function truncateInput(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, truncate(v, 2000)]));
}
