// A Shipyard runtime in its own process, so the crash test can kill -9 it.
import { createDb } from "../../src/db/client.js";
import { startRuntime } from "../../src/durable/service.js";
import { fakeBins } from "./flow.js";

const databaseUrl = process.env.DATABASE_URL!;
const db = createDb(databaseUrl);
await startRuntime({
  db,
  databaseUrl,
  maxConcurrent: Number(process.env.MAX_CONCURRENT ?? 5),
  bins: fakeBins,
  env: process.env,
  pollMs: 100,
  leaseMs: Number(process.env.LEASE_MS ?? 2000),
  heartbeatMs: 500,
  graceMs: 1000,
  cancelPollMs: 200,
  log: (m) => process.stdout.write(`${m}\n`),
});
process.stdout.write("runtime ready\n");
