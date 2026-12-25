import { startWorker, type AgentOSWorker, type Logger } from "@paribeshn/agentos-worker";
import type { Db } from "../db/client.js";
import type { GitHub } from "../github/client.js";
import { repos, type AgentKind } from "../db/schema.js";
import { scheduleCards } from "../cards/scheduler.js";
import { pruneWorktrees } from "../git/worktrees.js";
import { syncPullRequests } from "../github/sync.js";
import { AgentRegistry, cardWorkflow, SHUTDOWN } from "./card-workflow.js";
import { CARD_QUEUE } from "./runs.js";

export interface ShipyardRuntimeOptions {
  db: Db;
  databaseUrl: string;
  /** Max cards running at once, across every process sharing the database. */
  maxConcurrent?: number;
  bins?: Partial<Record<AgentKind, string>>;
  env?: NodeJS.ProcessEnv;
  /** A dead process's runs are taken over after this. Default 30 s. */
  leaseMs?: number;
  heartbeatMs?: number;
  /** Poll interval for the scheduler and the AgentOS worker. Default 1 s. */
  pollMs?: number;
  graceMs?: number;
  cancelPollMs?: number;
  /** Start the AgentOS worker (run cards here). Default true. */
  worker?: boolean;
  /** Start the scheduler (move queued cards to running). Default true. */
  scheduler?: boolean;
  log?: (msg: string) => void;
  /** GitHub client for repos cloned from GitHub. */
  github?: GitHub;
  /** How often open pull requests are checked (with the scheduler). Default 30 s. */
  prPollMs?: number;
}

export interface ShipyardRuntime {
  /** Run the scheduler now (e.g. right after a card is queued). */
  poke(): void;
  /** Stop agents (their runs resume on the next start) and stop claiming work. */
  stop(): Promise<void>;
  readonly activeAgents: number;
}

/**
 * Scheduler + AgentOS worker in this process. Every bit of state is in Postgres, so this can be
 * killed at any time: on the next start, runs whose lease expired are claimed and replayed.
 */
export async function startRuntime(opts: ShipyardRuntimeOptions): Promise<ShipyardRuntime> {
  const log = opts.log ?? (() => {});
  const max = opts.maxConcurrent ?? 3;
  const pollMs = opts.pollMs ?? 1000;
  const agents = new AgentRegistry();

  for (const r of await opts.db.select({ path: repos.path }).from(repos)) {
    await pruneWorktrees(r.path).catch(() => {});
  }

  let worker: AgentOSWorker | null = null;
  if (opts.worker !== false) {
    worker = await startWorker({
      databaseUrl: opts.databaseUrl,
      redisUrl: false,
      queues: [CARD_QUEUE],
      workflows: [
        cardWorkflow({
          db: opts.db,
          bins: opts.bins,
          env: opts.env,
          graceMs: opts.graceMs,
          cancelPollMs: opts.cancelPollMs,
          agents,
          github: opts.github,
        }),
      ],
      builtinTools: false,
      // Runs parked for review hold no slot; the scheduler enforces the agent limit.
      concurrency: max + 8,
      leaseMs: opts.leaseMs,
      heartbeatMs: opts.heartbeatMs,
      pollMs,
      handleSignals: false,
      warnDefaultQueue: false,
      dbPoolSize: max + 4,
      logger: quietLogger(log),
    });
  }

  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let ticking: Promise<void> | null = null;
  let again = false;

  const tick = async () => {
    if (ticking) {
      again = true;
      return ticking;
    }
    ticking = (async () => {
      do {
        again = false;
        try {
          const started = await scheduleCards(opts.db, max);
          for (const s of started) log(`card ${s.cardId} started (attempt ${s.attempt})`);
        } catch (err) {
          log(`scheduler failed: ${err instanceof Error ? err.message : err}`);
        }
      } while (again && !stopped);
    })().finally(() => {
      ticking = null;
    });
    return ticking;
  };
  const loop = async () => {
    if (stopped) return;
    await tick();
    if (!stopped) timer = setTimeout(loop, pollMs);
  };
  if (opts.scheduler !== false) void loop();

  // Cards waiting on a pull request move on when it is merged or closed on GitHub.
  let prTimer: NodeJS.Timeout | null = null;
  let syncing: Promise<void> | null = null;
  const github = opts.github;
  if (github && opts.scheduler !== false) {
    const syncPrs = async () => {
      if (stopped) return;
      syncing = syncPullRequests(opts.db, github)
        .then((res) => {
          for (const r of res) if (r.result !== "open") log(`card ${r.cardId}: pull request #${r.pr} ${r.result}`);
        })
        .catch((err) => log(`pull request check failed: ${err instanceof Error ? err.message : err}`))
        .finally(() => {
          syncing = null;
        });
      await syncing;
      if (!stopped) prTimer = setTimeout(syncPrs, opts.prPollMs ?? 30_000);
    };
    prTimer = setTimeout(syncPrs, Math.min(opts.prPollMs ?? 30_000, 2000));
  }

  return {
    poke() {
      if (!stopped && opts.scheduler !== false) void tick();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (prTimer) clearTimeout(prTimer);
      await ticking;
      await syncing;
      // Stop agents first: their runs stay "running" and are resumed after the lease expires.
      await agents.abortAll(SHUTDOWN, (opts.graceMs ?? 10_000) + 2000);
      if (worker) await Promise.race([worker.stop(), new Promise((r) => setTimeout(r, 2000))]);
    },
    get activeAgents() {
      return agents.size;
    },
  };
}

function quietLogger(log: (msg: string) => void): Logger {
  const fmt = (o: object | string, m?: string) => `${m ?? ""} ${typeof o === "string" ? o : JSON.stringify(o)}`.trim();
  return {
    debug: () => {},
    info: () => {},
    warn: (o, m) => log(`agentos: ${fmt(o, m)}`),
    error: (o, m) => log(`agentos: ${fmt(o, m)}`),
  };
}
