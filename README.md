# Shipyard

A self-hosted task board where each card is a job for a coding agent (Claude Code or Codex).
Each card runs in its own git worktree, streams its log live, survives server crashes, and ends
as a diff you approve or send back.

> Drop 5 tasks on a board, go to lunch, come back to 5 reviewed diffs, even if the server restarted.

![The board](docs/board.png)

<!-- docs/demo.gif: 30 seconds of dragging cards to Queued, the live log, and an approve. -->

## Desktop app

Shipyard also runs as a desktop app (Electron). It has its own built-in database, so there is
nothing to set up. You need Claude Code installed and logged in, and git.

```bash
pnpm install
pnpm dev:desktop
```

This builds everything and opens the app. In the app:
- **The board is served from the app's own local server**, on a random port that only this
  computer can reach.
- **Data lives in the app-data folder:** `~/Library/Application Support/Shipyard` on macOS. That
  holds the database in `pg/`, GitHub clones in `repos/`, and logs in `logs/`.
- **Sign in with GitHub** stores its token encrypted with the OS keychain.
- **Closing the window keeps agents working** (on macOS). Quitting stops them, and their cards
  resume on the next launch.
- **Your shell's PATH is loaded**, so `claude`, `gh` and Homebrew tools are found even when the app
  is opened from the Dock.
- **A banner on the board** says what's missing (git, Claude Code, or a Claude login) and how to
  fix it.

To build an installer:

```bash
pnpm --filter @shipyard/desktop package       # release/Shipyard-<version>-arm64.dmg and .zip
pnpm --filter @shipyard/desktop package:dir   # just Shipyard.app, quicker
```

Packaging works like this:
- **One bundle:** the main process, server and core are bundled into one file.
- **Postgres stays separate.** Its native binaries are the only packages left unbundled, and
  duplicate library copies are replaced with symlinks (a ~400 MB app, about half of it Electron).
- **The build is for the machine you build on** (Apple Silicon here).
- **It's unsigned unless a Developer ID certificate is available** (`CSC_LINK` / `CSC_NAME`).
  Without one, people open it the first time with right-click → Open. Notarization isn't set up
  yet.

## Quick start

```bash
docker compose up --build
```

Open http://localhost:3000. This starts in **demo mode**:
- The agents are a fake agent that edits files and costs nothing.
- A demo repo is created in `./.shipyard-demo/shipyard-demo` and is already on the board.
- Click **New card**, type a title and a prompt, and pick **Create and queue**.

To use real agents on your GitHub repos:

```bash
SHIPYARD_DEMO=0 GITHUB_TOKEN=ghp_... ANTHROPIC_API_KEY=sk-ant-... docker compose up --build
```

