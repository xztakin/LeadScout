import type { Lead } from "@/lib/types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export type IngestResult =
  | { status: "created"; lead: Lead }
  | { status: "duplicate"; lead: Lead | null }
  | { status: "error"; error: string };

export const api = {
  listLeads: (params: URLSearchParams) => request<{ leads: Lead[] }>(`/api/leads?${params}`),
  ingest: (sourceId: string, input: unknown) =>
    request<{ results: IngestResult[] }>("/api/leads", { method: "POST", body: JSON.stringify({ sourceId, input }) }),
  updateLead: (id: string, patch: Partial<Pick<Lead, "status" | "notes" | "result" | "ai_response">>) =>
    request<{ lead: Lead }>(`/api/leads/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  regenerate: (id: string) => request<{ lead: Lead }>(`/api/leads/${id}/regenerate`, { method: "POST" }),
};
