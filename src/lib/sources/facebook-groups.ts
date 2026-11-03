import "server-only";
import { existsSync } from "node:fs";
import { assertFacebookAccess, watchFacebookAccess } from "./facebook-access";
import type { BrowserContext, Locator, Page } from "playwright";
import { activeFacebookGroups } from "@/lib/db/facebook-group-skips";
import { ensureLoggedIn, facebookCredentials, FacebookSessionError, fbLog, facebookVerificationRequired, markFacebookVerificationRequired } from "./facebook-auth";
import { facebookProfileDir, facebookHeadless, openFacebookBrowser } from "./facebook-browser";
import { scrollFacebookFeed, pauseToRead } from "./facebook-scroll";
import { sleepWatch } from "@/lib/sleep";
import { skipFacebookGroup } from "@/lib/db/facebook-group-skips";
import { postDatePoints, recordChannelScan, rememberPostDates, rememberSeenPosts, seenPostTimes } from "@/lib/db/channel-stats";
import { numericPostId, PostDateChecker } from "./facebook-post-dates";
import { facebookBaseMinutes, rankChannels } from "@/lib/scanner/group-tiers";
import { facebookGroupId } from "./facebook-group-id";
import { firstPostTime } from "./facebook-time";
import { contentHash, normalizeFacebookUrl } from "./normalize";
import type { AutomatedLeadSource, RawPost } from "./types";
import { postOpsAlert } from "@/lib/ops-alerts";

/**
 * OPT-IN: reads recent posts from Facebook groups you've joined, using a real browser
 * with a profile you logged into yourself (`npm run facebook:login`), or logged into
 * automatically with FACEBOOK_EMAIL / FACEBOOK_PASSWORD (see facebook-auth.ts).
 *
 * Automated access is against Facebook's terms and can get the account checkpointed or
 * restricted. To keep the footprint small this source is read-only, slow (one group at a
 * time, at most every FACEBOOK_SCAN_INTERVAL_MINUTES), and stops as soon as Facebook asks
 * for a login or security check. It deliberately does not try to evade bot detection.
 */

export { facebookProfileDir } from "./facebook-browser";

const enabled = () => process.env.FACEBOOK_SCRAPER_ENABLED === "true";
const intervalMinutes = facebookBaseMinutes;
/** Keep scrolling a group until the posts reaching the bottom are older than this. */
const lookbackDays = () => Math.max(1, Number(process.env.FACEBOOK_LOOKBACK_DAYS || 7));
/** Safety cap on scrolls per group, for very busy groups or when post times can't be read. */
const maxScrolls = () => Math.min(100, Math.max(1, Number(process.env.FACEBOOK_MAX_SCROLLS || 50)));
/** How many groups to read at once (separate tabs, same login). More is faster but busier-looking. */
const groupConcurrency = () => Math.min(4, Math.max(1, Number(process.env.FACEBOOK_GROUP_CONCURRENCY || 1)));
/** How long after first reading a post a late-approved post may still appear above it (FACEBOOK_LATE_POST_HOURS). */
const latePostHours = () => Math.max(0, Number(process.env.FACEBOOK_LATE_POST_HOURS ?? 48));
/** Most already-read posts in a row to look past for late-approved ones before stopping. */
const maxSeenRun = () => Math.max(3, Number(process.env.FACEBOOK_MAX_SEEN_RUN || 25));
export const groupDelayMs = () => Math.max(5, Number(process.env.FACEBOOK_GROUP_DELAY_SECONDS || 5)) * 1000;

interface ExtractedPost {
  text: string;
  author: string | null;
  permalink: string | null;
  /** Short link texts / labels that may hold the post time ("3h", "Yesterday at 4:12 PM"...). */
  timeTexts: string[];
}

