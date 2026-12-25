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
import { cards, listEvents, notifyCardChanged, repos, transition, type Db } from "@shipyard/core";
import { desc, eq } from "drizzle-orm";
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
  /** Create straight into the queue instead of the backlog. */
  queue: z.boolean().optional(),
});

@Controller()
export class CardsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EventsHub) private readonly hub: EventsHub,
    @Inject(WorkerService) private readonly worker: WorkerService,
  ) {}

  @Get("cards")
  list(@Query("repoId") repoId?: string) {
    const q = this.db.select().from(cards).orderBy(desc(cards.createdAt));
    return repoId ? q.where(eq(cards.repoId, repoId)) : q;
  }

  @Post("cards")
  async create(@Body() body: unknown) {
    const input = parse(CreateCard, body);
    const [repo] = await this.db.select().from(repos).where(eq(repos.id, input.repoId));
    if (!repo) throw new BadRequestException("unknown repoId");
    const [card] = await this.db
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
    await notifyCardChanged(this.db, card!.id);
    if (input.queue) this.worker.poke();
    return card;
  }

  @Get("cards/:id")
  async get(@Param("id", ParseUUIDPipe) id: string) {
    const [card] = await this.db.select().from(cards).where(eq(cards.id, id));
    if (!card) throw new NotFoundException();
    return card;
  }

  /** Backlog → Queued: the worker picks it up. */
  @Post("cards/:id/queue")
  async queue(@Param("id", ParseUUIDPipe) id: string) {
    const card = await transition(this.db, id, ["backlog"], "queued");
    if (!card) throw new ConflictException("only backlog cards can be queued");
    this.worker.poke();
    return card;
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
      if (card) sse.send("card", card);
    });
    sse.onClose(unsubscribe);
  }
}
