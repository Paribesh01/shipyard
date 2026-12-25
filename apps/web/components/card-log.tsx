"use client";

import { useEffect, useRef } from "react";
import type { CardEvent } from "@/lib/api";

/** One line per event: what the agent said, which tools it called, which files it changed. */
export function CardLog({ events, connected }: { events: CardEvent[]; connected: boolean }) {
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [events.length]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-zinc-500">
        <span>{events.length} events</span>
        <span className="flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-emerald-400" : "bg-zinc-600"}`} />
          {connected ? "live" : "reconnecting"}
        </span>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3 font-mono text-xs leading-relaxed">
        {events.length === 0 && <p className="text-zinc-600">No events yet.</p>}
        {events.map((e) => (
          <EventLine key={e.seq} e={e} />
        ))}
        <div ref={bottom} />
      </div>
    </div>
  );
}

function EventLine({ e }: { e: CardEvent }) {
  const p = e.payload as Record<string, any>;
  const time = new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  let tag: string;
  let tone: string;
  let text: string;

  switch (e.kind) {
    case "status":
      tag = "status";
      tone = "text-sky-400";
      text = [p.state, p.reason ?? p.summary].filter(Boolean).join(" · ");
      break;
    case "tool_call":
      if (p.phase === "result") {
        tag = "result";
        tone = p.isError ? "text-red-400" : "text-zinc-500";
        text = String(p.output ?? "").split("\n")[0] ?? "";
      } else {
        tag = "tool";
        tone = "text-amber-300";
        text = `${p.name} ${summarizeInput(p.input)}`;
      }
      break;
    case "file_change":
      tag = "file";
      tone = "text-emerald-400";
      text = p.summary
        ? `${(p.files as unknown[]).length} file(s) changed: ${(p.files as { path: string }[]).map((f) => f.path).join(", ")}`
        : `${p.tool ?? "edit"} ${p.path}`;
      break;
    case "cost":
      tag = "cost";
      tone = "text-fuchsia-300";
      text = p.totalUsd != null ? `$${Number(p.totalUsd).toFixed(4)} over ${p.turns ?? "?"} turns` : "usage reported";
      break;
    default:
      tag = p.stream === "stderr" ? "stderr" : (p.role ?? "log");
      tone = p.stream === "stderr" ? "text-red-400" : "text-zinc-200";
      text = String(p.text ?? "");
  }

  return (
    <div className="flex gap-3 py-0.5">
      <span className="shrink-0 text-zinc-600">{time}</span>
      <span className={`w-16 shrink-0 ${tone}`}>{tag}</span>
      <span className="min-w-0 whitespace-pre-wrap break-words text-zinc-300">{shortenPaths(text)}</span>
    </div>
  );
}

/** Paths inside a card's worktree are shown relative to it. */
function shortenPaths(text: string): string {
  return text.replace(/\S*\/\.shipyard\/[0-9a-f-]{36}\/?/g, "");
}

function summarizeInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.command ?? i.pattern ?? i.path ?? i.url;
  return typeof v === "string" ? v : JSON.stringify(i).slice(0, 120);
}
