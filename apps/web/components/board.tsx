"use client";

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { useMemo, useState } from "react";
import { api, COLUMNS, dropAction, type Card, type CardStatus } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CardTile } from "./card-tile";

/**
 * Six columns. Dragging is how cards change hands: Backlog → Queued starts a card, Queued →
 * Backlog holds it, Failed → Queued retries it, and dropping an active card on Failed cancels it.
 */
export function Board({
  cards,
  onOpen,
  onError,
}: {
  cards: Card[];
  onOpen: (id: string) => void;
  onError: (message: string) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const [active, setActive] = useState<Card | null>(null);
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  const blockedBy = (card: Card) =>
    card.dependsOn
      .map((id) => byId.get(id))
      .filter((d): d is Card => Boolean(d) && d!.status !== "done")
      .map((d) => ({ title: d.title, stuck: d.status === "failed" || d.status === "cancelled" }));

  const columnOf = (c: Card): CardStatus => (c.status === "cancelled" ? "failed" : c.status);

  function onDragStart(e: DragStartEvent) {
    setActive(byId.get(String(e.active.id)) ?? null);
  }

  async function onDragEnd(e: DragEndEvent) {
    setActive(null);
    const card = byId.get(String(e.active.id));
    const to = e.over?.id as CardStatus | undefined;
    if (!card || !to || to === columnOf(card)) return;
    const action = dropAction(card.status, to);
    if (!action) {
      onError(`A ${card.status.replace("_", " ")} card can't be moved to ${to.replace("_", " ")}.`);
      return;
    }
    try {
      await api.move(card.id, action);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
      <div className="grid min-h-0 flex-1 auto-cols-[minmax(13rem,1fr)] grid-flow-col gap-3 overflow-x-auto p-4">
        {COLUMNS.map((col) => {
          const inCol = cards.filter((c) => columnOf(c) === col.status);
          return (
            <Column
              key={col.status}
              status={col.status}
              label={col.label}
              count={inCol.length}
              canDrop={active ? dropAction(active.status, col.status) !== null : false}
            >
              {inCol.map((c) => (
                <CardTile key={c.id} card={c} blockedBy={blockedBy(c)} onOpen={() => onOpen(c.id)} />
              ))}
            </Column>
          );
        })}
      </div>
      <DragOverlay dropAnimation={null}>
        {active ? <CardTile card={active} blockedBy={blockedBy(active)} onOpen={() => {}} dragging /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function Column({
  status,
  label,
  count,
  canDrop,
  children,
}: {
  status: CardStatus;
  label: string;
  count: number;
  canDrop: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      className={cn(
        "flex min-h-0 flex-col rounded-xl border border-transparent bg-muted/40 transition-colors",
        canDrop && "border-dashed border-foreground/15",
        isOver && canDrop && "border-foreground/40 bg-muted/70",
      )}
    >
      <header className="flex items-center justify-between px-3 pt-3 pb-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {label}
          {status === "failed" && <span className="normal-case"> / cancelled</span>}
        </h2>
        <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
      </header>
      <div className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">{children}</div>
    </section>
  );
}
