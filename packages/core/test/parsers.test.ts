import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ClaudeCodeParser } from "../src/agents/claude-code.js";
import { CodexParser } from "../src/agents/codex.js";
import type { ParsedLine, StreamParser } from "../src/agents/types.js";

function parseFixture(parser: StreamParser, file: string): ParsedLine[] {
  const text = readFileSync(new URL(`../../../fixtures/${file}`, import.meta.url), "utf8");
  return text.split("\n").filter(Boolean).map((l) => parser.parse(l));
}

describe("ClaudeCodeParser", () => {
  const lines = parseFixture(new ClaudeCodeParser(), "claude-code.stream.jsonl");
  const events = lines.flatMap((l) => l.events);

  it("finds the session id, the final cost and the summary", () => {
    expect(lines.find((l) => l.sessionId)?.sessionId).toBe("aef0ab83-d174-4772-812a-676e445de5ba");
    const last = lines.at(-1)!;
    expect(last.costUsd).toBeCloseTo(0.3029, 3);
    expect(last.final).toEqual({ isError: false, summary: "Done." });
  });

  it("turns tool uses into tool_call events and edits into file_change events", () => {
    const calls = events.filter((e) => e.kind === "tool_call" && e.payload.phase === "call");
    expect(calls.map((c) => c.payload.name)).toEqual(["Read", "Edit"]);
    expect(events.filter((e) => e.kind === "tool_call" && e.payload.phase === "result")).toHaveLength(2);
    expect(events.filter((e) => e.kind === "file_change")).toEqual([
      { kind: "file_change", payload: { path: "/work/a.txt", tool: "Edit" } },
    ]);
  });

  it("drops empty thinking and bookkeeping lines", () => {
    expect(events.filter((e) => e.payload.role === "thinking")).toHaveLength(0);
    expect(events.map((e) => e.kind)).toEqual([
      "status", "tool_call", "tool_call", "tool_call", "file_change", "tool_call", "log", "cost", "status",
    ]);
  });

  it("keeps non-JSON lines as plain logs", () => {
    expect(new ClaudeCodeParser().parse("Error: boom").events).toEqual([
      { kind: "log", payload: { stream: "stdout", text: "Error: boom" } },
    ]);
  });
});

describe("CodexParser", () => {
  const lines = parseFixture(new CodexParser(), "codex.exec.jsonl");
  const events = lines.flatMap((l) => l.events);

  it("uses the thread id as the session id and ends with the last message", () => {
    expect(lines[0]!.sessionId).toBe("0199a213-81c0-7800-8aa1-bbab2a035a53");
    expect(lines.at(-1)!.final).toEqual({ isError: false, summary: "Done." });
  });

  it("maps commands, file changes and messages", () => {
    expect(events.find((e) => e.kind === "tool_call")?.payload).toMatchObject({ name: "shell", exitCode: 0 });
    expect(events.find((e) => e.kind === "file_change")?.payload).toMatchObject({ path: "/work/a.txt" });
    expect(events.find((e) => e.kind === "cost")?.payload).toMatchObject({ usage: { output_tokens: 122 } });
  });
});
