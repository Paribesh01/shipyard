import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../src/git/exec.js";
import { GitHub } from "../../src/github/client.js";
import { makeRepo } from "./repo.js";

export interface FakePull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  state: "open" | "closed";
  merged: boolean;
  mergeSha: string | null;
}

/**
 * A GitHub stand-in: a bare "origin" repo on disk (its clone_url is a file path) and a REST API
 * for the few endpoints Shipyard calls. `merge()` merges a PR into origin like the green button.
 */
export async function startFakeGitHub(fullName = "octo/demo") {
  const work = await makeRepo();
  const root = await mkdtemp(path.join(tmpdir(), "shipyard-gh-"));
  const origin = path.join(root, "origin.git");
  await git(root, ["clone", "-q", "--bare", work.path, origin]);
  const pulls: FakePull[] = [];
  const requests: string[] = [];
  const device = { polls: 0 };
  const [owner, name] = fullName.split("/");

  const repoJson = () => ({
    full_name: fullName,
    name,
    owner: { login: owner },
    private: false,
    description: "a demo repo",
    default_branch: "main",
    clone_url: origin,
    pushed_at: null,
  });
  const pullJson = (p: FakePull) => ({
    number: p.number,
    html_url: `https://github.com/${fullName}/pull/${p.number}`,
    state: p.state,
    merged: p.merged,
    merge_commit_sha: p.mergeSha,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    requests.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // Device flow (github.com/login/...): "client-ok" approves after two polls, "client-deny" is refused.
    if (url.pathname === "/login/device/code") {
      const b = JSON.parse(await readBody(req)) as { client_id: string };
      if (!b.client_id.startsWith("client-")) return send(404, { error: "Not Found" });
      return send(200, { device_code: `dev-${b.client_id}`, user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 0 });
    }
    if (url.pathname === "/login/oauth/access_token") {
      const b = JSON.parse(await readBody(req)) as { device_code: string };
      device.polls++;
      if (b.device_code === "dev-client-deny") return send(200, { error: "access_denied" });
      if (device.polls === 1) return send(200, { error: "slow_down", interval: 0 });
      if (device.polls < 3) return send(200, { error: "authorization_pending" });
      return send(200, { access_token: "test-token", token_type: "bearer", scope: "repo" });
    }
    if (req.headers.authorization !== "Bearer test-token") return send(401, { message: "Bad credentials" });
    const base = `/repos/${fullName}`;
    if (url.pathname === "/user") return send(200, { login: owner });
    if (url.pathname === "/user/repos") return send(200, url.searchParams.get("page") === "1" ? [repoJson()] : []);
    if (url.pathname === base) return send(200, repoJson());
    if (url.pathname === `${base}/pulls` && req.method === "GET") {
      const head = url.searchParams.get("head")?.split(":")[1];
      return send(200, pulls.filter((p) => p.state === "open" && (!head || p.head === head)).map(pullJson));
    }
    if (url.pathname === `${base}/pulls` && req.method === "POST") {
      const b = JSON.parse(await readBody(req)) as { head: string; base: string; title: string; body: string };
      const exists = await git(origin, ["rev-parse", "--verify", "--quiet", `refs/heads/${b.head}`]).then(() => true, () => false);
      if (!exists) return send(422, { message: "Validation Failed", errors: [{ message: `No commits for ${b.head}` }] });
      const p: FakePull = { number: pulls.length + 1, ...b, state: "open", merged: false, mergeSha: null };
      pulls.push(p);
      return send(201, pullJson(p));
    }
    const m = url.pathname.match(new RegExp(`^${base}/pulls/(\\d+)$`));
    const p = m && pulls.find((x) => x.number === Number(m[1]));
    if (p) return send(200, pullJson(p));
    send(404, { message: "Not Found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    fullName,
    origin,
    pulls,
    requests,
    client: new GitHub({ token: "test-token", apiUrl }),
    apiUrl,
    device,
    /** Commit straight to origin's main (someone else pushed). */
    async pushToMain(file: string, content: string) {
      const tmp = path.join(root, `push-${Date.now()}`);
      await git(root, ["clone", "-q", origin, tmp]);
      await import("node:fs/promises").then((fs) => fs.writeFile(path.join(tmp, file), content));
      await git(tmp, ["add", "."]);
      await git(tmp, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-q", "-m", `edit ${file}`]);
      await git(tmp, ["push", "-q", "origin", "main"]);
    },
    /** Merge PR `n` into main (a merge commit, like GitHub's default). */
    async merge(n: number) {
      const pr = pulls.find((x) => x.number === n)!;
      const tmp = path.join(root, `merge-${n}`);
      await git(root, ["clone", "-q", origin, tmp]);
      await git(tmp, ["-c", "user.name=T", "-c", "user.email=t@t", "merge", "-q", "--no-ff", "-m", `Merge #${n}`, `origin/${pr.head}`]);
      await git(tmp, ["push", "-q", "origin", "main"]);
      pr.state = "closed";
      pr.merged = true;
      pr.mergeSha = (await git(tmp, ["rev-parse", "HEAD"])).trim();
    },
    close(n: number) {
      pulls.find((x) => x.number === n)!.state = "closed";
    },
    async stop() {
      await new Promise((r) => server.close(r));
      await rm(root, { recursive: true, force: true });
      await work.cleanup();
    },
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => resolve(s));
  });
}
