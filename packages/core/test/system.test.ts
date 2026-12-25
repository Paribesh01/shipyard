import { describe, expect, it } from "vitest";
import { checkSystem } from "../src/system/check.js";
import { FAKE_AGENT } from "./helpers/flow.js";

describe("first-run check", () => {
  it("finds git and an installed, logged-in agent", async () => {
    const r = await checkSystem({ claude_code: FAKE_AGENT, codex: "/nonexistent/codex" });
    expect(r.ok).toBe(true);
    expect(r.git.installed).toBe(true);
    expect(r.git.version).toMatch(/^\d+\.\d+/);
    expect(r.claude).toEqual({ installed: true, version: "0.0.0", loggedIn: true, authMethod: "fake" });
    expect(r.codex).toEqual({ installed: false, version: null, loggedIn: null });
  });

  it("is not ok without Claude Code", async () => {
    const r = await checkSystem({ claude_code: "/nonexistent/claude" });
    expect(r.ok).toBe(false);
    expect(r.claude).toMatchObject({ installed: false, problem: "Claude Code is not installed" });
  });
});
