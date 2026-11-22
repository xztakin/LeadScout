import "server-only";
import { exactDate, partialDateLabel } from "@/lib/event-date";
import { z } from "zod";
import { milesBetween } from "@/lib/geo/places";
import { normalizeWords, phraseMatcher } from "@/lib/scanner/fuzzy";
import { eventHasPassed, explicitDates, todayIso } from "./event-dates";
import { generateJson } from "./llm";
import { businessContext, today } from "./business-context";
import type { RawPost } from "@/lib/sources";
import {
  GENERAL_SERVICE,
  LOCATION_TIERS,
  OTHER_SERVICE,
  type BusinessSettings,
  type LeadAnalysis,
} from "@/lib/types";

/**
 * Lead classification. The model answers factual questions about a post (who wrote it, what they
 * want, where, when, for how many people); the score is then computed from those answers with
 * fixed points (see scoreLead), so it's consistent between runs and explainable. Letting the model
 * pick a 0-100 number directly drifted by 30+ points on the same post.
 */

export function serviceCategories(settings: BusinessSettings): string[] {
  return [...settings.services_offered, GENERAL_SERVICE, OTHER_SERVICE];
}

const AUTHOR_ROLES = ["seeking_service", "offering_service", "other"] as const;
const INTENTS = ["hire_now", "asking_recommendations", "considering", "none"] as const;

function systemPrompt(settings: BusinessSettings, now: Date): string {
  return `You read social media posts for a local business and answer factual questions about each one.

${businessContext(settings)}
Today's date: ${today(now)}
${settings.lead_rules ? `\nWhat counts as a lead for this business:\n${settings.lead_rules}\n` : ""}
Answer each field carefully:

- request_quote: copy the exact words where the author asks to find, hire, or get recommendations for a provider (e.g. "needs someone who can do zombie SFX makeup", "ISO hair stylist", "any recommendations?"), or null if there are none. Asking for opinions or advice ("should I wear contacts or glasses?") is not a request for a provider.
- offer_quote: copy the exact words where the author advertises THEIR OWN services, openings, prices or booking (e.g. "I only have two dates left", "DM me to book", "I'm offering affordable bridal makeup"), or null if there are none. Telling readers who are "still looking for an artist" to contact the author is an offer. In a gig or job posting, "send me your portfolio" or "DM me" is part of the request, not an offer.
- hair_makeup_quote: copy the exact words where the author asks for someone to do HAIR or MAKEUP work (e.g. "Looking for HMU artist for this Saturday shoot", "need someone to do my face for prom", "anyone know someone who can do bridal looks", "need SFX makeup for 6 extras"), or null if the post doesn't ask for hair or makeup. HMU / HMUA means hair and makeup (though "hmu" can also mean "hit me up"; judge by context).
- hiring_for_hair_or_makeup: answer directly: is the author hiring, or looking to hire or get recommendations for, someone to do hair or makeup (for themselves, others, or a production)? True for "need a makeup artist for my wedding", "ISO hair stylist", "production needs a key MUA", "looking for HMU artist for a shoot", everyday hair services ("recs for a haircut", "need a bang trim", "who does good color?"), and agencies or teams hiring hair or makeup artists ("hiring dual hair and makeup artists"). False for: casting calls, auditions, background actors, extras or models (even for films, theater or shoots); requests for photographers, videographers, or photo editing (e.g. face swaps, retouching); providers advertising their own hair or makeup services; questions about products, prices, or opinions; requests for other vendors (florist, dress shop, DJ) even if makeup is mentioned; people wanting to learn, train or apprentice ("any stylists looking for an apprentice?"); people offering themselves as models ("anyone looking for bride models?"); photographers or businesses selling a shoot or package that already includes a makeup artist. A photoshoot is only a hair or makeup request if they ask for hair or makeup for it.
- already_has_provider: true if the author says they already have or have booked a provider for this need and isn't looking for another one (e.g. "I have makeup done by a local MUA I always go to", asking what to pay their artist). False if their provider cancelled or they want a different one.
- author_role: who wrote the post and why.
  "seeking_service": the author (or someone they speak for) wants to hire or find a provider, e.g. a bride asking for hair and makeup recommendations, "ISO hair stylist for my wedding", a production or photographer posting a paid gig for an artist.
  "offering_service": the author is a provider promoting THEIR OWN services, availability, openings, discounts or portfolio, even when the post addresses people who are "still looking" for an artist. Examples: "Brides! I only have two dates left, message me to book", "Booking 2027 now, DM for rates", "I'm a new makeup artist in Orem offering affordable bridal makeup", vendor shout-outs and giveaways.
  "other": anything else (product questions, sharing photos, general chat, venue or dress questions).
- intent: "hire_now" (wants to book someone), "asking_recommendations" (asking who to hire), "considering" (asking about prices or thinking about it), "none" (no request to hire anyone; always "none" when author_role is not "seeking_service").
- is_legitimate: true only if author_role is "seeking_service" AND they want a service this business offers AND it fits the lead rules above (e.g. salon staff jobs don't count). Asking for DIY tips, product advice, or opinions is not a lead.
- service_category: the closest match from the allowed list. Use "${GENERAL_SERVICE}" when they want this kind of service without saying what for, and "${OTHER_SERVICE}" for anything that doesn't fit.
- location: the city or area as written in the post (or implied by a local group name), otherwise null.
- location_tier: "priority" if in or right next to a priority area, "service_area" if elsewhere within the service radius, "outside" if beyond it, "unknown" if not stated.
- open_to_travel: true only if the post explicitly asks for or welcomes someone traveling to them.
- has_specific_date: true if they give a specific upcoming date or date range for the event. If the date has already passed, the event is over and is_legitimate is false.
- multiple_people: true if it's for more than one person (bridal party, bridesmaids, cast, group, family).
- paid_production: true if it's paid gig or production work (film, video, photo shoot, theater, brand).
- event_type: e.g. wedding, engagement photos, prom, film shoot; otherwise null.
- event_date: the date or timeframe as the post states it, otherwise null. event_date_iso: your best resolution to YYYY-MM-DD, or null. Resolve relative dates ("this Saturday", "next weekend") from when the post was written ("Posted at"), not from today. event_time: the time of day as the post states it ("8am", "12:30–2:30pm", "around 2 pm"), otherwise null.
- summary: one short sentence describing what the AUTHOR wants or is doing. For providers advertising, say so, e.g. "Makeup artist advertising two open Saturday dates." For requests, e.g. "Bride needs hair and makeup for her and 5 bridesmaids on June 14 in Lehi."
- notes: one short sentence on anything notable (budget, urgency, unusual details).`;
}

