import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approveCard, CardStateError, sendBackCard } from "../src/cards/actions.js";
import { repos } from "../src/db/schema.js";
import { startRuntime, type ShipyardRuntime } from "../src/durable/service.js";
import { listEvents } from "../src/events/store.js";
import { git } from "../src/git/exec.js";
import { cloneRepo } from "../src/github/clone.js";
import { startTestDb, type TestDb } from "./helpers/db.js";
import { startFakeGitHub } from "./helpers/fake-github.js";
import { card, fakeBins, newCard, waitFor, waitForStatus } from "./helpers/flow.js";

let t: TestDb;
let gh: Awaited<ReturnType<typeof startFakeGitHub>>;
let dataDir: string;
let repoId: string;
let rt: ShipyardRuntime;

beforeAll(async () => {
  t = await startTestDb();
  gh = await startFakeGitHub();
  dataDir = await mkdtemp(path.join(tmpdir(), "shipyard-data-"));
  const clone = await cloneRepo(gh.client, await gh.client.getRepo(gh.fullName), dataDir);
  const [r] = await t.db.insert(repos).values({ name: gh.fullName, path: clone, github: gh.fullName }).returning();
  repoId = r!.id;
  rt = await startRuntime({
    db: t.db,
    databaseUrl: t.url,
    bins: fakeBins,
    env: { ...process.env, FAKE_AGENT_DELAY_MS: "20" },
    github: gh.client,
    pollMs: 50,
    leaseMs: 5000,
    heartbeatMs: 1000,
    graceMs: 1000,
    cancelPollMs: 100,
  });
}, 120_000);

afterAll(async () => {
  await rt?.stop();
  await t?.stop();
  await gh?.stop();
  await rm(dataDir, { recursive: true, force: true });
});

const originLog = async (ref: string) => (await git(gh.origin, ["log", "--format=%s", ref])).trim().split("\n");

describe("cards in a GitHub repo", () => {
  it("starts from GitHub's latest base and opens a pull request on approve", async () => {
    await gh.pushToMain("EARLY.md", "pushed before the card\n");
    const c = await newCard(t.db, repoId, "add notes [file:notes.md]");
    await waitForStatus(t.db, c.id, "needs_review");
    // Someone pushes again while the card waits: approve rebases onto it before pushing.
    await gh.pushToMain("LATE.md", "pushed during review\n");

    await approveCard(t.db, c.id);
    const opened = await waitFor("pr", async () => {
      const row = await card(t.db, c.id);
      return row.prState === "open" ? row : null;
    });
    expect(opened.status).toBe("needs_review");
    expect(opened.prNumber).toBe(1);
    expect(opened.prUrl).toBe("https://github.com/octo/demo/pull/1");

    const [pr] = gh.pulls;
    expect(pr).toMatchObject({ head: `agent/${c.id}`, base: "main", title: "add notes", state: "open" });
    expect(pr!.body).toContain("add notes [file:notes.md]");
    expect(pr!.body).toContain("Updated notes.md.");
    expect(pr!.body).toContain("notes.md");
    expect(await originLog(`agent/${c.id}`)).toEqual(["add notes", "edit LATE.md", "edit EARLY.md", "init"]);
    // Nothing was merged into main here: that happens on GitHub.
    expect(await originLog("main")).not.toContain("add notes");

    await expect(approveCard(t.db, c.id)).rejects.toThrow(CardStateError);
    const prEvents = (await listEvents(t.db, c.id)).filter((e) => e.payload.pr);
    expect(prEvents).toHaveLength(1);
  });

  it("send back reuses the open pull request on the next approve", async () => {
    const c = await newCard(t.db, repoId, "write docs [file:docs.md]");
    await waitForStatus(t.db, c.id, "needs_review");
    await approveCard(t.db, c.id);
    const first = await waitFor("pr", async () => {
      const row = await card(t.db, c.id);
      return row.prState === "open" ? row : null;
    });
    const before = gh.pulls.length;

    await sendBackCard(t.db, c.id, "Add more docs.");
    const back = await card(t.db, c.id);
    expect(back.prState).toBeNull();
    expect(back.prNumber).toBe(first.prNumber); // kept, for the link
    await waitFor("second review", async () => {
      const row = await card(t.db, c.id);
      return row.status === "needs_review" && row.attempt === 2 ? row : null;
    });

    await approveCard(t.db, c.id);
    const second = await waitFor("pr again", async () => {
      const row = await card(t.db, c.id);
      return row.prState === "open" ? row : null;
    });
    expect(second.prNumber).toBe(first.prNumber);
    expect(gh.pulls.length).toBe(before);
  });
});
