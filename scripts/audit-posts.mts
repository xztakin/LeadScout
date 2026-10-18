// Helper for auditing new posts (the /audit-posts skill in .claude/skills/audit-posts/).
//
// Usage: npm run audit:dump [-- <out dir>]   Backs up the database, then writes every post not yet
//                                            audited to <out dir> (default data/audit/): leads.txt
//                                            (posts the AI labeled) and filtered.txt (posts the
//                                            keyword filter screened out).
//        npm run audit:mark [-- <out dir>]   Marks what the last dump covered as audited (run after
//                                            the audit is done and any corrections are applied). Rows
//                                            the scanner added after the dump stay for the next audit.
//
// "Audited" is the audited_at column on leads and posts (migration 15). Leads are listed leads-first.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db } from "@/lib/db/client";

const [command = "dump", outArg] = process.argv.slice(2);
const outDir = outArg || "data/audit";
// When the last dump ran, so mark only covers rows that were in it.
const dumpedAtPath = path.join(outDir, "dumped-at.txt");
const flat = (text: string | null, max: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

if (command === "dump") {
  const dbPath = process.env.DATABASE_PATH || "data/leadscout.db";
  // Same format as the created_at / first_seen_at defaults, so plain string comparison works.
  const dumpedAt = new Date().toISOString();
  const stamp = dumpedAt.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  db().pragma("wal_checkpoint(TRUNCATE)");
  copyFileSync(dbPath, path.join(path.dirname(dbPath), `leadscout-backup-${stamp}.db`));

  mkdirSync(outDir, { recursive: true });
  const leads = db()
    .prepare(
      `select id, coalesce(source_channel, source) channel, is_legitimate, lead_score, summary, location, post_text,
              posted_at, coalesce(event_date_iso, event_date) event, score_reason, notified_at, review
       from leads where audited_at is null and created_at <= @dumpedAt order by is_legitimate desc, created_at`,
    )
    .all({ dumpedAt }) as Record<string, string | number | null>[];
  writeFileSync(
    path.join(outDir, "leads.txt"),
    leads
      .map(
        (l, i) =>
          `L${i} ${String(l.id).slice(0, 8)} [${l.is_legitimate ? "LEAD" : "not"} ${l.lead_score}] ${l.channel} | posted ${String(l.posted_at ?? "?").slice(0, 10)} | event ${l.event ?? "-"} | loc ${l.location ?? "-"}` +
          `${l.notified_at ? " | alerted" : ""}${l.review ? ` | reviewed:${l.review}` : ""}\n` +
          `  AI: ${flat(l.summary as string, 200)}\n  WHY: ${flat(l.score_reason as string, 140)}\n  ${flat(l.post_text as string, l.is_legitimate ? 700 : 350)}\n`,
      )
      .join(""),
  );
  const filtered = db()
    .prepare("select source_channel, post_text from posts where audited_at is null and first_seen_at <= ? and outcome in ('filtered', 'held')")
    .all(dumpedAt) as { source_channel: string | null; post_text: string }[];
  writeFileSync(
    path.join(outDir, "filtered.txt"),
    filtered.map((p, i) => `F${i} [${p.source_channel ?? "?"}] ${flat(p.post_text, 240)}\n`).join(""),
  );
  writeFileSync(dumpedAtPath, dumpedAt);
  const leadCount = leads.filter((l) => l.is_legitimate).length;
  console.log(`Backed up the database (leadscout-backup-${stamp}.db).`);
  console.log(`${leads.length} AI-labeled post(s) to audit (${leadCount} leads, ${leads.length - leadCount} not) → ${outDir}/leads.txt`);
  console.log(`${filtered.length} keyword-filtered post(s) → ${outDir}/filtered.txt`);
} else if (command === "mark") {
  if (!existsSync(dumpedAtPath)) {
    console.error(`No dump found in ${outDir}. Run npm run audit:dump first.`);
    process.exit(1);
  }
  const dumpedAt = readFileSync(dumpedAtPath, "utf8").trim();
  const now = new Date().toISOString();
  const l = db().prepare("update leads set audited_at = ? where audited_at is null and created_at <= ?").run(now, dumpedAt).changes;
  const p = db().prepare("update posts set audited_at = ? where audited_at is null and first_seen_at <= ?").run(now, dumpedAt).changes;
  console.log(`Marked ${l} lead row(s) and ${p} post row(s) audited (everything added before the ${dumpedAt} dump).`);
  const later = (db().prepare("select count(*) n from leads where audited_at is null").get() as { n: number }).n;
  if (later) console.log(`${later} lead row(s) added since the dump left for the next audit.`);
} else {
  console.error("Usage: npm run audit:dump [-- <out dir>] | npm run audit:mark [-- <out dir>]");
  process.exit(1);
}
