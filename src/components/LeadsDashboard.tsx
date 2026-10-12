"use client";

import { useCallback, useEffect, useState } from "react";
import { LEAD_STATUSES, LOCATION_TIERS, type Lead } from "@/lib/types";
import { AddLeadForm } from "./AddLeadForm";
import { api } from "./api";
import { LOCATION_TIER_LABELS } from "./format";
import { LeadCard } from "./LeadCard";
import { ScanPanel } from "./ScanPanel";
import { input, label } from "./ui";

interface Filters {
  status: string;
  minScore: string;
  service: string;
  locationTier: string;
  location: string;
  showNonLeads: boolean;
}

export function LeadsDashboard({
  services,
  defaultMinScore,
  scanIntervalMinutes,
}: {
  services: string[];
  defaultMinScore: number;
  scanIntervalMinutes: number | null;
}) {
  const [filters, setFilters] = useState<Filters>({
    status: "new",
    minScore: String(defaultMinScore),
    service: "",
    locationTier: "",
    location: "",
    showNonLeads: false,
  });
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (f: Filters) => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      status: f.status,
      minScore: f.minScore,
      service: f.service,
      locationTier: f.locationTier,
      location: f.location.trim(),
      legitimateOnly: String(!f.showNonLeads),
    });
    try {
      setLeads((await api.listLeads(params)).leads);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load leads");
    } finally {
      setLoading(false);
    }
  }, []);

  // Debounce so typing in the location box doesn't fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => load(filters), 250);
    return () => clearTimeout(timer);
  }, [filters, load]);

  const update = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const replaceLead = (lead: Lead) => setLeads((all) => all.map((l) => (l.id === lead.id ? lead : l)));

  return (
    <div className="space-y-6">
      <ScanPanel intervalMinutes={scanIntervalMinutes} onScanned={() => load(filters)} />
      <details className="group">
        <summary className="cursor-pointer text-sm font-medium text-stone-600 hover:text-stone-900">
          Add a post manually
        </summary>
        <div className="mt-3">
          <AddLeadForm onAdded={() => load(filters)} />
        </div>
      </details>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h1 className="text-lg font-semibold">Leads</h1>
          <span className="text-sm text-stone-500">{loading ? "Loading..." : `${leads.length} shown`}</span>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-3 rounded-lg border border-stone-200 bg-white p-3 sm:grid-cols-5">
          <div>
            <label className={label} htmlFor="f-status">Status</label>
            <select id="f-status" className={input} value={filters.status} onChange={(e) => update({ status: e.target.value })}>
              <option value="all">All</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="f-score">Min score</label>
            <input
              id="f-score"
              className={input}
              type="number"
              min={0}
              max={100}
              value={filters.minScore}
              onChange={(e) => update({ minScore: e.target.value })}
            />
          </div>
          <div>
            <label className={label} htmlFor="f-service">Service</label>
            <select id="f-service" className={input} value={filters.service} onChange={(e) => update({ service: e.target.value })}>
              <option value="">Any</option>
              {services.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="f-tier">Area</label>
            <select id="f-tier" className={input} value={filters.locationTier} onChange={(e) => update({ locationTier: e.target.value })}>
              <option value="">Any</option>
              {LOCATION_TIERS.map((t) => (
                <option key={t} value={t}>{LOCATION_TIER_LABELS[t]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="f-location">Location contains</label>
            <input
              id="f-location"
              className={input}
              placeholder="Provo"
              value={filters.location}
              onChange={(e) => update({ location: e.target.value })}
            />
          </div>
          <label className="col-span-2 flex items-center gap-2 text-xs text-stone-600 sm:col-span-5">
            <input
              type="checkbox"
              checked={filters.showNonLeads}
              onChange={(e) => update({ showNonLeads: e.target.checked })}
            />
            Show posts the AI judged not to be leads
          </label>
        </div>

        {error && <p className="mb-4 text-sm text-red-600">{error}</p>}

        <div className="space-y-3">
          {leads.map((lead) => (
            <LeadCard key={lead.id} lead={lead} onChange={replaceLead} />
          ))}
          {!loading && leads.length === 0 && !error && (
            <p className="rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
              No leads match these filters.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
