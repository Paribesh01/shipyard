import { defineWorkflow, RetryableError, type StepContext } from "@paribeshn/agentos-worker";
import { eq } from "drizzle-orm";
import { buildAgentCommand } from "../agents/command.js";
import { killOrphan, runAgent } from "../agents/runner.js";
import { CARDS_CHANNEL, getCard, transition } from "../cards/transitions.js";
import type { Db } from "../db/client.js";
import { cards, repos, type AgentKind, type Card } from "../db/schema.js";
import { appendEvents, CARD_EVENTS_CHANNEL } from "../events/store.js";
import { changedFiles, commitAll } from "../git/diff.js";
import { fastForward, NotFastForwardError, rebaseOnto } from "../git/merge.js";
import { createWorktree, removeWorktree } from "../git/worktrees.js";
import { GitHub } from "../github/client.js";
import { fetchBranch, pushBranch } from "../github/clone.js";
import { CARD_WORKFLOW, type CardRunInput } from "./runs.js";

/** Abort reason: the process is shutting down; the run resumes on the next start. */
export const SHUTDOWN = "shutdown";
const CANCEL = "cancel";
const LEASE_LOST = "lease_lost";
const TIME_BUDGET = "time_budget";

const REVIEW_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_REVIEW_ROUNDS = 50;

export interface CardWorkflowDeps {
  db: Db;
  bins?: Partial<Record<AgentKind, string>>;
  env?: NodeJS.ProcessEnv;
  /** SIGINT → SIGKILL grace when stopping an agent. Default 10 s. */
  graceMs?: number;
  /** How often a running agent checks whether its card was cancelled. Default 1 s. */
  cancelPollMs?: number;
  agents: AgentRegistry;
  /** For repos cloned from GitHub. Default: a client using GITHUB_TOKEN or `gh`. */
  github?: GitHub;
}

/** Agents running in this process, so shutdown can stop them all. */
export class AgentRegistry {
  private running = new Map<string, { ac: AbortController; done: Promise<unknown> }>();

  add(cardId: string, ac: AbortController, done: Promise<unknown>) {
    this.running.set(cardId, { ac, done });
    const forget = () => {
      if (this.running.get(cardId)?.ac === ac) this.running.delete(cardId);
    };
    // `then` with both handlers: the caller handles the run's own error, this must not re-raise it.
    void done.then(forget, forget);
  }

  get size(): number {
    return this.running.size;
  }

  /** Stop every agent and wait (bounded) for their processes to exit. */
  async abortAll(reason: unknown, waitMs: number): Promise<void> {
    const all = [...this.running.values()];
    for (const r of all) r.ac.abort(reason);
    await Promise.race([Promise.allSettled(all.map((r) => r.done)), new Promise((r) => setTimeout(r, waitMs))]);
  }
}

type AgentOutcome =
  | { outcome: "ok"; summary: string }
  | { outcome: "failed"; reason: string }
  | { outcome: "cancelled" }
  | { outcome: "skipped"; status: string };

export type CardRunResult =
  | { outcome: "merged"; sha: string; alreadyMerged: boolean }
  | { outcome: "pr_opened"; number: number; url: string }
  | { outcome: "sent_back" | "expired" | "cancelled" | "missing" }
  | { outcome: "failed"; reason: string }
  | { outcome: "skipped"; status: string };

/**
 * One attempt of a card as a durable AgentOS run. If the process dies anywhere in here, another
 * worker takes the run after its lease expires and replays it: finished steps return their saved
 * output, `run-agent` resumes the agent's saved session, and `merge` runs exactly once.
 */
