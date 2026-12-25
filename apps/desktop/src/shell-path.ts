import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

/**
 * Apps opened from the Dock or Finder get a bare PATH (/usr/bin:/bin:...), so `claude`, `gh` and
 * Homebrew's git would not be found. Ask the user's login shell for its PATH, and add the usual
 * install folders in case the shell says nothing useful.
 */
export async function loadShellPath(): Promise<void> {
  if (process.platform === "win32") return;
  const fromShell = await shellPath().catch(() => null);
  const home = os.homedir();
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local/bin"), // Claude Code's native installer
    path.join(home, ".claude/local"),
    path.join(home, ".npm-global/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, ".bun/bin"),
  ];
  const parts = [...(fromShell?.split(":") ?? []), ...(process.env.PATH?.split(":") ?? []), ...extra];
  process.env.PATH = [...new Set(parts.filter(Boolean))].join(":");
}

function shellPath(): Promise<string> {
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  const mark = "__SHIPYARD_PATH__";
  return new Promise((resolve, reject) => {
    execFile(
      shell,
      ["-ilc", `printf '${mark}%s${mark}' "$PATH"`],
      // Keep oh-my-zsh and friends from prompting or updating.
      { timeout: 8000, env: { ...process.env, DISABLE_AUTO_UPDATE: "true", ZSH_TMUX_AUTOSTARTED: "true" } },
      (err, stdout) => {
        const m = stdout?.match(new RegExp(`${mark}(.*)${mark}`));
        if (m?.[1]) resolve(m[1]);
        else reject(err ?? new Error("no PATH from the login shell"));
      },
    );
  });
}
