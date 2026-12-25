import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };

export function createDb(databaseUrl: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString: databaseUrl, max });
  return drizzle(pool, { schema }) as Db;
}

const defaultMigrations = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Apply the SQL migrations. SHIPYARD_MIGRATIONS_DIR points elsewhere (the packaged desktop app). */
export async function runMigrations(db: Db, migrationsFolder = process.env.SHIPYARD_MIGRATIONS_DIR || defaultMigrations): Promise<void> {
  await migrate(db, { migrationsFolder });
}
