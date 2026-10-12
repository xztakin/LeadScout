"use client";

import { useState } from "react";
import { LEAD_STATUSES, type Lead, type LeadStatus } from "@/lib/types";
import { api } from "./api";
import { formatDate, formatEventDate, LOCATION_TIER_LABELS, scoreColor, STATUS_STYLES } from "./format";
import { ghostButton, input, label, primaryButton, secondaryButton } from "./ui";

// The next step(s) offered for each status. Any status can also be set from the dropdown.
const NEXT_ACTIONS: Record<LeadStatus, { status: LeadStatus; label: string }[]> = {
  new: [{ status: "responded", label: "Mark responded" }],
  responded: [
    { status: "replied", label: "They replied" },
    { status: "booked", label: "Booked" },
  ],
  replied: [{ status: "booked", label: "Booked" }],
  booked: [],
  dismissed: [{ status: "new", label: "Restore" }],
};

export function LeadCard({ lead, onChange }: { lead: Lead; onChange: (lead: Lead) => void }) {
  const [draft, setDraft] = useState(lead.ai_response ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [showNotes, setShowNotes] = useState(Boolean(lead.notes || lead.result));
  const [notes, setNotes] = useState(lead.notes ?? "");
  const [result, setResult] = useState(lead.result ?? "");

  async function run(action: string, fn: () => Promise<{ lead: Lead }>) {
    setBusy(action);
    setError(null);
    try {
      const { lead: updated } = await fn();
      onChange(updated);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(draft);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function saveDraft() {
    if (draft === (lead.ai_response ?? "")) return;
    await run("save", () => api.updateLead(lead.id, { ai_response: draft || null }));
  }

  async function regenerate() {
    const updated = await run("regenerate", () => api.regenerate(lead.id));
    if (updated) setDraft(updated.ai_response ?? "");
  }

  const setStatus = (status: LeadStatus) => run(status, () => api.updateLead(lead.id, { status }));
  const longPost = lead.post_text.length > 280;

  return (
    <article className={`rounded-lg border border-stone-200 bg-white p-4 shadow-sm ${lead.status === "dismissed" ? "opacity-60" : ""}`}>
      <div className="flex gap-4">
        <div
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg text-lg font-bold ${scoreColor(lead.lead_score)}`}
          title="Lead score"
        >
          {lead.lead_score}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="font-medium leading-snug">{lead.summary || "Untitled lead"}</h3>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLES[lead.status]}`}>
              {lead.status}
            </span>
          </div>

          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-500">
            {lead.service_category && <span className="font-medium text-rose-700">{lead.service_category}</span>}
            <span>
              {lead.location ?? "No location"}
              {lead.location_tier && ` · ${LOCATION_TIER_LABELS[lead.location_tier]}`}
            </span>
            {(lead.event_date_iso || lead.event_date) && (
              <span>
                Event: {lead.event_date_iso ? formatEventDate(lead.event_date_iso) : lead.event_date}
              </span>
            )}
            <span className="capitalize">
              {lead.source}
              {lead.source_channel && ` · ${lead.source_channel}`}
            </span>
            <span>Found {formatDate(lead.created_at)}</span>
            {!lead.is_legitimate && <span className="font-medium text-stone-700">Not a lead</span>}
          </div>

          <blockquote className="mt-3 border-l-2 border-stone-200 pl-3 text-sm whitespace-pre-line text-stone-700">
            {longPost && !expanded ? `${lead.post_text.slice(0, 280)}...` : lead.post_text}
            {longPost && (
              <button className="ml-1 text-xs text-rose-600 hover:underline" onClick={() => setExpanded(!expanded)}>
                {expanded ? "less" : "more"}
              </button>
            )}
          </blockquote>
          {lead.score_reason && <p className="mt-2 text-xs text-stone-500">Why: {lead.score_reason}</p>}

          <div className="mt-4">
            <label className={label} htmlFor={`response-${lead.id}`}>
              {lead.post_kind === "listing" ? "Suggested inquiry message" : "Suggested response"}
            </label>
            <textarea
              id={`response-${lead.id}`}
              className={`${input} min-h-20`}
              value={draft}
              placeholder="No response yet. Click Generate response."
              onChange={(e) => setDraft(e.target.value)}
              onBlur={saveDraft}
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button className={primaryButton} onClick={copy} disabled={!draft}>
              {copied ? "Copied" : lead.post_kind === "listing" ? "Copy message" : "Copy response"}
            </button>
            {lead.url && (
              <a className={secondaryButton} href={lead.url} target="_blank" rel="noopener noreferrer">
                {lead.post_kind === "listing" ? "Open listing ↗" : "Open post ↗"}
              </a>
            )}
            <button className={secondaryButton} onClick={regenerate} disabled={busy !== null}>
              {busy === "regenerate" ? "Writing..." : lead.ai_response ? "Regenerate" : "Generate response"}
            </button>

            <span className="mx-1 hidden h-5 w-px bg-stone-200 sm:block" />

            {NEXT_ACTIONS[lead.status].map((action) => (
              <button
                key={action.status}
                className={secondaryButton}
                onClick={() => setStatus(action.status)}
                disabled={busy !== null}
              >
                {action.label}
              </button>
            ))}
            {lead.status !== "dismissed" && lead.status !== "booked" && (
              <button className={ghostButton} onClick={() => setStatus("dismissed")} disabled={busy !== null}>
                Dismiss
              </button>
            )}
            <select
              aria-label="Status"
              className="rounded-md border border-stone-200 bg-white px-2 py-1.5 text-xs text-stone-600"
              value={lead.status}
              onChange={(e) => setStatus(e.target.value as LeadStatus)}
              disabled={busy !== null}
            >
              {LEAD_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status[0].toUpperCase() + status.slice(1)}
                </option>
              ))}
            </select>
            <button className={ghostButton} onClick={() => setShowNotes(!showNotes)}>
              {showNotes ? "Hide notes" : "Notes"}
            </button>
          </div>

          {showNotes && (
            <div className="mt-3 grid gap-3 rounded-md bg-stone-50 p-3 sm:grid-cols-2">
              <div>
                <label className={label} htmlFor={`result-${lead.id}`}>Result</label>
                <input
                  id={`result-${lead.id}`}
                  className={input}
                  placeholder="e.g. Booked bridal trial, $250"
                  value={result}
                  onChange={(e) => setResult(e.target.value)}
                />
              </div>
              <div>
                <label className={label} htmlFor={`notes-${lead.id}`}>Notes</label>
                <textarea
                  id={`notes-${lead.id}`}
                  className={`${input} min-h-10`}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  className={secondaryButton}
                  disabled={busy !== null || (notes === (lead.notes ?? "") && result === (lead.result ?? ""))}
                  onClick={() => run("notes", () => api.updateLead(lead.id, { notes: notes || null, result: result || null }))}
                >
                  {busy === "notes" ? "Saving..." : "Save notes"}
                </button>
              </div>
            </div>
          )}

          {(lead.responded_at || lead.booked_at) && (
            <p className="mt-3 text-xs text-stone-400">
              {lead.responded_at && `Responded ${formatDate(lead.responded_at)}`}
              {lead.replied_at && ` · Replied ${formatDate(lead.replied_at)}`}
              {lead.booked_at && ` · Booked ${formatDate(lead.booked_at)}`}
            </p>
          )}
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </div>
      </div>
    </article>
  );
}
