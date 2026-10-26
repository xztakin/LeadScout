import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { assertFacebookAccess, watchFacebookAccess } from "@/lib/sources/facebook-access";
import { facebookVerificationRequired, FacebookSessionError } from "@/lib/sources/facebook-auth";

test("restriction notices pause scans without matching ordinary feed content", async () => {
  const profile = mkdtempSync(path.join(tmpdir(), "leadscout-access-"));
  const previous = process.env.FACEBOOK_PROFILE_DIR;
  process.env.FACEBOOK_PROFILE_DIR = profile;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setContent('<div role="feed"><div role="article"><h2>You’re temporarily blocked</h2></div></div><h2 style="display:none">You’re temporarily blocked</h2>');
    await assertFacebookAccess(page);
    assert.equal(facebookVerificationRequired(profile), false);
    await page.setContent('<div role="alert">We suspect automated behavior on your account</div>');
    await assert.rejects(() => assertFacebookAccess(page), FacebookSessionError);
    assert.equal(facebookVerificationRequired(profile), true);
    // A different tab must stop too, even if it has no visible notice.
    const other = await context.newPage();
    await assert.rejects(() => assertFacebookAccess(other), FacebookSessionError);
  } finally {
    await browser.close();
    if (previous === undefined) delete process.env.FACEBOOK_PROFILE_DIR;
    else process.env.FACEBOOK_PROFILE_DIR = previous;
    rmSync(profile, { recursive: true, force: true });
  }
});

test("Facebook 429 pauses all tabs; third-party 429 does not", async () => {
  const profile = mkdtempSync(path.join(tmpdir(), "leadscout-rate-"));
  const previous = process.env.FACEBOOK_PROFILE_DIR;
  process.env.FACEBOOK_PROFILE_DIR = profile;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    watchFacebookAccess(context);
    watchFacebookAccess(context); // Repeated installation is harmless.
    await context.route("**/*", (route) => route.fulfill({ status: 429, contentType: "text/html", body: "Rate limited" }));
    const page = await context.newPage();
    await page.goto("https://example.com/");
    await assertFacebookAccess(page);
    assert.equal(facebookVerificationRequired(profile), false);
    await page.goto("https://www.facebook.com/groups/123/");
    await assert.rejects(() => assertFacebookAccess(page), /HTTP 429/);
    assert.equal(facebookVerificationRequired(profile), true);
    const other = await context.newPage();
    await assert.rejects(() => assertFacebookAccess(other), /HTTP 429/);
  } finally {
    await browser.close();
    if (previous === undefined) delete process.env.FACEBOOK_PROFILE_DIR;
    else process.env.FACEBOOK_PROFILE_DIR = previous;
    rmSync(profile, { recursive: true, force: true });
  }
});