function responseSchema(settings: BusinessSettings) {
  const nullableString = { type: ["string", "null"] };
  return {
    type: "object",
    additionalProperties: false,
    // Order matters for small models: decide who wrote it before anything else.
    required: [
      "request_quote",
      "offer_quote",
      "hair_makeup_quote",
      "hiring_for_hair_or_makeup",
      "already_has_provider",
      "author_role",
      "intent",
      "summary",
      "is_legitimate",
      "service_category",
      "service_detail",
      "location",
      "location_tier",
      "open_to_travel",
      "has_specific_date",
      "multiple_people",
      "paid_production",
      "event_type",
      "event_date",
      "event_date_iso",
      "event_time",
      "notes",
    ],
    properties: {
      request_quote: nullableString,
      offer_quote: nullableString,
      hair_makeup_quote: nullableString,
      hiring_for_hair_or_makeup: { type: "boolean" },
      already_has_provider: { type: "boolean" },
      author_role: { type: "string", enum: [...AUTHOR_ROLES] },
      intent: { type: "string", enum: [...INTENTS] },
      summary: { type: "string" },
      is_legitimate: { type: "boolean" },
      service_category: { type: "string", enum: serviceCategories(settings) },
      service_detail: { ...nullableString, description: "Specific service requested, in a few words" },
      location: nullableString,
      location_tier: { type: "string", enum: [...LOCATION_TIERS] },
      open_to_travel: { type: "boolean" },
      has_specific_date: { type: "boolean" },
      multiple_people: { type: "boolean" },
      paid_production: { type: "boolean" },
      event_type: { ...nullableString, description: "e.g. wedding, engagement photos, prom, film shoot" },
      event_date: nullableString,
      event_date_iso: nullableString,
      event_time: nullableString,
      notes: { type: "string" },
    },
  };
}

const analysisSchema = z.object({
  request_quote: z.string().nullable().catch(null),
  offer_quote: z.string().nullable().catch(null),
  hair_makeup_quote: z.string().nullable().catch(null),
  hiring_for_hair_or_makeup: z.boolean().catch(false),
  already_has_provider: z.boolean().catch(false),
  author_role: z.enum(AUTHOR_ROLES).catch("other"),
  intent: z.enum(INTENTS).catch("none"),
  summary: z.string(),
  is_legitimate: z.boolean(),
  service_category: z.string(),
  service_detail: z.string().nullable(),
  location: z.string().nullable(),
  location_tier: z.enum(LOCATION_TIERS).catch("unknown"),
  open_to_travel: z.boolean().catch(false),
  has_specific_date: z.boolean().catch(false),
  multiple_people: z.boolean().catch(false),
  paid_production: z.boolean().catch(false),
  event_type: z.string().nullable(),
  event_date: z.string().nullable(),
  event_date_iso: z.string().nullable(),
  event_time: z.string().nullable().catch(null),
  notes: z.string().catch(""),
});

type Facts = z.infer<typeof analysisSchema>;