export const facebookGroupsSource: AutomatedLeadSource = {
  id: "facebook-groups",
  label: "Facebook groups (browser, opt-in)",
  kind: "automated",
  jitter: true,
  get minIntervalMinutes() {
    return intervalMinutes();
  },

  missingConfig(settings) {
    if (!enabled()) return "Off. Opt in with FACEBOOK_SCRAPER_ENABLED=true (see README for the risks).";
    if (facebookVerificationRequired(facebookProfileDir())) return "Paused for a Facebook security check or activity restriction. Resolve it in Facebook, then run `npm run facebook:login`. Email backup continues separately.";
    if (!existsSync(facebookProfileDir()) && !facebookCredentials()) {
      return "Run `npm run facebook:login` once, or set FACEBOOK_EMAIL and FACEBOOK_PASSWORD.";
    }
    if (!settings.facebook_groups.length) return "Add Facebook group URLs on the Settings page.";
    return activeFacebookGroups(settings.facebook_groups).length > 0
      ? null
      : "All configured groups are skipped while join requests are pending.";
  },

  async scan({ settings, emit }) {
    const groups = activeFacebookGroups(settings.facebook_groups);
    const skippedCount = settings.facebook_groups.length - groups.length;
    if (skippedCount) fbLog(`skipping ${skippedCount} group(s): join requests pending`);
    if (!groups.length) return { posts: [] };

    // Tiered scheduling: productive groups are scanned every run, quiet ones less often.
    const ranked = rankChannels("facebook", groups, facebookGroupId, intervalMinutes());
    const count = (tier: string) => ranked.filter((g) => g.tier === tier).length;
    const due = ranked.filter((g) => g.due);
    fbLog(`tiers: ${count("hot")} hot, ${count("warm")} warm, ${count("cold")} cold; ${due.length} due now`);
    for (const g of ranked) {
      fbLog(
        `  ${g.due ? "due " : "wait"} [${g.tier}] ${g.name ?? g.url} (${g.reason})` +
          (g.due ? "" : `; next ${new Date(g.nextDueAt!).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`),
      );
    }
    if (!due.length) return { posts: [] };
    let context: BrowserContext;
    const headless = facebookHeadless();
    fbLog(`opening ${headless ? "headless" : "visible"} browser (profile: ${facebookProfileDir()})`);
    try {
      context = await openFacebookBrowser(facebookProfileDir(), headless);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/ProcessSingleton|already in use|lock/i.test(message)) {
        throw new Error("The Facebook browser profile is in use (is `npm run facebook:login` still open?).");
      }
      throw err;
    }

    const posts: RawPost[] = [];
    const warnings: string[] = [];
    try {
      const firstPage = context.pages()[0] ?? (await context.newPage());
      watchFacebookAccess(context);
      await ensureLoggedIn(context, firstPage, facebookProfileDir());
      await assertFacebookAccess(firstPage);

      // Read several groups at once (FACEBOOK_GROUP_CONCURRENCY tabs sharing the login). Workers
      // take the next due group, best-first. A login wall or checkpoint stops every worker.
      const total = due.length;
      const workers = Math.min(groupConcurrency(), total);
      if (workers > 1) fbLog(`reading ${workers} groups at a time`);
      let next = 0;
      // Groups whose feed stopped loading after 0-2 posts: when most do, something on the page
      // (an overlay, a layout change) is blocking the reader, and every group is being missed.
      let groupsRead = 0;
      let nearEmpty = 0;
      let sessionError: FacebookSessionError | null = null;
      // Set when the computer went to sleep mid-group: stop rather than limp through the brief
      // maintenance wakes, and leave the remaining groups due for the next scan.
      let asleep = false;

      const worker = async (page: Page) => {
        let first = true;
        while (!sessionError && !asleep && next < total) {
          const index = next++;
          const { url: groupUrl, tier } = due[index];
          if (!first) await page.waitForTimeout(groupDelayMs());
          first = false;
          if (sessionError || asleep) return;
          const label = `${index + 1}/${total}`;
          fbLog(`group ${label} [${tier}]: ${groupUrl}`);
          const slept = sleepWatch();
          try {
            // With emit, each post goes to the scanner the moment it's read (instant alerts).
            const result = await readGroupWithStatus(page, groupUrl, emit ? (post) => emit([post]) : undefined, workers > 1 ? label : undefined);
            const groupPosts = result.posts;
            groupsRead++;
            if (result.stalled && result.read <= 2) nearEmpty++;
            posts.push(...groupPosts);
            recordChannelScan("facebook", facebookGroupId(groupUrl), groupPosts[0]?.channel ?? null, groupPosts.length);
            const withLinks = groupPosts.filter((p) => !p.externalId.startsWith("fbtext:")).length;
            fbLog(`  [${label}] read ${groupPosts.length} post(s) (${withLinks} with a direct link)`);
          } catch (err) {
            // A login wall or checkpoint means stop entirely rather than keep hitting Facebook.
            if (err instanceof FacebookSessionError) {
              sessionError ??= err;
              fbLog(`  [${label}] stopped: ${err.message}`);
              return;
            }
            const message = err instanceof Error ? err.message : String(err);
            // Not the group's fault: don't count the attempt, so it's read next scan.
            if (slept() > 30_000) {
              asleep = true;
              fbLog(`  [${label}] the computer went to sleep (${Math.round(slept() / 60_000)} min); stopping this run`);
              return;
            }
            // Count the attempt so a broken group waits for its next slot instead of retrying every run.
            recordChannelScan("facebook", facebookGroupId(groupUrl), null, 0);
            fbLog(`  [${label}] problem: ${message}`);
            warnings.push(`${groupUrl}: ${message}`);
          }
        }
      };

      const pages = [firstPage, ...(await Promise.all(Array.from({ length: workers - 1 }, () => context.newPage())))];
      await Promise.all(pages.map(worker));

      if (groupsRead >= 4 && nearEmpty / groupsRead >= 0.5) {
        const message = `${nearEmpty} of ${groupsRead} groups showed only 0-2 posts before the feed stopped loading. Something may be covering or breaking the group feed, so new posts are being missed.`;
        fbLog(`warning: ${message}`);
        warnings.push(message);
        alertFeedOutage(message);
      }
      if (asleep) warnings.push("Stopped early: the computer went to sleep. The remaining groups will be read on the next scan.");
      if (sessionError) {
        markFacebookVerificationRequired(facebookProfileDir());
        if (posts.length === 0) throw sessionError;
        warnings.push(`Browser scan stopped for a Facebook security check or activity restriction; kept ${posts.length} posts already read. Remaining groups were not scanned. Resolve the restriction, then run npm run facebook:login to resume.`);
      }
    } catch (err) {
      if (err instanceof FacebookSessionError) markFacebookVerificationRequired(facebookProfileDir());
      throw err;
    } finally {
      await context.close().catch(() => {});
    }

    if (posts.length === 0 && warnings.length === due.length) throw new Error(warnings.join("; "));
    // Streamed posts were already handed over; don't return them a second time.
    return { posts: emit ? [] : posts, warnings };
  },
};

