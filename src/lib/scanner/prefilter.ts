import { phraseMatcher } from "./fuzzy";

/**
 * Ways past the pre-AI filter besides the keyword list, for recall: request wording, or an
 * occasion plus a question, so phrasings like "anyone know someone who can do bridal looks?"
 * aren't dropped unseen. All lists are matched case-insensitively and tolerate typos ("lookin for",
 * "reccomendations", "weding", "quinceñera"). The AI then decides whether it's about hair or makeup.
 */

const REQUEST_TERMS = [
  "looking for", "in search of", "iso", "anyone know", "does anyone", "anybody know", "any recs", "rec", "recs",
  "recommend", "recommendation", "recommendations", "suggestion", "suggestions", "=hiring", "help me find",
  "who did your", "who does your", "who do you use", "who should i", "who would you", "where can i find",
  "lmk", "let me know", "need help", "needed", "wanted",
  // an artist handing off a gig: "Anyone located in Burley? … Any located near there and available?"
  "anyone located", "any located", "anyone available", "anyone near", "anyone close",
  // "Anyone have availability for October 31st 4PM-6PM?" (Oct 25, face painters group)
  "anyone have availability", "anybody have availability", "who has availability", "anyone have time",
  "busco", "necesito", "recomendaciones",
];
// "need a/an/someone ..." but never "don't need a ..." (e.g. "I don't need a trial").
// Not "available", "DM me", "message me": vendor ads use them constantly ("dates available, DM me!").
const NEED_SOMEONE = /(?<!\b(?:don'?t|dont|do not|not|no)\s+)\bneeds?\s+(a|an|someone|somebody|people|help)\b/i;

const OCCASION_TERMS = [
  "wedding", "bridal", "bridle", "bride", "brides", "bridesmaid", "bridesmaids", "bridal party", "engagement", "elopement",
  "reception", "rehearsal", "prom", "homecoming", "formal", "dance", "quinceanera", "quince", "xv", "sweet sixteen",
  "photoshoot", "photo shoot", "shoot", "headshots", "boudoir", "maternity", "pageant", "recital", "competition",
  "gala", "event", "party", "birthday", "graduation", "film", "movie", "short film", "music video", "video",
  "commercial", "production", "theater", "theatre", "play", "musical", "stage", "cosplay", "halloween",
  "convention", "comic con", "fanx", "look", "looks", "glam", "beauty", "lashes", "face", "boda",
];

const request = phraseMatcher(REQUEST_TERMS);
const occasion = phraseMatcher(OCCASION_TERMS);

export function looksLikeRequest(text: string): boolean {
  return request.test(text) || NEED_SOMEONE.test(text);
}

/**
 * The pre-AI filter. Leans toward recall: an extra AI call is much cheaper than a missed lead.
 * A post goes to the AI if ANY of these hold:
 *   1. it mentions one of the business's keywords (Settings → Keywords: makeup, hair, MUA, glam...)
 *   2. it uses request wording ("looking for", "anyone know", "ISO", "need someone"...)
 *   3. it mentions an occasion (wedding, prom, photoshoot, film...) and asks a question
 * Returns why it passed, or null. SCAN_PREFILTER=off sends every post to the AI.
 */
export function prefilterReason(text: string, keywords: { find(text: string): string | null } | null): string | null {
  if (process.env.SCAN_PREFILTER === "off") return "filter off";
  const keyword = keywords?.find(text);
  if (keyword) return `keyword "${keyword}"`;
  if (looksLikeRequest(text)) return "request wording";
  if (text.includes("?") && occasion.test(text)) return "question about an occasion";
  return null;
}