/** Hair and makeup wording, beyond the business's keywords: slang and phrasings people use. */
const HAIR_MAKEUP_TERMS = [
  "hmu", "hmua", "mua", "makeup", "make up", "makeup artist", "hair", "hair stylist", "hairstylist", "hairdresser",
  "updo", "blowout", "braids", "curls", "lashes", "glam",
  // everyday hair services count too
  "haircut", "hair cut", "bang trim", "hair color", "highlights", "balayage", "hair stylists", "colorist", "stylist", "stylists", "hair salon", "wolf cut", "perm", "perms", "texture perm", "hair colorist", "hair dye", "wash and style", "wash & style", "style my hair", "wig", "wigs", "taper fade", "fade", "barber", "braider",
  "pixie", "pixie cut", "4c", "natural hair", "curly hair", "cut and style", "cut & style", "glam squad", "beauty team", "sfx", "special effects",
  "prosthetics", "face paint", "face painter", "face painters", "face painting", "do my face", "do her face", "do our faces", "face done", "faces done", "face beat",
  "bridal look", "bridal looks", "=look", "=looks", "maquillaje", "maquillista", "peinado",
  // wedding slang for hair and makeup
  "do bridesmaids", "doing bridesmaids", "do the bride", "doing the bride", "bridesmaids done", "bridal party done",
  "get ready", "getting ready",
  // SFX slang
  "gore", "gory", "zombie", "wounds", "special fx", "prosthetic",
  // character and holiday face makeup
  "muertos", "catrina", "sugar skull", // (phrases match up to 3 words, so "dia de los muertos" → "muertos")
];

/**
 * Hair and makeup services (not products): when the model's request quote names one of these, the
 * author is asking for that service even if the model answered "no" (it missed "where to get my
 * baby's first hair cut"). Narrower than HAIR_MAKEUP_TERMS so "looking for a makeup bag" doesn't count.
 */
const HAIR_MAKEUP_SERVICES = [
  "makeup artist", "mua", "hmua", "hmu", "hair stylist", "hairstylist", "hairdresser", "colorist",
  "haircut", "hair cut", "bang trim", "hair trim", "updo", "blowout", "barber", "braider", "taper fade", "do my makeup", "do my hair",
  "hair salon", "wolf cut", "microlocs", "locs",
  // Face painting for kids' parties and events counts (owner ruling, Oct 25).
  "face painter", "face painting", "face paint",
];

/**
 * True if a sentence of the post asks for something and it (or the sentence before) names a hair or makeup service, e.g.
 * "I need recommendations on where to get my baby's first hair cut!" A backstop for when the model
 * extracts nothing at all from a plain request like that.
 */
function sentenceAsksForService(text: string, serviceTerms = HAIR_MAKEUP_SERVICES): boolean {
  const ask =
    /\b(looking for|in search of|iso|anyone know|recommend\w*|recs?|suggestions?|where (can|do|should) (i|we) (get|go|find)|where to (get|go|find)|need (a|an|someone|somebody)|who (does|can do)|(would like|want|wanting|trying|hoping|looking) to (find|get|book)|anyone (available|have availability|taking clients)|if (anyone|anybody) knows?|lmk|let me know)\b/i;
  const services = phraseMatcher(serviceTerms);
  // Shop equipment isn't the service: "looking for someone that fixes barber chairs" (Oct 25 audit).
  const withoutEquipment = text.replace(/\bbarber(shop)? (chairs?|poles?|stations?|capes?|mats?|equipment|supplies|tools?)\b/gi, "");
  // The service can be named in the sentence just before the ask ("Our makeup artist cancelled!! Need someone for me and 3 bridesmaids").
  const sentences = withoutEquipment.split(/(?<=[.!?\n])\s+/);
  return sentences.some((sentence, i) => ask.test(sentence) && services.test(`${sentences[i - 1] ?? ""} ${sentence}`));
}

/**
 * True if the model's quote (a) actually appears in the post, so it isn't invented, and (b) actually
 * mentions hair or makeup (the business's keywords or HAIR_MAKEUP_TERMS, typo-tolerant).
 */
function quoteMentionsHairOrMakeup(quote: string | null, postText: string, settings: BusinessSettings, terms?: string[]): boolean {
  if (!quote?.trim()) return false;
  const postWords = new Set(normalizeWords(postText));
  const quoteWords = normalizeWords(quote);
  const inPost = quoteWords.length > 0 && quoteWords.filter((w) => postWords.has(w)).length / quoteWords.length >= 0.8;
  if (!inPost) return false;
  return phraseMatcher(terms ?? [...settings.scan_keywords, ...HAIR_MAKEUP_TERMS]).test(quote);
}

/** Most points a non-lead can have, so they sort below every real lead. */
const NON_LEAD_MAX = 15;

/**
 * Score = intent (0-40) + service fit (0-25) + location (0-20) + timing & value (0-15).
 * Returns the score and a short breakdown for the dashboard's "why".
 */
/** Services worth extra points on top of the normal service score (matched in category, service or event text). */
const BONUS_SERVICES: { pattern: RegExp; label: string; points: number }[] = [
  { pattern: /cosplay/i, label: "cosplay", points: 10 },
  { pattern: /\b(film|movie|short film|music video|video|commercial|tv|television)\b/i, label: "film", points: 10 },
];

