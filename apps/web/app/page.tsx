"use client";

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Board } from "@/components/board";
import { CardPanel } from "@/components/card-panel";
import { NewCardDialog } from "@/components/new-card-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type Card, type Repo } from "@/lib/api";
import { useBoard } from "@/lib/hooks";

export default function Home() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repoId, setRepoId] = useState<string | null>(null);
  const [initialCards, setInitialCards] = useState<Card[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.repos().then(
      (r) => {
        setRepos(r);
        setRepoId((id) => id ?? r[0]?.id ?? null);
      },
      (err) => setError(`Cannot reach the API: ${err.message}`),
    );
  }, []);

  useEffect(() => {
    if (repoId) api.cards(repoId).then(setInitialCards, (err) => setError(err.message));
  }, [repoId]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  const cards = useBoard(repoId, initialCards);
  const repo = repos.find((r) => r.id === repoId) ?? null;
  const selectedCard = cards.find((c) => c.id === selected) ?? null;

  return (
    <main className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b px-5 py-3">
        <h1 className="text-sm font-semibold tracking-tight">Shipyard</h1>
        <RepoPicker
          repos={repos}
          repoId={repoId}
          onPick={(id) => {
            setRepoId(id);
            setSelected(null);
          }}
          onAdded={(r) => {
            setRepos((prev) => [...prev.filter((p) => p.id !== r.id), r]);
            setRepoId(r.id);
          }}
          onError={setError}
        />
        <div className="ml-auto flex items-center gap-3">
          {error && <span className="max-w-md truncate text-xs text-red-400">{error}</span>}
          {repo && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> New card
            </Button>
          )}
        </div>
      </header>

      {repo ? (
        <Board cards={cards} onOpen={setSelected} onError={setError} />
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          Add a local git repo to start.
        </div>
      )}

      {repo && (
        <NewCardDialog
          key={repo.id}
          repo={repo}
          cards={cards}
          open={creating}
          onOpenChange={setCreating}
          onCreated={setSelected}
        />
      )}
      <CardPanel card={selectedCard} onClose={() => setSelected(null)} />
    </main>
  );
}

function RepoPicker(props: {
  repos: Repo[];
  repoId: string | null;
  onPick: (id: string) => void;
  onAdded: (r: Repo) => void;
  onError: (message: string) => void;
}) {
  const [path, setPath] = useState("");

  return (
    <div className="flex items-center gap-2">
      {props.repos.length > 0 && (
        <select
          className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30"
          value={props.repoId ?? ""}
          onChange={(e) => props.onPick(e.target.value)}
        >
          {props.repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            props.onAdded(await api.addRepo(path));
            setPath("");
          } catch (err) {
            props.onError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <Input className="w-72" placeholder="/path/to/a/local/git/repo" value={path} onChange={(e) => setPath(e.target.value)} />
        <Button type="submit" size="sm" variant="outline" disabled={!path}>
          Add repo
        </Button>
      </form>
    </div>
  );
}
