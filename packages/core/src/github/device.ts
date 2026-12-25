import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** Where a signed-in user's GitHub token is kept. The desktop app swaps in one backed by the OS keychain. */
export interface TokenStore {
  get(): Promise<string | null>;
  set(token: string | null): Promise<void>;
}

/** A token in a file only the user can read (0600). */
export function fileTokenStore(file: string): TokenStore {
  return {
    async get() {
      if (!existsSync(file)) return null;
      return (await readFile(file, "utf8")).trim() || null;
    },
    async set(token) {
      if (!token) return rm(file, { force: true });
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, token, { mode: 0o600 });
      await chmod(file, 0o600);
    },
  };
}

export interface DeviceCode {
  deviceCode: string;
  /** The code the user types at `verificationUri`. */
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  /** Seconds between polls. */
  interval: number;
}

export class DeviceFlowError extends Error {
  constructor(
    readonly code: "expired" | "denied" | "not_enabled" | "bad_client" | "failed",
    message: string,
  ) {
    super(message);
    this.name = "DeviceFlowError";
  }
}

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * Step 1 of GitHub's device flow: get a code for the user to enter on github.com. Needs only the
 * OAuth app's public client id (with "Enable Device Flow" ticked), no secret, so it is safe to ship.
 */
export async function requestDeviceCode(clientId: string, opts: { webUrl?: string; scope?: string } = {}): Promise<DeviceCode> {
  const data = await post(`${webRoot(opts.webUrl)}/login/device/code`, { client_id: clientId, scope: opts.scope ?? "repo" });
  if (data.error) throw flowError(String(data.error), data.error_description);
  return {
    deviceCode: String(data.device_code),
    userCode: String(data.user_code),
    verificationUri: String(data.verification_uri),
    expiresIn: Number(data.expires_in),
    interval: data.interval === undefined ? 5 : Number(data.interval),
  };
}

/** Step 2: poll until the user approves (returns the token), denies, or the code expires. */
export async function pollDeviceToken(
  clientId: string,
  code: DeviceCode,
  opts: { webUrl?: string; signal?: AbortSignal; minIntervalMs?: number } = {},
): Promise<string> {
  let intervalMs = Math.max(code.interval * 1000, opts.minIntervalMs ?? 0);
  const until = Date.now() + code.expiresIn * 1000;
  for (;;) {
    await sleep(intervalMs, opts.signal);
    if (Date.now() > until) throw new DeviceFlowError("expired", "the sign-in code expired; start again");
    const data = await post(`${webRoot(opts.webUrl)}/login/oauth/access_token`, {
      client_id: clientId,
      device_code: code.deviceCode,
      grant_type: DEVICE_GRANT,
    });
    if (data.access_token) return String(data.access_token);
    if (data.error === "authorization_pending") continue;
    if (data.error === "slow_down") {
      // GitHub sends the new interval; without one, back off by 5 s as the spec says.
      intervalMs = data.interval === undefined ? intervalMs + 5000 : Number(data.interval) * 1000;
      continue;
    }
    throw flowError(String(data.error ?? "unknown"), data.error_description);
  }
}

function flowError(error: string, description: unknown): DeviceFlowError {
  const detail = typeof description === "string" ? description : error;
  if (error === "expired_token") return new DeviceFlowError("expired", "the sign-in code expired; start again");
  if (error === "access_denied") return new DeviceFlowError("denied", "sign-in was cancelled on GitHub");
  if (error === "device_flow_disabled") {
    return new DeviceFlowError("not_enabled", "device flow is not enabled for this GitHub OAuth app (tick \"Enable Device Flow\")");
  }
  if (error === "incorrect_client_credentials" || error === "Not Found") {
    return new DeviceFlowError("bad_client", "GitHub does not recognise this app's client id");
  }
  return new DeviceFlowError("failed", `GitHub sign-in failed: ${detail}`);
}

async function post(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "shipyard" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!data) throw new DeviceFlowError(res.status === 404 ? "bad_client" : "failed", `GitHub answered ${res.status}`);
  return data;
}

function webRoot(webUrl?: string): string {
  return (webUrl ?? "https://github.com").replace(/\/$/, "");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}
