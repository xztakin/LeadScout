"use client";

import { useState } from "react";
import type { BusinessSettings } from "@/lib/types";
import { input, label, primaryButton } from "./ui";

const toLines = (list: string[]) => list.join("\n");
// URLs can contain commas, so URL lists are split on newlines only.
const fromLines = (text: string, newlinesOnly = false) =>
  text
    .split(newlinesOnly ? /\n/ : /[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);

export function SettingsForm({ initial }: { initial: BusinessSettings }) {
  const [form, setForm] = useState({
    business_name: initial.business_name,
    website: initial.website ?? "",
    business_type: initial.business_type ?? "",
    home_location: initial.home_location ?? "",
    service_radius_miles: String(initial.service_radius_miles),
    travel_radius_miles: String(initial.travel_radius_miles ?? 0),
    priority_locations: toLines(initial.priority_locations),
    services_offered: toLines(initial.services_offered),
    business_description: initial.business_description ?? "",
    response_style: initial.response_style ?? "",
    min_lead_score: String(initial.min_lead_score),
    notify_threshold: String(initial.notify_threshold),
    lead_rules: initial.lead_rules ?? "",
    scan_keywords: toLines(initial.scan_keywords),
    reddit_subreddits: toLines(initial.reddit_subreddits),
    rss_feeds: toLines(initial.rss_feeds),
    job_search_terms: toLines(initial.job_search_terms),
    job_search_location: initial.job_search_location ?? "",
    facebook_groups: toLines(initial.facebook_groups),
  });
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const field = (name: keyof typeof form) => ({
    id: name,
    value: form[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [name]: e.target.value })),
  });

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          service_radius_miles: Number(form.service_radius_miles),
          travel_radius_miles: Number(form.travel_radius_miles),
          min_lead_score: Number(form.min_lead_score),
          notify_threshold: Number(form.notify_threshold),
          priority_locations: fromLines(form.priority_locations),
          services_offered: fromLines(form.services_offered),
          scan_keywords: fromLines(form.scan_keywords),
          reddit_subreddits: fromLines(form.reddit_subreddits),
          rss_feeds: fromLines(form.rss_feeds, true),
          facebook_groups: fromLines(form.facebook_groups, true),
          job_search_terms: fromLines(form.job_search_terms),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to save");
      setStatus({ tone: "ok", text: "Saved." });
    } catch (err) {
      setStatus({ tone: "error", text: err instanceof Error ? err.message : "Failed to save" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-5 rounded-lg border border-stone-200 bg-white p-5 shadow-sm">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="business_name">Business name</label>
          <input className={input} required {...field("business_name")} />
        </div>
        <div>
          <label className={label} htmlFor="website">Website</label>
          <input className={input} placeholder="example.com" {...field("website")} />
        </div>
        <div>
          <label className={label} htmlFor="business_type">Business type</label>
          <input className={input} placeholder="Freelance makeup artist" {...field("business_type")} />
        </div>
        <div className="grid grid-cols-[2fr_1fr] gap-3">
          <div>
            <label className={label} htmlFor="home_location">Home location</label>
            <input className={input} {...field("home_location")} />
          </div>
          <div>
            <label className={label} htmlFor="service_radius_miles">Radius (miles)</label>
            <input className={input} type="number" min={1} max={500} {...field("service_radius_miles")} />
          </div>
          <div>
            <label className={label} htmlFor="travel_radius_miles">Travel radius (miles, 0 = off)</label>
            <input className={input} type="number" min={0} max={1500} {...field("travel_radius_miles")} />
            <p className="mt-1 text-xs text-stone-500">Requests past the service radius but within this distance still count, scored a little lower.</p>
          </div>
        </div>
        <div>
          <label className={label} htmlFor="services_offered">Services offered (one per line)</label>
          <textarea className={`${input} min-h-36`} {...field("services_offered")} />
        </div>
        <div>
          <label className={label} htmlFor="priority_locations">Priority locations (one per line)</label>
          <textarea className={`${input} min-h-36`} {...field("priority_locations")} />
        </div>
      </div>

      <div>
        <label className={label} htmlFor="business_description">Business description</label>
        <textarea className={`${input} min-h-20`} {...field("business_description")} />
      </div>
      <div>
        <label className={label} htmlFor="response_style">Response style</label>
        <textarea className={`${input} min-h-20`} {...field("response_style")} />
        <p className="mt-1 text-xs text-stone-500">
          Describe the voice for suggested replies: who is speaking, tone, length, how to refer to the business.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="min_lead_score">Minimum lead score</label>
          <input className={input} type="number" min={0} max={100} {...field("min_lead_score")} />
          <p className="mt-1 text-xs text-stone-500">Default filter on the Leads page.</p>
        </div>
        <div>
          <label className={label} htmlFor="notify_threshold">Notify at score</label>
          <input className={input} type="number" min={0} max={100} {...field("notify_threshold")} />
          <p className="mt-1 text-xs text-stone-500">Leads at or above this score trigger a notification.</p>
        </div>
      </div>

      <div className="space-y-4 border-t border-stone-200 pt-5">
        <div>
          <h2 className="text-sm font-semibold">Automatic lead finding</h2>
          <p className="text-sm text-stone-500">
            What the scanner looks for. Credentials for each source go in <code>.env.local</code>.
          </p>
        </div>
        <div>
          <label className={label} htmlFor="lead_rules">What counts as a lead</label>
          <textarea className={`${input} min-h-24`} {...field("lead_rules")} />
          <p className="mt-1 text-xs text-stone-500">
            Plain-language rules the AI follows, e.g. which job posts count.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={label} htmlFor="scan_keywords">Keywords (one per line)</label>
            <textarea className={`${input} min-h-32`} {...field("scan_keywords")} />
            <p className="mt-1 text-xs text-stone-500">
              Scanned posts must mention one of these before the AI looks at them. Keeps AI use low.
            </p>
          </div>
          <div>
            <label className={label} htmlFor="reddit_subreddits">Subreddits (one per line)</label>
            <textarea className={`${input} min-h-32`} placeholder="Utah" {...field("reddit_subreddits")} />
            <p className="mt-1 text-xs text-stone-500">
              Public RSS feeds work without a Reddit account. Local communities (r/Utah, r/SaltLakeCity, r/Provo…) work best: national wedding subreddits are mostly advice from people outside your area.
            </p>
          </div>
        </div>
        <div>
          <label className={label} htmlFor="rss_feeds">RSS feeds (one URL per line)</label>
          <textarea
            className={`${input} min-h-20`}
            placeholder="https://www.google.com/alerts/feeds/..."
            {...field("rss_feeds")}
          />
          <p className="mt-1 text-xs text-stone-500">
            For Google Alerts: create an alert, choose Show options → Deliver to: RSS feed, then paste the feed URL here.
          </p>
        </div>
        <div>
          <label className={label} htmlFor="facebook_groups">Facebook groups (one URL per line)</label>
          <textarea
            className={`${input} min-h-20`}
            placeholder="https://www.facebook.com/groups/utahcountybrides"
            {...field("facebook_groups")}
          />
          <p className="mt-1 text-xs text-stone-500">
            Read by the opt-in Facebook browser source (off unless FACEBOOK_SCRAPER_ENABLED=true). Only groups you&apos;ve
            joined. Automated access breaks Facebook&apos;s terms and can get the account restricted; see the README.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button className={primaryButton} disabled={saving}>{saving ? "Saving..." : "Save settings"}</button>
        {status && (
          <span className={`text-sm ${status.tone === "error" ? "text-red-600" : "text-emerald-700"}`}>{status.text}</span>
        )}
      </div>
    </form>
  );
}
