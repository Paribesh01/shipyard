import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import express from "express";
import { createDb, runMigrations } from "@shipyard/core";
import { AppModule } from "./app.module.js";
import { config } from "./config.js";
import { startEmbeddedDb, type EmbeddedDb } from "./embedded-db.js";

export interface ShipyardServer {
  url: string;
  /** Stop agents (their runs resume on the next start), the API, and the built-in database. */
  close(): Promise<void>;
}

/** Start the API (and with SHIPYARD_DB=embedded, its own Postgres). Used by main.ts and the desktop app. */
export async function startServer(log: (m: string) => void = console.log): Promise<ShipyardServer> {
  let embedded: EmbeddedDb | null = null;
  if (config.embeddedDb) {
    embedded = await startEmbeddedDb(config.dataDir, log);
    config.databaseUrl = embedded.url;
  }
  try {
    const migrator = createDb(config.databaseUrl, 1);
    await runMigrations(migrator).finally(() => migrator.$client.end());

    const app = await NestFactory.create(AppModule, { logger: ["log", "warn", "error"] });
    app.enableCors({ origin: config.corsOrigin.split(",") });
    // The desktop app serves the board's static export from here, on the same origin as the API.
    if (config.webDir) app.use(express.static(config.webDir, { extensions: ["html"], index: "index.html" }));
    await (config.host ? app.listen(config.port, config.host) : app.listen(config.port));
    const url = `http://localhost:${config.port}`;
    log(`shipyard api on ${url}`);

    let closing: Promise<void> | null = null;
    return {
      url,
      close: () =>
        (closing ??= (async () => {
          await app.close();
          await embedded?.stop();
        })()),
    };
  } catch (err) {
    await embedded?.stop();
    throw err;
  }
}
