import { db } from "@/lib/db/client";
import { reviewLead } from "@/lib/db/audit";
import { updateLead, getLead } from "@/lib/db/leads";
import { classifyPost } from "@/lib/ai/classify";
import { getSettings } from "@/lib/db/settings";
import { ingestPosts } from "@/lib/pipeline/process";
const settings = await getSettings();
const full = (p: string) => (db().prepare("select id from leads where id like ?").get(`${p}%`) as { id: string }).id;
async function rescore(id: string) {
  const lead = (await getLead(id))!;
  const a = await classifyPost({ source: lead.source, externalId: lead.external_id, url: lead.url, text: lead.post_text, channel: lead.source_channel, postedAt: lead.posted_at ?? undefined } as never, settings);
  const { summary, is_legitimate, service_category, service_detail, location, location_tier, event_type, event_date, event_date_iso, lead_score, score_reason } = a;
  const u = await updateLead(id, { summary, is_legitimate, service_category, service_detail, location, location_tier, event_type, event_date, event_date_iso, lead_score, score_reason, analysis: a as never });
  console.log(id.slice(0, 8), u.is_legitimate, u.lead_score, u.review, u.event_date_iso, "|", u.score_reason.slice(0, 120));
}
// Ulta: the owner's ruling says not a lead.
const ulta = full("e214642e");
await reviewLead(ulta, "wrong");
await rescore(ulta);
// Tremonton (date year) and the camper (date range): re-score with the fixed date code.
await rescore(full("2addebe3"));
await rescore(full("8cba1cdd"));
// Burley: filtered before the AI; send it through the normal pipeline now.
const p = db().prepare("select * from posts where post_text like 'Anyone located in Burley%' limit 1").get() as any;
const [res] = await ingestPosts([{ source: p.source, externalId: p.external_id, url: p.url, text: p.post_text, channel: p.source_channel, channelKey: p.channel_key, authorName: p.author_name, postedAt: p.posted_at, kind: p.post_kind ?? "post" } as never], "audit-rescue", settings);
const lead = (res as any).lead;
console.log("burley", res.status, lead?.id?.slice(0, 8), lead?.is_legitimate, lead?.lead_score, lead?.notified_at, "|", lead?.score_reason);
if (lead) db().prepare("update posts set outcome = 'analyzed', lead_id = ? where source = ? and external_id = ?").run(lead.id, p.source, p.external_id);
