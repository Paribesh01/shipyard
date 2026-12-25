import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { CARD_EVENTS_CHANNEL, CARDS_CHANNEL, type AgentActivity } from "@shipyard/core";
import pg from "pg";
import { config } from "../config.js";

type Listener = () => void;

/**
 * One Postgres connection LISTENing for new card events and card changes, fanned out to every
 * open SSE stream in this process. Subscribers re-read from Postgres, so a lost NOTIFY only
 * delays an update until the next one (or the keep-alive poll) arrives.
 */
@Injectable()
export class EventsHub implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(EventsHub.name);
  private client: pg.Client | null = null;
  private closing = false;
  private cardEvents = new Map<string, Set<Listener>>();
  private boardListeners = new Set<(cardId: string) => void>();
  private activityListeners = new Set<(cardId: string, activity: AgentActivity) => void>();

  async onModuleInit() {
    await this.connect();
  }

  async onModuleDestroy() {
    this.closing = true;
    await this.client?.end().catch(() => {});
  }

  /** Called whenever card `cardId` gets new events. Returns an unsubscribe function. */
  onCardEvents(cardId: string, fn: Listener): () => void {
    let set = this.cardEvents.get(cardId);
    if (!set) this.cardEvents.set(cardId, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (set!.size === 0) this.cardEvents.delete(cardId);
    };
  }

  /** Called with the id of any card whose row changed. */
  onCardChanged(fn: (cardId: string) => void): () => void {
    this.boardListeners.add(fn);
    return () => this.boardListeners.delete(fn);
  }

  /** Called when a running agent starts doing something else (reading, writing, …). */
  onActivity(fn: (cardId: string, activity: AgentActivity) => void): () => void {
    this.activityListeners.add(fn);
    return () => this.activityListeners.delete(fn);
  }

  private async connect() {
    const client = new pg.Client({ connectionString: config.databaseUrl });
    client.on("notification", (n) => this.dispatch(n.channel, n.payload ?? ""));
    client.on("error", (err) => {
      this.log.warn(`listener connection lost: ${err.message}`);
      this.reconnect();
    });
    await client.connect();
    await client.query(`LISTEN ${CARD_EVENTS_CHANNEL}`);
    await client.query(`LISTEN ${CARDS_CHANNEL}`);
    this.client = client;
  }

  private reconnect() {
    if (this.closing) return;
    this.client = null;
    setTimeout(() => {
      this.connect().then(
        () => {
          // Anything missed while disconnected: wake every subscriber to re-read.
          for (const set of this.cardEvents.values()) for (const fn of set) fn();
        },
        () => this.reconnect(),
      );
    }, 1000).unref();
  }

  private dispatch(channel: string, payload: string) {
    if (channel === CARD_EVENTS_CHANNEL) {
      let cardId: string | undefined;
      let activity: AgentActivity | null = null;
      try {
        ({ cardId, activity = null } = JSON.parse(payload));
      } catch {
        return;
      }
      for (const fn of this.cardEvents.get(cardId ?? "") ?? []) fn();
      if (cardId && activity) for (const fn of this.activityListeners) fn(cardId, activity);
    } else if (channel === CARDS_CHANNEL) {
      for (const fn of this.boardListeners) fn(payload);
    }
  }
}
