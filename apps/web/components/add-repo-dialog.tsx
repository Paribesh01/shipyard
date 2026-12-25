"use client";

import { FolderGit2, Lock, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GithubIcon } from "@/components/github-icon";
import { GitHubSignIn } from "@/components/github-sign-in";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, type GitHubRepo, type GitHubStatus, type Repo } from "@/lib/api";

export function AddRepoDialog({
  open,
  onOpenChange,
  added,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Repos already on the board, marked in the list. */
  added: Repo[];
  onAdded: (r: Repo) => void;
}) {
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [list, setList] = useState<GitHubRepo[] | null>(null);
  const [query, setQuery] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setError(null);
    api.githubStatus().then(
      (st) => {
        setStatus(st);
        if (st.connected) api.githubRepos().then(setList, (e) => setError(e.message));
      },
      () => setStatus({ connected: false }),
    );
  }, []);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description?.toLowerCase().includes(q));
  }, [list, query]);
  const onBoard = new Set(added.map((r) => r.github).filter(Boolean));

  async function add(key: string, fn: () => Promise<Repo>) {
    setBusy(key);
    setError(null);
    try {
      onAdded(await fn());
      setPath("");
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a repo</DialogTitle>
          <DialogDescription>Cards run in their own worktree of this repo.</DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="github" className="min-w-0">
          <TabsList className="w-full">
            <TabsTrigger value="github">
              <GithubIcon /> GitHub
            </TabsTrigger>
            <TabsTrigger value="local">
              <FolderGit2 /> Local folder
            </TabsTrigger>
          </TabsList>

          <TabsContent value="github" className="space-y-3 pt-2">
            {status === null ? (
              <p className="text-sm text-muted-foreground">Checking GitHub…</p>
            ) : !status.connected && status.canSignIn ? (
              <>
                <GitHubSignIn onSignedIn={refresh} />
                {status.error && <p className="text-xs text-red-400">Your saved GitHub login stopped working: {status.error}</p>}
              </>
            ) : !status.connected ? (
              <div className="space-y-2 rounded-lg border border-dashed p-4 text-sm">
                <p className="font-medium">GitHub is not connected.</p>
                <p className="text-muted-foreground">
                  Run <code className="rounded bg-muted px-1">gh auth login</code> on the server machine, or start the server with a{" "}
                  <code className="rounded bg-muted px-1">GITHUB_TOKEN</code> (a token with repo access), then open this again.
                </p>
                {status.error && <p className="text-xs text-red-400">{status.error}</p>}
              </div>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  Signed in as <span className="font-medium text-foreground">{status.login}</span>
                  {status.source === "gh" ? " (gh CLI)" : status.source === "app" ? "" : " (token)"}. Approving a card opens a pull
                  request.
                  {status.source === "app" && (
                    <>
                      {" "}
                      <button
                        className="underline underline-offset-2 hover:text-foreground"
                        onClick={async () => {
                          setList(null);
                          setStatus(await api.githubLogout());
                          refresh();
                        }}
                      >
                        Sign out
                      </button>
                    </>
                  )}
                </p>
                <div className="relative">
                  <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
                  <Input className="pl-8" placeholder="Search your repos" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
                </div>
                <div className="max-h-80 min-w-0 divide-y overflow-x-hidden overflow-y-auto rounded-lg border">
                  {list === null ? (
                    <p className="p-3 text-sm text-muted-foreground">Loading repos…</p>
                  ) : shown.length === 0 ? (
                    <p className="p-3 text-sm text-muted-foreground">No repos match.</p>
                  ) : (
                    shown.map((r) => (
                      <div key={r.fullName} className="flex items-center gap-3 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-sm font-medium">
                            <span className="truncate">{r.fullName}</span>
                            {r.private && <Lock className="size-3 shrink-0 text-muted-foreground" />}
                          </div>
                          {r.description && <p className="truncate text-xs text-muted-foreground">{r.description}</p>}
                        </div>
                        {onBoard.has(r.fullName) ? (
                          <span className="text-xs text-muted-foreground">Added</span>
                        ) : (
                          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => add(r.fullName, () => api.addGitHubRepo(r.fullName))}>
                            {busy === r.fullName ? "Cloning…" : "Add"}
                          </Button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </TabsContent>

          <TabsContent value="local" className="space-y-3 pt-2">
            <p className="text-xs text-muted-foreground">
              A git checkout on the server machine. Approving a card merges it into the base branch locally.
            </p>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void add("local", () => api.addRepo(path));
              }}
            >
              <Input placeholder="/path/to/a/git/repo" value={path} onChange={(e) => setPath(e.target.value)} />
              <Button type="submit" disabled={!path || busy !== null}>
                {busy === "local" ? "Adding…" : "Add"}
              </Button>
            </form>
          </TabsContent>
        </Tabs>

        {error && <p className="text-sm text-red-400">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
