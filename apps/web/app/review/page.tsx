"use client";

import { ArrowLeft, Check, ExternalLink, GitMerge, GitPullRequest, TriangleAlert, Undo2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Diff, Hunk, parseDiff, type FileData } from "react-diff-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, type Card, type CardDiff } from "@/lib/api";
import { useBoard } from "@/lib/hooks";
import { cn } from "@/lib/utils";

// /review?id=<card>: a query string rather than /review/<id>, so the board can be a static export
// (the desktop app serves it from the API server).
export default function ReviewPage() {
  return (
    <Suspense fallback={<Shell>{<p className="text-sm text-muted-foreground">Loading…</p>}</Shell>}>
      <ReviewLoader />
    </Suspense>
  );
}

function ReviewLoader() {
  const id = useSearchParams().get("id") ?? "";
  const [initial, setInitial] = useState<Card | null>(null);
  const [diff, setDiff] = useState<CardDiff | null>(null);
  const [github, setGithub] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.card(id).then(setInitial, (err) => setError(err.message));
    // Fetched once: after a merge the branch is deleted, and the diff we reviewed should stay on screen.
    api.diff(id).then(setDiff, (err) => setError(err.message));
  }, [id]);

  // GitHub repos open a pull request on approve instead of merging here.
  useEffect(() => {
    if (initial) api.repos().then((rs) => setGithub(rs.find((r) => r.id === initial.repoId)?.github ?? null), () => setGithub(null));
  }, [initial]);

  const initialList = useMemo(() => (initial ? [initial] : []), [initial]);
  const live = useBoard(initial?.repoId ?? null, initialList);
  const card = live.find((c) => c.id === id) ?? initial;

  if (error && !card) return <Shell>{<p className="text-sm text-red-400">{error}</p>}</Shell>;
  if (!card || !diff || github === undefined) return <Shell>{<p className="text-sm text-muted-foreground">Loading…</p>}</Shell>;
  return <Review card={card} diff={diff} github={github} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-7xl p-6">
      <Link href="/" className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Board
      </Link>
      {children}
    </main>
  );
}

