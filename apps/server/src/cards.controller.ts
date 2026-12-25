import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import {
  addDependency,
  approveCard,
  branchDiff,
  cancelCard,
  cardDeps,
  cards,
  CardStateError,
  changedFiles,
  latestActivity,
  listEvents,
  notifyCardChanged,
  queueCard,
  repos,
  retryCard,
  sendBackCard,
  unqueueCard,
  type AgentActivity,
  type Card,
  type Db,
  desc,
  eq,
  inArray,
} from "@shipyard/core";
import type { Request, Response } from "express";
import { z } from "zod";
import { DB } from "./db.module.js";
import { EventsHub } from "./events/hub.service.js";
import { lastSeq, openSse } from "./events/sse.js";
import { parse } from "./validation.js";
import { WorkerService } from "./worker.service.js";

const CreateCard = z.object({
  repoId: z.uuid(),
  title: z.string().min(1).max(200),
  prompt: z.string().min(1),
  agent: z.enum(["claude_code", "codex"]),
  baseBranch: z.string().min(1).optional(),
  maxMinutes: z.number().int().positive().max(24 * 60).optional(),
  maxCostUsd: z.number().positive().max(1000).optional(),
  dependsOn: z.array(z.uuid()).max(20).optional(),
  /** Create straight into the queue instead of the backlog. */
  queue: z.boolean().optional(),
});

const SendBack = z.object({ comment: z.string().min(1).max(10_000) });
const Move = z.object({ to: z.enum(["backlog", "queued", "cancelled"]) });

type CardWithDeps = Card & { dependsOn: string[] };

