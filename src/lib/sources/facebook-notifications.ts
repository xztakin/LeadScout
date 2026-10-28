import "server-only";
import { assertFacebookAccess, watchFacebookAccess } from "./facebook-access";
import type { BrowserContext } from "playwright";
import { activeFacebookGroups } from "@/lib/db/facebook-group-skips";
import { channelStats, recordChannelScan, rememberSeenPosts, seenPostKeys } from "@/lib/db/channel-stats";
import { ensureLoggedIn, FacebookSessionError, fbLog, markFacebookVerificationRequired } from "./facebook-auth";
import { facebookHeadless, facebookProfileDir, openFacebookBrowser } from "./facebook-browser";
import { facebookGroupId } from "./facebook-group-id";
import { facebookGroupsSource, groupDelayMs, readGroup } from "./facebook-groups";
import { matchGroup, parseGroupNotification, type GroupNotification, type NotificationLink } from "./facebook-notifications-parse";
import { contentHash, normalizeFacebookUrl } from "./normalize";
import type { AutomatedLeadSource, RawPost } from "./types";

/**
 * OPT-IN, with facebook-groups: checks Facebook's notifications page, which lists new posts in
 * groups set to "All posts" within minutes, and reads those groups first, before the regular
 * tiered group scan. One page load per scan when nothing is new. Reading a group stops at posts
 * already read, so it only picks up what's new. Notifications from groups that aren't on the
 * Settings page are analyzed from their preview text.
 *
 * Same footprint rules as facebook-groups: read-only, stops at any login or security check.
 */

const enabled = () => process.env.FACEBOOK_NOTIFICATIONS !== "false";
/** Ignore notifications older than this (the regular group scan covers them). */
const maxAgeHours = () => Math.max(1, Number(process.env.FACEBOOK_NOTIFICATIONS_MAX_AGE_HOURS || 24));
const SEEN = { source: "facebook-notifications", channel: "panel" };

export const facebookNotificationsSource: AutomatedLeadSource = {
  id: "facebook-notifications",
  label: "Facebook notifications (browser, opt-in)",
  kind: "automated",
  jitter: true,
  // Runs with every scan (SCAN_INTERVAL_MINUTES) unless set.
  get minIntervalMinutes() {
    return Number(process.env.FACEBOOK_NOTIFICATIONS_INTERVAL_MINUTES) || undefined;
  },

  missingConfig(settings) {
    if (!enabled()) return "Off (FACEBOOK_NOTIFICATIONS=false).";
    return facebookGroupsSource.missingConfig(settings);
  },

  async scan({ settings, emit }) {
    const groups = activeFacebookGroups(settings.facebook_groups).map((url) => ({ url, key: facebookGroupId(url) }));
    const names = channelStats("facebook", groups.map((g) => g.key));
    const known = groups.map((g) => ({ key: g.key, name: names.get(g.key)?.name ?? null }));

    let context: BrowserContext;
    try {
      context = await openFacebookBrowser(facebookProfileDir(), facebookHeadless());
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
      const page = context.pages()[0] ?? (await context.newPage());
      watchFacebookAccess(context);
      await ensureLoggedIn(context, page, facebookProfileDir());
      await assertFacebookAccess(page);
      await page.goto("https://www.facebook.com/notifications", { waitUntil: "domcontentloaded", timeout: 45_000 });
      if (/\/(login|checkpoint|two_step_verification)|login\.php/.test(page.url())) {
        throw new FacebookSessionError("Facebook asked for a login or security check. Run `npm run facebook:login`.");
      }
      await assertFacebookAccess(page);
      await page.waitForSelector('[role="main"] a[href*="notif_id="]', { timeout: 20_000 }).catch(() => {});
      await assertFacebookAccess(page);
      await page.mouse.wheel(0, 2500);
      await page.waitForTimeout(1500);
      await assertFacebookAccess(page);
      const links = (await page.evaluate(`(() => {
        var main = document.querySelector('[role="main"]') || document.body;
        return Array.prototype.map.call(main.querySelectorAll('a[href*="notif_id="]'), function (a) {
          return { href: a.href, text: a.innerText };
        });
      })()`)) as NotificationLink[];

      const now = new Date();
      const oldest = now.getTime() - maxAgeHours() * 3600e3;
      const seen = seenPostKeys(SEEN.source, SEEN.channel);
      const fresh = links
        .map((link) => parseGroupNotification(link, now))
        .filter((n): n is GroupNotification => !!n && !seen.has(n.id) && !!n.at && n.at.getTime() >= oldest);
      fbLog(`notifications: ${links.length} on the page, ${fresh.length} new group post(s)`);

      // New posts in configured groups: read those groups now (oldest notification first).
      const toRead = new Map<string, string>();
      for (const n of fresh.reverse()) {
        const key = matchGroup(n, known);
        if (key) {
          toRead.set(key, groups.find((g) => g.key === key)!.url);
          continue;
        }
        // Not a group we scan: analyze the preview, if there is one.
        fbLog(`  ${n.author ?? "someone"} in "${n.groupName ?? n.groupKey ?? "?"}" (not on the Settings page)`);
        if (!n.snippet) continue;
        let url = n.url;
        try {
          url = normalizeFacebookUrl(n.url);
        } catch {}
        const post: RawPost = {
          source: "facebook",
          externalId: url.includes("/marketplace/") || url.includes("/posts/") ? url : `fbtext:${contentHash(n.snippet)}`,
          url,
          text: n.snippet,
          authorName: n.author,
          channel: n.groupName,
          channelKey: n.groupKey,
          postedAt: n.at?.toISOString() ?? null,
        };
        if (emit) emit([post]);
        else posts.push(post);
      }

      let first = true;
      for (const [key, url] of toRead) {
        if (!first) await page.waitForTimeout(groupDelayMs());
        first = false;
        fbLog(`  new activity in ${names.get(key)?.name ?? url}; reading it now`);
        try {
          const groupPosts = await readGroup(page, url, emit ? (post) => emit([post]) : undefined);
          if (!emit) posts.push(...groupPosts);
          // Counts as the group's scan, so the regular group scan doesn't read it again right away.
          recordChannelScan("facebook", key, groupPosts[0]?.channel ?? null, groupPosts.length);
        } catch (err) {
          if (err instanceof FacebookSessionError) throw err;
          const message = err instanceof Error ? err.message : String(err);
          fbLog(`  problem: ${message}`);
          warnings.push(`${url}: ${message}`);
        }
      }
      // Handled (or left to the regular group scan if reading failed); don't act on these again.
      rememberSeenPosts(SEEN.source, SEEN.channel, fresh.map((n) => n.id));
    } catch (err) {
      if (err instanceof FacebookSessionError) markFacebookVerificationRequired(facebookProfileDir());
      throw err;
    } finally {
      await context.close().catch(() => {});
    }
    return { posts, warnings };
  },
};
