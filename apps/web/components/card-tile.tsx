"use client";

import { useDraggable } from "@dnd-kit/core";
import { GitMerge, GitPullRequest, Link2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Card } from "@/lib/api";
import { useNow } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { AgentAvatar, CHARACTER, MOOD_LABEL, moodOf } from "./agent-avatar";

export function CardTile({
  card,
  blockedBy,
  onOpen,
  dragging,
}: {
  card: Card;
  /** Unfinished cards this one waits for; `stuck` ones failed or were cancelled and need a retry. */
  blockedBy: { title: string; stuck: boolean }[];
  onOpen: () => void;
  dragging?: boolean;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.id, data: { status: card.status } });
  const running = card.status === "running";
  const now = useNow(running);
  const mood = moodOf(card);

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={onOpen}
      className={cn(
        "group cursor-grab rounded-lg border bg-card p-3 text-left shadow-xs transition hover:border-foreground/20 active:cursor-grabbing",
        isDragging && !dragging && "opacity-40",
        dragging && "rotate-1 shadow-lg",
      )}
    >
      <div className="flex items-start gap-2.5">
        <AgentAvatar agent={card.agent} mood={mood} seed={card.id} size={38} className="-ml-0.5 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-medium leading-snug">{card.title}</span>
          {running && (
            <span className="mt-0.5 block truncate text-xs text-amber-300/90">
              {CHARACTER[card.agent]} is {MOOD_LABEL[mood]}
            </span>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{card.agent === "claude_code" ? "Claude Code" : "Codex"}</span>
        <span className="tabular-nums">{elapsed(card, now)}</span>
        <span className="tabular-nums">${card.costUsd.toFixed(2)}</span>
        {card.attempt > 1 && <span>try {card.attempt}</span>}
        {card.prNumber && (card.prState === "open" || card.prState === "merged") && (
          <a
            href={card.prUrl ?? undefined}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className={cn(
              "inline-flex items-center gap-1 hover:underline",
              card.prState === "open" ? "text-sky-300" : "text-violet-300",
            )}
          >
            <GitPullRequest className="size-3" /> #{card.prNumber}
          </a>
        )}
      </div>

      {(blockedBy.length > 0 || card.conflictFiles?.length || card.failureReason) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {blockedBy.length > 0 && card.status !== "done" && (
            <Badge
              variant={blockedBy.some((b) => b.stuck) ? "destructive" : "outline"}
              className="max-w-full gap-1 font-normal"
              title={blockedBy.map((b) => b.title + (b.stuck ? " (failed)" : "")).join(", ")}
            >
              <Link2 className="size-3 shrink-0" />
              <span className="truncate">
                {blockedBy.some((b) => b.stuck) ? "blocked by a failed card" : `waits for ${blockedBy.length === 1 ? blockedBy[0]!.title : `${blockedBy.length} cards`}`}
              </span>
            </Badge>
          )}
          {card.conflictFiles?.length ? (
            <Badge variant="destructive" className="gap-1">
              <GitMerge className="size-3" /> conflict
            </Badge>
          ) : null}
          {card.failureReason && (
            <span className="line-clamp-2 text-xs text-red-400" title={card.failureReason}>
              {card.failureReason}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function elapsed(card: Card, now: number): string {
  if (!card.startedAt) return "not started";
  const end = card.finishedAt ? new Date(card.finishedAt).getTime() : card.status === "running" ? now : null;
  if (end === null) return "—";
  return formatDuration(end - new Date(card.startedAt).getTime());
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
