import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeParser } from "../src/agents/claude-code.js";
import { activityOf, latestActivity } from "../src/events/activity.js";

describe("activityOf", () => {
  it("maps events to what the agent is doing", () => {
    expect(activityOf({ kind: "log", payload: { role: "thinking", text: "hm" } })).toBe("thinking");
    expect(activityOf({ kind: "log", payload: { role: "assistant", text: "hi" } })).toBe("talking");
    expect(activityOf({ kind: "tool_call", payload: { phase: "call", name: "Grep" } })).toBe("reading");
    expect(activityOf({ kind: "tool_call", payload: { phase: "call", name: "Edit" } })).toBe("writing");
    expect(activityOf({ kind: "tool_call", payload: { phase: "call", name: "Bash" } })).toBe("running");
    expect(activityOf({ kind: "tool_call", payload: { phase: "call", name: "shell" } })).toBe("running");
    expect(activityOf({ kind: "tool_call", payload: { phase: "result", name: "Bash" } })).toBeNull();
    expect(activityOf({ kind: "file_change", payload: { path: "a.ts" } })).toBe("writing");
    expect(activityOf({ kind: "file_change", payload: { summary: true, files: [] } })).toBeNull();
    expect(activityOf({ kind: "cost", payload: {} })).toBeNull();
  });

  it("finds the newest activity in a real Claude Code stream", () => {
    const parser = new ClaudeCodeParser();
    const events = readFileSync(new URL("../../../fixtures/claude-code.stream.jsonl", import.meta.url), "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((l) => parser.parse(l).events);
    // The stream ends with the agent's closing message, then the result (cost, status).
    expect(latestActivity(events)).toBe("talking");
    expect(latestActivity([])).toBeNull();
  });
});
