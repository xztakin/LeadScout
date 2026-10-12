import path from "node:path";
import { chromium } from "playwright";

export function facebookProfileDir(): string {
  return process.env.FACEBOOK_PROFILE_DIR || path.join(process.cwd(), ".facebook-profile");
}

export function facebookHeadless(): boolean {
  return process.env.FACEBOOK_HEADLESS === "true";
}

/** Use Playwright's supported Chrome channel, with one dedicated account profile. */
export function openFacebookBrowser(profileDir: string, headless = facebookHeadless()) {
  const channel = process.env.FACEBOOK_BROWSER_CHANNEL || "chrome";
  if (channel !== "chrome" && channel !== "chromium") {
    throw new Error("FACEBOOK_BROWSER_CHANNEL must be chrome or chromium.");
  }
  return chromium.launchPersistentContext(profileDir, {
    channel, headless, viewport: headless ? { width: 1280, height: 900 } : null, locale: "en-US",
    // Playwright passes --no-sandbox by default. Keep Chrome's sandbox on: this browser holds a
    // logged-in session and loads pages we don't control, and macOS supports the sandbox fine.
    chromiumSandbox: true,
  });
}
