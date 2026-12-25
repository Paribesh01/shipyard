import { eq } from "drizzle-orm";
import { buildAgentCommand } from "../agents/command.js";
import { runAgent } from "../agents/runner.js";
import type { Db } from "../db/client.js";
import { cards, repos, type AgentKind, type Card } from "../db/schema.js";
import { appendEvents } from "../events/store.js";
import { changedFiles, commitAll } from "../git/diff.js";
import { createWorktree } from "../git/worktrees.js";
import { transition } from "./transitions.js";

/** Abort reason meaning "the server is shutting down", as opposed to a cancel. */
export const SHUTDOWN = "shutdown";

export interface ExecuteOptions {
  /** Per-agent binary overrides (tests use the fake agent). */
  bins?: Partial<Record<AgentKind, string>>;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

/**
 * Take one running card from worktree to reviewable diff:
 * prepare-worktree → run-agent → collect-diff → needs_review (or failed).
 * Week 2 wraps each of these in an AgentOS step so a crash resumes mid-way.
 */
export async function executeCard(db: Db, card: Card, opts: ExecuteOptions = {}): Promise<Card | null> {
  const [repo] = await db.select().from(repos).where(eq(repos.id, card.repoId));
  if (!repo) return fail(db, card, "repo not found");

  try {
    // prepare-worktree
    const wt = await createWorktree(repo.path, card.id, card.baseBranch);
    await db.update(cards).set({ branch: wt.branch, worktreePath: wt.path }).where(eq(cards.id, card.id));

    // run-agent
    const cmd = buildAgentCommand(card.agent, {
      prompt: card.prompt,
      sessionId: card.sessionId,
      bin: opts.bins?.[card.agent],
    });
    const res = await runAgent({ db, cardId: card.id, cwd: wt.path, ...cmd, env: opts.env, signal: opts.signal });

    if (res.aborted && opts.signal?.reason === SHUTDOWN) {
      // Server is stopping: hand the card back. Its saved session id lets the next run resume.
      return transition(db, card.id, ["running"], "queued", {}, { reason: "server shutdown" });
    }
    if (res.aborted) return fail(db, card, "stopped");
    if (!res.final) return fail(db, card, `agent exited (${res.exitCode ?? res.signal}) without a result`);
    if (res.final.isError || res.exitCode !== 0) {
      return fail(db, card, `agent reported an error: ${res.final.summary}`.slice(0, 500));
    }

    // collect-diff
    await commitAll(wt.path, `${card.title}\n\nShipyard card ${card.id}`);
    const files = await changedFiles(repo.path, card.baseBranch, wt.branch);
    await appendEvents(db, card.id, [{ kind: "file_change", payload: { summary: true, files } }]);

    return transition(db, card.id, ["running"], "needs_review", { finishedAt: "now" }, {
      summary: res.final.summary,
      filesChanged: files.length,
    });
  } catch (err) {
    return fail(db, card, err instanceof Error ? err.message : String(err));
  }
}

function fail(db: Db, card: Card, reason: string) {
  return transition(db, card.id, ["running"], "failed", { failureReason: reason, finishedAt: "now" }, { reason });
}
