# Shipyard

A self-hosted task board where each card is a job for a coding agent (Claude Code or Codex).
Each card runs in its own git worktree, streams its progress live, survives server crashes,
and ends as a diff you approve or send back.

> Drop 5 tasks on a board, go to lunch, come back to 5 reviewed diffs — even if the server restarted.

Status: week 1 of 3. One card runs end to end: worktree → agent → live log → committed diff in
Needs review. Crash recovery (AgentOS), dependencies, budgets and the review screen come next.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Schema (Drizzle), worktree manager, agent runner, stream parsers, event store, worker |
| `packages/core/bin/fake-agent.mjs` | Speaks Claude Code's stream-json without spending tokens |
| `apps/server` | NestJS API + SSE; runs the worker in-process by default |
| `apps/web` | Next.js board |
| `fixtures/` | Sample agent output the parsers are tested against |

## Run it

Requirements: Node 20+, pnpm 10, Postgres 16 (Docker or local), `claude` and/or `codex` on PATH.

```bash
pnpm install
cp .env.example .env          # set DATABASE_URL
pnpm db:up                    # Postgres in Docker on :5433 (or point DATABASE_URL at your own)
pnpm dev:server               # API on :4100, applies migrations on start
pnpm dev:web                  # board on :3000
```

Add a local git repo in the header, create a card and watch its log.

Try it without spending tokens by pointing Claude Code at the fake agent:

```bash
SHIPYARD_CLAUDE_BIN=$PWD/packages/core/bin/fake-agent.mjs pnpm dev:server
```

A prompt can steer the fake agent: `[file:notes.md]` picks the file it edits, `[fake:loop]` never
finishes, `[fake:fail]` reports an error, `[fake:crash]` dies mid-run.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://shipyard:shipyard@localhost:5433/shipyard` | |
| `PORT` | `4100` | API port |
| `MAX_CONCURRENT_AGENTS` | `3` | Agents running at once |
| `SHIPYARD_EMBED_WORKER` | on | `0` to run no worker in the API process |
| `SHIPYARD_CLAUDE_PERMISSION_MODE` | `acceptEdits` | Edits allowed, shell commands not. `bypassPermissions` allows everything |
| `SHIPYARD_CLAUDE_BIN` / `SHIPYARD_CODEX_BIN` | `claude` / `codex` | Agent binaries |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4100` | API URL for the web app |

## Tests

```bash
pnpm test                                                   # Testcontainers Postgres (needs Docker)
TEST_DATABASE_URL=postgresql://localhost/postgres pnpm test # or a throwaway DB on your own server
```

## How a card runs (today)

1. The worker claims the oldest queued card with `FOR UPDATE SKIP LOCKED`.
2. `git worktree add .shipyard/<card-id> -b agent/<card-id> <base>` (idempotent, so a retry reuses it).
3. The agent runs headless in the worktree, in its own process group:
   `claude -p … --output-format stream-json --verbose` or `codex exec --json …`.
4. Each JSON line becomes a `card_events` row; batches are written every 100 ms and announced with
   `NOTIFY card_events`. The session id is saved as soon as it appears, so a retry can `--resume`.
5. On success the worktree is committed and the card moves to Needs review with its changed files.
6. Browsers follow `/cards/:id/events` over SSE; a reconnect sends `Last-Event-ID` and gets only
   the missed events.

On a clean shutdown, running agents get SIGINT (then SIGKILL after 10 s) and their cards go back
to Queued. A hard crash (`kill -9`) leaves cards in Running until week 2's AgentOS leases land.
