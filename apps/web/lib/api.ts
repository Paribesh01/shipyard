export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

export type CardStatus = "backlog" | "queued" | "running" | "needs_review" | "done" | "failed" | "cancelled";
export type AgentKind = "claude_code" | "codex";

export interface Repo {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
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
  failureReason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface CardEvent {
  seq: number;
  kind: "log" | "tool_call" | "file_change" | "status" | "cost";
  payload: Record<string, unknown>;
  at: string;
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

export const api = {
  repos: () => request<Repo[]>("/repos"),
  addRepo: (path: string) => request<Repo>("/repos", { method: "POST", body: JSON.stringify({ path }) }),
  cards: (repoId: string) => request<Card[]>(`/cards?repoId=${repoId}`),
  createCard: (input: {
    repoId: string;
    title: string;
    prompt: string;
    agent: AgentKind;
    baseBranch?: string;
    maxMinutes?: number;
    maxCostUsd?: number;
    queue?: boolean;
  }) => request<Card>("/cards", { method: "POST", body: JSON.stringify(input) }),
  queueCard: (id: string) => request<Card>(`/cards/${id}/queue`, { method: "POST" }),
};