export function scoreLead(
  facts: Pick<
    Facts,
    "intent" | "service_category" | "service_detail" | "event_type" | "open_to_travel" | "has_specific_date" | "multiple_people" | "paid_production"
  >,
  locationTier: Facts["location_tier"],
  miles: number | null,
  /** Past the service radius but within the travel radius: counts, a little below in-radius. */
  inTravelArea = false,
): { score: number; breakdown: string } {
  const intent = { hire_now: 40, asking_recommendations: 38, considering: 22, none: 0 }[facts.intent];

  const category = facts.service_category.toLowerCase();
  const serviceText = [facts.service_category, facts.service_detail, facts.event_type].filter(Boolean).join(" ");
  const bonus = BONUS_SERVICES.find((b) => b.pattern.test(serviceText));
  const bridal = /bridal|wedding|bride/i.test(serviceText);
  const service = bridal || bonus ? 25 : category === GENERAL_SERVICE.toLowerCase() ? 15 : category === OTHER_SERVICE.toLowerCase() ? 5 : 20;

  let location: number;
  if (locationTier === "priority") location = 20;
  else if (locationTier === "service_area") location = miles === null ? 14 : miles <= 30 ? 18 : miles <= 60 ? 16 : miles <= 100 ? 14 : 12;
  else if (locationTier === "unknown") location = 9;
  else location = inTravelArea ? 10 : facts.open_to_travel ? 7 : 2;

  const timing = Math.min(15, 5 + (facts.has_specific_date ? 5 : 0) + (facts.multiple_people || facts.paid_production ? 5 : 0));

  return {
    score: Math.min(100, intent + service + location + timing + (bonus?.points ?? 0)),
    breakdown:
      `Intent ${intent}/40, service ${service}/25, location ${location}/20, timing & value ${timing}/15` +
      (bonus ? `, +${bonus.points} ${bonus.label} bonus` : ""),
  };
}

