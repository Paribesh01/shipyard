import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git } from "../src/git/exec.js";
import { GitHub } from "../src/github/client.js";
import { clonePathFor, cloneRepo, fetchBranch, isFullName } from "../src/github/clone.js";
import { DeviceFlowError, fileTokenStore, pollDeviceToken, requestDeviceCode } from "../src/github/device.js";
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

  it("signs in with the device flow and keeps the token in a private file", async () => {
    const code = await requestDeviceCode("client-ok", { webUrl: gh.apiUrl });
    expect(code).toMatchObject({ userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" });
    gh.device.polls = 0;
    const token = await pollDeviceToken("client-ok", code, { webUrl: gh.apiUrl });
    expect(token).toBe("test-token");
    expect(gh.device.polls).toBe(3); // slow_down, pending, then the token

    const file = path.join(dataDir, "github-token");
    const store = fileTokenStore(file);
    const client = new GitHub({ store, apiUrl: gh.client.apiUrl, env: {}, useGhCli: false });
    expect(await client.status()).toEqual({ connected: false });
    await client.setStoredToken(token);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await client.status()).toMatchObject({ connected: true, login: "octo", source: "app" });
    await client.setStoredToken(null);
    expect(existsSync(file)).toBe(false);
  });

  it("reports a refused sign-in and an unknown app", async () => {
    const code = await requestDeviceCode("client-deny", { webUrl: gh.apiUrl });
    await expect(pollDeviceToken("client-deny", code, { webUrl: gh.apiUrl })).rejects.toMatchObject({ code: "denied" });
    await expect(requestDeviceCode("nope", { webUrl: gh.apiUrl })).rejects.toBeInstanceOf(DeviceFlowError);
  });
});
