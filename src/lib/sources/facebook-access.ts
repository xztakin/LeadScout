import type { BrowserContext, Page } from "playwright";
import { postOpsAlert } from "@/lib/ops-alerts";
import { FacebookSessionError, fbLog, markFacebookVerificationRequired } from "./facebook-auth";
import { facebookProfileDir } from "./facebook-browser";

const restrictions = new WeakMap<BrowserContext, FacebookSessionError | null>();

/** Share restriction state across tabs; persist it so the next scan also stays paused. */
export function watchFacebookAccess(context: BrowserContext) {
  if (restrictions.has(context)) return;
  restrictions.set(context, null);
  context.on("response", (response) => {
    const url = new URL(response.url());
    const type = response.request().resourceType();
    if (response.status() !== 429 || !/(^|\.)facebook\.com$/i.test(url.hostname) ||
        !["document", "xhr", "fetch"].includes(type)) return;
    restrict(context, "Facebook returned HTTP 429 (too many requests).");
  });
}

function restrict(context: BrowserContext, reason: string) {
  if (restrictions.get(context)) return;
  restrictions.set(context, new FacebookSessionError(
    `${reason} Browser scans are paused. Review the restriction in Facebook and run npm run facebook:login after it is resolved.`,
  ));
  markFacebookVerificationRequired(facebookProfileDir());
}

const ACTIVE_RESTRICTION =
  /you[’']?re temporarily blocked|you[’']?ve been temporarily blocked|we limit how often|you can[’']?t use this feature right now|we suspect automated behavio[u]?r|we suspect that you are using automated/i;

/**
 * An account-status notice ("What happened · Oct 28 · You couldn't create multiple sessions ·
 * Ended on Oct 29 · See why") sits over every page until closed. While it's open the reader's
 * hovers and clicks land on it: no post times, no "See more" (Oct 28–29). It isn't an active
 * block (those match ACTIVE_RESTRICTION and pause scans), so close it, after logging it and
 * telling the owner in #alerts what Facebook said.
 */
const ACCOUNT_NOTICE = /what happened|see why|request a review|couldn[’']?t create multiple sessions|ended on [a-z]{3}/i;
const reportedNotices = new Set<string>();

async function closeAccountNotice(page: Page) {
  const dialog = page.locator('[role="dialog"]:visible').filter({ hasText: ACCOUNT_NOTICE }).first();
  if (!await dialog.count().catch(() => 0)) return;
  const text = (await dialog.innerText({ timeout: 1000 }).catch(() => "")).replace(/\s+/g, " ").trim();
  if (ACTIVE_RESTRICTION.test(text)) return;
  const close = dialog.locator('[aria-label="Close"], [aria-label="close"]').first();
  if (!await close.count().catch(() => 0)) return;
  if (!reportedNotices.has(text)) {
    reportedNotices.add(text);
    fbLog(`closing a Facebook account notice: "${text.slice(0, 200)}"`);
    void postOpsAlert(`ℹ️ **Facebook showed an account notice** (LeadScout closed it so scans can read posts):\n> ${text.slice(0, 400)}`);
  }
  await close.click({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(500);
}

/** Inspect site notices, excluding feed text so a post discussing a block doesn't pause scans. */
export async function assertFacebookAccess(page: Page) {
  const context = page.context();
  watchFacebookAccess(context);
  const blocked = restrictions.get(context);
  if (blocked) throw blocked;
  if (/\/(login|checkpoint|two_step_verification)|login\.php/.test(new URL(page.url()).pathname)) {
    restrict(context, "Facebook asked for a login or security check.");
  } else {
    const notices = await page.locator('h1, h2, [role="alert"], [role="dialog"]')
      .evaluateAll((elements) => elements
        .filter((el) => !el.closest('[role="feed"], [role="article"]') && el.getClientRects().length > 0)
        .map((el) => el.textContent ?? "").join("\n"));
    if (ACTIVE_RESTRICTION.test(notices)) {
      restrict(context, "Facebook displayed an activity restriction.");
    } else {
      await closeAccountNotice(page);
    }
  }
  const error = restrictions.get(context);
  if (error) throw error;
}
