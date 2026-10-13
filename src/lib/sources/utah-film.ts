import "server-only";
import { createHash } from "node:crypto";
import { htmlToText } from "./normalize";
import type { AutomatedLeadSource, RawPost } from "./types";

/**
 * The Utah Film Commission's public job board (film.utah.gov/job-opportunities): productions
 * filming in Utah and the crew they're hiring. Openings that mention hair or makeup (SFX, key
 * makeup, HMU) pass the keyword filter and go to the AI like any post; the rest are filtered out.
 * The page has no per-opening links or post dates, so openings are told apart by their text.
 */

export const UTAH_FILM_URL = "https://film.utah.gov/job-opportunities";

const between = (html: string, pattern: RegExp) => htmlToText(html.match(pattern)?.[1] ?? "").trim();

/** Parses the job board page into posts. Exported for testing. */
export function parseUtahFilmJobs(html: string, pageUrl = UTAH_FILM_URL): RawPost[] {
  const posts = new Map<string, RawPost>();
  // Each opening is a "jo-post-wrapper" block; the page repeats them across tabs, so de-duplicate.
  for (const block of html.split(/<div class="jo-post-wrapper">/).slice(1)) {
    const title = between(block, /<h2 class="title">([\s\S]*?)<\/h2>/);
    if (!title || /^check back soon/i.test(title)) continue; // the empty-tab placeholder
    const dates = between(block, /<h4 class="date-text">([\s\S]*?)<\/h4>/);
    const positions = between(block, /<div class="categories-text[^"]*">([\s\S]*?)<\/div>/);
    const details = between(block, /<h4 class="content">([\s\S]*?)<\/h4>/);
    const apply = between(block, /<h6 class="email-text">([\s\S]*?)<\/h6>/);
    const text = [title, dates && `Dates: ${dates}`, positions, details, apply]
      .filter(Boolean)
      .join("\n")
      .replace(/\n\s*\n+/g, "\n");
    const id = createHash("sha1").update(`${title}\n${details}`).digest("hex").slice(0, 16);
    if (!posts.has(id)) {
      posts.set(id, {
        source: "utah-film",
        externalId: `utahfilm:${id}`,
        url: pageUrl,
        text: text.slice(0, 4000),
        authorName: null,
        channel: "Utah Film Commission",
        channelKey: "utah-film-commission",
        postedAt: null,
        kind: "listing",
      });
    }
  }
  return [...posts.values()];
}

export const utahFilmSource: AutomatedLeadSource = {
  id: "utah-film",
  label: "Utah Film Commission job board",
  kind: "automated",
  missingConfig: () => null,
  // The board changes a few times a month.
  minIntervalMinutes: 360,
  async scan() {
    const res = await fetch(UTAH_FILM_URL, {
      headers: { "User-Agent": "LeadScout/0.1 (job board reader)" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`film.utah.gov returned HTTP ${res.status}`);
    const posts = parseUtahFilmJobs(await res.text());
    console.log(`[utah-film] ${posts.length} opening(s) on the job board`);
    if (posts.length === 0) {
      return { posts, warnings: ["No openings found on film.utah.gov; the page layout may have changed."] };
    }
    return { posts };
  },
};
