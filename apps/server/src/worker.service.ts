import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { startRuntime, type Db, type GitHub, type ShipyardRuntime } from "@shipyard/core";
import { config } from "./config.js";
import { DB, GITHUB } from "./db.module.js";

/**
 * The scheduler and the AgentOS worker, inside the API process unless SHIPYARD_EMBED_WORKER=0
 * (then run `worker.ts` separately; any number of either can share the database).
 */
@Injectable()
export class WorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("Runtime");
  private runtime: ShipyardRuntime | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(GITHUB) private readonly gh: GitHub,
  ) {}

  async onApplicationBootstrap() {
    if (!config.embedWorker) return;
    this.runtime = await startRuntime({
      db: this.db,
      databaseUrl: config.databaseUrl,
      maxConcurrent: config.maxConcurrentAgents,
      bins: config.bins,
      leaseMs: config.leaseMs,
      prPollMs: config.prPollMs,
      github: this.gh,
      log: (m) => this.log.log(m),
    });
    this.log.log(`scheduler and worker started (max ${config.maxConcurrentAgents} agents)`);
  }

  /** Schedule right away instead of waiting for the next poll. */
  poke() {
    this.runtime?.poke();
  }

  async onApplicationShutdown() {
    // Agents are stopped and their runs stay "running": the next start resumes them.
    await this.runtime?.stop();
  }
}