@Controller()
export class CardsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EventsHub) private readonly hub: EventsHub,
    @Inject(WorkerService) private readonly worker: WorkerService,
  ) {}

  @Get("cards")
  async list(@Query("repoId") repoId?: string): Promise<CardWithDeps[]> {
    const q = this.db.select().from(cards).orderBy(desc(cards.createdAt));
    const rows = repoId ? await q.where(eq(cards.repoId, repoId)) : await q;
    const withDeps = await this.withDeps(rows);
    // What each running agent is doing right now, so avatars are right on first load.
    return Promise.all(
      withDeps.map(async (c) => (c.status === "running" ? { ...c, activity: await this.activity(c) } : c)),
    );
  }

  private async activity(card: Card): Promise<AgentActivity | null> {
    return latestActivity(await listEvents(this.db, card.id, Math.max(0, card.eventSeq - 30), 30));
  }

  @Post("cards")
  async create(@Body() body: unknown) {
    const input = parse(CreateCard, body);
    const [repo] = await this.db.select().from(repos).where(eq(repos.id, input.repoId));
    if (!repo) throw new BadRequestException("unknown repoId");
    if (input.dependsOn?.length) {
      const deps = await this.db.select({ id: cards.id, repoId: cards.repoId }).from(cards).where(inArray(cards.id, input.dependsOn));
      if (deps.length !== input.dependsOn.length || deps.some((d) => d.repoId !== repo.id)) {
        throw new BadRequestException("dependsOn must name cards in the same repo");
      }
    }
    const card = await this.db.transaction(async (tx) => {
      const [c] = await tx
        .insert(cards)
        .values({
          repoId: repo.id,
          title: input.title,
          prompt: input.prompt,
          agent: input.agent,
          baseBranch: input.baseBranch ?? repo.defaultBranch,
          maxMinutes: input.maxMinutes,
          maxCostUsd: input.maxCostUsd,
          status: input.queue ? "queued" : "backlog",
        })
        .returning();
      // A brand-new card has no dependents, so its dependencies cannot form a cycle.
      if (input.dependsOn?.length) {
        await tx.insert(cardDeps).values(input.dependsOn.map((d) => ({ cardId: c!.id, dependsOnId: d })));
      }
      return c!;
    });
    await notifyCardChanged(this.db, card.id);
    if (input.queue) this.worker.poke();
    return { ...card, dependsOn: input.dependsOn ?? [] };
  }

  @Get("cards/:id")
  async get(@Param("id", ParseUUIDPipe) id: string) {
    const [card] = await this.db.select().from(cards).where(eq(cards.id, id));
    if (!card) throw new NotFoundException();
    return (await this.withDeps([card]))[0];
  }

  @Post("cards/:id/queue")
  queue(@Param("id", ParseUUIDPipe) id: string) {
    return this.act(() => queueCard(this.db, id));
  }

  @Post("cards/:id/cancel")
  cancel(@Param("id", ParseUUIDPipe) id: string) {
    return this.act(() => cancelCard(this.db, id));
  }

  @Post("cards/:id/retry")
  retry(@Param("id", ParseUUIDPipe) id: string) {
    return this.act(() => retryCard(this.db, id));
  }

  @Post("cards/:id/approve")
  approve(@Param("id", ParseUUIDPipe) id: string) {
    return this.act(() => approveCard(this.db, id));
  }

  @Post("cards/:id/send-back")
  sendBack(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { comment } = parse(SendBack, body);
    return this.act(() => sendBackCard(this.db, id, comment));
  }

  @Post("cards/:id/depends-on/:dep")
  dependsOn(@Param("id", ParseUUIDPipe) id: string, @Param("dep", ParseUUIDPipe) dep: string) {
    return this.act(async () => {
      await addDependency(this.db, id, dep);
      await notifyCardChanged(this.db, id);
      return { ok: true };
    });
  }

  /** Drag and drop on the board: Backlog ⇄ Queued, Failed/Cancelled → Queued (retry), any → Cancelled. */
  @Post("cards/:id/move")
  async move(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { to } = parse(Move, body);
    const [card] = await this.db.select({ status: cards.status }).from(cards).where(eq(cards.id, id));
    if (!card) throw new NotFoundException();
    return this.act(() => {
      if (to === "cancelled") return cancelCard(this.db, id);
      if (to === "backlog") return unqueueCard(this.db, id);
      if (card.status === "failed" || card.status === "cancelled") return retryCard(this.db, id);
      return queueCard(this.db, id);
    });
  }

  /** The card's branch against the point where it left its base: for the review screen. */
  @Get("cards/:id/diff")
  async diff(@Param("id", ParseUUIDPipe) id: string) {
    const [row] = await this.db
      .select({ card: cards, repo: repos })
      .from(cards)
      .innerJoin(repos, eq(repos.id, cards.repoId))
      .where(eq(cards.id, id));
    if (!row) throw new NotFoundException();
    const { card, repo } = row;
    if (!card.branch) return { base: card.baseBranch, branch: null, files: [], diff: "" };
    try {
      const [files, diff] = await Promise.all([
        changedFiles(repo.path, card.baseBranch, card.branch),
        branchDiff(repo.path, card.baseBranch, card.branch),
      ]);
      return { base: card.baseBranch, branch: card.branch, files, diff };
    } catch {
      // Merged cards have their branch deleted.
      return { base: card.baseBranch, branch: card.branch, files: [], diff: "", gone: true };
    }
  }

  /**
   * Live log for one card over SSE. Replays everything after Last-Event-ID (or ?after=),
   * then streams new events as they are written. Each event's id is its seq.
   */
  @Get("cards/:id/events")
  async events(@Param("id", ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    const [card] = await this.db.select({ id: cards.id }).from(cards).where(eq(cards.id, id));
    if (!card) throw new NotFoundException();

    const sse = openSse(req, res);
    let after = lastSeq(req);
    let reading = false;
    let again = false;

    const pump = async () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        do {
          again = false;
          for (;;) {
            const batch = await listEvents(this.db, id, after, 500);
            for (const e of batch) {
              sse.send("card_event", { seq: e.seq, kind: e.kind, payload: e.payload, at: e.at }, e.seq);
              after = e.seq;
            }
            if (batch.length < 500 || sse.closed) break;
          }
        } while (again && !sse.closed);
      } catch {
        // The next notification or keep-alive poll retries.
      } finally {
        reading = false;
      }
    };

    const unsubscribe = this.hub.onCardEvents(id, () => void pump());
    // Safety net for a missed NOTIFY.
    const poll = setInterval(() => void pump(), 5000);
    sse.onClose(() => {
      unsubscribe();
      clearInterval(poll);
    });
    await pump();
  }

  /** Board updates: the full card row each time a card changes. */
  @Get("board/events")
  board(@Req() req: Request, @Res() res: Response) {
    const sse = openSse(req, res);
    const unsubscribe = this.hub.onCardChanged(async (cardId) => {
      const [card] = await this.db.select().from(cards).where(eq(cards.id, cardId));
      if (card) sse.send("card", (await this.withDeps([card]))[0]);
    });
    const unsubscribeActivity = this.hub.onActivity((cardId, activity) => sse.send("activity", { cardId, activity }));
    sse.onClose(() => {
      unsubscribe();
      unsubscribeActivity();
    });
  }

  private async withDeps(rows: Card[]): Promise<CardWithDeps[]> {
    if (rows.length === 0) return [];
    const deps = await this.db
      .select()
      .from(cardDeps)
      .where(inArray(cardDeps.cardId, rows.map((r) => r.id)));
    return rows.map((r) => ({ ...r, dependsOn: deps.filter((d) => d.cardId === r.id).map((d) => d.dependsOnId) }));
  }

  /** Run a card action and poke the scheduler; a state mismatch becomes a 409. */
  private async act<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const out = await fn();
      this.worker.poke();
      return out;
    } catch (err) {
      if (err instanceof CardStateError) throw new ConflictException(err.message);
      throw err;
    }
  }
}