function Review({ card, diff, github }: { card: Card; diff: CardDiff; github: string | null }) {
  const [view, setView] = useState<"split" | "unified">("split");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);

  const files = useMemo(() => parseDiff(diff.diff, { nearbySequences: "zip" }), [diff.diff]);
  const stats = useMemo(() => files.map(countChanges), [files]);
  const totals = stats.reduce((t, s) => ({ add: t.add + s.add, del: t.del + s.del }), { add: 0, del: 0 });

  const reviewable = card.status === "needs_review";
  const conflict = card.conflictFiles?.length ? card.conflictFiles : null;
  const prOpen = card.prState === "open";
  const approveLabel = !github
    ? "Approve and merge"
    : card.prNumber && card.prState !== "closed"
      ? `Approve and update PR #${card.prNumber}`
      : "Approve and open PR";

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <div className="mb-6 flex flex-wrap items-start gap-6">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-xl font-semibold">{card.title}</h1>
            <StatusBadge card={card} merging={approved && reviewable && !conflict && !prOpen} github={Boolean(github)} />
            {card.attempt > 1 && <Badge variant="outline">try {card.attempt}</Badge>}
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {diff.branch ?? card.branch ?? "no branch"} → {diff.base} · {files.length} files ·{" "}
            <span className="text-emerald-400">+{totals.add}</span> <span className="text-red-400">−{totals.del}</span> · $
            {card.costUsd.toFixed(2)}
          </p>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Prompt</summary>
            <p className="mt-2 whitespace-pre-wrap">{card.prompt}</p>
          </details>
          {card.summary && (
            <div className="mt-3 rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="mb-1 text-xs font-medium tracking-wider text-muted-foreground uppercase">Agent summary</div>
              <p className="whitespace-pre-wrap">{card.summary}</p>
            </div>
          )}
        </div>

        <div className="grid w-full gap-2 sm:w-80">
          {prOpen && card.prUrl ? (
            <Button nativeButton={false} render={<a href={card.prUrl} target="_blank" rel="noreferrer" />}>
              <GitPullRequest /> View PR #{card.prNumber} on GitHub <ExternalLink className="opacity-60" />
            </Button>
          ) : (
            <Button
              disabled={!reviewable || busy || (approved && !conflict)}
              onClick={() =>
                act(async () => {
                  await api.approve(card.id);
                  setApproved(true);
                })
              }
            >
              {github ? <GitPullRequest /> : <GitMerge />} {approveLabel}
            </Button>
          )}
          <Textarea
            placeholder="What should the agent change? It resumes the same session with this note."
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            disabled={!reviewable}
            className="min-h-24"
          />
          <Button
            variant="outline"
            disabled={!reviewable || busy || !comment.trim()}
            onClick={() =>
              act(async () => {
                await api.sendBack(card.id, comment.trim());
                setComment("");
              })
            }
          >
            <Undo2 /> Send back
          </Button>
          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
      </div>

      {conflict && (
        <div className="mb-4 flex gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-red-400" />
          <div>
            <p className="font-medium text-red-300">
              {diff.base} moved on and this branch no longer rebases cleanly. Nothing was merged.
            </p>
            <p className="mt-1 text-red-200/80">
              Conflicts in <span className="font-mono">{conflict.join(", ")}</span>. Send it back and the agent will rebase and
              resolve them, or fix the branch by hand and approve again.
            </p>
          </div>
        </div>
      )}
      {prOpen && reviewable && card.prUrl && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-sm text-sky-200">
          <GitPullRequest className="size-4 shrink-0" />
          <span>
            <a href={card.prUrl} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
              Pull request #{card.prNumber}
            </a>{" "}
            is open on GitHub. The card moves to Done when it is merged there. Send it back to have the agent push more changes
            to the same PR.
          </span>
        </div>
      )}
      {card.status === "done" && card.prState === "merged" && card.prUrl && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          <Check className="size-4" /> Merged into {card.baseBranch} on GitHub via{" "}
          <a href={card.prUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            PR #{card.prNumber}
          </a>
          .
        </div>
      )}
      {card.status === "done" && card.prState !== "merged" && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          <Check className="size-4" /> Merged into {card.baseBranch}.
        </div>
      )}
      {diff.gone && <p className="mb-4 text-sm text-muted-foreground">The branch is gone, so there is no diff to show.</p>}

      <div className="mb-3 flex items-center justify-between">
        <nav className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
          {files.map((f, i) => (
            <a key={i} href={`#file-${i}`} className="text-muted-foreground hover:text-foreground">
              {pathOf(f)} <span className="text-emerald-400">+{stats[i]!.add}</span>{" "}
              <span className="text-red-400">−{stats[i]!.del}</span>
            </a>
          ))}
        </nav>
        <div className="flex shrink-0 rounded-lg border p-0.5 text-xs">
          {(["split", "unified"] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={cn("rounded-md px-2 py-1 capitalize", view === v ? "bg-muted text-foreground" : "text-muted-foreground")}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        {files.length === 0 && !diff.gone && <p className="text-sm text-muted-foreground">No changes on this branch.</p>}
        {files.map((f, i) => (
          <section key={i} id={`file-${i}`} className="overflow-hidden rounded-lg border">
            <header className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 font-mono text-xs">
              <Badge variant="outline" className="font-sans">
                {f.type}
              </Badge>
              {f.type === "rename" ? `${f.oldPath} → ${f.newPath}` : pathOf(f)}
            </header>
            {f.hunks.length === 0 ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">Binary file or mode change only.</p>
            ) : (
              <div className="overflow-x-auto">
                <Diff viewType={view} diffType={f.type} hunks={f.hunks}>
                  {(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}
                </Diff>
              </div>
            )}
          </section>
        ))}
      </div>
    </Shell>
  );
}

function StatusBadge({ card, merging, github }: { card: Card; merging: boolean; github: boolean }) {
  if (merging) return <Badge variant="secondary">{github ? "opening PR…" : "merging…"}</Badge>;
  if (card.prState === "open" && card.status === "needs_review") return <Badge variant="secondary">PR open</Badge>;
  if (card.conflictFiles?.length && card.status === "needs_review") return <Badge variant="destructive">conflict</Badge>;
  const label = card.status.replace("_", " ");
  return <Badge variant={card.status === "failed" ? "destructive" : "secondary"}>{label}</Badge>;
}

function pathOf(f: FileData): string {
  return f.type === "delete" ? f.oldPath : f.newPath;
}

function countChanges(f: FileData): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const h of f.hunks)
    for (const c of h.changes) {
      if (c.type === "insert") add++;
      else if (c.type === "delete") del++;
    }
  return { add, del };
}
