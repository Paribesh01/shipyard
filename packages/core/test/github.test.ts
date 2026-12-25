import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git } from "../src/git/exec.js";
import { GitHub } from "../src/github/client.js";
import { clonePathFor, cloneRepo, fetchBranch, isFullName } from "../src/github/clone.js";
import { startFakeGitHub } from "./helpers/fake-github.js";

let gh: Awaited<ReturnType<typeof startFakeGitHub>>;
let dataDir: string;

beforeAll(async () => {
  gh = await startFakeGitHub();
  dataDir = await mkdtemp(path.join(tmpdir(), "shipyard-data-"));
});

afterAll(async () => {
  await gh?.stop();
  await rm(dataDir, { recursive: true, force: true });
});

describe("github", () => {
  it("validates repo names before they become paths", () => {
    expect(isFullName("octo/demo")).toBe(true);
    expect(isFullName("octo/../etc")).toBe(false);
    expect(isFullName("../x")).toBe(false);
    expect(isFullName("octo")).toBe(false);
    expect(() => clonePathFor(dataDir, "a/..")).toThrow();
  });

  it("reports whether it is connected", async () => {
    expect(await gh.client.status()).toMatchObject({ connected: true, login: "octo", source: "option" });
    const none = new GitHub({ env: {}, useGhCli: false });
    expect(await none.status()).toEqual({ connected: false });
    const bad = new GitHub({ token: "nope", apiUrl: gh.client.apiUrl });
    expect(await bad.status()).toMatchObject({ connected: false, error: expect.stringContaining("Bad credentials") });
  });

  it("lists repos", async () => {
    const repos = await gh.client.listRepos();
    expect(repos.map((r) => r.fullName)).toEqual(["octo/demo"]);
  });

  it("bare-clones a repo once, then fetches its base from GitHub", async () => {
    const info = await gh.client.getRepo("octo/demo");
    const dest = await cloneRepo(gh.client, info, dataDir);
    expect(dest).toBe(path.join(dataDir, "repos", "octo", "demo.git"));
    expect((await git(dest, ["rev-parse", "--is-bare-repository"])).trim()).toBe("true");

    await gh.pushToMain("NEWS.md", "news\n");
    expect(await cloneRepo(gh.client, info, dataDir)).toBe(dest); // idempotent: fetches
    expect((await git(dest, ["log", "--format=%s", "-1", "main"])).trim()).toBe("edit NEWS.md");

    await gh.pushToMain("MORE.md", "more\n");
    await fetchBranch(gh.client, dest, "main");
    expect((await git(dest, ["log", "--format=%s", "-1", "main"])).trim()).toBe("edit MORE.md");
    expect(existsSync(`${dest}.partial-${process.pid}`)).toBe(false);
  });

  it("puts the token in a header for https remotes only, never on the command line", async () => {
    const env = await new GitHub({ token: "t0k" }).gitEnv("https://github.com/octo/demo.git");
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraHeader");
    expect(env.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${Buffer.from("x-access-token:t0k").toString("base64")}`);
    expect(await new GitHub({ token: "t0k" }).gitEnv("/some/path.git")).toEqual({ GIT_TERMINAL_PROMPT: "0" });
  });
});
