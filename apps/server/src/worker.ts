// A standalone scheduler + worker process (run with SHIPYARD_EMBED_WORKER=0 on the API).
import { createDb, GitHub, runMigrations, startRuntime } from "@shipyard/core";
import { config } from "./config.js";

const db = createDb(config.databaseUrl);
await runMigrations(db);
const runtime = await startRuntime({
  db,
  databaseUrl: config.databaseUrl,
  maxConcurrent: config.maxConcurrentAgents,
  bins: config.bins,
  leaseMs: config.leaseMs,
  prPollMs: config.prPollMs,
  github: new GitHub({ apiUrl: config.githubApiUrl }),
  log: (m) => console.log(m),
});
console.log(`shipyard worker started (max ${config.maxConcurrentAgents} agents)`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await runtime.stop();
    process.exit(0);
  });
}
