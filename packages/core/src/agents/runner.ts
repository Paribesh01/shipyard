import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readlink } from "node:fs/promises";
import { createInterface } from "node:readline";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { cards } from "../db/schema.js";
import { appendEvents } from "../events/store.js";
import { samePath } from "../git/worktrees.js";
import { CostMeter } from "./pricing.js";
import type { AgentEvent, ParsedLine, StreamParser } from "./types.js";
import { plainLog } from "./types.js";

export interface Budget {
  /** Epoch ms after which the agent is stopped. */
  deadline?: number;
  /** Stop once the reported or estimated cost of this run reaches this many USD. */
  maxCostUsd?: number;
}

export interface RunAgentOptions {
  db: Db;
  cardId: string;
  cwd: string;
  command: string;
  args: string[];
  parser: StreamParser;
  env?: NodeJS.ProcessEnv;
  /** Abort to stop the agent: SIGINT to its process group, then SIGKILL after `graceMs`. */
  signal?: AbortSignal;
  graceMs?: number;
  budget?: Budget;
  /** How often buffered events are written to Postgres. */
  flushMs?: number;
  /** Called after every parsed line. */
  onLine?: (parsed: ParsedLine) => void;
  /** Spend already recorded for this card attempt (an earlier, crashed try); added when saving. */
  costOffsetUsd?: number;
  /** Called once the process has started, with its pid (= its process group id). */
  onSpawn?: (pid: number) => void | Promise<void>;
}

export type StopReason = "signal" | "time_budget" | "cost_budget";

export interface RunAgentResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  sessionId: string | null;
  /** Reported total if the agent sent one, otherwise the running estimate. */
  costUsd: number | null;
  final: { isError: boolean; summary: string } | null;
  /** True if the run was stopped through `signal` or a budget. */
  aborted: boolean;
  stopReason: StopReason | null;
  /** The abort reason passed to `signal`, if that is what stopped it. */
  abortReason?: unknown;
}

/**
 * Run a coding agent CLI to completion inside `cwd`, streaming its output into card_events.
 * The process gets its own process group so stopping it also stops anything it spawned.
 */
