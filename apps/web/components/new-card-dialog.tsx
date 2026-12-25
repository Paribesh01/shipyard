"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, type AgentKind, type Card, type Repo } from "@/lib/api";

const nativeSelect =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function NewCardDialog({
  repo,
  cards,
  open,
  onOpenChange,
  onCreated,
}: {
  repo: Repo;
  cards: Card[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState<AgentKind>("claude_code");
  const [baseBranch, setBaseBranch] = useState(repo.defaultBranch);
  const [maxMinutes, setMaxMinutes] = useState(30);
  const [maxCostUsd, setMaxCostUsd] = useState(5);
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Cards that can still finish: depending on a failed or cancelled one would wait forever.
  const candidates = cards.filter((c) => !["failed", "cancelled"].includes(c.status));

  async function submit(queue: boolean) {
    setBusy(true);
    setError(null);
    try {
      const card = await api.createCard({ repoId: repo.id, title, prompt, agent, baseBranch, maxMinutes, maxCostUsd, dependsOn, queue });
      setTitle("");
      setPrompt("");
      setDependsOn([]);
      onOpenChange(false);
      onCreated(card.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New card</DialogTitle>
          <DialogDescription>
            One job for one agent, in its own worktree on <code>agent/&lt;card&gt;</code> from the base branch.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(true);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="title">Title</Label>
            <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a dark mode toggle" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="prompt">Prompt</Label>
            <Textarea
              id="prompt"
              className="min-h-28"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What should the agent do? Be as specific as you would be with a colleague."
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="grid gap-1.5">
              <Label htmlFor="agent">Agent</Label>
              <select id="agent" className={nativeSelect} value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
                <option value="claude_code">Claude Code</option>
                <option value="codex">Codex</option>
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="base">Base branch</Label>
              <Input id="base" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="minutes">Max minutes</Label>
              <Input id="minutes" type="number" min={1} value={maxMinutes} onChange={(e) => setMaxMinutes(Number(e.target.value))} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="cost">Max cost ($)</Label>
              <Input id="cost" type="number" min={0.01} step={0.01} value={maxCostUsd} onChange={(e) => setMaxCostUsd(Number(e.target.value))} />
            </div>
          </div>
          {candidates.length > 0 && (
            <div className="grid gap-1.5">
              <Label>Depends on</Label>
              <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border p-2">
                {candidates.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={dependsOn.includes(c.id)}
                      onChange={(e) => setDependsOn((d) => (e.target.checked ? [...d, c.id] : d.filter((x) => x !== c.id)))}
                    />
                    <span className="truncate">{c.title}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{c.status.replace("_", " ")}</span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">It stays queued until every card it depends on is done.</p>
            </div>
          )}
          {error && <p className="text-sm text-red-400">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy || !title || !prompt} onClick={() => void submit(false)}>
              Add to backlog
            </Button>
            <Button type="submit" disabled={busy}>
              Create and queue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