export function cardWorkflow(deps: CardWorkflowDeps) {
  return defineWorkflow<CardRunInput, CardRunResult>(CARD_WORKFLOW, async (ctx, input) => {
    const { db } = deps;
    const gh = deps.github ?? new GitHub();
    const cardId = input.cardId;
    const first = await getCard(db, cardId);
    if (!first) return { outcome: "missing" };
    const [repo] = await db.select().from(repos).where(eq(repos.id, first.repoId));
    if (!repo) return failCard(ctx, deps, cardId, "repo not found");

    // 1. Worktree (idempotent: a replay reuses it and keeps the agent's edits).
    const wt = await ctx.step("prepare-worktree", async () => {
      // A GitHub repo starts each card from GitHub's latest base (a resent card keeps its branch).
      if (repo.github) await fetchBranch(gh, repo.path, first.baseBranch);
      const w = await createWorktree(repo.path, cardId, first.baseBranch);
      await db.update(cards).set({ branch: w.branch, worktreePath: w.path }).where(eq(cards.id, cardId));
      return w;
    });

    // 2. The agent. Retried after a crash, resuming the same agent session.
    let agent: AgentOutcome;
    try {
      agent = await ctx.step("run-agent", (info) => runAgentStep(deps, input, wt.path, info.signal), {
        type: "agent",
        retry: { maxAttempts: 5, baseMs: 1000 },
      });
    } catch (err) {
      if ((err as Error)?.name !== "StepFailedError") throw err;
      return failCard(ctx, deps, cardId, `agent kept failing: ${(err as Error).message}`.slice(0, 500));
    }
    if (agent.outcome === "failed") return { outcome: "failed", reason: agent.reason };
    if (agent.outcome !== "ok") return agent;

    // 3. Commit what the agent left and hand the card to a human.
    const files = await ctx.step("collect-diff", async () => {
      await commitAll(wt.path, `${first.title}\n\nShipyard card ${cardId}`);
      const changed = await changedFiles(repo.path, first.baseBranch, wt.branch);
      await appendEvents(db, cardId, [{ kind: "file_change", payload: { summary: true, files: changed } }]);
      await transition(db, cardId, ["running"], "needs_review", { finishedAt: "now", summary: agent.summary }, {
        summary: agent.summary,
        filesChanged: changed.length,
      });
      return changed;
    });

    // 4. Review. Waiting holds no worker: the run is parked until a decision re-queues it.
    for (let round = 1; round <= MAX_REVIEW_ROUNDS; round++) {
      const decision = await ctx.waitForApproval(`review:${round}`, {
        toolName: "merge",
        args: { cardId, branch: wt.branch, base: first.baseBranch, files },
        timeoutMs: REVIEW_TIMEOUT_MS,
      });
      if (decision.status === "rejected") return { outcome: "sent_back" };
      if (decision.status !== "approved") return { outcome: "expired" };

      // 5. Rebase onto the latest base and fast-forward it, exactly once per round. A per-repo
      //    advisory lock (held by this transaction) makes concurrent approvals take turns, so
      //    each rebase sees the previous merge. A conflict is recorded in the same transaction.
      let outcome: MergeOutcome;
      try {
        outcome = await ctx.once(
          `merge:${round}`,
          async (client) => {
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`shipyard-merge:${repo.id}`]);
            // A GitHub repo rebases onto GitHub's latest base; the merge itself happens in the PR.
            if (repo.github) await fetchBranch(gh, repo.path, first.baseBranch);
            const rebase = await rebaseOnto(wt.path, first.baseBranch);
            if (!rebase.ok) {
              await recordCardEvent(client, cardId, `UPDATE cards SET conflict_files = $2::jsonb, updated_at = now() WHERE id = $1`, [
                JSON.stringify(rebase.conflicts),
              ], { state: "needs_review", conflict: true, files: rebase.conflicts });
              return { merged: false as const, conflicts: rebase.conflicts };
            }
            if (repo.github) {
              // Idempotent on replay: the push is forced and an open PR for the branch is reused.
              await pushBranch(gh, wt.path, wt.branch);
              const pr =
                (await gh.findOpenPull(repo.github, wt.branch)) ??
                (await gh.createPull(repo.github, {
                  head: wt.branch,
                  base: first.baseBranch,
                  title: first.title,
                  body: pullBody({ ...first, summary: agent.summary }, files),
                }));
              await recordCardEvent(
                client,
                cardId,
                `UPDATE cards SET pr_number = $2, pr_url = $3, pr_state = 'open', conflict_files = NULL, updated_at = now()
                  WHERE id = $1`,
                [pr.number, pr.url],
                { state: "needs_review", pr: pr.number, url: pr.url },
              );
              return { merged: false as const, pr: { number: pr.number, url: pr.url } };
            }
            let ff;
            try {
              ff = await fastForward(repo.path, first.baseBranch, wt.branch);
            } catch (err) {
              // The base moved between rebase and merge (someone pushed to it): rebase again.
              if (err instanceof NotFastForwardError) throw new RetryableError(err.message);
              throw err;
            }
            await recordCardEvent(
              client,
              cardId,
              `UPDATE cards SET status = 'done', conflict_files = NULL, feedback = NULL, finished_at = now(), updated_at = now()
                WHERE id = $1`,
              [],
              { state: "done", merged: ff.sha, alreadyMerged: ff.alreadyMerged, into: first.baseBranch },
            );
            return { merged: true as const, sha: ff.sha, alreadyMerged: ff.alreadyMerged };
          },
          { retry: { maxAttempts: 5, baseMs: 500 } },
        );
      } catch (err) {
        if ((err as Error)?.name !== "StepFailedError") throw err;
        return failCard(ctx, deps, cardId, `merge failed: ${(err as Error).message}`.slice(0, 500), ["needs_review"]);
      }
      // The PR is open: the run ends here and the PR watcher moves the card on when it merges.
      if (!outcome.merged && "pr" in outcome) return { outcome: "pr_opened", ...outcome.pr };
      if (!outcome.merged) continue;
      const merged = { sha: outcome.sha, alreadyMerged: outcome.alreadyMerged };

      // 7. The branch is merged: drop the worktree and the branch.
      await ctx.step("cleanup", async () => {
        await removeWorktree(repo.path, cardId, { deleteBranch: true });
        await db.update(cards).set({ worktreePath: null }).where(eq(cards.id, cardId));
      });
      return { outcome: "merged", ...merged };
    }
    return { outcome: "expired" };
  });
}

