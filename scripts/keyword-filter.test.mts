// Tests the pre-AI filter (keywords + request wording) with typos, capitalization, spacing, accents
// and emoji, and makes sure lookalike words don't trigger it. No AI needed.
// Run: npx tsx --env-file-if-exists=.env.local --conditions=react-server --tsconfig tsconfig.json scripts/keyword-filter.test.mts
import { getSettings } from "@/lib/db/settings";
import { keywordMatcher } from "@/lib/sources/normalize";
import { prefilterReason } from "@/lib/scanner/prefilter";

const settings = await getSettings();
const keywords = keywordMatcher(settings.scan_keywords)!;
const passes = (text: string) => prefilterReason(text, keywords);

const shouldPass = [
  "Need a MAKUP artist for my wedding",
  "looking for a mackeup artist in lehi",
  "MaKe-Up for prom??",
  "hairstylest needed for june 5",
  "hiar and makup for my bridesmaids",
  "Anyone know a good HMUA in provo",
  "need a mua ASAP",
  "makeupartist recs?",
  "who can do bridle hair for 6 girls",
  "any reccomendations for a hair stylist in orem",
  "Lookin for sum1 to do my face for prom",
  "busco maquillista para mi quinceañera",
  "QUINCEÑERA hair and makeup?",
  "💄 needed for Saturday!!",
  "anybody know someone for bridal looks? weding is in june",
  "need help with cosply makeup for fanx",
  "LOOKING FOR LASHES + GLAM for engagement pics",
  "Hair & Make Up for a music video shoot",
  "ISO someone for my wedding day hairdo and face",
  // every keyword from before still works on its own
  ...settings.scan_keywords.map((k) => `Text mentioning ${k} somewhere`),
  // looser rules: request wording alone, or an occasion plus a question
  "Anyone know someone who can help me get ready for my sister's big day",
  "Who's free on June 14 for a wedding?",
  "What do I need for prom pictures?",
  // an artist handing off a gig far away (Oct 20, face painters group)
  "Anyone located in Burley? I was contacted for a grand opening in Burley on Oct 30 in the evening. Any located near there and available?",
  // a time-only availability ask (Oct 25, face painters group)
  "Anyone have availability for October 31st 4PM-6PM in south Salt Lake City ?",
];
const shouldNotPass = [
  "Fair prices on chairs and tables for rent!",
  "Glamping trip this weekend in Moab, who's in?",
  "My mum's birthday party is Saturday",
  "Selling my wedding dress, size 6, $400",
  "We still have dates available for 2027 weddings, DM me!",
  "Congrats to all the brides this weekend!",
  "Chair rentals and linens for your reception",
  "Great hiking trail near Provo",
];
let fails = 0;
for (const t of shouldPass) { const m = passes(t); if (!m) fails++; console.log(`${m ? "ok  " : "FAIL"} pass     ${JSON.stringify(t).padEnd(62)} ${m ?? "DROPPED"}`); }
for (const t of shouldNotPass) { const m = passes(t); if (m) fails++; console.log(`${m ? "FAIL" : "ok  "} no pass  ${JSON.stringify(t).padEnd(62)} ${m ?? "dropped"}`); }
console.log(`\n${shouldPass.length + shouldNotPass.length - fails}/${shouldPass.length + shouldNotPass.length} as expected`);
