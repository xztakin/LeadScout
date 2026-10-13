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
    // logged-in session and loads pages we don't control. Inside a Docker container (where Chrome's
    // sandbox can't start as root) set FACEBOOK_BROWSER_SANDBOX=false; the container isolates it.
    chromiumSandbox: process.env.FACEBOOK_BROWSER_SANDBOX !== "false",
    // Groups are read in several tabs at once; don't let Chrome throttle the ones in the
    // background, or their feeds stop loading as they scroll.
    args: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  });
}
