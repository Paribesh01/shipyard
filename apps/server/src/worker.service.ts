import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { CardWorker, type Db } from "@shipyard/core";
import { config } from "./config.js";
import { DB } from "./db.module.js";

/** Runs the card worker inside the API process unless SHIPYARD_EMBED_WORKER=0. */
@Injectable()
export class WorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger("Worker");
  private worker: CardWorker | null = null;

  constructor(@Inject(DB) private readonly db: Db) {}

  async onApplicationBootstrap() {
    if (!config.embedWorker) return;
    this.worker = new CardWorker({
      db: this.db,
      concurrency: config.maxConcurrentAgents,
      bins: config.bins,
      log: (m) => this.log.log(m),
    });
    await this.worker.start();
    this.log.log(`embedded worker started (max ${config.maxConcurrentAgents} agents)`);
  }

  /** Wake the worker right away instead of waiting for its next poll. */
  poke() {
    this.worker?.poke();
  }

  async onApplicationShutdown() {
    await this.worker?.stop();
  }
}
