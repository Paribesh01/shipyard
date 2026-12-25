import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";

export interface EmbeddedDb {
  url: string;
  stop(): Promise<void>;
}

const USER = "shipyard";
// Postgres only listens on localhost; the password keeps other local users' tools out by accident.
const PASSWORD = "shipyard-local";

/**
 * A Postgres server of our own in `<dataDir>/pg`, for the desktop app and for running without a
 * database to set up. Created on first use; the data stays between launches.
 */
export async function startEmbeddedDb(dataDir: string, log: (m: string) => void = () => {}): Promise<EmbeddedDb> {
  const dir = path.join(dataDir, "pg");
  await mkdir(dataDir, { recursive: true });
  // A hard-killed app leaves its postgres running, holding the data dir: stop it first.
  await stopLeftover(dir, log);

  const port = await freePort();
  const errors: string[] = [];
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: USER,
    password: PASSWORD,
    authMethod: "scram-sha-256",
    persistent: true,
    // Restore the binaries' symlinks if packaging or a skipped install script dropped them.
    autoRehydrateSymlinks: true,
    // Listen on loopback only.
    postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories="],
    onLog: () => {},
    onError: (e) => {
      const m = e instanceof Error ? e.message : String(e);
      errors.push(m);
      log(`postgres: ${m.trim()}`);
    },
  });

  const fresh = !existsSync(path.join(dir, "PG_VERSION"));
  if (fresh) {
    log(`creating the database in ${dir}`);
    await pg.initialise();
  }
  try {
    await pg.start();
  } catch {
    throw new Error(`the built-in database did not start: ${errors.join(" ").trim() || "unknown error"}`);
  }
  if (fresh) await pg.createDatabase("shipyard");

  return {
    url: `postgresql://${USER}:${PASSWORD}@127.0.0.1:${port}/shipyard`,
    stop: () => pg.stop(),
  };
}

async function stopLeftover(dir: string, log: (m: string) => void): Promise<void> {
  const pidFile = path.join(dir, "postmaster.pid");
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8").split("\n")[0]);
  if (!pid || !alive(pid)) return; // stale file: postgres cleans it up itself
  log(`stopping a database left running by an earlier session (pid ${pid})`);
  process.kill(pid, "SIGINT"); // fast shutdown: running transactions roll back, data is safe
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  if (alive(pid)) throw new Error(`a database from an earlier session (pid ${pid}) would not stop`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}
