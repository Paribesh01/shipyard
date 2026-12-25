/** What an agent is doing right now, as shown by its avatar on the board. */
export type AgentActivity = "thinking" | "reading" | "writing" | "running" | "talking";

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebFetch", "WebSearch", "web_search", "TodoRead"]);
const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch"]);

/** The activity one event shows, or null when it says nothing new (results, status, cost). */
export function activityOf(e: { kind: string; payload: Record<string, unknown> }): AgentActivity | null {
  const p = e.payload;
  switch (e.kind) {
    case "log":
      if (p.role === "thinking") return "thinking";
      if (p.role === "assistant") return "talking";
      return null;
    case "tool_call": {
      if (p.phase === "result") return null;
      const name = String(p.name ?? "");
      if (READ_TOOLS.has(name)) return "reading";
      if (WRITE_TOOLS.has(name)) return "writing";
      return "running";
    }
    case "file_change":
      return p.summary ? null : "writing";
    default:
      return null;
  }
}

/** The activity of the newest event in `events` (oldest first) that shows one. */
export function latestActivity(events: { kind: string; payload: Record<string, unknown> }[]): AgentActivity | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const a = activityOf(events[i]!);
    if (a) return a;
  }
  return null;
}
