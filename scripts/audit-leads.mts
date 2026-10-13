// Read-only audit: re-classifies saved posts with the current classifier and reports disagreements.
// Checks every saved lead (possible false leads) and every rejected post that mentions hair/makeup
// and uses request wording (possible missed leads). Changes nothing in the database.
// Run: npx tsx --env-file-if-exists=.env.local --conditions=react-server --tsconfig tsconfig.json scripts/audit-leads.mts
import { classifyPost } from "@/lib/ai/classify";
import { db } from "@/lib/db/client";
import { getSettings } from "@/lib/db/settings";
import { phraseMatcher } from "@/lib/scanner/fuzzy";
import { looksLikeRequest } from "@/lib/scanner/prefilter";

type Row = {
  id: string; source: string; source_channel: string | null; external_id: string; url: string | null; post_text: string;
  author_name: string | null; posted_at: string | null; post_kind: "post" | "listing"; is_legitimate: number; lead_score: number;
  score_reason: string | null; status: string;
};
const settings = await getSettings();
const hairMakeup = phraseMatcher([...settings.scan_keywords, "hmu", "hmua", "mua", "updo", "lashes", "glam", "sfx"]);
const rows = db().prepare("select * from leads order by created_at").all() as Row[];
const leads = rows.filter((r) => r.is_legitimate);
const suspects = rows.filter((r) => !r.is_legitimate && hairMakeup.test(r.post_text) && looksLikeRequest(r.post_text));
console.log(`checking ${leads.length} saved leads and ${suspects.length} rejected posts that look like hair/makeup requests (of ${rows.length} saved posts)\n`);

const preview = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 150);
const changed: { kind: string; row: Row; now: { lead: boolean; score: number; reason: string } }[] = [];
for (const row of [...leads, ...suspects]) {
  const a = await classifyPost(
    { source: row.source, externalId: row.external_id, url: row.url, text: row.post_text, authorName: row.author_name, channel: row.source_channel, postedAt: row.posted_at, kind: row.post_kind },
    settings,
  );
  const was = Boolean(row.is_legitimate);
  if (a.is_legitimate !== was) {
    changed.push({ kind: was ? "LEAD → not a lead" : "not → LEAD", row, now: { lead: a.is_legitimate, score: a.lead_score, reason: a.score_reason } });
    console.log(`${was ? "LEAD → not a lead" : "not → LEAD     "} [${row.lead_score} → ${a.lead_score}] ${row.source_channel ?? row.source}`);
    console.log(`    post: ${preview(row.post_text)}`);
    console.log(`    now:  ${a.score_reason.slice(0, 160)}`);
    console.log(`    id:   ${row.id}  status: ${row.status}\n`);
  }
}
console.log(`\n${changed.filter((c) => c.kind.startsWith("LEAD")).length} saved lead(s) the current classifier rejects; ` +
  `${changed.filter((c) => !c.kind.startsWith("LEAD")).length} rejected post(s) it now calls leads.`);
