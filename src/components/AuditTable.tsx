"use client";

import { useCallback, useEffect, useState } from "react";
import type { AuditRow } from "@/lib/db/audit";
import { formatDate } from "./format";
import { ghostButton, input, label, secondaryButton } from "./ui";

interface AuditResponse {
  total: number;
  counts: { analyzed: number; leads: number; notLeads: number; reviewed: number; correct: number; wrong: number };
  channels: { channel: string; n: number }[];
  rows: AuditRow[];
}

interface Filters {
  decision: string;
  review: string;
  channel: string;
  q: string;
  sort: string;
}

const PAGE = 50;

const ROLE_LABELS: Record<string, string> = {
  seeking_service: "Looking for a service",
  offering_service: "Advertising their own services",
  other: "Other (not a request)",
};

function Evidence({ name, value }: { name: string; value: React.ReactNode }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-2 py-0.5">
      <dt className="text-stone-500">{name}</dt>
      <dd className="text-stone-800">{value}</dd>
    </div>
  );
}

function AuditItem({ row, onChange }: { row: AuditRow; onChange: (row: AuditRow) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function review(value: "correct" | "wrong" | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/audit/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ review: value }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to save");
      const lead = body.lead;
      onChange({ ...row, review: lead.review, reviewed_at: lead.reviewed_at, is_legitimate: lead.is_legitimate, lead_score: lead.lead_score, status: lead.status });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setBusy(false);
    }
  }

  const e = row.evidence;
  const decisionStyle = row.is_legitimate ? "bg-emerald-600 text-white" : "bg-stone-200 text-stone-600";
  const reviewStyle =
    row.review === "correct" ? "border-l-emerald-400" : row.review === "wrong" ? "border-l-amber-400" : "border-l-transparent";

  return (
    <article className={`rounded-lg border border-l-4 border-stone-200 bg-white p-3 shadow-sm ${reviewStyle}`}>
      <div className="flex gap-3">
        <div className={`flex h-10 w-14 shrink-0 flex-col items-center justify-center rounded-md text-xs font-semibold ${decisionStyle}`}>
          <span>{row.is_legitimate ? "LEAD" : "NOT"}</span>
          <span className="text-sm">{row.lead_score}</span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="font-medium leading-snug">{row.summary || row.post_text.slice(0, 100)}</p>
            <span className="text-xs text-stone-400">
              {row.source_channel ?? row.source} · {formatDate(row.posted_at ?? row.created_at)}
            </span>
          </div>
          <blockquote className="mt-2 border-l-2 border-stone-300 pl-3 text-sm break-words whitespace-pre-line text-stone-800">
            {row.post_text}
          </blockquote>
          <p className="mt-2 text-xs text-stone-600">
            <span className="font-medium text-stone-500">Why: </span>
            {row.score_reason}
          </p>
          {row.review === "wrong" && (
            <p className="mt-1 text-xs font-medium text-amber-700">
              You corrected this: the AI said {row.ai_decision ? "lead" : "not a lead"}.
            </p>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {row.review === null ? (
              <>
                <button className={secondaryButton} disabled={busy} onClick={() => review("correct")}>
                  ✓ Correct
                </button>
                <button className={secondaryButton} disabled={busy} onClick={() => review("wrong")}>
                  ✗ Wrong: {row.is_legitimate ? "not a lead" : "it's a lead"}
                </button>
              </>
            ) : (
              <>
                <span className={`text-xs font-medium ${row.review === "correct" ? "text-emerald-700" : "text-amber-700"}`}>
                  Reviewed: {row.review === "correct" ? "AI was right" : "AI was wrong"}
                </span>
                <button className={ghostButton} disabled={busy} onClick={() => review(null)}>
                  Undo
                </button>
              </>
            )}
            <button className={ghostButton} onClick={() => setOpen(!open)}>
              {open ? "Hide AI evidence" : "AI evidence"}
            </button>
            {row.url && (
              <a className={ghostButton} href={row.url} target="_blank" rel="noopener noreferrer">
                Open post ↗
              </a>
            )}
            {error && <span className="text-xs text-red-600">{error}</span>}
          </div>

          {open && (
            <div className="mt-3 space-y-2 rounded-md bg-stone-50 p-3 text-xs">
              <dl>
                <Evidence name="Who wrote it" value={e.author_role ? ROLE_LABELS[e.author_role] ?? e.author_role : undefined} />
                <Evidence name="Intent" value={e.intent?.replace(/_/g, " ")} />
                <Evidence
                  name="Hiring hair/makeup?"
                  value={e.hiring_for_hair_or_makeup === undefined ? undefined : e.hiring_for_hair_or_makeup ? "Yes" : "No"}
                />
                <Evidence name="Hair/makeup quote" value={e.hair_makeup_quote ? `"${e.hair_makeup_quote}"` : e.hiring_for_hair_or_makeup !== undefined ? "none" : undefined} />
                <Evidence name="Request quote" value={e.request_quote ? `"${e.request_quote}"` : undefined} />
                <Evidence name="Advertising quote" value={e.offer_quote ? `"${e.offer_quote}"` : undefined} />
                <Evidence name="Service" value={row.service_category} />
                <Evidence name="Location" value={row.location ? `${row.location}${row.location_tier ? ` (${row.location_tier.replace("_", " ")})` : ""}` : undefined} />
                <Evidence name="Event date" value={row.event_date_iso ?? row.event_date} />
                <Evidence name="Status" value={row.status} />
                <Evidence name="Analyzed" value={`${formatDate(row.created_at)}${row.model ? ` by ${row.model}` : ""}`} />
                <Evidence name="Suggested reply" value={row.ai_response} />
              </dl>
              {e.author_role === undefined && (
                <p className="text-stone-400">Analyzed before LeadScout recorded the AI&apos;s evidence; only the decision and reason are available.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function AuditTable() {
  const [filters, setFilters] = useState<Filters>({ decision: "all", review: "all", channel: "", q: "", sort: "newest" });
  const [data, setData] = useState<AuditResponse | null>(null);
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (f: Filters, offset: number) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ ...f, limit: String(PAGE), offset: String(offset) });
      const res = await fetch(`/api/audit?${params}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to load");
      setData(body);
      setRows((prev) => (offset === 0 ? body.rows : [...prev, ...body.rows]));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  // After a review, refresh the counts without reloading (and losing) the rows already shown.
  const refreshCounts = useCallback(async (f: Filters) => {
    const params = new URLSearchParams({ ...f, limit: "1", offset: "0" });
    const res = await fetch(`/api/audit?${params}`);
    if (!res.ok) return;
    const body: AuditResponse = await res.json();
    setData((prev) => (prev ? { ...prev, total: body.total, counts: body.counts, channels: body.channels } : body));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => load(filters, 0), 250);
    return () => clearTimeout(timer);
  }, [filters, load]);

  const update = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const c = data?.counts;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Audit</h1>
        <p className="text-sm text-stone-500">
          Every post the AI has judged. Mark each decision correct or wrong; marking it wrong also flips it between lead and not a lead.
        </p>
      </div>

      {c && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            ["Analyzed", c.analyzed],
            ["Leads", c.leads],
            ["Not leads", c.notLeads],
            ["Reviewed", `${c.reviewed} (${c.analyzed ? Math.round((c.reviewed / c.analyzed) * 100) : 0}%)`],
            ["AI accuracy", c.reviewed ? `${Math.round((c.correct / c.reviewed) * 100)}% (${c.wrong} wrong)` : "—"],
          ].map(([name, value]) => (
            <div key={name} className="rounded-lg border border-stone-200 bg-white p-3">
              <div className="text-xs text-stone-500">{name}</div>
              <div className="text-lg font-semibold tabular-nums">{value}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 rounded-lg border border-stone-200 bg-white p-3 sm:grid-cols-5">
        <div>
          <label className={label} htmlFor="a-decision">Decision</label>
          <select id="a-decision" className={input} value={filters.decision} onChange={(e) => update({ decision: e.target.value })}>
            <option value="all">All</option>
            <option value="lead">Leads</option>
            <option value="not">Not leads</option>
          </select>
        </div>
        <div>
          <label className={label} htmlFor="a-review">Review</label>
          <select id="a-review" className={input} value={filters.review} onChange={(e) => update({ review: e.target.value })}>
            <option value="all">All</option>
            <option value="unreviewed">Not reviewed yet</option>
            <option value="correct">AI was right</option>
            <option value="wrong">AI was wrong</option>
          </select>
        </div>
        <div>
          <label className={label} htmlFor="a-channel">Group / source</label>
          <select id="a-channel" className={input} value={filters.channel} onChange={(e) => update({ channel: e.target.value })}>
            <option value="">All</option>
            {data?.channels.map((ch) => (
              <option key={ch.channel} value={ch.channel}>
                {ch.channel} ({ch.n})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="a-q">Search</label>
          <input id="a-q" className={input} placeholder="makeup, Lehi…" value={filters.q} onChange={(e) => update({ q: e.target.value })} />
        </div>
        <div>
          <label className={label} htmlFor="a-sort">Sort</label>
          <select id="a-sort" className={input} value={filters.sort} onChange={(e) => update({ sort: e.target.value })}>
            <option value="newest">Newest first</option>
            <option value="score">Highest score</option>
          </select>
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <p className="text-xs text-stone-500">{data ? `${data.total} matching post(s)` : ""}</p>

      <div className="space-y-2">
        {rows.map((row) => (
          <AuditItem
            key={row.id}
            row={row}
            onChange={(updated) => {
              setRows((all) => all.map((r) => (r.id === updated.id ? updated : r)));
              refreshCounts(filters).catch(() => {});
            }}
          />
        ))}
      </div>

      {data && rows.length < data.total && (
        <button className={secondaryButton} disabled={loading} onClick={() => load(filters, rows.length)}>
          {loading ? "Loading…" : `Show more (${data.total - rows.length} left)`}
        </button>
      )}
      {!loading && rows.length === 0 && (
        <p className="rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">No posts match these filters.</p>
      )}
    </div>
  );
}
