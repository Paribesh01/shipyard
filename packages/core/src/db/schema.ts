import { sql } from "drizzle-orm";
import {
  bigserial,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const agentKind = pgEnum("agent_kind", ["claude_code", "codex"]);

export const cardStatus = pgEnum("card_status", [
  "backlog",
  "queued",
  "running",
  "needs_review",
  "done",
  "failed",
  "cancelled",
]);

export const eventKind = pgEnum("event_kind", ["log", "tool_call", "file_change", "status", "cost"]);

export const reviewDecision = pgEnum("review_decision", ["approve", "send_back"]);

/** A local git repo the board works on. */
export const repos = pgTable("repos", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  path: text("path").notNull().unique(),
  defaultBranch: text("default_branch").notNull().default("main"),
  /** "owner/name" for a repo cloned from GitHub: approving a card opens a pull request. */
  github: text("github").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One job for a coding agent. Its state lives only here, so any worker can pick it up. */
export const cards = pgTable(
  "cards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    agent: agentKind("agent").notNull(),
    baseBranch: text("base_branch").notNull(),
    status: cardStatus("status").notNull().default("backlog"),
    branch: text("branch"),
    worktreePath: text("worktree_path"),
    maxMinutes: integer("max_minutes").notNull().default(30),
    maxCostUsd: doublePrecision("max_cost_usd").notNull().default(5),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    /** Agent session id, so a crashed run resumes the same session (claude --resume). */
    sessionId: text("session_id"),
    /** Links the card to its durable AgentOS run. */
    runId: text("run_id"),
    failureReason: text("failure_reason"),
    /** Reviewer comment from the last "send back", given to the agent on its next attempt. */
    feedback: text("feedback"),
    /** The agent's final message from its last run. */
    summary: text("summary"),
    /** Set when an approve could not rebase cleanly: the files in conflict. */
    conflictFiles: jsonb("conflict_files").$type<string[]>(),
    /** GitHub repos: the card's pull request. */
    prNumber: integer("pr_number"),
    prUrl: text("pr_url"),
    /** "open" while the pushed branch waits on GitHub; null after a send back (not pushed yet). */
    prState: text("pr_state").$type<"open" | "merged" | "closed">(),
    /** Run attempts: bumped each time the card is (re)queued into a new durable run. */
    attempt: integer("attempt").notNull().default(0),
    /** Process group of the running agent, so a new worker can kill an orphan after a crash. */
    agentPid: integer("agent_pid"),
    /** Last allocated card_events.seq; bumped atomically when events are appended. */
    eventSeq: integer("event_seq").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("cards_status_idx").on(t.status, t.createdAt)],
);

/** A card stays queued until every card it depends on is done. */
export const cardDeps = pgTable(
  "card_deps",
  {
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    dependsOnId: uuid("depends_on_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.cardId, t.dependsOnId] }),
    check("card_deps_no_self", sql`${t.cardId} <> ${t.dependsOnId}`),
  ],
);

/** Append-only log the UI replays for the live view. */
export const cardEvents = pgTable(
  "card_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: eventKind("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("card_events_card_seq").on(t.cardId, t.seq)],
);

/** "Send back" re-queues the card with the comment added to its prompt. */
export const reviews = pgTable("reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  cardId: uuid("card_id")
    .notNull()
    .references(() => cards.id, { onDelete: "cascade" }),
  decision: reviewDecision("decision").notNull(),
  comment: text("comment"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export type Repo = typeof repos.$inferSelect;
export type Card = typeof cards.$inferSelect;
export type NewCard = typeof cards.$inferInsert;
export type CardEvent = typeof cardEvents.$inferSelect;
export type CardStatus = (typeof cardStatus.enumValues)[number];
export type AgentKind = (typeof agentKind.enumValues)[number];
export type EventKind = (typeof eventKind.enumValues)[number];
