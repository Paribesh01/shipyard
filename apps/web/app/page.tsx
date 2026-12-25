"use client";

import { useEffect, useState } from "react";
import { CardItem } from "@/components/card-item";
import { CardLog } from "@/components/card-log";
import { NewCardForm } from "@/components/new-card-form";
import { api, type Card, type Repo } from "@/lib/api";
import { useBoard, useCardEvents } from "@/lib/hooks";

export default function Home() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repoId, setRepoId] = useState<string | null>(null);
  const [initialCards, setInitialCards] = useState<Card[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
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

  const cards = useBoard(repoId, initialCards);
  const { events, connected } = useCardEvents(selected);
  const repo = repos.find((r) => r.id === repoId) ?? null;
  const selectedCard = cards.find((c) => c.id === selected) ?? null;

  return (
    <main className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b border-zinc-800 px-5 py-3">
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
        />
        {error && <span className="text-xs text-red-400">{error}</span>}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[22rem_1fr]">
        <aside className="space-y-6 overflow-y-auto border-r border-zinc-800 p-5">
          {repo ? (
            <>
              <section>
                <h2 className="mb-3 text-xs font-medium uppercase tracking-wider text-zinc-500">New card</h2>
                <NewCardForm key={repo.id} repo={repo} onCreated={setSelected} />
              </section>
              <section>
                <h2 className="mb-3 text-xs font-medium uppercase tracking-wider text-zinc-500">Cards</h2>
                <div className="space-y-2">
                  {cards.length === 0 && <p className="text-sm text-zinc-600">No cards yet.</p>}
                  {cards.map((c) => (
                    <CardItem key={c.id} card={c} selected={c.id === selected} onSelect={() => setSelected(c.id)} />
                  ))}
                </div>
              </section>
            </>
          ) : (
            <p className="text-sm text-zinc-500">Add a local git repo to start.</p>
          )}
        </aside>

        <section className="min-h-0">
          {selectedCard ? (
            <div className="flex h-full flex-col">
              <div className="border-b border-zinc-800 px-4 py-3">
                <h2 className="text-sm font-medium">{selectedCard.title}</h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  {selectedCard.branch ?? `from ${selectedCard.baseBranch}`} · {selectedCard.prompt.slice(0, 140)}
                </p>
              </div>
              <div className="min-h-0 flex-1">
                <CardLog events={events} connected={connected} />
              </div>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-zinc-600">
              Select a card to see its live log.
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

function RepoPicker(props: {
  repos: Repo[];
  repoId: string | null;
  onPick: (id: string) => void;
  onAdded: (r: Repo) => void;
}) {
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="flex items-center gap-2">
      {props.repos.length > 0 && (
        <select
          className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-sm"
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
          setError(null);
          try {
            props.onAdded(await api.addRepo(path));
            setPath("");
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      >
        <input
          className="w-72 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-sm outline-none focus:border-zinc-600"
          placeholder="/path/to/a/local/git/repo"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <button className="rounded-md border border-zinc-800 px-2 py-1.5 text-sm text-zinc-300 hover:bg-zinc-900">Add repo</button>
      </form>
      {error && <span className="text-xs text-red-400">{error}</span>}
    </div>
  );
}
