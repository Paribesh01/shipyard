"use client";

import { useState } from "react";
import { api, type AgentKind, type Repo } from "@/lib/api";

export function NewCardForm({ repo, onCreated }: { repo: Repo; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState<AgentKind>("claude_code");
  const [baseBranch, setBaseBranch] = useState(repo.defaultBranch);
  const [maxMinutes, setMaxMinutes] = useState(30);
  const [maxCostUsd, setMaxCostUsd] = useState(5);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(queue: boolean) {
    setBusy(true);
    setError(null);
    try {
      const card = await api.createCard({ repoId: repo.id, title, prompt, agent, baseBranch, maxMinutes, maxCostUsd, queue });
      setTitle("");
      setPrompt("");
      onCreated(card.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const input = "w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm outline-none focus:border-zinc-600";
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(true);
      }}
    >
      <input className={input} placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} required />
      <textarea
        className={`${input} min-h-24 resize-y`}
        placeholder="What should the agent do?"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        required
      />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-zinc-500">
          Agent
          <select className={`${input} mt-1`} value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
            <option value="claude_code">Claude Code</option>
            <option value="codex">Codex</option>
          </select>
        </label>
        <label className="text-xs text-zinc-500">
          Base branch
          <input className={`${input} mt-1`} value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
        </label>
        <label className="text-xs text-zinc-500">
          Max minutes
          <input className={`${input} mt-1`} type="number" min={1} value={maxMinutes} onChange={(e) => setMaxMinutes(Number(e.target.value))} />
        </label>
        <label className="text-xs text-zinc-500">
          Max cost (USD)
          <input className={`${input} mt-1`} type="number" min={0.01} step={0.01} value={maxCostUsd} onChange={(e) => setMaxCostUsd(Number(e.target.value))} />
        </label>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} className="rounded-md bg-zinc-100 px-3 py-2 text-sm font-medium text-zinc-900 disabled:opacity-50">
          Create and run
        </button>
        <button
          type="button"
          disabled={busy || !title || !prompt}
          onClick={() => void submit(false)}
          className="rounded-md border border-zinc-800 px-3 py-2 text-sm text-zinc-300 disabled:opacity-50"
        >
          Add to backlog
        </button>
      </div>
    </form>
  );
}