export async function runAgent(opts: RunAgentOptions): Promise<RunAgentResult> {
  const { db, cardId, parser } = opts;
  const flushMs = opts.flushMs ?? 100;
  const meter = new CostMeter();
  let reportedCost: number | null = null;
  let savedCost = -1;

  const result: RunAgentResult = {
    exitCode: null,
    signal: null,
    sessionId: null,
    costUsd: null,
    final: null,
    aborted: false,
    stopReason: null,
  };

  // Writes are chained so events land in order, and a failed write surfaces at the end.
  let buffer: AgentEvent[] = [];
  let writes: Promise<unknown> = Promise.resolve();
  let writeError: unknown = null;
  const enqueue = (job: () => Promise<unknown>) => {
    writes = writes.then(job).catch((err) => {
      writeError ??= err;
    });
  };
  const flush = () => {
    if (buffer.length > 0) {
      const batch = buffer;
      buffer = [];
      enqueue(() => appendEvents(db, cardId, batch));
    }
    const cost = result.costUsd;
    if (cost !== null && cost !== savedCost) {
      savedCost = cost;
      const total = Number(((opts.costOffsetUsd ?? 0) + cost).toFixed(6));
      enqueue(() => db.update(cards).set({ costUsd: total, updatedAt: sql`now()` }).where(eq(cards.id, cardId)));
    }
  };

  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    detached: true, // own process group
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stopping = false;
  const stop = (reason: StopReason, detail?: Record<string, unknown>) => {
    if (stopping) return;
    stopping = true;
    result.aborted = true;
    result.stopReason = reason;
    if (reason !== "signal") buffer.push({ kind: "status", payload: { state: "budget_exceeded", reason, ...detail } });
    void stopProcessGroup(child, opts.graceMs ?? 10_000);
  };

  const handle = (parsed: ParsedLine) => {
    buffer.push(...parsed.events);
    if (parsed.sessionId && parsed.sessionId !== result.sessionId) {
      result.sessionId = parsed.sessionId;
      const id = parsed.sessionId;
      // Saved at once: if the server dies a second later, the next attempt resumes this session.
      enqueue(() => db.update(cards).set({ sessionId: id, updatedAt: sql`now()` }).where(eq(cards.id, cardId)));
    }
    if (parsed.usage?.kind === "claude") meter.observe(parsed.usage.messageId, parsed.usage.model, parsed.usage.usage);
    if (parsed.usage?.kind === "total") meter.observeTotal(parsed.usage.key, parsed.usage.costUsd);
    if (parsed.costUsd !== undefined) reportedCost = parsed.costUsd;
    result.costUsd = reportedCost ?? (meter.total > 0 ? Number(meter.total.toFixed(6)) : result.costUsd);
    if (parsed.final) result.final = parsed.final;

    const max = opts.budget?.maxCostUsd;
    if (max !== undefined && result.costUsd !== null && result.costUsd >= max && !parsed.final) {
      stop("cost_budget", { costUsd: result.costUsd, maxCostUsd: max });
    }
    opts.onLine?.(parsed);
    if (buffer.length >= 50) flush();
  };

  const timer = setInterval(flush, flushMs);
  const onAbort = () => {
    result.abortReason = opts.signal?.reason;
    stop("signal");
  };
  if (opts.signal?.aborted) onAbort();
  else opts.signal?.addEventListener("abort", onAbort, { once: true });

  let deadlineTimer: NodeJS.Timeout | null = null;
  if (opts.budget?.deadline !== undefined) {
    const ms = Math.max(0, opts.budget.deadline - Date.now());
    deadlineTimer = setTimeout(() => stop("time_budget", { deadline: new Date(opts.budget!.deadline!).toISOString() }), ms);
  }

  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (line.trim()) handle(parser.parse(line));
  });
  createInterface({ input: child.stderr! }).on("line", (line) => {
    if (line.trim()) handle(plainLog(line, "stderr"));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      child.once("error", (err) => reject(new Error(`could not start ${opts.command}: ${err.message}`)));
      child.once("spawn", () => {
        if (child.pid !== undefined) void Promise.resolve(opts.onSpawn?.(child.pid)).catch(() => {});
      });
      child.once("close", (code, signal) => {
        result.exitCode = code;
        result.signal = signal;
        resolve();
      });
    });
  } finally {
    clearInterval(timer);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    opts.signal?.removeEventListener("abort", onAbort);
  }

  if (meter.unpricedModels.length && reportedCost === null) {
    buffer.push({ kind: "cost", payload: { warning: "no price for model; spend not counted", models: meter.unpricedModels } });
  }
  buffer.push({
    kind: "status",
    payload: {
      state: "process_exited",
      exitCode: result.exitCode,
      signal: result.signal,
      aborted: result.aborted,
      stopReason: result.stopReason,
    },
  });
  flush();
  await writes;
  if (writeError) throw writeError;
  return result;
}

/** SIGINT the whole process group, then SIGKILL it if it is still alive after `graceMs`. */
export async function stopProcessGroup(child: ChildProcess, graceMs: number): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  const exited = new Promise<void>((r) => child.once("close", () => r()));
  killGroup(pid, "SIGINT");
  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((r) => setTimeout(() => r(true), graceMs).unref()),
  ]);
  if (timedOut) killGroup(pid, "SIGKILL");
}

export function killGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false; // already gone
  }
}

/** Is any process in this process group still alive? */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Kill what is left of an agent from a crashed worker (its process group outlived the parent),
 * so two agents never edit the same worktree. SIGKILL, then wait for the group to be gone.
 */
/**
 * Kill the process group an earlier worker left behind. Pids are reused, so the group is only
 * killed if its leader still runs in `cwd` (the card's worktree); if that cannot be checked, it is
 * left alone.
 */
export async function killOrphan(pid: number, cwd: string, waitMs = 5000): Promise<boolean> {
  if (!groupAlive(pid)) return false;
  const actual = await processCwd(pid);
  if (!actual || !samePath(actual, cwd)) return false;
  killGroup(pid, "SIGKILL");
  const until = Date.now() + waitMs;
  while (groupAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return true;
}

/** Working directory of a process: /proc on Linux, lsof elsewhere. Null when unknown. */
export async function processCwd(pid: number): Promise<string | null> {
  try {
    return await readlink(`/proc/${pid}/cwd`);
  } catch {}
  return new Promise((resolve) => {
    execFile("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      const line = out.split("\n").find((l) => l.startsWith("n"));
      resolve(line ? line.slice(1) : null);
    });
  });
}
