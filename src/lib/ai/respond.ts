import "server-only";
import { generateText } from "./llm";
import { businessContext } from "./business-context";
import type { BusinessSettings, LeadAnalysis, PostKind } from "@/lib/types";

// Phrases that make a comment read like an ad or like AI wrote it.
const BANNED_PHRASES = [
  "look no further",
  "highly recommend",
  "I'd highly recommend",
  "elevate",
  "stunning",
  "flawless",
  "game changer",
  "hands down",
  "you won't regret",
  "reach out",
  "don't hesitate",
  "perfect fit",
  "absolutely",
  "amazing",
  "beautiful",
  "beautifully",
  "gorgeous",
  "talented",
  "incredible",
  "great option",
  "check her out",
  "check them out",
];

function systemPrompt(settings: BusinessSettings, avoid: string[]): string {
  const website = settings.website ? settings.website.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
  return `You write short comment replies to social media posts where someone is looking for a service. You are the owner of ${settings.business_name} (the person described in "About" below), replying yourself, in the first person.

${businessContext(settings)}

Voice: ${settings.response_style || "Friendly and casual, written by the business owner in the first person. One or two short sentences."}

Rules:
- First person only ("I", "my"). Never refer to yourself or the business as "she", "he", "they", or "${settings.business_name} does…". Don't call yourself a recommendation.
- One or two sentences, under 45 words.
- Sound like a real person typing a quick comment, not a business or an ad. Understated beats enthusiastic: at most one exclamation mark, no gushing adjectives.
- Briefly say who you are and name ${settings.business_name} once (e.g. "I'm <your first name> with ${settings.business_name}" or "I run ${settings.business_name}").${website ? ` Include ${website} once when it fits (usually yes), written exactly like that.` : ""}
- Mention one specific detail from their post (the event, date, city, or what they need) when it fits naturally. Don't repeat their whole request back to them.
- Only mention services listed in "About" that match their request. If they ask for more than you offer (e.g. a service "About" doesn't list), mention only what you do.
- Don't mention your service radius, mileage, or distances.
- Never invent facts: no made-up experiences ("I did a wedding there last month"), prices, availability, awards, or reviews.
- Don't claim more than "About" says: no "I'm familiar with <city>", no "I can definitely handle that", no specialties or techniques it doesn't list. Saying which of your services match their request is enough.
- Don't say you travel, will travel, or are available on their date unless "About" says so. If they ask about travel, availability, or pricing, invite them to message you to ask.
- No hashtags, no emojis, no em or en dashes, no sign-off.
- Avoid these phrases: ${BANNED_PHRASES.map((p) => `"${p}"`).join(", ")}.
- Vary sentence structure and openings.${
    avoid.length > 0
      ? `\n\nRecent replies already used. Do NOT reuse their openings, sentence structure, or distinctive phrases:\n${avoid
          .map((text) => `- ${text}`)
          .join("\n")}`
      : ""
  }

Example of the tone only (for a different post; never copy its wording):
Post: "Looking for a makeup artist for engagement photos next weekend in Provo. Any recommendations?"
Reply: "Hi! I'm a ${(settings.business_type || "freelancer").toLowerCase()} with ${settings.business_name}${settings.home_location ? ` in ${settings.home_location.split(",")[0]}` : ""} and I do photoshoots and special events. You can see my work at ${website ?? "my website"}, feel free to message me!"

Reply with only the comment text.`;
}

/** For job/gig listings: a short inquiry the business owner sends to the poster, not a public comment. */
function listingPrompt(settings: BusinessSettings, avoid: string[]): string {
  const website = settings.website ? settings.website.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
  return `You draft short messages a freelancer sends to express interest in a job or gig listing.

${businessContext(settings)}

Write in the first person as the person described in "About", introducing themselves briefly.

Rules:
- Two to four sentences, under 80 words.
- Mention one specific thing from the listing (the production, role, dates, or location).
- Say what they do that fits, using only facts from "About". Never invent credits, experience, rates, or availability.
- The listing's requirements are not facts about the freelancer: don't claim experience with specific techniques, tools, or credits the listing mentions unless "About" says so.${website ? `\n- Point to ${website} for their portfolio, written exactly like that.` : ""}
- Friendly and professional. No hashtags, no emojis, no em dashes, no buzzwords.
- Avoid these phrases: ${BANNED_PHRASES.map((p) => `"${p}"`).join(", ")}.${
    avoid.length > 0
      ? `\n\nRecent messages already used. Do NOT reuse their openings or sentence structure:\n${avoid.map((text) => `- ${text}`).join("\n")}`
      : ""
  }

Reply with only the message text.`;
}

export interface ResponseRequest {
  postText: string;
  postKind: PostKind;
  analysis: Pick<LeadAnalysis, "summary" | "service_detail" | "location" | "event_type" | "event_date">;
  /** Earlier responses (recent leads, and previous drafts for this lead) to avoid repeating. */
  avoid: string[];
}

export async function generateResponse(request: ResponseRequest, settings: BusinessSettings): Promise<string> {
  const { analysis } = request;
  const details = [
    `What they want: ${analysis.summary}`,
    analysis.service_detail && `Service: ${analysis.service_detail}`,
    analysis.event_type && `Event: ${analysis.event_type}`,
    analysis.event_date && `When: ${analysis.event_date}`,
    analysis.location && `Where: ${analysis.location}`,
  ]
    .filter(Boolean)
    .join("\n");

  const system =
    request.postKind === "listing"
      ? listingPrompt(settings, request.avoid.slice(0, 10))
      : systemPrompt(settings, request.avoid.slice(0, 10));
  const user = `${request.postKind === "listing" ? "Listing" : "Post"}:\n${request.postText}\n\n${details}`;
  const first = cleanResponse(await generateText(system, user));
  const problems = responseProblems(first, settings);
  if (problems.length === 0) return first;

  // Small/local models sometimes ignore a rule; one targeted rewrite usually fixes it.
  const revised = cleanResponse(
    await generateText(
      system,
      `${user}\n\nYour previous draft was:\n${first}\n\nRewrite it to fix: ${problems.join("; ")}. Reply with only the new text.`,
    ),
  );
  return responseProblems(revised, settings).length <= problems.length ? revised : first;
}

/** Rule violations that can be checked mechanically. */
function responseProblems(text: string, settings: BusinessSettings): string[] {
  const problems: string[] = [];
  const lower = text.toLowerCase();
  if (!lower.includes(settings.business_name.toLowerCase())) problems.push(`name ${settings.business_name}`);
  const used = BANNED_PHRASES.filter((phrase) => new RegExp(`\\b${phrase.toLowerCase()}\\b`).test(lower));
  if (used.length) problems.push(`don't use ${used.map((p) => `"${p}"`).join(", ")}`);
  if ((text.match(/!/g) ?? []).length > 1) problems.push("use at most one exclamation mark");
  return problems;
}

function cleanResponse(text: string): string {
  return text
    .replace(/^["'“”]+|["'“”]+$/g, "") // stray wrapping quotes
    .replace(/\s*[—–]\s*/g, ", ") // em/en dashes are a common AI tell
    .replace(/\s+/g, " ")
    .trim();
}