let lastOutageAlertAt = 0;
/** Posts a feed-outage warning to the alerts channel, at most once every 6 hours while it lasts. */
function alertFeedOutage(message: string) {
  if (Date.now() - lastOutageAlertAt < 6 * 60 * 60 * 1000) return;
  lastOutageAlertAt = Date.now();
  void postOpsAlert(`⚠️ **Facebook group feeds look broken:** ${message} Check the scanner's browser window.`);
}

function groupBaseUrl(raw: string): { base: string; slug: string } {
  const match = raw.match(/facebook\.com\/groups\/([^/?#]+)/i);
  if (!match) throw new Error("Not a facebook.com/groups/... URL");
  return { base: `https://www.facebook.com/groups/${match[1]}/`, slug: match[1] };
}

/**
 * The group's name: the heading in the page's main area. (The first h1 on the page can be another
 * panel's, e.g. "Notifications" when that panel is open.)
 */
async function groupHeading(page: Page, fallback: string): Promise<string> {
  for (const selector of ['[role="main"] h1', "h1"]) {
    const text = (await page.locator(selector).first().textContent({ timeout: 3000 }).catch(() => null))?.trim();
    if (text && !/^notifications$/i.test(text)) return text;
  }
  return fallback;
}

export async function readGroup(
  page: Page,
  groupUrl: string,
  onPost?: (post: RawPost) => void,
  label?: string,
): Promise<RawPost[]> {
  return (await readGroupWithStatus(page, groupUrl, onPost, label)).posts;
}

/**
 * readGroup, also telling whether the feed stopped loading before the read was complete (before
 * reaching posts past the lookback or posts read in an earlier scan).
 */
export async function readGroupWithStatus(
  page: Page,
  groupUrl: string,
  onPost?: (post: RawPost) => void,
  label?: string,
): Promise<{ posts: RawPost[]; stalled: boolean; read: number }> {
  // With groups read in parallel, prefix each line with the group so the log stays readable.
  const log = (message: string) => fbLog(label ? `  [${label}] ${message.trimStart()}` : message);
  const { base, slug } = groupBaseUrl(groupUrl);
  watchFacebookAccess(page.context());
  await assertFacebookAccess(page);
  await page.goto(`${base}?sorting_setting=CHRONOLOGICAL`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  log(`  opened ${new URL(page.url()).pathname} ("${(await page.title().catch(() => "")).slice(0, 60)}")`);
  await assertFacebookAccess(page);
  if (await page.locator('input[name="email"]').count()) {
    throw new FacebookSessionError("Facebook is showing a login form. Run `npm run facebook:login`.");
  }

  const feed = page.locator('[role="feed"]').first();
  try {
    await feed.waitFor({ timeout: 20_000 });
  } catch {
    await assertFacebookAccess(page);
    // A join request still waiting for approval: pause the group (it shows on the dashboard as
    // pending, with a Resume button) instead of failing on it every run.
    const main = (await page.locator('[role="main"]').first().innerText({ timeout: 3000 }).catch(() => "")) || "";
    if (/Cancel request/i.test(main)) {
      const name = await groupHeading(page, slug);
      skipFacebookGroup({ name, url: base, reason: "Join request pending. Resume scanning once approved." });
      throw new Error(`Join request to "${name}" is still pending; skipping this group until you resume it on the dashboard.`);
    }
    throw new Error("No post feed found (not a member of this group, or Facebook's layout changed).");
  }
  const groupName = await groupHeading(page, slug);

  const days = lookbackDays();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  log(`  feed found in "${groupName}"; reading posts until they're over ${days} day(s) old (max ${maxScrolls()} scrolls)`);
  const toRaw = (post: CollectedPost): RawPost => {
    let url: string | null = null;
    if (post.permalink) {
      try {
        url = normalizeFacebookUrl(post.permalink);
      } catch {
        url = null;
      }
    }
    return {
      source: "facebook",
      // Without a permalink, fall back to the text so the same post isn't analyzed twice.
      externalId: url ?? `fbtext:${contentHash(post.text)}`,
      url: url ?? base,
      text: post.text.slice(0, 4000),
      authorName: post.author,
      channel: groupName,
      channelKey: facebookGroupId(groupUrl),
      postedAt: post.postedAt?.toISOString() ?? null,
    };
  };
  // Hand each recent post over as soon as it's read, so a lead is analyzed and alerted on while
  // the rest of the group (and the other groups) are still being read.
  const groupKey = facebookGroupId(groupUrl);
  const dates = new PostDateChecker(postDatePoints("facebook", groupKey));
  const read = await readFeed(
    page,
    feed,
    cutoff,
    log,
    (post) => {
      if (onPost && (!post.postedAt || post.postedAt.getTime() >= cutoff)) onPost(toRaw(post));
    },
    seenPostTimes("facebook", groupKey),
    dates,
  );
  // A read cut short (the feed stopped loading before reaching posts read earlier or past the
  // lookback) doesn't count as having read those posts: remembering them would leave a layer of
  // "already read" posts on top with a gap below, and the next working scan would stop there and
  // never read what was posted in the gap. That's how the Oct 24-31 feed outage (0-1 posts per
  // read) hid the Oct 27 "Looking for Utah's best MUA" request in Utah Weddings. Reading them
  // again is harmless: the scanner skips posts it has already analyzed.
  if (read.stalled && !read.reachedSeen) {
    log(`  feed stopped loading before reaching posts read earlier; not marking these ${read.readKeys.length} post(s) as read`);
  } else {
    rememberSeenPosts("facebook", groupKey, read.readKeys);
  }
  rememberPostDates("facebook", groupKey, dates.newPoints());
  if (dates.corrected) log(`  corrected ${dates.corrected} post date(s) that didn't fit the group's post ids`);
  const extracted = read.posts;
  log(`  stopped after ${read.scrolls} scroll(s): ${read.reason}`);

  // Drop posts we know are older than the lookback window; keep ones whose time couldn't be read.
  const recent = extracted.filter((post) => !post.postedAt || post.postedAt.getTime() >= cutoff);
  const undated = extracted.filter((post) => !post.postedAt).length;
  log(
    `  ${extracted.length} post(s) read; ${recent.length} within ${days} day(s)` +
      (undated ? ` (${undated} with no readable time, kept)` : ""),
  );

  return { posts: recent.map(toRaw), stalled: !!read.stalled, read: extracted.length };
}

/** Stable key for "already read" checks: the post's opening text, normalized (available before hovering). */
function seenKeyOf(fingerprint: string): string {
  return fingerprint.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);
}

interface CollectedPost extends ExtractedPost {
  postedAt: Date | null;
}

/** Characters Facebook mixes into scrambled timestamp links ("n͏r͏d͏t͏s͏S͏o͏…") to defeat scrapers. */
const SCRAMBLE_MARK = /\u034F/;

/**
 * Reads a (chronologically sorted) group feed post by post. Facebook only keeps posts near the
 * screen rendered and empties the rest, so each post must be read while it's on screen:
 * expand "See more", hover its timestamp (the real date only appears in a tooltip, and the post
 * link only resolves on hover), then extract it. Stops once two posts in a row are older than
 * `cutoff` (one old pinned post at the top doesn't count), the feed stops growing, or the scroll
 * cap is hit.
 */
async function readFeed(
  page: Page,
  feed: Locator,
  cutoff: number,
  log: (message: string) => void,
  onPost?: (post: CollectedPost) => void,
  seenBefore: Map<string, number> = new Map(),
  dates: PostDateChecker = new PostDateChecker(),
): Promise<{ posts: CollectedPost[]; scrolls: number; reason: string; readKeys: string[]; stalled?: boolean; reachedSeen?: boolean }> {
  const readKeys: string[] = [];
  let reachedSeen = false;
  let seenInARow = 0;
  let seenRun = 0;
  const settledBefore = Date.now() - latePostHours() * 60 * 60 * 1000;
  const posts: CollectedPost[] = [];
  const processed = new Set<string>();
  // Feed slots already handled (read, or still empty after one retry). Facebook appends slots and
  // unloads old ones, so without this every pass would re-visit every earlier, now-empty slot.
  const handledSlots = new Set<number>();
  // A post can be seen twice (e.g. truncated, then re-rendered expanded); match on link or opening text too.
  const collected = new Set<string>();
  let olderInARow = 0;
  // The previous post's tooltip: the same text again means a stuck tooltip, not this post's time.
  let lastTooltip = "";
  let stalls = 0;
  let timesRead = 0;

  for (let scroll = 0; scroll <= maxScrolls(); scroll++) {
    await assertFacebookAccess(page);
    const before = processed.size;
    const items = feed.locator(":scope > div");
    const count = await items.count();

    for (let i = 0; i < count; i++) {
      if (handledSlots.has(i)) continue;
      await assertFacebookAccess(page);
      const item = items.nth(i);
      // A cheap fingerprint first: skip posts already read. An empty slot is a post Facebook has
      // unloaded (or not loaded yet); bring it on screen so it renders, then look again.
      const readFingerprint = () =>
        item
          .evaluate((el) => {
            // Only posts count (they have a message body or a post container); feed controls like
            // "Sort group feed by: New posts" don't, and must not count toward "already read".
            const message = el.querySelector('[data-ad-preview="message"], [data-ad-rendering-role="story_message"]');
            if (!message && !el.querySelector('[role="article"]')) return "";
            return ((message as HTMLElement | null)?.innerText ?? (el as HTMLElement).innerText ?? "").trim().slice(0, 200);
          })
          .catch(() => "");
      let fingerprint = await readFingerprint();
      if (fingerprint.length < 10) {
        await item.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(600);
        fingerprint = await readFingerprint();
      }
      handledSlots.add(i);
      if (fingerprint.length < 10 || processed.has(fingerprint)) continue;
      processed.add(fingerprint);

      // Stop once we reach posts an earlier scan read long enough ago: the feed is newest-first, so
      // everything below them was read too. Three in a row, so one old pinned post doesn't stop it.
      // Posts first read within the late-post window don't count: a post an admin approves hours
      // after it was written appears at its original time, below posts already read (Nov 3: two
      // posts in "Looking for Hair in Utah" were never read). Skipping read posts is cheap (no
      // hover or click), but cap the run of them so a busy group isn't scrolled end to end.
      const key = seenKeyOf(fingerprint);
      readKeys.push(key);
      const firstSeen = seenBefore.get(key);
      if (firstSeen !== undefined) {
        reachedSeen = true;
        seenRun++;
        if (firstSeen < settledBefore) seenInARow++;
        if (seenInARow >= 3 || seenRun >= maxSeenRun()) {
          return { posts, scrolls: scroll, reason: `reached posts read in an earlier scan (${posts.length} new)`, readKeys };
        }
        continue;
      }
      seenInARow = 0;
      seenRun = 0;

      // Expand a truncated post (check first; clicking a missing button would wait for it).
      const seeMore = item.locator('div[role="button"]').filter({ hasText: /^See more$/ }).first();
      if (await seeMore.count()) await seeMore.click({ timeout: 1500 }).catch(() => {});

      // Hover the timestamp: shows the real date in a tooltip and resolves the post's link.
      let tooltip = "";
      // The post's own timestamp: the first scrambled link (else an unresolved "?"/"#" link) that
      // isn't inside a comment or answer, which have timestamps of their own.
      const stampIndex = await item
        .evaluate((el, scrambleSource) => {
          const scramble = new RegExp(scrambleSource);
          const postArticle = el.querySelector('[role="article"]');
          const anchors = Array.from(el.querySelectorAll("a"));
          const ownAnchors = anchors.map((a) => {
            const article = a.closest('[role="article"]');
            const nested = article !== null && postArticle !== null && article !== postArticle;
            return !nested && !a.closest('[aria-label^="Comment"], [aria-label^="Answer"], [aria-label^="Reply"]');
          });
          const scrambled = anchors.findIndex((a, i) => ownAnchors[i] && scramble.test(a.textContent ?? ""));
          if (scrambled !== -1) return scrambled;
          return anchors.findIndex((a, i) => ownAnchors[i] && /^(\?|#)/.test(a.getAttribute("href") ?? ""));
        }, SCRAMBLE_MARK.source)
        .catch(() => -1);
      const target = stampIndex >= 0 ? item.locator("a").nth(stampIndex) : null;
      if (target) {
        // Bring it on screen and let any posts that loads settle, so the layout doesn't shift
        // under the mouse (which would close the tooltip before it's read).
        await target.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(400);
        // Move off the previous timestamp first so its tooltip closes instead of covering this one.
        await page.mouse.move(1, 1);
        await page.waitForTimeout(100);
        await target.hover({ timeout: 2000 }).catch(() => {});
        // Read the tooltip as soon as it appears (Facebook shows it after a short delay).
        const tip = page.locator('[role="tooltip"]').last();
        tooltip = await tip
          .waitFor({ state: "visible", timeout: 1500 })
          .then(() => tip.innerText({ timeout: 500 }))
          .catch(() => "");
        // Only trust the tooltip if this post's own link responded to the hover (Facebook fills in
        // its href on hover). If the layout shifted and a neighbor got hovered instead, its date
        // would be attributed to this post; better to leave the time unknown.
        const resolved = await target.getAttribute("href", { timeout: 500 }).catch(() => null);
        if (!resolved || /^(\?|#)/.test(resolved)) tooltip = "";
      }

      const extracted = await item.evaluate(extractItem).catch(() => null);
      if (!extracted) continue;
      const linkKey = extracted.permalink?.replace(/[?#].*$/, "").replace(/\/+$/, "");
      const textKey = extracted.text.replace(/\s+/g, " ").slice(0, 120);
      if ((linkKey && collected.has(linkKey)) || collected.has(textKey)) continue;
      if (linkKey) collected.add(linkKey);
      collected.add(textKey);
      const now = new Date();
      const freshTooltip = tooltip !== "" && tooltip !== lastTooltip;
      if (tooltip) lastTooltip = tooltip;
      const tooltipTime = freshTooltip ? firstPostTime([tooltip], now) : null;
      // Check the time against the group's post ids (a stuck tooltip or a comment's timestamp
      // can give an old post today's date).
      const postedAt = dates.check(
        numericPostId(extracted.permalink),
        tooltipTime ?? firstPostTime(extracted.timeTexts, now),
        tooltipTime !== null,
      );
      if (postedAt) timesRead++;
      posts.push({ ...extracted, postedAt });
      onPost?.({ ...extracted, postedAt });
      if (posts.length % 10 === 0) {
        log(`    ${posts.length} posts read so far${postedAt ? ` (latest from ${postedAt.toLocaleString()})` : ""}`);
      }

      if (postedAt) {
        olderInARow = postedAt.getTime() < cutoff ? olderInARow + 1 : 0;
        if (olderInARow >= 2) {
          return {
            posts,
            scrolls: scroll,
            reason: `reached posts from ${postedAt.toLocaleDateString()}, older than ${lookbackDays()} day(s)`,
            readKeys,
          };
        }
      }
    }

    if (processed.size === before) {
      if (++stalls >= 3) return { posts, scrolls: scroll, reason: `no more posts loading (${posts.length} read)`, readKeys, stalled: true, reachedSeen };
    } else {
      stalls = 0;
    }
    if (scroll === maxScrolls()) break;
    await scrollFacebookFeed(page, feed);
    await pauseToRead(page);
    await assertFacebookAccess(page);
  }
  return {
    posts,
    readKeys,
    scrolls: maxScrolls(),
    reason:
      timesRead > 0
        ? `hit the ${maxScrolls()}-scroll cap (FACEBOOK_MAX_SCROLLS)`
        : `hit the ${maxScrolls()}-scroll cap; couldn't read post times on this page, so the age check didn't work`,
  };
}

/**
 * Extracts one feed item (a post). Runs in the page, so it must be self-contained: no imports,
 * and no named inner functions (bundlers can wrap those in helpers that don't exist in the
 * browser). Exported for testing.
 */
export function extractItem(item: Element): ExtractedPost | null {
  const permalinkPattern = /\/groups\/[^/]+\/(posts|permalink)\/[^/?#]+|story_fbid=|\/posts\/pfbid/;
  {
    // Comments and Q&A answers are nested articles inside the post's own article (or labeled
    // "Comment by…" / "Answer by…"); their text and times must not be taken as the post's.
    const postArticle = item.querySelector('[role="article"]');
    const replyRoots = [
      ...Array.from(item.querySelectorAll('[role="article"]')).filter((article) => article !== postArticle),
      ...Array.from(item.querySelectorAll('[aria-label^="Comment"], [aria-label^="Answer"], [aria-label^="Reply"]')),
    ];
    const message =
      item.querySelector('[data-ad-preview="message"]') ?? item.querySelector('[data-ad-rendering-role="story_message"]');
    let text = (message as HTMLElement | null)?.innerText?.trim() ?? "";
    if (!text) {
      // Fallback: the longest block of text that isn't part of a comment.
      const blocks = Array.from(item.querySelectorAll('div[dir="auto"]'))
        .filter((el) => !replyRoots.some((root) => root.contains(el)))
        .map((el) => (el as HTMLElement).innerText.trim());
      text = blocks.sort((a, b) => b.length - a.length)[0] ?? "";
    }
    // A shared post (or link) shows its content in a link preview below the message; without it a
    // share is often just a link. Add the preview's title and text, skipping ids and other non-text.
    // (No named helper functions in here: this runs in the browser, where a bundler's wrappers don't exist.)
    const shared = ["title", "description"]
      .map(
        (role) =>
          Array.from(item.querySelectorAll(`[data-ad-rendering-role="${role}"]`))
            .filter((el) => !replyRoots.some((root) => root.contains(el)))
            .map((el) => (el as HTMLElement).innerText.trim())
            .find((t) => t.length > 0 && /\s/.test(t)) ?? "",
      )
      .filter((t) => t && !text.includes(t));
    if (shared.length) text = `${text}\n\n[Shared post] ${shared.join("\n")}`.trim();
    if (text.length < 10) return null;

    const author =
      (item.querySelector("h2 a, h3 a, h2 strong, h3 strong, h4 a") as HTMLElement | null)?.innerText?.trim() || null;
    const permalink =
      Array.from(item.querySelectorAll("a[href]"))
        .map((a) => (a as HTMLAnchorElement).href)
        .find((href) => permalinkPattern.test(href)) ?? null;
    // The post time is a short link near the author ("3h", "Yesterday at 4:12 PM"), sometimes
    // only in its aria-label or a tooltip title. Comments have their own times, so skip those.
    const timeTexts = Array.from(item.querySelectorAll("a, abbr, [title]"))
      .filter((el) => !replyRoots.some((root) => root.contains(el)))
      .flatMap((el) => [
        (el as HTMLElement).innerText ?? "",
        el.getAttribute("aria-label") ?? "",
        el.getAttribute("title") ?? "",
      ])
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.length <= 60)
      .slice(0, 30);
    return { text, author, permalink, timeTexts };
  }
}
