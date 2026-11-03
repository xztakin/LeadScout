// Regression test for the Facebook group reader against a fake page that behaves like Facebook:
// posts unload when scrolled past, timestamps are scrambled and only readable from a hover
// tooltip, post links resolve on hover, Q&A answers are nested, and the sidebar traps the wheel.
// Run: npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/facebook-feed.test.mts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { readGroup } from "@/lib/sources/facebook-groups";

const H = 3600e3, D = 24 * H;
const now = Date.now();
const fmt = (t: number) => new Date(t).toLocaleString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).replace(/, (\d+:\d+)/, " at $1");
// readGroup remembers which posts it read; keep that out of the real database.
process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "leadscout-feed-test-")), "test.db");

const basePosts = [
  { a: "Lydia Moffitt", t: now - 0.5 * H, x: "Brides! I only have TWO dates left for 2027 bridal hair and makeup, message me!" },
  { a: "Bella Marie", t: now - 1.5 * H, x: "Hi everyone! I'm looking for budget friendly hair and makeup artists for my wedding on May 20th, 2027, in Richfield, Utah! I'm hoping to find someone who can do hair and makeup for me and my bridal party. Does anyone have recommendations for artists in the area or anyone willing to travel to Richfield? I'd love to see their work and get pricing information!" },
  ...Array.from({ length: 16 }, (_, i) => ({ a: `Vendor ${i}`, t: now - (3 + i * 14) * H, x: `Post ${i}: local wedding vendor announcement number ${i} with plenty of words` })),
  ...Array.from({ length: 8 }, (_, i) => ({ a: `Old ${i}`, t: now - (8 + i) * D, x: `Old post ${i}: someone sold a dress, nothing to see here at all` })),
];
const scramble = (s: string) => s.split("").map((c) => c + "͏").join("");
const page_ = (posts: typeof basePosts) => `<!doctype html><html><head><title>(20+) Utah Weddings | Facebook</title><style>
body{margin:0} #nav{position:fixed;left:0;top:0;width:300px;height:100vh;overflow-y:auto;overscroll-behavior:contain}
#main{margin-left:320px;width:700px} .slot{min-height:500px} #tip{position:fixed;bottom:0;right:0;pointer-events:none}
</style></head><body><div id="nav">${"<div style='height:40px'>x</div>".repeat(80)}</div>
<div id="main" role="main"><h1>Utah Weddings</h1><div role="feed" id="feed"><div>sort group feed by<br>New posts</div></div></div>
<script>
const posts = ${JSON.stringify(posts.map((p, i) => ({ ...p, when: fmt(p.t), id: 3664388963700000 + i, decoy: scramble("nrdtsSoeopi" + (i % 9)) })))};
let shown = 0; const feed = document.getElementById("feed");
function render(slot, p) {
  slot.innerHTML = '<div role="article"><h3><a href="/groups/569970016490615/user/1/">' + p.a + '</a></h3>' +
    '<span>' + "Facebook\\n".repeat(4) + '</span><a class="ts" href="?">' + p.decoy + '</a>' +
    '<div data-ad-preview="message"><div dir="auto">' + p.x.slice(0, 160) + (p.x.length > 160 ? '…' : '') + '</div></div>' +
    (p.x.length > 160 ? '<div role="button" class="more">See more</div>' : '') +
    '<div role="article" aria-label="Answer by Someone"><a href="?">' + "x\\u034F1\\u034Fh\\u034F" + '</a><div dir="auto">Messaged you!</div></div></div>';
  const more = slot.querySelector(".more");
  if (more) more.onclick = () => { slot.querySelector('[data-ad-preview] div').textContent = p.x; more.remove(); };
  const ts = slot.querySelector(".ts");
  ts.onmouseenter = () => { console.log("enter " + p.a);
    ts.setAttribute("href", "https://www.facebook.com/groups/569970016490615/posts/" + p.id + "/?__cft__[0]=x");
    let tip = document.getElementById("tip"); if (!tip) { tip = document.createElement("div"); tip.id = "tip"; tip.setAttribute("role", "tooltip"); document.body.appendChild(tip); }
    tip.textContent = p.when; };
  ts.onmouseleave = () => { console.log("leave " + p.a); document.getElementById("tip")?.remove(); };
}
function more() { for (let i = 0; i < 3 && shown < posts.length; i++, shown++) { const slot = document.createElement("div"); slot.className = "slot"; slot.dataset.i = shown; feed.appendChild(slot); render(slot, posts[shown]); } }
more();
addEventListener("scroll", () => {
  if (innerHeight + scrollY > document.body.scrollHeight - 800) setTimeout(more, 200);
  // Virtualize: empty posts far above the screen (Facebook keeps the slot but drops its content).
  for (const slot of feed.querySelectorAll(".slot")) { const r = slot.getBoundingClientRect();
    if (r.bottom < -1500 && slot.innerHTML) { slot.style.height = r.height + "px"; slot.innerHTML = ""; }
    else if (!slot.innerHTML && r.bottom > -1500 && r.top < innerHeight + 1500) render(slot, posts[Number(slot.dataset.i)]); }
});
</script></body></html>`;

