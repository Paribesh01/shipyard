import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { groupAlive } from "../src/agents/runner.js";
import { approveCard } from "../src/cards/actions.js";
import { cards, repos } from "../src/db/schema.js";
import { listEvents } from "../src/events/store.js";
import { git } from "../src/git/exec.js";
import { startTestDb, type TestDb } from "./helpers/db.js";
import { newCard, waitFor } from "./helpers/flow.js";
import { makeRepo } from "./helpers/repo.js";

const PROC = fileURLToPath(new URL("./helpers/runtime-proc.ts", import.meta.url));
const ROUNDS = Number(process.env.CRASH_ROUNDS ?? 1);
const CARDS = 5;

let t: TestDb;
beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => t?.stop());

// Set CRASH_LOG_DIR to keep each runtime process's output (useful when a round fails).
const LOG_DIR = process.env.CRASH_LOG_DIR;
let procN = 0;

function startProc(): ChildProcess {
  // node --import tsx, not the tsx binary: tsx runs the script in a child process, and a
  // SIGKILL to tsx would leave the real runtime alive.
  const child = spawn(process.execPath, ["--import", "tsx", PROC], {
    env: { ...process.env, DATABASE_URL: t.url, FAKE_AGENT_DELAY_MS: "250", LEASE_MS: "2000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (LOG_DIR) {
    const out = createWriteStream(`${LOG_DIR}/proc-${++procN}.log`);
    child.stdout!.pipe(out);
    child.stderr!.pipe(out);
  } else {
    child.stdout!.resume();
    child.stderr!.resume();
  }
  child.once("exit", (code, signal) => {
    if (signal !== "SIGKILL") console.error(`runtime process exited on its own: code ${code} signal ${signal}`);
  });
  return child;
}

async function kill9(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await exited;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.floor(Math.random() * (b - a));

const pgArray = (xs: string[]) => `{${xs.join(",")}}`;

/** Card, run and step state, printed when a wait times out. */
async function dumpState(ids: string[]): Promise<string> {
  const res = await t.db.execute(sql`
    SELECT c.title, c.status AS card, r.status AS run, r.attempt AS claims, r.error->>'message' AS run_error,
           (SELECT json_agg(json_build_object('seq', s.seq, 'name', s.name, 'status', s.status, 'attempt', s.attempt,
                    'error', s.error->>'message') ORDER BY s.seq) FROM steps s WHERE s.run_id = r.id) AS steps,
           (SELECT json_agg(json_build_object('status', a.status, 'seq', a.step_seq)) FROM approvals a WHERE a.run_id = r.id) AS approvals
      FROM cards c LEFT JOIN runs r ON r.id = c.run_id::uuid
     WHERE c.id = ANY(${pgArray(ids)}::uuid[])`);
  return JSON.stringify(res.rows, null, 1);
}

async function statuses(ids: string[]) {
  return (await t.db.select({ status: cards.status }).from(cards).where(inArray(cards.id, ids))).map((c) => c.status);
}

describe("crash recovery", () => {
  for (let round = 1; round <= ROUNDS; round++) {
    it(`kill -9 mid-run and mid-merge: every card reaches review and merges exactly once (round ${round})`, async () => {
      const repo = await makeRepo();
      const [r] = await t.db.insert(repos).values({ name: `crash-${round}`, path: repo.path }).returning();
      const ids: string[] = [];
      for (let i = 0; i < CARDS; i++) ids.push((await newCard(t.db, r!.id, `task ${round}.${i} [file:task${i}.txt]`)).id);
      const procs: ChildProcess[] = [];
      // Every agent process group seen during the round: none may survive it.
      const seenPids = new Set<number>();
      const sampler = setInterval(async () => {
        const rows = await t.db.select({ pid: cards.agentPid }).from(cards).where(inArray(cards.id, ids)).catch(() => []);
        for (const x of rows) if (x.pid) seenPids.add(x.pid);
      }, 50);

      try {
        // 1. Start, wait until agents are working, then kill the process at a random moment.
        let proc = startProc();
        procs.push(proc);
        await waitFor("agents running", async () => {
          const rows = await t.db.select({ pid: cards.agentPid }).from(cards).where(inArray(cards.id, ids));
          return rows.filter((x) => x.pid).length >= 3;
        }, 30_000);
        await sleep(rand(0, 800));
        await kill9(proc);
        const before = await statuses(ids);
        expect(before.filter((s) => s === "running").length).toBeGreaterThan(0);

        // 2. Restart: expired leases are claimed, steps replay, agents resume their sessions.
        proc = startProc();
        procs.push(proc);
        await waitFor("all in review", async () => (await statuses(ids)).every((s) => s === "needs_review"), 60_000);

        // 3. Approve everything and kill again while merges are happening.
        await Promise.all(ids.map((id) => approveCard(t.db, id)));
        await sleep(rand(0, 300));
        await kill9(proc);

        proc = startProc();
        procs.push(proc);
        await waitFor("all done", async () => (await statuses(ids)).every((s) => s === "done"), 60_000).catch(async (err) => {
          console.error(await dumpState(ids));
          throw err;
        });

        // Each card merged once: one "done" event, one merge key, and its commit on main once.
        for (const id of ids) {
          const done = (await listEvents(t.db, id)).filter((e) => e.payload.state === "done");
          expect(done).toHaveLength(1);
        }
        const keys = await t.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM processed_keys pk JOIN runs ON pk.key LIKE runs.id || ':%'
           WHERE pk.scope LIKE 'merge:%' AND runs.input->>'cardId' = ANY(${pgArray(ids)}::text[])`);
        expect(keys.rows[0]!.n).toBe(CARDS);
        const subjects = (await git(repo.path, ["log", "--format=%s", "main"])).trim().split("\n");
        for (let i = 0; i < CARDS; i++) {
          const n = subjects.filter((s) => s === `task ${round}.${i}`).length;
          if (n !== 1) {
            const done = await Promise.all(ids.map(async (id) => (await listEvents(t.db, id)).filter((e) => e.payload.state === "done").map((e) => e.payload)));
            console.error(JSON.stringify(done), "\n", await git(repo.path, ["log", "--all", "--graph", "--format=%h %s %d"]));
            for (const id of ids) {
              const steps = await t.db.execute(sql`SELECT s.seq, s.name, s.attempt, s.output FROM steps s JOIN cards c ON c.run_id::uuid = s.run_id WHERE c.id = ${id} ORDER BY s.seq`);
              const ev = (await listEvents(t.db, id)).filter((e) => e.kind === "status" || e.kind === "file_change").map((e) => `${e.seq}:${e.payload.state ?? (e.payload.summary ? "files=" + JSON.stringify(e.payload.files) : "edit " + e.payload.path)}`);
              console.error(id.slice(0, 8), JSON.stringify(steps.rows.map((r: any) => [r.seq, r.name, r.attempt, JSON.stringify(r.output)?.slice(0, 160)])), "\n   ", ev.join(" | "));
            }
          }
          expect(n, `commit for task ${round}.${i} on main`).toBe(1);
        }

        // No agent outlived its card.
        const pids = await t.db.select({ pid: cards.agentPid }).from(cards).where(inArray(cards.id, ids));
        expect(pids.every((p) => p.pid === null)).toBe(true);
        for (const pid of seenPids) expect(groupAlive(pid), `agent group ${pid} still alive`).toBe(false);
      } finally {
        clearInterval(sampler);
        for (const p of procs) if (p.exitCode === null && p.signalCode === null) await kill9(p);
        await repo.cleanup();
      }
    }, 180_000);
  }
});