type MergeOutcome =
  | { merged: true; sha: string; alreadyMerged: boolean }
  | { merged: false; conflicts: string[] }
  | { merged: false; pr: { number: number; url: string } };

function pullBody(card: Card, files: { status: string; path: string }[]): string {
  const summary = (card.summary ?? "").trim();
  const list = files.slice(0, 50).map((f) => `- \`${f.status}\` ${f.path}`).join("\n");
  return [
    "### Task",
    card.prompt.trim(),
    summary && `### What the agent did\n${summary}`,
    files.length > 0 && `### Files\n${list}${files.length > 50 ? `\n- …and ${files.length - 50} more` : ""}`,
    `---\nOpened by Shipyard from card \`${card.id}\` (${card.agent === "codex" ? "Codex" : "Claude Code"}).`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Inside a transaction we already hold (ctx.once): update the card, append a status event with
 * the next seq, and notify board and log listeners on commit.
 */
async function recordCardEvent(
  client: { query: (q: string, params?: unknown[]) => Promise<unknown> },
  cardId: string,
  update: string,
  params: unknown[],
  payload: Record<string, unknown>,
): Promise<void> {
  await client.query(update, [cardId, ...params]);
  await client.query(
    `WITH s AS (UPDATE cards SET event_seq = event_seq + 1 WHERE id = $1 RETURNING event_seq)
     INSERT INTO card_events (card_id, seq, kind, payload)
     SELECT $1, event_seq, 'status', $2::jsonb FROM s`,
    [cardId, JSON.stringify(payload)],
  );
  await client.query(`SELECT pg_notify($1, $2), pg_notify($3, $4)`, [
    CARDS_CHANNEL,
    cardId,
    CARD_EVENTS_CHANNEL,
    JSON.stringify({ cardId }),
  ]);
}

async function failCard(
  ctx: StepContext,
  deps: CardWorkflowDeps,
  cardId: string,
  reason: string,
  from: Card["status"][] = ["running"],
): Promise<CardRunResult> {
  await ctx.step("mark-failed", () =>
    transition(deps.db, cardId, from, "failed", { failureReason: reason, finishedAt: "now", agentPid: null }, { reason }).then(
      () => null,
    ),
  );
  return { outcome: "failed", reason };
}

/** The prompt for this attempt. A resumed session already has the task, so it gets only what is new. */
export function agentPrompt(card: Card, feedback: string | null | undefined, resuming: boolean): string {
  const note = feedback ? `A reviewer sent your work back with this comment:\n\n${feedback}\n\nPlease address it.` : "";
  if (resuming) {
    return feedback ? note : "You were interrupted. Continue the task from where you left off and finish it.";
  }
  return note ? `${card.prompt}\n\n${note}` : card.prompt;
}

async function runAgentStep(
  deps: CardWorkflowDeps,
  input: CardRunInput,
  cwd: string,
  leaseSignal: AbortSignal,
): Promise<AgentOutcome> {
  const { db } = deps;
  const card = await getCard(db, input.cardId);
  if (!card) return { outcome: "skipped", status: "missing" };
  if (card.status !== "running") return { outcome: "skipped", status: card.status };

  // A worker that died mid-run may have left its agent alive (it runs in its own process group).
  if (card.agentPid && card.worktreePath && (await killOrphan(card.agentPid, card.worktreePath))) {
    await appendEvents(db, card.id, [{ kind: "status", payload: { state: "orphan_killed", pid: card.agentPid } }]);
  }

  // Budgets cover the whole attempt, across crashes and retries.
  const deadline = (card.startedAt ?? new Date()).getTime() + card.maxMinutes * 60_000;
  const spent = card.costUsd;
  const left = card.maxCostUsd - spent;
  if (Date.now() >= deadline) return failRunning(db, card.id, `time budget of ${card.maxMinutes} min used up`);
  if (left <= 0) return failRunning(db, card.id, `cost budget of $${card.maxCostUsd.toFixed(2)} used up`);

  // Resuming a crashed attempt (or a sent-back card) continues the agent's own session.
  const resuming = Boolean(card.sessionId);
  const cmd = buildAgentCommand(card.agent, {
    prompt: agentPrompt(card, input.feedback, resuming),
    sessionId: card.sessionId,
    bin: deps.bins?.[card.agent],
    maxBudgetUsd: left,
  });

  const ac = new AbortController();
  const onLease = () => ac.abort(LEASE_LOST);
  leaseSignal.addEventListener("abort", onLease, { once: true });
  // Watch the card row: a cancel, or a time budget that ran out (it may be edited mid-run).
  const watcher = setInterval(async () => {
    const [row] = await db
      .select({ status: cards.status, startedAt: cards.startedAt, maxMinutes: cards.maxMinutes })
      .from(cards)
      .where(eq(cards.id, card.id))
      .catch(() => []);
    if (!row) return;
    if (row.status !== "running") ac.abort(CANCEL);
    else if (row.startedAt && Date.now() >= row.startedAt.getTime() + row.maxMinutes * 60_000) ac.abort(TIME_BUDGET);
  }, deps.cancelPollMs ?? 1000);

  const run = runAgent({
    db,
    cardId: card.id,
    cwd,
    ...cmd,
    env: deps.env,
    signal: ac.signal,
    graceMs: deps.graceMs,
    budget: { deadline, maxCostUsd: left },
    onSpawn: (pid) => db.update(cards).set({ agentPid: pid }).where(eq(cards.id, card.id)).then(() => {}),
    costOffsetUsd: spent,
  });
  deps.agents.add(card.id, ac, run);
  let res;
  try {
    res = await run;
  } catch (err) {
    // The binary is missing or not executable: retrying will not help.
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith("could not start")) return failRunning(db, card.id, message.slice(0, 500));
    throw err;
  } finally {
    clearInterval(watcher);
    leaseSignal.removeEventListener("abort", onLease);
  }

  if (res.abortReason === SHUTDOWN) {
    // Leave the run as it is: the lease expires and the next worker resumes the session.
    return new Promise<never>(() => {});
  }
  await db.update(cards).set({ agentPid: null }).where(eq(cards.id, card.id));
  if (res.abortReason === LEASE_LOST) throw new RetryableError("lease lost while the agent ran");

  if (res.abortReason === CANCEL) {
    const [repo] = await db.select().from(repos).where(eq(repos.id, card.repoId));
    if (repo) await removeWorktree(repo.path, card.id).catch(() => {});
    return { outcome: "cancelled" };
  }
  if (res.stopReason === "time_budget" || res.abortReason === TIME_BUDGET) return failRunning(db, card.id, `time budget of ${card.maxMinutes} min exceeded`);
  if (res.stopReason === "cost_budget") {
    return failRunning(db, card.id, `cost budget of $${card.maxCostUsd.toFixed(2)} exceeded`);
  }
  if (!res.final) {
    // Died without finishing (crash, OOM, network): retry the step, resuming the session.
    throw new RetryableError(`agent exited (${res.exitCode ?? res.signal}) without a result`);
  }
  if (res.final.isError || res.exitCode !== 0) {
    return failRunning(db, card.id, `agent reported an error: ${res.final.summary}`.slice(0, 500));
  }
  return { outcome: "ok", summary: res.final.summary };
}

async function failRunning(db: Db, cardId: string, reason: string): Promise<AgentOutcome> {
  await transition(db, cardId, ["running"], "failed", { failureReason: reason, finishedAt: "now", agentPid: null }, { reason });
  return { outcome: "failed", reason };
}
