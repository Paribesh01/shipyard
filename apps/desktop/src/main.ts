import { appendFileSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { app, BrowserWindow, dialog, shell } from "electron";
import { loadShellPath } from "./shell-path.js";
import { keychainTokenStore } from "./token-store.js";

type Server = { url: string; close(): Promise<void> };

app.setName("Shipyard");
// For development and tests: keep data somewhere other than the real app's folder.
if (process.env.SHIPYARD_USER_DATA) app.setPath("userData", process.env.SHIPYARD_USER_DATA);
// One copy at a time: two would fight over the same database folder.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const dataDir = app.getPath("userData");
const logFile = path.join(dataDir, "logs", "shipyard.log");
mkdirSync(path.dirname(logFile), { recursive: true });
function log(message: string) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  try {
    appendFileSync(logFile, line);
  } catch {
    // logging must never take the app down
  }
}

let server: Server | null = null;
let boardUrl: string | null = null;
let win: BrowserWindow | null = null;
let quitting = false;

app.on("second-instance", () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on("before-quit", (e) => {
  if (!server || quitting) return;
  // Stop agents first (their cards resume on the next launch), then the API and the database.
  e.preventDefault();
  quitting = true;
  log("quitting: stopping agents and the database");
  void server.close().catch((err) => log(`shutdown error: ${err}`)).finally(() => app.exit(0));
});

// On macOS the app keeps running with no window, so agents keep working; quit from the menu.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (!win && boardUrl) openWindow(boardUrl);
});

void main();

async function main() {
  await app.whenReady();
  // Packaged apps get their icon from the bundle; in development, show Pip in the Dock too.
  if (!app.isPackaged) app.dock?.setIcon(path.resolve(app.getAppPath(), "assets/icon.png"));
  openWindow(null);
  try {
    await loadShellPath();
    const port = await freePort();
    boardUrl = `http://127.0.0.1:${port}`;

    // The server reads its config from the environment when it is first imported.
    Object.assign(process.env, {
      SHIPYARD_DB: "embedded",
      SHIPYARD_DATA_DIR: dataDir,
      HOST: "127.0.0.1",
      PORT: String(port),
      CORS_ORIGIN: boardUrl,
      SHIPYARD_WEB_DIR: webDir(),
      ...(app.isPackaged ? { SHIPYARD_MIGRATIONS_DIR: path.join(process.resourcesPath, "drizzle") } : {}),
    });
    const { hooks } = await import("@shipyard/server/config");
    hooks.tokenStore = keychainTokenStore(dataDir);
    const { startServer } = await import("@shipyard/server/server");
    server = await startServer(log);
    log(`board on ${boardUrl} (data in ${dataDir})`);
    if (win) void win.loadURL(boardUrl);
    else openWindow(boardUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`failed to start: ${err instanceof Error ? err.stack : err}`);
    dialog.showErrorBox("Shipyard could not start", `${message}\n\nLog: ${logFile}`);
    app.exit(1);
  }
}

function openWindow(url: string | null) {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "Shipyard",
    backgroundColor: "#0a0a0a",
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once("ready-to-show", () => win?.show());
  win.on("closed", () => {
    win = null;
  });

  // Links to GitHub, PRs and docs open in the user's browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/.test(target)) void shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, target) => {
    if (boardUrl && target.startsWith(boardUrl)) return;
    e.preventDefault();
    if (/^https?:/.test(target)) void shell.openExternal(target);
  });

  void win.loadURL(url ?? `data:text/html;charset=utf-8,${encodeURIComponent(SPLASH)}`);
}

/** The board's static export: next to the app when packaged, apps/web/out in development. */
function webDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, "web") : path.resolve(app.getAppPath(), "../web/out");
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

const SPLASH = `<!doctype html><html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
background:#0a0a0a;color:#a1a1aa;font:14px -apple-system,system-ui,sans-serif">
<div style="text-align:center"><div style="font-size:18px;color:#fafafa;font-weight:600;margin-bottom:8px">Shipyard</div>
Starting the board…</div></body></html>`;