/** `now` overrides today's date (for evaluating saved posts as of when they were first judged). */
export async function classifyPost(
  post: RawPost,
  settings: BusinessSettings,
  { now = new Date() }: { now?: Date } = {},
): Promise<LeadAnalysis> {
  const userContent = [
    `Source: ${post.source}${post.kind === "listing" ? " (job board listing)" : ""}`,
    post.channel && `Posted in: ${post.channel}`,
    post.postedAt && `Posted at: ${post.postedAt}`,
    "",
    "Post:",
    post.text,
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");

  const raw = await generateJson(
    systemPrompt(settings, now),
    userContent,
    "lead_analysis",
    responseSchema(settings),
    analysisSchema,
  );
  if (process.env.CLASSIFY_DEBUG) console.error("[classify] raw:", JSON.stringify(raw));

  // Anchor the model's judgment in the quotes it extracted (small models misread who's asking):
  // asking for someone without advertising → seeking; no request at all → no intent to hire.
  const hasOffer = Boolean(raw.offer_quote?.trim());
  // Fallback when the model quoted nothing at all: explicit request wording in the post. Never
  // "don't need …" (e.g. "I don't need a trial"), which is the opposite of a request.
  const quotedRequest = Boolean(raw.request_quote?.trim());
  const requestWording =
    /\b(looking for|in search of|iso|anyone know|any recommendations|recommendations? for|recommend (a|an|someone)|hiring|(would like|want|wanting|hoping|trying|looking) to (find|get|book))\b/i.test(post.text) ||
    /(?<!\b(?:don'?t|dont|do not|not|no)\s+)\bneeds?\s+(a|an|someone|somebody)\b/i.test(post.text);
  // The yes/no answer alone is too easy to get wrong (it said yes to casting calls and photographer
  // requests). Require evidence: a quote that is really in the post and really mentions hair or makeup.
  // Qwen3 (Nov 2026) often leaves the quotes empty and even answers "hiring for hair or makeup: no" while
  // its own service_detail says "Hair and makeup" / "Haircut and maintenance" (Nov 21 audit: Huntsville
  // vendor list, a Lehi haircut, "find a hair salon in Orem"). service_detail names the service sought
  // ("wedding photography" for other vendors), so accept it when the post names hair or makeup too.
  const hairMakeupWords = phraseMatcher([...settings.scan_keywords, ...HAIR_MAKEUP_TERMS]);
  const modelSaysHairMakeup =
    raw.author_role === "seeking_service" && hairMakeupWords.test(post.text) &&
    // ...or, when it does say yes, its summary ("needs a beauty team for a quinceañera" with service_detail "Quinceañera").
    (hairMakeupWords.test(raw.service_detail ?? "") || (raw.hiring_for_hair_or_makeup && hairMakeupWords.test(raw.summary ?? "")));
  const requestNamesService =
    modelSaysHairMakeup ||
    quoteMentionsHairOrMakeup(raw.request_quote, post.text, settings, HAIR_MAKEUP_SERVICES) ||
    (!hasOffer && raw.author_role !== "offering_service" && sentenceAsksForService(post.text));
  const hairMakeupEvidence =
    quoteMentionsHairOrMakeup(raw.hair_makeup_quote, post.text, settings) || requestNamesService;
  // A verified ask for hair or makeup is a request even without "looking for" wording
  // ("looking to put together a shoot ... hair/makeup artist").
  const hairMakeupAsk = (raw.hiring_for_hair_or_makeup || requestNamesService) && hairMakeupEvidence;
  // ...but only when the post asks for something at all. "Halloween Yard Sale · Cotton candy and face
  // painting · 865 N 325 W" names a service with no ask: an event listing (Oct 31 audit).
  const askSignal =
    /\?|\b(i|we)('?m| am| are|'re)?\s+(really\s+)?(need|needing|want|wanting|looking|would love|hoping|searching|seeking)\b|\b(need|needing|needed|wanted|seeking|recs?|recommend\w*|suggestions?|help|available|availability)\b|\b(any|anyone|anybody|who)\b/i.test(post.text);
  const hasRequest = quotedRequest || (!hasOffer && (requestWording || (hairMakeupAsk && askSignal)));
  const facts: Facts = { ...raw };
  if (requestNamesService) facts.hiring_for_hair_or_makeup = true;
  if (hasRequest && !hasOffer) facts.author_role = "seeking_service";
  if (hasOffer && !hasRequest) facts.author_role = "offering_service";
  if (!hasRequest) facts.intent = "none";
  else if (facts.intent === "none" && facts.author_role === "seeking_service") facts.intent = "asking_recommendations";

  const categories = serviceCategories(settings);
  const service = categories.find((c) => c.toLowerCase() === facts.service_category.toLowerCase()) ?? OTHER_SERVICE;

  // Decide in/out of area from real distance when the place is known; the model misjudges
  // distances (e.g. calls Richfield "outside" a 150-mile radius around American Fork).
  let locationTier = facts.location_tier;
  const miles = milesBetween(facts.location, settings.home_location);
  if (miles !== null) {
    if (miles > settings.service_radius_miles) locationTier = "outside";
    else if (locationTier === "outside" || locationTier === "unknown") locationTier = "service_area";
  }
  // Farther places the business travels to (settings.travel_radius_miles) still count.
  const inTravelArea = locationTier === "outside" && miles !== null && miles <= (settings.travel_radius_miles ?? 0);

  // A lead must be someone looking for a service (not a provider advertising), with a real
  // request, that the model judged a fit, in the area (or asking for someone to travel).
  // Only a real day counts as the event date; "2027-05-00" (May 2027) is kept as wording instead.
  let isoDate = exactDate(facts.event_date_iso);
  // "Wedding is March 20" posted in October means next March; the model sometimes picks this year.
  // A date before the post was written is a mis-resolution: use the post's own date, read forward.
  const postedDate = post.postedAt ? new Date(post.postedAt) : null;
  if (isoDate && postedDate && !Number.isNaN(postedDate.getTime()) && isoDate < todayIso(postedDate)) {
    const later = explicitDates(post.text, postedDate).filter((d) => d >= todayIso(postedDate)).sort()[0];
    if (later) isoDate = later;
  }
  const eventDate = facts.event_date ?? partialDateLabel(facts.event_date_iso);
  // A provider of something else (a photographer, planner, production) hiring hair/makeup is a
  // client, not a competitor: the model tends to call them "offering_service" because they mention
  // their own work. Only an offer of hair or makeup itself makes them a competitor.
  if (
    // (A verified hair/makeup quote is itself the request, even if the model left request_quote empty.)
    facts.author_role === "offering_service" && facts.hiring_for_hair_or_makeup && hairMakeupEvidence &&
    !quoteMentionsHairOrMakeup(raw.offer_quote, post.text, settings)
  ) {
    facts.author_role = "seeking_service";
    if (facts.intent === "none") facts.intent = "hire_now";
  }
  // "Who needs a haircut?" / "Anyone want their makeup done?" asks the group who wants the author's
  // service: an offer, even though it contains "needs a". Unless they also ask for someone themselves.
  const askingWhoWants = /\b(who|anyone|any ?body|does anyone)\s+(else\s+)?(needs?|wants?)\b/i.test(post.text);
  const ownRequest = /\b(i|we)\s+(need|want|am looking|are looking|'m looking|'re looking)\b|\b(looking for|in search of|iso)\b/i.test(post.text);
  if (askingWhoWants && !ownRequest) facts.author_role = "offering_service";
  // "Looking for hair models for a class I'm teaching" / "model call": the author does the hair or makeup
  // (a stylist, school or photographer) and wants people to work on, not someone to hire. Unless they
  // also ask for an artist ("looking for models and a makeup artist").
  const wantsModels = /\b(model call|models? (needed|wanted)|(looking for|need|seeking|iso)\b[^.!?\n]{0,40}\bmodels?\b)/i.test(post.text);
  const wantsArtist = /\b(looking for|need|seeking|iso|hiring)\b[^.!?\n]{0,60}\b(hair ?stylists?|makeup artists?|make up artists?|hmuas?|muas?|hmu|hairdressers?|stylists?)\b/i.test(post.text);
  // Styled shoots asking for "models and vendors" / collaborators, or listing "HMUA:" among what they need, want an artist too.
  const wantsVendors =
    /\b(vendors|collaborators|creatives)\b/i.test(post.text) || /^\s*(hmuas?|muas?|hmu|hair (and|&|\/) ?makeup|makeup|hair)\s*[:\-–]/im.test(post.text);
  const onlyWantsModels = wantsModels && !wantsArtist && !wantsVendors;
  // "Building my modeling portfolio… photographers open to TFP" is a model offering herself for shoots,
  // even when she mentions "hair modeling" (Oct 25 audit, Utah Modeling Network). Unless she asks for an artist.
  const modelOfferingSelf =
    /\b(my (modeling|model) portfolio|modeling portfolio|portfolio as a model|i'?m (a|an) (new |aspiring )?model|i am (a|an) (new |aspiring )?model)\b/i.test(post.text) &&
    !wantsArtist;
  // "Has anyone gotten their hair done at Ulta?" asks about other people's experience with a business,
  // not for someone to do the work (Oct 20, Utah Moms). Only when nothing else in the post is a request.
  const askingAboutExperience =
    /\b(has|have)\s+(anyone|anybody|any of you|you guys)\s+(ever\s+)?(gotten|got|had|been|tried|used|gone|done)\b/i.test(post.text) &&
    !/\b(looking for|in search of|iso|anyone know|any recommendations|recommendations? for|recommend (a|an|someone)|recs?|suggestions?|hiring|where (can|do|should) (i|we)|who (does|can do)|need (a|an|someone|somebody)|available)\b/i.test(post.text);
  // "My appointments are full, who has time for my clients?" is another artist handing off work she
  // can't take: a referral to whoever answers, so a lead, not an ad (Oct 17, face painters group).
  const passingOnClients =
    /\b(fully booked|booked (up|solid)|completely (full|booked)|books are full|(i'?m|i am) (full|booked)|can'?t take (any )?more|overflow|(i was|i'?ve been|i got) (just )?(contacted|asked|reached out to) (for|about))\b/i.test(post.text) &&
    /\b(who (has|have) (time|availability|openings?)|who can take|any(one|body)? (available|free|have time|located|near|close)|take (my|these|some) clients)\b/i.test(post.text);
  // A gig handed off far away ("I was contacted for a grand opening in Burley… anyone located near there?",
  // Oct 20, face painters group) often names the work only in the group's name.
  // "Anyone available tomorrow 12-1 in North Salt Lake for a birthday party (unicorns)" in a face painters
  // group asks for the group's own work for an event (Oct 22; owner ruled kids' face painting a lead, Oct 25).
  const groupNamesWork = phraseMatcher([...settings.scan_keywords, ...HAIR_MAKEUP_TERMS]).test(post.channel ?? "");
  const askingWhoIsAvailable =
    groupNamesWork && !hasOffer &&
    // "Anyone have availability for October 31st 4PM-6PM in south Salt Lake City?" (Oct 25) names only a time.
    /\b(any(one|body)?|who'?s|who is)\s+(available|free|open)\b|\b(any(one|body)?|who)\s+(have|has)\s+(any\s+)?(availability|openings?|time)\b/i.test(post.text) &&
    /\b(party|birthday|event|festival|carnival|fair|wedding|shoot|opening|celebration|halloween|trunk or treat|tomorrow|tonight|today)\b|\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}|\b\d{1,2}\/\d{1,2}\b/i.test(post.text);
  // "Looking for a painter 7:30am-2:30" in a face painters group asks for the group's own work (Nov 6 audit).
  const askingForPainter =
    /\b(face ?paint\w*|makeup|make-up|mua|hmua|sfx)\b/i.test(post.channel ?? "") && !hasOffer &&
    /\b(looking for|need|needing|iso|seeking|want)\b[^.!?\n]{0,20}\b(face )?painters?\b/i.test(post.text);
  // "Looking to trade photography for hair coloring" / "I'd love to trade getting my hair done for a photoshoot"
  // wants hair done, paid in trade: a collab request, a lead (Nov 6 audit). Not "trade my hair services for photos".
  const tradingForHairMakeup =
    /\btrad(e|ing)\b[^.!?\n]{0,60}\bfor\s+(my\s+)?(hair|makeup|make-up|make up|highlights|balayage|a haircut|a hair cut)\b|\btrad(e|ing)\b[^.!?\n]{0,40}\bfor\b[^.!?]{0,150}\b(highlights|balayage|haircut|hair cut|hair colou?r(ing)?)\b|\btrad(e|ing)\s+(for\s+)?(getting|get)\s+my\s+(hair|makeup)\b/i.test(post.text) ||
    // "I'm a spray tan artist and I am wanting to get hair extensions… open to a trade" (Nov 10 audit).
    (/\btrad(e|ing)\b/i.test(post.text) &&
      /\b(want|wanting|looking|hoping|need|needing)\s+(to\s+)?(get|have)\s+(my\s+)?(hair\s+(extensions?|done|colou?red|cut|dyed)|extensions|makeup done|make-?up done)\b/i.test(post.text));
  // "Looking for an artist who can draw on/decorate some ladies for a black light photoshoot" wants body
  // art on people, makeup by the owner's ruling (Nov 21 audit), even as a collab.
  const askingForBodyArtist =
    !hasOffer &&
    (/\b(body ?(paint\w*|art(ist)?)|uv (paint|makeup|make-up)|black ?light|glow in the dark|neon)\b/i.test(post.text) || /\bbody ?(paint|art)/i.test(post.channel ?? "")) &&
    /\b(looking for|need|needing|iso|seeking|want)\b[^.!?\n]{0,40}\b(artists?|painters?)\b[^.!?\n]{0,40}\b(draw on|paint|decorate|body ?paint\w*|body art)\b|\b(looking for|need|needing|iso|seeking)\b[^.!?\n]{0,30}\bbody ?(painters?|artists?|paint\w*)\b/i.test(post.text);
  const passedOnHairMakeup =
    askingForBodyArtist ||
    (passingOnClients && phraseMatcher([...settings.scan_keywords, ...HAIR_MAKEUP_TERMS]).test(`${post.text} ${post.channel ?? ""}`)) ||
    askingWhoIsAvailable || askingForPainter || tradingForHairMakeup;
  if (passedOnHairMakeup) {
    facts.author_role = "seeking_service";
    facts.hiring_for_hair_or_makeup = true;
    if (facts.intent === "none") facts.intent = "hire_now";
    facts.is_legitimate = true;
  }
  // Asking where to get a haircut is a lead even when the model thinks the style doesn't fit
  // ("walk-in only, cash-only places… more about the vibe", Oct 19 ruling). Not stylist jobs or chair/suite rentals.
  // "Any shops looking for barbers near Sandy?" is a barber looking for a job (Oct 27 audit).
  const lookingForShopJob = /\b(shops?|salons?|barbershops?|barber shops?)\s+(looking for|hiring|that need|needing)\s+(a |an )?(barbers?|stylists?|hair ?stylists?|cosmetologists?)\b/i.test(post.text);
  const stylistJob = lookingForShopJob || /\b(join (our|my|the) team|booth|suite|chair rent|space to work|hiring|position|apprentice|licensed (barber|stylist|hair ?stylist|cosmetologist)s?)\b/i.test(post.text);
  // "Do you or someone you know cosplay any of the following? … Come be part of the Christkindlmarkt" casts
  // costumed performers, not an artist; "cosplay" is a keyword, so it otherwise reads as hair/makeup (Oct 27 audit).
  const castingCosplayers =
    /\b(do|does) (you|anyone)( or someone you know)? cosplay\b|\b(looking for|seeking|need|needed|wanted|calling( all)?)\b[^.!?\n]{0,30}\bcosplayers\b|\bcosplayers (needed|wanted)\b/i.test(post.text) &&
    !wantsArtist && !/\b(makeup|make up|hmu|mua|sfx)\b/i.test(post.text);
  if (
    facts.author_role === "seeking_service" && !hasOffer && !stylistJob && !onlyWantsModels &&
    sentenceAsksForService(post.text, ["haircut", "haircuts", "hair cut", "hair cuts", "barber", "barbershop", "taper fade", "hair trim", "hair salon", "wolf cut", "microlocs", "locs"])
  ) {
    facts.hiring_for_hair_or_makeup = true;
    facts.is_legitimate = true;
  }
  // "TFP, wardrobe and hair and make-up provided" is a shoot casting models with hair/makeup already
  // arranged, not a request for an artist (Oct 18, Salt Flats couple shoot). Unless they also ask for one.
  const hm = String.raw`(hair|makeup|make-up|make up|hmu|mua|hmua|h\/mu|glam)`;
  const hairMakeupProvided = new RegExp(
    String.raw`\b${hm}\b[^.!?\n]{0,40}?\b(provided|included|covered|taken care of)\b|\b(provides?|providing|includes?|including)\s+(professional\s+)?${hm}\b`,
    "i",
  ).test(post.text);
  const asksForArtist =
    /\b(looking for|in search of|iso|needs?|needed|seeking|hiring|calling all|recommend\w*)\b[^.!?\n]{0,40}\b(hair|makeup|make-up|make up|hmu|mua|hmua|stylist|artist)s?\b/i.test(post.text);
  // "THE ULTIMATE WEDDING GIVEAWAY… how to enter: follow all vendors, tag your friends" is vendors
  // promoting themselves, even though a prize includes "beauty" (Nov 6 audit).
  const giveawayPromo =
    /\bgiveaways?\b/i.test(post.text) && /\b(how to enter|to enter|enter to win|winners?|tag (your|a|\d+) friends?|follow (all|us)|like this post)\b/i.test(post.text);
  // "We're considering making our storefront rentable for a vendor (baker, photographer, MUA)… take our survey"
  // is renting space to vendors, not hiring one (Nov 6 audit).
  const rentingSpaceToVendors =
    /\b(rental space|rentable|storefront space|space (for rent|available)|(room|suite|station) (for rent|available)|take our survey|vendor interest)\b/i.test(post.text) && !asksForArtist;
  const reasons: string[] = [];
  // Checked in code: the model often misses that a date has passed (or resolves "this Saturday" from today).
  if (eventHasPassed(post.text, isoDate, post.postedAt ?? null, now)) reasons.push("The event date has already passed");
  if (facts.author_role === "offering_service") reasons.push("A provider advertising their own services, not someone looking for one");
  else if (facts.author_role !== "seeking_service") reasons.push("Not a request for a service");
  else if (onlyWantsModels && !passedOnHairMakeup) reasons.push("Looking for models to work on, not a hair or makeup artist");
  else if (modelOfferingSelf) reasons.push("A model looking for shoots to model in, not hiring a hair or makeup artist");
  else if (askingAboutExperience) reasons.push("Asking about others' experience with a business, not looking for someone");
  // "Looking for licensed barber(s)" is a shop recruiting (booth rent, "join our team"), not a client.
  else if (/\blooking for (a |an )?licensed barbers?\b/i.test(post.text)) reasons.push("A barbershop hiring, not someone wanting a haircut");
  else if (lookingForShopJob) reasons.push("A barber or stylist looking for a job, not someone wanting a haircut");
  else if (castingCosplayers) reasons.push("Casting cosplayers or performers, not hiring a hair or makeup artist");
  else if (giveawayPromo && !passedOnHairMakeup) reasons.push("A giveaway promoting vendors, not someone looking for one");
  else if (rentingSpaceToVendors && !passedOnHairMakeup) reasons.push("Renting space to vendors, not hiring one");
  else if (!facts.hiring_for_hair_or_makeup || !(hairMakeupEvidence || passedOnHairMakeup)) {
    reasons.push("Not asking for hair or makeup (e.g. a casting call, photographer, or other vendor request)");
  }
  else if (hairMakeupProvided && !asksForArtist && !passedOnHairMakeup) {
    reasons.push("Hair and makeup are already provided; not looking for an artist");
  }
  // "Our makeup artist just cancelled" is why they need another (qwen3 marks it as already having one).
  else if (
    facts.already_has_provider && !quotedRequest && !passedOnHairMakeup &&
    !/\b(cancel+ed|cancel+ing|fell through|bailed|backed out|no[- ]show|unresponsive|stopped (responding|answering)|ghosted|(fallen|fell|got|is|was) (ill|sick)|can'?t make it|double[- ]booked)\b/i.test(post.text)
  ) reasons.push("Already has a provider; not looking for another");
  else if (facts.intent === "none") reasons.push("No request to hire anyone");
  else if (!facts.is_legitimate) reasons.push("Not a fit for this business");
  if (locationTier === "outside" && !inTravelArea && !facts.open_to_travel) reasons.push("Outside the service area");
  const isLegitimate = reasons.length === 0;

  const { score, breakdown } = scoreLead({ ...facts, service_category: service }, locationTier, miles, inTravelArea);
  const home = settings.home_location?.split(",")[0];
  const distanceNote =
    miles !== null ? ` About ${Math.round(miles)} miles from ${home}${inTravelArea ? " (travel area)" : ""}.` : "";



  return {
    summary: facts.summary,
    is_legitimate: isLegitimate,
    service_category: service,
    service_detail: facts.service_detail,
    location: facts.location,
    location_tier: locationTier,
    event_type: facts.event_type,
    event_date: eventDate,
    event_date_iso: isoDate,
    lead_score: isLegitimate ? score : Math.min(score, NON_LEAD_MAX),
    score_reason: [
      isLegitimate ? `${breakdown}.` : `${reasons.join(". ")}.`,
      facts.notes,
      distanceNote.trim(),
    ]
      .filter(Boolean)
      .join(" "),
    // Kept in the stored analysis for reference.
    ...{
      author_role: facts.author_role,
      intent: facts.intent,
      hiring_for_hair_or_makeup: facts.hiring_for_hair_or_makeup,
      hair_makeup_quote: raw.hair_makeup_quote,
      open_to_travel: facts.open_to_travel,
      event_time: facts.event_time,
    },
  } as LeadAnalysis;
}
