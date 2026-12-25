export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

export type CardStatus = "backlog" | "queued" | "running" | "needs_review" | "done" | "failed" | "cancelled";
export type AgentKind = "claude_code" | "codex";
export type AgentActivity = "thinking" | "reading" | "writing" | "running" | "talking";

export const COLUMNS: { status: CardStatus; label: string }[] = [
  { status: "backlog", label: "Backlog" },
  { status: "queued", label: "Queued" },
  { status: "running", label: "Running" },
  { status: "needs_review", label: "Needs review" },
  { status: "done", label: "Done" },
  { status: "failed", label: "Failed" },
];

export interface Repo {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
  /** "owner/name" when cloned from GitHub: approving opens a pull request. */
  github: string | null;
}

export interface GitHubStatus {
  connected: boolean;
  login?: string;
  /** app: signed in here; env: GITHUB_TOKEN; gh: the gh CLI's login. */
  source?: "option" | "app" | "env" | "gh";
  error?: string;
  /** "Sign in with GitHub" is set up. */
  canSignIn?: boolean;
}

export interface ToolCheck {
  installed: boolean;
  version: string | null;
  loggedIn?: boolean | null;
  authMethod?: string | null;
  problem?: string;
}

export interface SystemCheck {
  ok: boolean;
  git: ToolCheck;
  claude: ToolCheck;
  codex: ToolCheck;
}

export type GitHubLogin =
  | { state: "idle" }
  | { state: "pending"; userCode: string; verificationUri: string; expiresAt: number }
  | { state: "done"; login: string }
  | { state: "failed"; error: string };

export interface GitHubRepo {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  pushedAt: string | null;
}

export interface Card {
  id: string;
  repoId: string;
  title: string;
  prompt: string;
  agent: AgentKind;
  baseBranch: string;
  status: CardStatus;
  branch: string | null;
  maxMinutes: number;
  maxCostUsd: number;
  costUsd: number;
  attempt: number;
  summary: string | null;
  feedback: string | null;
  conflictFiles: string[] | null;
  failureReason: string | null;
  prNumber: number | null;
  prUrl: string | null;
  prState: "open" | "merged" | "closed" | null;
  agentPid: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  dependsOn: string[];
  /** What a running agent is doing right now. */
  activity?: AgentActivity | null;
}

export interface CardEvent {
  seq: number;
  kind: "log" | "tool_call" | "file_change" | "status" | "cost";
  payload: Record<string, unknown>;
  at: string;
}

export interface CardDiff {
  base: string;
  branch: string | null;
  files: { status: string; path: string }[];
  diff: string;
  gone?: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const issues = body?.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join(", ");
    throw new Error(issues || body?.message || `${res.status} ${res.statusText}`);
  }
  return body as T;
}

const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  repos: () => request<Repo[]>("/repos"),
  addRepo: (path: string) => post<Repo>("/repos", { path }),
  addGitHubRepo: (fullName: string) => post<Repo>("/repos", { github: fullName }),
  githubStatus: () => request<GitHubStatus>("/github/status"),
  githubRepos: () => request<GitHubRepo[]>("/github/repos"),
  systemCheck: () => request<SystemCheck>("/system/check"),
  githubStartLogin: () => post<GitHubLogin>("/github/login"),
  githubLogin: () => request<GitHubLogin>("/github/login"),
  githubLogout: () => request<GitHubStatus>("/github/login", { method: "DELETE" }),
  cards: (repoId: string) => request<Card[]>(`/cards?repoId=${repoId}`),
  card: (id: string) => request<Card>(`/cards/${id}`),
  diff: (id: string) => request<CardDiff>(`/cards/${id}/diff`),
  createCard: (input: {
    repoId: string;
    title: string;
    prompt: string;
    agent: AgentKind;
    baseBranch?: string;
    maxMinutes?: number;
    maxCostUsd?: number;
    dependsOn?: string[];
    queue?: boolean;
  }) => post<Card>("/cards", input),
  move: (id: string, to: "backlog" | "queued" | "cancelled") => post<Card>(`/cards/${id}/move`, { to }),
  cancel: (id: string) => post<Card>(`/cards/${id}/cancel`),
  retry: (id: string) => post<Card>(`/cards/${id}/retry`),
  approve: (id: string) => post<Card>(`/cards/${id}/approve`),
  sendBack: (id: string, comment: string) => post<Card>(`/cards/${id}/send-back`, { comment }),
};

/** Where a drag from `from` to `to` is allowed, and what it does. */
export function dropAction(from: CardStatus, to: CardStatus): "queued" | "backlog" | "cancelled" | null {
  if (from === to) return null;
  if (to === "queued" && (from === "backlog" || from === "failed" || from === "cancelled")) return "queued";
  if (to === "backlog" && from === "queued") return "backlog";
  if (to === "failed" && ["backlog", "queued", "running", "needs_review"].includes(from)) return "cancelled";
  return null;
}
