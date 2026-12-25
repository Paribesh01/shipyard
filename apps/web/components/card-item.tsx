"use client";

import { api, type Card, type CardStatus } from "@/lib/api";
import { useNow } from "@/lib/hooks";

const STATUS: Record<CardStatus, { label: string; tone: string }> = {
  backlog: { label: "Backlog", tone: "bg-zinc-800 text-zinc-300" },
  queued: { label: "Queued", tone: "bg-sky-950 text-sky-300" },
  running: { label: "Running", tone: "bg-amber-950 text-amber-300" },
  needs_review: { label: "Needs review", tone: "bg-violet-950 text-violet-300" },
  done: { label: "Done", tone: "bg-emerald-950 text-emerald-300" },
  failed: { label: "Failed", tone: "bg-red-950 text-red-300" },
  cancelled: { label: "Cancelled", tone: "bg-zinc-800 text-zinc-400" },
};

export function CardItem({ card, selected, onSelect }: { card: Card; selected: boolean; onSelect: () => void }) {
  const running = card.status === "running";
  const now = useNow(running);
  const s = STATUS[card.status];

  return (
    <button
      onClick={onSelect}
      className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
        selected ? "border-zinc-500 bg-zinc-900" : "border-zinc-800 hover:border-zinc-700"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sm font-medium">{card.title}</span>
        <span className={`flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] ${s.tone}`}>
          {running && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-300" />}
          {s.label}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-3 text-xs text-zinc-500">
        <span>{card.agent === "claude_code" ? "Claude Code" : "Codex"}</span>
        <span>{elapsed(card, now)}</span>
        <span>
          ${card.costUsd.toFixed(2)} / ${card.maxCostUsd.toFixed(2)}
        </span>
        {card.status === "backlog" && (
          <span
            role="button"
            onClick={(e) => {
              e.stopPropagation();
              void api.queueCard(card.id);
            }}
            className="ml-auto rounded border border-zinc-700 px-1.5 text-zinc-300 hover:bg-zinc-800"
          >
            Queue
          </span>
        )}
      </div>
      {card.failureReason && <p className="mt-1 truncate text-xs text-red-400">{card.failureReason}</p>}
    </button>
  );
}

function elapsed(card: Card, now: number): string {
  if (!card.startedAt) return "not started";
  const end = card.finishedAt ? new Date(card.finishedAt).getTime() : card.status === "running" ? now : null;
  if (end === null) return "—";
  const s = Math.max(0, Math.round((end - new Date(card.startedAt).getTime()) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
