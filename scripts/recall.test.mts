// Recall test: real leads phrased the way people actually write (often without the word "makeup").
// Each must pass the pre-AI filter (keyword or request wording) AND be classified as a lead.
// Run (needs Ollama or an OpenAI key): npx tsx --env-file-if-exists=.env.local --conditions=react-server --tsconfig tsconfig.json scripts/recall.test.mts
import { classifyPost } from "@/lib/ai/classify";
import { getSettings } from "@/lib/db/settings";
import { keywordMatcher } from "@/lib/sources/normalize";
import { prefilterReason } from "@/lib/scanner/prefilter";

const settings = await getSettings();
const keywords = keywordMatcher(settings.scan_keywords)!;
const cases: [string, boolean, string][] = [
  ["bridal looks, no keyword", true, "Anyone know someone who can do bridal looks for my wedding in Lehi on May 3, 2027?"],
  ["quince beauty team", true, "Need a beauty team for my daughter's quinceañera in West Valley on Dec 12! 6 girls total"],
  ["who did your glam", true, "Who did your wedding day glam?? Need recs for my June 2027 wedding in Provo"],
  ["do my face for prom", true, "ISO someone to do my face for prom in Orem, it's on April 18 2027!"],
  ["Spanish request", true, "Busco maquillista para mi boda en Provo el 14 de junio de 2027, ¿alguna recomendación?"],
  ["lashes + glam engagement", true, "Looking for lashes and glam for my engagement photos in Draper next month"],
  ["theater period looks", true, "Hiring: need someone to do period-accurate looks for 8 actors in a community theater play in American Fork in March, paid"],
  ["bridal updos", true, "Any recs for someone who does bridal updos in Utah County? Getting married 3/14/27"],
  ["bridesmaids getting ready", true, "Does anyone have someone they love for doing bridesmaids on the wedding morning? Orem, August 2027"],
  ["halloween gore, will pay", true, "need someone to help w/ my halloween look this year, want something gory for a party on Oct 31, will pay! SLC"],
  ["DJ request (passes filter, must be rejected)", false, "Looking for a DJ for our wedding in Lehi next June, any recommendations?"],
];
let fails = 0;
for (const [label, want, text] of cases) {
  const passes = prefilterReason(text, keywords) !== null;
  const a = passes ? await classifyPost({ source: "facebook", externalId: "x", url: null, text, channel: "Utah Weddings" }, settings) : null;
  const lead = !!a?.is_legitimate;
  const ok = want ? passes && lead : !lead;
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label.padEnd(44)} filter: ${prefilterReason(text, keywords) ?? "DROPPED"}${a ? ` → ${lead ? "LEAD" : "not"} [${a.lead_score}] ${a.score_reason.slice(0, 70)}` : ""}`);
}
console.log(`\n${cases.length - fails}/${cases.length} as expected`);
