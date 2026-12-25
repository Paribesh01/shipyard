/**
 * Running cost estimates, so a budget can stop an agent mid-run. Claude Code reports its real
 * total only in the final `result` line, and Codex reports tokens only; the estimate is a guard,
 * and the agent's own total replaces it when it arrives.
 */

/** USD per million tokens. */
export interface Price {
  input: number;
  output: number;
  /** Cache write with the 5-minute TTL (1.25× input). */
  cacheWrite5m: number;
  /** Cache write with the 1-hour TTL (2× input), which Claude Code uses. */
  cacheWrite1h: number;
  cacheRead: number;
}

const p = (input: number, output: number, cacheRead: number): Price => ({
  input,
  output,
  cacheWrite5m: input * 1.25,
  cacheWrite1h: input * 2,
  cacheRead,
});

/**
 * First-party API list prices (2026-11). Checked against a real Claude Code run on Opus 5.5:
 * this table reproduces its reported total_cost_usd (see fixtures/claude-code.stream.jsonl).
 * Override with SHIPYARD_PRICES='{"model-id":{"input":..,"output":..,...}}'.
 */
export const DEFAULT_PRICES: Record<string, Price> = {
  "claude-fable-5-2": p(8, 40, 0.2),
  "claude-opus-5-5": p(4, 20, 0.2),
  "claude-opus-5": p(5, 25, 0.5),
  "claude-sonnet-5-5": p(2, 10, 0.1),
  "claude-sonnet-5": p(2, 10, 0.2),
  "claude-haiku-5-5": p(0.1, 0.5, 0.005),
};

export function priceTable(): Record<string, Price> {
  const raw = process.env.SHIPYARD_PRICES;
  if (!raw) return DEFAULT_PRICES;
  try {
    return { ...DEFAULT_PRICES, ...(JSON.parse(raw) as Record<string, Price>) };
  } catch {
    return DEFAULT_PRICES;
  }
}

export function priceFor(model: string | undefined, table = priceTable()): Price | undefined {
  if (!model) return undefined;
  if (table[model]) return table[model];
  // Dated or suffixed ids ("claude-opus-5-5[1m]") fall back to the longest matching prefix.
  const key = Object.keys(table)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? table[key] : undefined;
}

export interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
}

export function usageCost(usage: ClaudeUsage, price: Price): number {
  const m = 1_000_000;
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens;
  const write5m = usage.cache_creation?.ephemeral_5m_input_tokens;
  const writes =
    write1h !== undefined || write5m !== undefined
      ? ((write1h ?? 0) * price.cacheWrite1h + (write5m ?? 0) * price.cacheWrite5m) / m
      : ((usage.cache_creation_input_tokens ?? 0) * price.cacheWrite5m) / m;
  return (
    ((usage.input_tokens ?? 0) * price.input) / m +
    ((usage.output_tokens ?? 0) * price.output) / m +
    ((usage.cache_read_input_tokens ?? 0) * price.cacheRead) / m +
    writes
  );
}

/**
 * Sums usage across a Claude Code run. Each API message can arrive as several stream lines
 * (one per content block) carrying the same message id, so usage is kept per message id.
 */
export class CostMeter {
  private perMessage = new Map<string, number>();
  private unpriced = new Set<string>();

  observe(messageId: string, model: string | undefined, usage: ClaudeUsage): void {
    const price = priceFor(model);
    if (!price) {
      if (model) this.unpriced.add(model);
      return;
    }
    const cost = usageCost(usage, price);
    this.perMessage.set(messageId, Math.max(this.perMessage.get(messageId) ?? 0, cost));
  }

  /** Add a whole-run usage figure (Codex turn.completed). */
  observeTotal(key: string, cost: number): void {
    this.perMessage.set(key, Math.max(this.perMessage.get(key) ?? 0, cost));
  }

  get total(): number {
    let sum = 0;
    for (const v of this.perMessage.values()) sum += v;
    return sum;
  }

  /** Models seen with no known price: their spend is not counted. */
  get unpricedModels(): string[] {
    return [...this.unpriced];
  }
}

/** Codex prices are not built in: set SHIPYARD_CODEX_PRICE='{"input":..,"cachedInput":..,"output":..}' (USD / MTok). */
export function codexCost(usage: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number }): number | undefined {
  const raw = process.env.SHIPYARD_CODEX_PRICE;
  if (!raw) return undefined;
  try {
    const pr = JSON.parse(raw) as { input: number; cachedInput?: number; output: number };
    const cached = usage.cached_input_tokens ?? 0;
    const uncached = Math.max(0, (usage.input_tokens ?? 0) - cached);
    return (uncached * pr.input + cached * (pr.cachedInput ?? pr.input) + (usage.output_tokens ?? 0) * pr.output) / 1_000_000;
  } catch {
    return undefined;
  }
}
