"use client";

import { Check, Copy, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, type SystemCheck } from "@/lib/api";

/** First-run check: tells the user what to install or log into before cards can run. */
export function SetupCheck() {
  const [check, setCheck] = useState<SystemCheck | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    try {
      setCheck(await api.systemCheck());
    } catch {
      // The API being down is reported elsewhere.
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run();
    // Re-check when the user comes back, e.g. from a terminal where they installed something.
    const onFocus = () => void run();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [run]);

  if (!check || check.ok) return null;
  const steps = fixes(check);

  return (
    <div className="mx-5 mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm">
      <div className="flex items-start gap-3">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-300" />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="font-medium text-amber-100">Almost ready. Cards can't run until this is fixed:</p>
          <ol className="space-y-3">
            {steps.map((s) => (
              <li key={s.title} className="space-y-1.5">
                <p className="text-amber-50">{s.title}</p>
                {s.command && <CommandLine command={s.command} />}
                {s.note && <p className="text-xs text-amber-200/70">{s.note}</p>}
              </li>
            ))}
          </ol>
        </div>
        <Button size="sm" variant="outline" onClick={run} disabled={busy}>
          <RefreshCw className={busy ? "animate-spin" : ""} /> Check again
        </Button>
      </div>
    </div>
  );
}

function fixes(c: SystemCheck): { title: string; command?: string; note?: string }[] {
  const out: { title: string; command?: string; note?: string }[] = [];
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  if (!c.git.installed) {
    out.push(
      mac
        ? { title: "Install git (it comes with Apple's command line tools):", command: "xcode-select --install" }
        : { title: "Install git from git-scm.com or your package manager." },
    );
  } else if (c.git.problem) {
    out.push({ title: `${c.git.problem}. Update git from git-scm.com or your package manager.` });
  }
  if (!c.claude.installed) {
    out.push({
      title: "Install Claude Code:",
      command: "npm install -g @anthropic-ai/claude-code",
      note: "Other ways to install: code.claude.com/docs/en/setup. Shipyard finds it on your PATH.",
    });
  } else if (c.claude.loggedIn === false) {
    out.push({
      title: "Log in to Claude Code (your cards run on your Claude account):",
      command: "claude auth login",
      note: "Or set ANTHROPIC_API_KEY before starting Shipyard.",
    });
  }
  return out;
}

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="rounded-md bg-black/40 px-2.5 py-1 font-mono text-xs text-amber-50">{command}</code>
      <button
        className="text-amber-200/70 hover:text-amber-50"
        title="Copy"
        onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}
