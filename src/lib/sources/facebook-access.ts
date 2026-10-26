import type { BrowserContext, Page } from "playwright";
import { FacebookSessionError, markFacebookVerificationRequired } from "./facebook-auth";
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
    if (/you[’']?re temporarily blocked|you[’']?ve been temporarily blocked|we limit how often|you can[’']?t use this feature right now|we suspect automated behavio[u]?r|we suspect that you are using automated/i.test(notices)) {
      restrict(context, "Facebook displayed an activity restriction.");
    }
  }
  const error = restrictions.get(context);
  if (error) throw error;
}