Click **Add repo** and pick one from the **GitHub** tab (see [GitHub](#github)). To use real
agents on local checkouts instead:

```bash
SHIPYARD_DEMO=0 SHIPYARD_REPOS=$HOME/code ANTHROPIC_API_KEY=sk-ant-... docker compose up --build
```

`SHIPYARD_REPOS` is mounted at the same absolute path inside the container, so you add a repo in
the header by its normal path, e.g. `/Users/you/code/my-app`. Instead of an API key you can pass
`CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`). For Codex, build with `INSTALL_CODEX=1`
and set `OPENAI_API_KEY`.

The server runs as root by default. On Linux, set `SHIPYARD_UID=$(id -u) SHIPYARD_GID=$(id -g)`
so the worktrees and commits it writes in your repos are owned by you.

## The board

| Column | What happens there |
| --- | --- |
| Backlog | Drafts. Drag to **Queued** to start. |
| Queued | Waiting for a free agent slot (`MAX_CONCURRENT_AGENTS`) and for the cards it depends on. |
| Running | The agent works in `.shipyard/<card>` on branch `agent/<card>`. Pulsing dot, elapsed time, cost. |
| Needs review | The work is committed. Open **Review diff**: Approve merges (or opens a PR for a GitHub repo), Send back re-queues with your note. |
| Done | Rebased onto the base branch and fast-forwarded, or the PR was merged on GitHub. The worktree and branch are removed. |
| Failed | Errors, budget stops and cancellations. Drag back to **Queued** to retry. |

Each card has a little character that acts out what its agent is doing: **Pip** (Claude Code) and
**Bolt** (Codex). They doze in the queue, sway while thinking, scan a page while reading, scribble
while editing files, and jitter next to a terminal while running a command. They chatter while
explaining, wave when a diff is ready for review, jump when it's merged, and sweat when something
fails. The action comes live from the agent's event stream. With reduced motion turned on, they
hold still.

Drag a running or queued card onto Failed to cancel it. Click any card for its live log, the files
it changed, and time and cost budget bars.

![Review screen with a conflict](docs/review.png)

On the review screen, approving runs `git rebase <base>`. If the rebase conflicts, nothing is
merged: the card gets a **conflict** badge listing the files. Sending it back tells the agent which
files conflict, so it can rebase and resolve them.

## GitHub

Connect GitHub and you can add repos straight from your account: **Add repo → GitHub** lists
your repos, and picking one clones it (a bare clone in `~/.shipyard/repos/<owner>/<name>.git`, or
`./.shipyard-data` in Docker).

Shipyard looks for a token in this order:
1. **Sign in with GitHub** in the Add repo dialog. You enter a short code on github.com (GitHub's
   device flow) and the token is kept in `~/.shipyard/github-token`, readable only by you. This
   needs `GITHUB_CLIENT_ID`: register an OAuth app at github.com/settings/developers, tick
   **Enable Device Flow**, and copy its client ID (no secret needed).
2. `GITHUB_TOKEN` (or `GH_TOKEN`). Use a fine-grained token with **Contents: read and write** and
   **Pull requests: read and write** on the repos you want, or a classic token with `repo`.
3. Your `gh` CLI login (`gh auth login`). This only works when the server runs on your machine,
   not in Docker.

For a GitHub repo, cards work like this:
- Each card starts from GitHub's latest base branch.
- **Approve** rebases the branch onto GitHub's latest base, pushes `agent/<card>`, and opens a pull
  request with the prompt, the agent's summary and the files changed. The card stays in Needs
  review with a **PR open** badge.
- **Merge the PR on GitHub** and the card moves to Done within `SHIPYARD_PR_POLL_MS` (30 s); its
  worktree and local branch are removed. Close it without merging and the card fails, so Retry can
  have another go and open a new PR.
- **Send back** still works while the PR is open: the agent picks up your note, and the next
  approve pushes to the same PR.

The token is passed to git through an HTTP header in the environment, so it never lands in
`.git/config` or a process list. Repos added by local path keep merging locally.

## How it works

```mermaid
flowchart LR
  B[Browser] -- REST --> API
  B -. "SSE (Last-Event-ID)" .-> API
  subgraph Server process
    API[NestJS API]
    S[Scheduler]
    W[AgentOS worker]
  end
  API <-- "LISTEN / NOTIFY" --> PG[(Postgres)]
  S -- "FOR UPDATE SKIP LOCKED" --> PG
  W -- "leases, step results, card_events" --> PG
  W -- spawns --> A["claude -p / codex exec<br/>in .shipyard/&lt;card&gt;"]
  A -- "stream-json" --> W
  W -- "worktree, commit, rebase, fast-forward" --> R[(Your git repo)]
```

Postgres is the only thing holding state. The API, the scheduler and the worker share one process
by default (`SHIPYARD_EMBED_WORKER=0` plus `pnpm --filter @shipyard/server worker` splits them).

**Scheduler.** Each tick takes an advisory lock and counts running cards. It picks queued cards
with no unfinished dependencies (`FOR UPDATE SKIP LOCKED`), marks them running and creates a
durable run for each, all in one transaction.

**A card is an [AgentOS](https://www.npmjs.com/package/@paribeshn/agentos-worker) workflow:**

```
prepare-worktree → run-agent → collect-diff → wait for review ─┬─ approve → merge (once) → cleanup
                                                               └─ send back → new attempt, same session
```

- Each step's result is stored. After a crash, a new worker replays the finished steps from the
  database and continues at the first unfinished one.
- **run-agent** spawns the agent in its own process group and turns each JSON line into a
  `card_events` row. Rows are batched every 100 ms and announced with `NOTIFY`. The agent's session
  id is saved as soon as it appears, so a resumed step continues the same conversation with
  `--resume`.
- **merge** runs once, under a per-repo advisory lock. It rebases onto the latest base and
  fast-forwards, and marks the card done in the same transaction that records the merge as
  processed. A crash mid-merge cannot merge twice.
- **Browsers** follow `/cards/:id/events` and `/board/events`. A reconnect sends `Last-Event-ID`
  and gets only the events it missed.

**Budgets.** Each card has a time budget and a cost budget. Cost is computed from token usage and
built-in per-model prices (see `SHIPYARD_PRICES`), so a card is stopped as soon as it goes over,
not when the run ends. A watcher stops the agent when the card is cancelled or runs out of time.

## Crash safety

Every running card holds a lease (15 s by default) that its worker keeps renewing. If the server
dies, nobody renews it. When the lease expires, the next worker:

1. kills the old agent if it is still running (its pid is on the card, and it is killed only if
   that process still runs in the card's worktree, since pids get reused)
2. replays the finished steps
3. resumes the agent's session with "You were interrupted. Continue the task…"

Each step's work is idempotent: the worktree is reused, commits are made once, and merge is
recorded exactly once.

**Try it.** With the Docker setup running, queue three or four cards and, while they run:

```bash
docker compose kill -s SIGKILL server   # no shutdown hooks, no cleanup
docker compose up -d server
```

About 15 seconds later the cards are running again. Each card's log shows a second
`agent_started` with the same session, and every card still ends in Needs review exactly once.
Approve them all, kill the server again mid-merge, and restart it. Each change lands on `main`
exactly once.

`packages/core/test/crash.test.ts` automates this with 5 cards per round:
- It runs the runtime as a child process and `kill -9`s it while the agents run. It restarts the
  runtime, approves everything, `kill -9`s it again mid-merge, and restarts it once more.
- It then checks there is one done event per card, one merge record per card, each commit
  subject on `main` exactly once, and no agent processes left alive.

```bash
CRASH_ROUNDS=10 TEST_DATABASE_URL=postgresql://localhost/postgres pnpm --filter @shipyard/core exec vitest run test/crash.test.ts
```

It passes 10 out of 10 rounds.

## Local development

Requirements: Node 20+, pnpm 10, and `claude` and/or `codex` on PATH. No Postgres needed:

```bash
pnpm install
pnpm dev:local                # API on :4100 with a built-in Postgres in ~/.shipyard/pg
pnpm dev:web                  # board on :3000
```

To use your own Postgres (16+) instead:

```bash
cp .env.example .env          # set DATABASE_URL
pnpm db:up                    # Postgres in Docker on :5433 (or point DATABASE_URL at your own)
pnpm dev:server               # API on :4100, applies migrations on start
```

To skip spending tokens, point Claude Code at the fake agent:

```bash
SHIPYARD_CLAUDE_BIN=$PWD/packages/core/bin/fake-agent.mjs pnpm dev:server
```

Prompts can steer the fake agent:

| In the prompt | Effect |
| --- | --- |
| `[file:notes.md]` | The file it edits |
| `[fake:loop]` | Never finishes |
| `[fake:fail]` | Reports an error |
| `[fake:crash]` | Dies mid-run |
| `[model:claude-opus-5-5] [tokens:1000]` | The usage it reports, to exercise cost budgets |

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | `postgresql://shipyard:shipyard@localhost:5433/shipyard` | |
| `SHIPYARD_DB` | none | `embedded`: run a built-in Postgres in `SHIPYARD_DATA_DIR/pg` instead of `DATABASE_URL` |
| `PORT` | `4100` | API port |
| `CORS_ORIGIN` | `http://localhost:3000` | Comma-separated origins allowed to call the API |
| `MAX_CONCURRENT_AGENTS` | `3` | Agents running at once, across all repos |
| `SHIPYARD_LEASE_MS` | `15000` | How long after a crash a running card is picked up again |
| `SHIPYARD_EMBED_WORKER` | on | `0` to run the worker as its own process |
| `SHIPYARD_CLAUDE_PERMISSION_MODE` | `acceptEdits` | Edits allowed, shell commands not. `bypassPermissions` allows everything |
| `SHIPYARD_CLAUDE_BIN` / `SHIPYARD_CODEX_BIN` | `claude` / `codex` | Agent binaries |
| `SHIPYARD_PRICES` | built in | JSON per model id prefix: `{"claude-opus-5-5":{"input":4,"output":20,"cacheRead":0.2}}`, USD per million tokens |
| `SHIPYARD_CODEX_PRICE` | none | `{"input":..,"cachedInput":..,"output":..}`. Without it, Codex cards report tokens but no cost |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4100` | API URL the browser uses (build time) |
| `SHIPYARD_DEMO` | `1` in Docker | Fake agents and a demo repo |
| `SHIPYARD_REPOS` | none | Docker only: host folder with your repos, mounted at the same path |
| `GITHUB_TOKEN` / `GH_TOKEN` | `gh auth token` | Token for listing, cloning and pushing repos and opening PRs |
| `GITHUB_CLIENT_ID` | none | OAuth app client ID for **Sign in with GitHub** (device flow) |
| `GITHUB_API_URL` / `GITHUB_WEB_URL` | `https://api.github.com` / `https://github.com` | For GitHub Enterprise |
| `SHIPYARD_GH_CLI` | on | `0` to ignore the `gh` CLI's login |
| `SHIPYARD_DATA_DIR` | `~/.shipyard` | Where GitHub repos are cloned |
| `SHIPYARD_PR_POLL_MS` | `30000` | How often open PRs are checked for a merge |

## Tests

```bash
pnpm test                                                   # Testcontainers Postgres (needs Docker)
TEST_DATABASE_URL=postgresql://localhost/postgres pnpm test # or throwaway databases on your own server
```

The tests cover:
- **Worktrees, parsers, pricing and the agent runner:** real processes and real git.
- **Durable runs:** merge exactly once, send back, the concurrency limit, dependencies, cancel and
  retry, conflicts, both budgets, and agents that cannot start.
- **GitHub:** cloning, PRs opened on approve and reused after a send back, and merged or closed
  PRs, against a fake GitHub API and a local bare "origin" repo.
- **The crash test** above.

## Layout

| Path | What |
| --- | --- |
| `packages/core` | Schema and migrations (Drizzle), worktrees, agent runner and parsers, pricing, scheduler, card workflow |
| `packages/core/bin/fake-agent.mjs` | Speaks Claude Code's stream-json without spending tokens |
| `apps/server` | NestJS API and SSE. Runs the scheduler and the worker in-process by default |
| `apps/web` | Next.js board, card panel and review screen (shadcn/ui, dnd-kit, react-diff-view) |
| `fixtures/` | Sample agent output the parsers are tested against |

## Limits

- **Single host.** Repos are paths on disk (GitHub repos are cloned there), so the worker must run
  on the machine (or in the container) that holds them. Several workers can share one database,
  but every worker has to see the same paths.
- **GitHub merges happen on GitHub.** Shipyard opens the PR and watches it. It does not read CI
  status or review comments, and cancelling a card leaves its PR open.
- **Codex.** The Codex stream format is parsed from a hand-written fixture, and its `resume` form
  has not been run against a real Codex yet.
- **Agent permissions.** Agents can edit files in their worktree but cannot run shell commands
  unless you set `SHIPYARD_CLAUDE_PERMISSION_MODE=bypassPermissions`. That setting gives the agent
  your user's full access, so use it in a container.
