"use client";

import { useEffect, useState } from "react";
import { API_URL, type AgentActivity, type Card, type CardEvent } from "./api";

/**
 * A card's live log. EventSource reconnects on its own and sends Last-Event-ID,
 * so the server replays exactly the events missed while disconnected.
 */
export function useCardEvents(cardId: string | null): { events: CardEvent[]; connected: boolean } {
  const [events, setEvents] = useState<CardEvent[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    setEvents([]);
    if (!cardId) return;
    const es = new EventSource(`${API_URL}/cards/${cardId}/events`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("card_event", (msg) => {
      const e = JSON.parse((msg as MessageEvent).data) as CardEvent;
      setEvents((prev) => (prev.length && prev[prev.length - 1]!.seq >= e.seq ? prev : [...prev, e]));
    });
    return () => es.close();
  }, [cardId]);

  return { events, connected };
}

/** Cards for one repo, kept current by the board stream. */
export function useBoard(repoId: string | null, initial: Card[]): Card[] {
  const [cards, setCards] = useState<Card[]>(initial);
  useEffect(() => {
    setCards(initial);
  }, [initial]);

  useEffect(() => {
    if (!repoId) return;
    const es = new EventSource(`${API_URL}/board/events`);
    es.addEventListener("card", (msg) => {
      const card = JSON.parse((msg as MessageEvent).data) as Card;
      if (card.repoId !== repoId) return;
      setCards((prev) => {
        const i = prev.findIndex((c) => c.id === card.id);
        if (i === -1) return [card, ...prev];
        const next = prev.slice();
        // Rows carry no activity: keep the last one while the agent is still running.
        next[i] = { ...card, activity: card.status === "running" ? prev[i]!.activity : null };
        return next;
      });
    });
    es.addEventListener("activity", (msg) => {
      const { cardId, activity } = JSON.parse((msg as MessageEvent).data) as { cardId: string; activity: AgentActivity };
      setCards((prev) => prev.map((c) => (c.id === cardId && c.activity !== activity ? { ...c, activity } : c)));
    });
    return () => es.close();
  }, [repoId]);

  return cards;
}

/** Re-render every second, for elapsed-time counters. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}
