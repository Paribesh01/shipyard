"use client";

import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, type GitHubLogin } from "@/lib/api";
import { GithubIcon } from "./github-icon";

/**
 * "Sign in with GitHub" by device flow: show a code, the user enters it on github.com, and the
 * server picks up the token. Works the same in the browser and the desktop app.
 */
export function GitHubSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [login, setLogin] = useState<GitHubLogin>({ state: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (login.state !== "pending") return;
    const t = setInterval(async () => {
      const next = await api.githubLogin().catch(() => null);
      if (!next || next.state === "pending") return;
      setLogin(next);
      if (next.state === "done") onSignedIn();
    }, 1500);
    return () => clearInterval(t);
  }, [login.state, onSignedIn]);

  async function start() {
    setError(null);
    try {
      const l = await api.githubStartLogin();
      setLogin(l);
      if (l.state === "pending") {
        await navigator.clipboard.writeText(l.userCode).then(() => setCopied(true), () => {});
        window.open(l.verificationUri, "_blank", "noopener");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (login.state === "pending") {
    return (
      <div className="space-y-3 rounded-lg border p-4 text-center">
        <p className="text-sm text-muted-foreground">Enter this code on GitHub to connect your account:</p>
        <div className="flex items-center justify-center gap-2">
          <code className="rounded-md bg-muted px-3 py-1.5 font-mono text-2xl tracking-[0.2em]">{login.userCode}</code>
          <Button
            size="icon"
            variant="ghost"
            title="Copy code"
            onClick={() => navigator.clipboard.writeText(login.userCode).then(() => setCopied(true))}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        <Button variant="outline" size="sm" nativeButton={false} render={<a href={login.verificationUri} target="_blank" rel="noreferrer" />}>
          Open {login.verificationUri.replace(/^https?:\/\//, "")} <ExternalLink className="opacity-60" />
        </Button>
        <p className="text-xs text-muted-foreground">Waiting for you to approve on GitHub…</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-dashed p-4 text-center">
      <p className="text-sm text-muted-foreground">Connect GitHub to pick repos and open pull requests.</p>
      <Button onClick={start}>
        <GithubIcon /> Sign in with GitHub
      </Button>
      {login.state === "failed" && <p className="text-xs text-red-400">{login.error}</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}
