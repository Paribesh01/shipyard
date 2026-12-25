import { sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { cards, repos, type Card } from "../db/schema.js";
import { pruneWorktrees } from "../git/worktrees.js";
import { executeCard, SHUTDOWN, type ExecuteOptions } from "./execute.js";
import { notifyCardChanged } from "./transitions.js";
import { appendEvents } from "../events/store.js";

export interface WorkerOptions extends ExecuteOptions {
  db: Db;
  /** Max cards this worker runs at once. */
  concurrency?: number;
  pollMs?: number;
  log?: (msg: string) => void;
}

/**
 * Claim the oldest queued card. SKIP LOCKED lets several workers poll without taking the same card.
 */
export async function claimNextCard(db: Db): Promise<Card | null> {
  const res = await db.execute<Record<string, unknown>>(sql`
    UPDATE ${cards} SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = (
      SELECT id FROM ${cards} WHERE status = 'queued'
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id
  `);
  const id = res.rows[0]?.id as string | undefined;
  if (!id) return null;
  await appendEvents(db, id, [{ kind: "status", payload: { state: "running" } }]);
  await notifyCardChanged(db, id);
  return (await db.query.cards.findFirst({ where: (c, { eq }) => eq(c.id, id) })) ?? null;
}

/** A simple polling worker: claims queued cards and runs them, up to `concurrency` at a time. */
export class CardWorker {
  private running = new Map<string, AbortController>();
  private inFlight = new Map<string, Promise<unknown>>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private ticking = false;
  private again = false;

  constructor(private readonly opts: WorkerOptions) {}

  async start(): Promise<void> {
    const all = await this.opts.db.select({ path: repos.path }).from(repos);
    for (const r of all) await pruneWorktrees(r.path).catch(() => {});
    this.schedule(0);
  }

  /** Wake the loop now (e.g. right after a card is queued). */
  poke(): void {
    if (!this.stopped) this.schedule(0);
  }

  /** Stop claiming, stop running agents and put their cards back in the queue. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const inFlight = [...this.inFlight.values()];
    for (const ac of this.running.values()) ac.abort(SHUTDOWN);
    await Promise.allSettled(inFlight);
  }

  get active(): number {
    return this.running.size;
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick() {
    // One pass at a time: two overlapping passes would each see room under the limit.
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    try {
      do {
        this.again = false;
        await this.claimUpToLimit();
      } while (this.again && !this.stopped);
    } finally {
      this.ticking = false;
    }
    if (!this.stopped) this.schedule(this.opts.pollMs ?? 1000);
  }

  private async claimUpToLimit() {
    const limit = this.opts.concurrency ?? 3;
    try {
      while (!this.stopped && this.running.size < limit) {
        const card = await claimNextCard(this.opts.db);
        if (!card) break;
        const ac = new AbortController();
        this.running.set(card.id, ac);
        this.opts.log?.(`running card ${card.id} (${card.title})`);
        const job = executeCard(this.opts.db, card, { ...this.opts, signal: ac.signal })
          .then((done) => this.opts.log?.(`card ${card.id} → ${done?.status ?? "unchanged"}`))
          .catch((err) => this.opts.log?.(`card ${card.id} crashed: ${err}`))
          .finally(() => {
            this.running.delete(card.id);
            this.inFlight.delete(card.id);
            this.poke();
          });
        this.inFlight.set(card.id, job);
      }
    } catch (err) {
      this.opts.log?.(`worker tick failed: ${err}`);
    }
  }
}
