// Runs sample posts through the configured LLM (no database needed) to check scoring and reply quality.
// Usage: npm run check:llm   (uses LLM_* / OPENAI_* settings from .env.local)
import { classifyPost } from "@/lib/ai/classify";
import { generateResponse } from "@/lib/ai/respond";
import type { BusinessSettings } from "@/lib/types";

const settings: BusinessSettings = {
  business_name: "Kissed by Kenzie", website: "kissedbykenzie.com", business_type: "Freelance makeup artist",
  home_location: "American Fork, Utah", service_radius_miles: 45,
  priority_locations: ["American Fork", "Lehi", "Orem", "Provo", "Utah County", "Pleasant Grove", "Salt Lake City"],
  services_offered: ["Bridal & wedding", "Photoshoot", "Special event", "Halloween & SFX", "Cosplay", "Film & video", "Performance & stage"],
  business_description: "Kenzie is a freelance makeup artist based in American Fork, Utah. She does bridal, photoshoot, special-event, Halloween/SFX, cosplay, film/video, and performance makeup around Utah County and the Salt Lake area.",
  response_style: 'Casual and friendly, like a local passing along a recommendation for someone whose work they know. Refer to Kenzie as "she". One or two short sentences. No hard sell.',
  min_lead_score: 40, notify_threshold: 70,
  lead_rules: "Count as leads: people looking to hire a makeup artist for their own wedding, shoot, or event (or on behalf of someone), and freelance, contract, or one-off gig makeup work posted by film/video productions, photographers, theaters, brands, or event organizers. Staff or employee positions only count if they are on a film, TV, or video production. Salon, spa, retail, and cosmetics-counter jobs are not leads. Unpaid or trade-for-photos (TFP) work is low value.",
  scan_keywords: [], rss_feeds: [], reddit_subreddits: [], job_search_terms: [], job_search_location: "Utah", facebook_groups: [],
};

const posts: { text: string; kind?: "post" | "listing"; channel?: string }[] = [
  { text: "Looking for a makeup artist for engagement photos next weekend in Provo. Any recommendations?", channel: "Utah County Moms" },
  { text: "Getting married June 14 in Lehi!! Need hair and makeup for me + 5 bridesmaids. Who do you all love?", channel: "Utah Wedding Vendors" },
  { text: "Booking now for fall! I'm a licensed MUA in Orem, bridal and glam, DM me for rates 💄", channel: "Utah County Buy Sell Trade" },
  { text: "Job listing: Beauty Advisor / Makeup Artist\nCompany: Ulta Beauty\nLocation: Orem, UT\nType: permanent, part time\n\nUlta is hiring a part-time makeup artist for our Orem store.", kind: "listing" },
  { text: "Job listing: Key Makeup Artist - Feature Film\nCompany: Wasatch Pictures\nLocation: Salt Lake City, UT\nType: contract\nPay: $350/day\n\nIndependent feature shooting Nov 3-Dec 12 in SLC needs a key MUA with SFX experience (aging, wounds).", kind: "listing" },
  { text: "Student short film in Provo needs someone who can do zombie SFX makeup for 6 extras on Oct 25. Small budget but paid!", channel: "r/BYU" },
  { text: "Anyone know a good makeup artist in Phoenix for my sister's quinceañera?", channel: "r/phoenix" },
  { text: "What foundation do you guys use for oily skin? Mine keeps sliding off by noon", channel: "r/SaltLakeCity" },
];

const used: string[] = [];
for (const p of posts) {
  const t0 = Date.now();
  const a = await classifyPost({ source: "test", externalId: "x", url: null, text: p.text, channel: p.channel, kind: p.kind }, settings);
  let reply = "";
  if (a.is_legitimate) {
    reply = await generateResponse({ postText: p.text, postKind: p.kind ?? "post", analysis: a, avoid: used }, settings);
    used.unshift(reply);
  }
  console.log(`\n[${a.lead_score}] legit=${a.is_legitimate} | ${a.service_category} | ${a.location} (${a.location_tier}) | date=${a.event_date}→${a.event_date_iso} | ${((Date.now()-t0)/1000).toFixed(1)}s`);
  console.log(`  post: ${p.text.split("\n")[0].slice(0, 90)}`);
  console.log(`  why: ${a.score_reason}`);
  if (reply) console.log(`  reply: ${reply}`);
}
