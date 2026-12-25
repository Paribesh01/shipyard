import { randomUUID } from "node:crypto";
import pg from "pg";
import { createDb, runMigrations, type Db } from "../../src/db/client.js";

export interface TestDb {
  db: Db;
  url: string;
  stop(): Promise<void>;
}

/**
 * A fresh, migrated Postgres for one test file.
 * Uses Testcontainers (Postgres 16) by default. Set TEST_DATABASE_URL to an existing server
 * instead (e.g. when Docker is not running): a throwaway database is created on it and dropped after.
 */
export async function startTestDb(): Promise<TestDb> {
  const external = process.env.TEST_DATABASE_URL;
  if (external) return throwawayDatabase(external);

  const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
  const container = await new PostgreSqlContainer("postgres:16-alpine").start();
  const url = container.getConnectionUri();
  const db = createDb(url);
  await runMigrations(db);
  return {
    db,
    url,
    async stop() {
      await db.$client.end();
      await container.stop();
    },
  };
}

async function throwawayDatabase(serverUrl: string): Promise<TestDb> {
  const name = `shipyard_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const u = new URL(serverUrl);
  u.pathname = `/${name}`;
  const url = u.toString();
  const db = createDb(url);
  await runMigrations(db);
  return {
    db,
    url,
    async stop() {
      await db.$client.end();
      const c = new pg.Client({ connectionString: serverUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
