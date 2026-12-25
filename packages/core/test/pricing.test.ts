import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CostMeter, priceFor, usageCost } from "../src/agents/pricing.js";

describe("pricing", () => {
  it("reproduces the cost Claude Code reported for the recorded run", () => {
    const lines = readFileSync(new URL("../../../fixtures/claude-code.stream.jsonl", import.meta.url), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const result = lines.find((l) => l.type === "result");
    const estimate = usageCost(result.usage, priceFor("claude-opus-5-5")!);
    // Within half a tenth of a cent: close enough to enforce a budget mid-run.
    expect(estimate).toBeCloseTo(result.total_cost_usd, 3);
  });

  it("counts each API message once even when it spans several stream lines", () => {
    const meter = new CostMeter();
    const usage = { output_tokens: 1000 };
    meter.observe("msg_1", "claude-opus-5-5", usage);
    meter.observe("msg_1", "claude-opus-5-5", usage);
    meter.observe("msg_2", "claude-opus-5-5", usage);
    expect(meter.total).toBeCloseTo(0.04, 6);
  });

  it("matches dated or suffixed model ids and reports unknown ones", () => {
    expect(priceFor("claude-sonnet-5-5[1m]")?.output).toBe(10);
    const meter = new CostMeter();
    meter.observe("m", "mystery-model", { output_tokens: 10 });
    expect(meter.total).toBe(0);
    expect(meter.unpricedModels).toEqual(["mystery-model"]);
  });
});
