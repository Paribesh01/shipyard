"use client";

import { GitPullRequest } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, type AgentActivity, type Card, type CardEvent } from "@/lib/api";
import { useCardEvents, useNow } from "@/lib/hooks";
import { CardLog } from "./card-log";
import { elapsed } from "./card-tile";
import { AgentAvatar, CHARACTER, MOOD_LABEL, moodOf } from "./agent-avatar";

const STATUS_LABEL: Record<Card["status"], string> = {
  backlog: "Backlog",
  queued: "Queued",
  running: "Running",
  needs_review: "Needs review",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Side panel: the live log, files changed, budget bars, and Cancel / Retry / Review. */
export function CardPanel({ card, onClose }: { card: Card | null; onClose: () => void }) {
  return (
    <Sheet open={card !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-2xl">
        {card && <PanelBody key={card.id} card={card} />}
      </SheetContent>
    </Sheet>
  );
}

function PanelBody({ card }: { card: Card }) {
  const { events, connected } = useCardEvents(card.id);
  // The panel has the full log, so it knows the activity even before the board stream does.
  const mood = moodOf({ ...card, activity: card.status === "running" ? (latestActivity(events) ?? card.activity) : null });
  const running = card.status === "running";
  const now = useNow(running);
  const [error, setError] = useState<string | null>(null);

  // Latest version of each file the agent touched, from its file_change events.
  const files = useMemo(() => {
    const summary = [...events].reverse().find((e) => e.kind === "file_change" && e.payload.summary);
    if (summary) return (summary.payload.files as { path: string; status: string }[]).map((f) => `${f.status} ${f.path}`);
    const seen = new Set<string>();
    for (const e of events) if (e.kind === "file_change" && typeof e.payload.path === "string") seen.add(relative(e.payload.path, card.id));
    return [...seen];
  }, [events, card.id]);

  const startedMs = card.startedAt ? new Date(card.startedAt).getTime() : null;
  const endMs = card.finishedAt ? new Date(card.finishedAt).getTime() : now;
  const minutesUsed = startedMs ? (endMs - startedMs) / 60_000 : 0;

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const canCancel = ["backlog", "queued", "running", "needs_review"].includes(card.status);
  const canRetry = card.status === "failed" || card.status === "cancelled";

  return (
    <>
      <SheetHeader className="border-b p-4">
        <div className="flex items-center gap-2 pr-8">
          <AgentAvatar agent={card.agent} mood={mood} seed={card.id} size={52} className="mr-1 text-muted-foreground" />
          <div className="min-w-0">
            <SheetTitle className="truncate">{card.title}</SheetTitle>
            <p className="text-xs text-muted-foreground">
              {CHARACTER[card.agent]} is {MOOD_LABEL[mood]}
            </p>
          </div>
          <Badge variant="secondary">{STATUS_LABEL[card.status]}</Badge>
          {card.attempt > 1 && <Badge variant="outline">try {card.attempt}</Badge>}
          {card.conflictFiles?.length ? <Badge variant="destructive">conflict</Badge> : null}
        </div>
        <SheetDescription className="line-clamp-3 whitespace-pre-wrap">{card.prompt}</SheetDescription>
        <div className="mt-1 text-xs text-muted-foreground">
          {card.agent === "claude_code" ? "Claude Code" : "Codex"} · {card.branch ?? `from ${card.baseBranch}`} · {elapsed(card, now)}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-4">
          <Budget label="Time" value={minutesUsed} max={card.maxMinutes} format={(v) => `${v.toFixed(1)} / ${card.maxMinutes} min`} />
          <Budget label="Cost" value={card.costUsd} max={card.maxCostUsd} format={(v) => `$${v.toFixed(2)} / $${card.maxCostUsd.toFixed(2)}`} />
        </div>

        {card.failureReason && <p className="mt-2 text-sm text-red-400">{card.failureReason}</p>}
        {card.conflictFiles?.length ? (
          <p className="mt-2 text-sm text-red-400">
            Rebasing onto {card.baseBranch} conflicts in {card.conflictFiles.join(", ")}. Send it back so the agent resolves it.
          </p>
        ) : null}
        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}

        <div className="mt-3 flex flex-wrap gap-2">
          {card.status === "needs_review" && (
            <Button size="sm" nativeButton={false} render={<Link href={`/review/?id=${card.id}`} />}>
              Review diff
            </Button>
          )}
          {card.prUrl && (
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={card.prUrl} target="_blank" rel="noreferrer" />}>
              <GitPullRequest /> PR #{card.prNumber}
              {card.prState === "open" ? " (open)" : card.prState === "merged" ? " (merged)" : card.prState === "closed" ? " (closed)" : ""}
            </Button>
          )}
          {card.status === "backlog" && (
            <Button size="sm" onClick={() => act(() => api.move(card.id, "queued"))}>
              Queue
            </Button>
          )}
          {canRetry && (
            <Button size="sm" onClick={() => act(() => api.retry(card.id))}>
              Retry
            </Button>
          )}
          {canCancel && (
            <Button size="sm" variant="destructive" onClick={() => act(() => api.cancel(card.id))}>
              Cancel
            </Button>
          )}
        </div>
      </SheetHeader>

      <Tabs defaultValue="log" className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="mx-4 mt-3">
          <TabsTrigger value="log">Live log</TabsTrigger>
          <TabsTrigger value="files">Files changed ({files.length})</TabsTrigger>
          {card.summary && <TabsTrigger value="summary">Summary</TabsTrigger>}
        </TabsList>
        <TabsContent value="log" className="min-h-0 flex-1">
          <CardLog events={events} connected={connected} />
        </TabsContent>
        <TabsContent value="files" className="overflow-y-auto p-4 font-mono text-xs">
          {files.length === 0 ? <p className="text-muted-foreground">No files changed yet.</p> : files.map((f) => <div key={f}>{f}</div>)}
        </TabsContent>
        {card.summary && (
          <TabsContent value="summary" className="overflow-y-auto p-4 text-sm whitespace-pre-wrap">
            {card.summary}
          </TabsContent>
        )}
      </Tabs>
    </>
  );
}

function Budget({ label, value, max, format }: { label: string; value: number; max: number; format: (v: number) => string }) {
  const pct = Math.min(100, max > 0 ? (value / max) * 100 : 0);
  return (
    <div className="grid gap-1">
      <div className="flex justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className={pct >= 90 ? "text-red-400 tabular-nums" : "tabular-nums"}>{format(value)}</span>
      </div>
      <Progress value={pct} />
    </div>
  );
}

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebFetch", "WebSearch", "web_search", "TodoRead"]);
const WRITE_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch"]);

/** Same rules as activityOf in @shipyard/core, applied to the events the panel already has. */
function latestActivity(events: CardEvent[]): AgentActivity | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const { kind, payload: p } = events[i]!;
    if (kind === "log" && p.role === "thinking") return "thinking";
    if (kind === "log" && p.role === "assistant") return "talking";
    if (kind === "file_change" && !p.summary) return "writing";
    if (kind === "tool_call" && p.phase !== "result") {
      const name = String(p.name ?? "");
      return READ_TOOLS.has(name) ? "reading" : WRITE_TOOLS.has(name) ? "writing" : "running";
    }
  }
  return null;
}

function relative(p: string, cardId: string): string {
  const marker = `/.shipyard/${cardId}/`;
  const i = p.indexOf(marker);
  return i >= 0 ? p.slice(i + marker.length) : p;
}
