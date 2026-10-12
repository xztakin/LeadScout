import "server-only";
import type { AutomatedLeadSource, RawPost } from "./types";

/**
 * Job and gig listings from Adzuna's official jobs API (free key at https://developer.adzuna.com).
 * Searches each term in settings within the configured location.
 */

const MAX_DAYS_OLD = 14;

interface AdzunaJob {
  id: string;
  title: string;
  description: string;
  redirect_url: string;
  created: string;
  company?: { display_name?: string };
  location?: { display_name?: string };
  contract_type?: string;
  contract_time?: string;
  salary_min?: number;
  salary_max?: number;
}

function jobToPost(job: AdzunaJob): RawPost {
  const salary =
    job.salary_min || job.salary_max
      ? `Pay: $${Math.round(job.salary_min ?? job.salary_max!)}${job.salary_max && job.salary_max !== job.salary_min ? `-$${Math.round(job.salary_max)}` : ""}`
      : null;
  const contract = [job.contract_type, job.contract_time].filter(Boolean).join(", ").replace(/_/g, " ");
  return {
    source: "adzuna",
    externalId: String(job.id),
    url: job.redirect_url,
    kind: "listing",
    text: [
      `Job listing: ${job.title}`,
      job.company?.display_name && `Company: ${job.company.display_name}`,
      job.location?.display_name && `Location: ${job.location.display_name}`,
      contract && `Type: ${contract}`,
      salary,
      "",
      job.description,
    ]
      .filter((line): line is string => typeof line === "string")
      .join("\n"),
    channel: job.company?.display_name ?? null,
    postedAt: job.created,
  };
}

export const adzunaSource: AutomatedLeadSource = {
  id: "adzuna",
  label: "Job boards (Adzuna)",
  kind: "automated",
  prefiltered: true,

  missingConfig(settings) {
    if (!process.env.ADZUNA_APP_ID || !process.env.ADZUNA_APP_KEY) return "Set ADZUNA_APP_ID and ADZUNA_APP_KEY.";
    return settings.job_search_terms.length > 0 ? null : "Add job search terms on the Settings page.";
  },

  async scan({ settings }) {
    const country = process.env.ADZUNA_COUNTRY || "us";
    const posts = new Map<string, RawPost>();
    const warnings: string[] = [];

    for (const term of settings.job_search_terms) {
      const params = new URLSearchParams({
        app_id: process.env.ADZUNA_APP_ID!,
        app_key: process.env.ADZUNA_APP_KEY!,
        what_phrase: term,
        results_per_page: "50",
        max_days_old: String(MAX_DAYS_OLD),
        sort_by: "date",
      });
      if (settings.job_search_location) params.set("where", settings.job_search_location);
      try {
        const res = await fetch(`https://api.adzuna.com/v1/api/jobs/${country}/search/1?${params}`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { results: AdzunaJob[] };
        console.log(`[adzuna] "${term}" in ${settings.job_search_location || "anywhere"}: ${body.results.length} listing(s)`);
        for (const job of body.results) posts.set(String(job.id), jobToPost(job));
      } catch (err) {
        console.log(`[adzuna] "${term}": FAILED ${err instanceof Error ? err.message : String(err)}`);
        warnings.push(`"${term}": ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (posts.size === 0 && warnings.length === settings.job_search_terms.length) throw new Error(warnings.join("; "));
    return { posts: [...posts.values()], warnings };
  },
};