async function scan(label: string, posts: typeof basePosts) {
  const browser = await chromium.launch(); const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const html = page_(posts);
  await context.route("**/*", (r) => new URL(r.request().url()).hostname === "www.facebook.com" ? r.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : r.abort());
  console.log(`\n=== ${label}`);
  const out = await readGroup(page, "https://www.facebook.com/groups/569970016490615");
  await browser.close();
  return out;
}

const out = await scan("first scan", basePosts);
const bella = out.find((p) => p.authorName === "Bella Marie");
console.log(`returned ${out.length} posts (want 14: Lydia, Bella and vendors 0-11; the rest are over 7 days old)`);
console.log("Bella found:", !!bella, "| full text (See more expanded):", bella?.text.includes("pricing information"), "| answer leaked:", bella?.text.includes("Messaged"));
console.log("all have real times:", out.every((p) => p.postedAt), "| all have post links:", out.every((p) => p.url?.includes("/posts/")));

const again = await scan("second scan, nothing new", basePosts);
console.log(`returned ${again.length} posts (want 0: stops at posts read in the first scan)`);

const fresh = [
  { a: "New Bride", t: now - 0.1 * H, x: "Just got engaged! Looking for a hair and makeup artist for my June 2027 wedding in Lehi" },
  { a: "New Cosplayer", t: now - 0.2 * H, x: "Anyone do cosplay makeup? Need a Jinx look for FanX next month" },
];
const third = await scan("third scan, 2 new posts on top", [...fresh, ...basePosts]);
console.log(`returned ${third.length} posts (want 2): ${third.map((p) => p.authorName).join(", ")}`);

// Nov 3: a post an admin approves late appears at its original time, below posts already read.
const withLate = (author: string) => {
  const list = [...fresh, ...basePosts];
  list.splice(7, 0, { a: author, t: (list[6].t + list[7].t) / 2, x: `${author}: does anyone know a hairstylist who can do an updo for my sister's wedding in Orem on Dec 12?` });
  return list;
};
const late = await scan("fourth scan, a late-approved post below posts already read", withLate("Late Bride"));
console.log(`returned ${late.length} posts (want 1): ${late.map((p) => p.authorName).join(", ")}`);
process.env.FACEBOOK_LATE_POST_HOURS = "0";
const lateOld = await scan("fifth scan, same but with the late-post window off", withLate("Later Bride"));
console.log(`returned ${lateOld.length} posts (want 0: without the window it stops at the first posts already read)`);
delete process.env.FACEBOOK_LATE_POST_HOURS;

// --- Parallel: three different groups read at once in tabs of one browser (as the scanner does).
{
  const groupPosts = (tag: string) =>
    Array.from({ length: 10 }, (_, i) => ({ a: `${tag} member ${i}`, t: now - (2 + i * 20) * H, x: `${tag} post ${i}: looking for a makeup artist for an event` }));
  const groups = { "111111111111111": groupPosts("Alpha"), "222222222222222": groupPosts("Bravo"), "333333333333333": groupPosts("Charlie") };
  const browser = await chromium.launch(); const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route("**/*", (r) => {
    const url = new URL(r.request().url());
    const id = url.pathname.match(/\/groups\/(\d+)/)?.[1] as keyof typeof groups | undefined;
    return url.hostname === "www.facebook.com" && id && groups[id] ? r.fulfill({ contentType: "text/html; charset=utf-8", body: page_(groups[id]) }) : r.abort();
  });
  console.log("\n=== parallel: 3 groups at once");
  const t0 = Date.now();
  const results = await Promise.all(Object.keys(groups).map(async (id, i) => {
    const tab = await context.newPage();
    return readGroup(tab, `https://www.facebook.com/groups/${id}`, undefined, `${i + 1}/3`);
  }));
  await browser.close();
  const [alpha, bravo, charlie] = results;
  const clean = (list: typeof alpha, tag: string) => list.every((p) => p.authorName?.startsWith(tag) && p.postedAt && p.url?.includes("/posts/"));
  console.log(`returned ${alpha.length}/${bravo.length}/${charlie.length} posts (want 9 each: 2h to ~6.8 days old) in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  console.log(`no mix-ups between tabs, all with times and links: ${clean(alpha, "Alpha") && clean(bravo, "Bravo") && clean(charlie, "Charlie")}`);
}
