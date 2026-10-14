import "server-only";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";
import { emailConfig } from "./facebook-email";
import { waitForFacebookEmailCode } from "./facebook-email-code";

/**
 * Optional automatic login for the Facebook groups source, using FACEBOOK_EMAIL /
 * FACEBOOK_PASSWORD (and FACEBOOK_TOTP_SECRET for two-factor) from .env.local.
 *
 * Only runs when the saved session is missing or expired. If Facebook shows anything other
 * than the normal login and code screens (captcha, "confirm it's you", suspicious-login
 * review), it stops; it never tries to get past those. After a failed attempt it waits
 * LOGIN_RETRY_HOURS before trying again, because repeated failed logins get accounts locked.
 */

const LOGIN_RETRY_HOURS = 24;

export class FacebookSessionError extends Error {}

export function fbLog(message: string) {
  console.log(`[facebook] ${message}`);
}

/** k***@gmail.com — enough to tell which account, without printing it in full. */
function maskEmail(email: string) {
  const [user, domain] = email.split("@");
  return domain ? `${user.slice(0, 1)}***@${domain}` : `${email.slice(0, 1)}***`;
}

/** Where the browser ended up, for diagnosing login problems. Never includes query strings. */
async function describePage(page: Page) {
  const url = new URL(page.url());
  const title = await page.title().catch(() => "");
  return `${url.hostname}${url.pathname}${title ? ` ("${title.slice(0, 60)}")` : ""}`;
}

export function facebookCredentials() {
  const email = process.env.FACEBOOK_EMAIL?.trim();
  const password = process.env.FACEBOOK_PASSWORD;
  return email && password ? { email, password, totpSecret: process.env.FACEBOOK_TOTP_SECRET?.trim() || null } : null;
}

/** RFC 6238 time-based one-time code (what authenticator apps show) from a base32 setup key. */
export function totp(base32Secret: string, now = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = base32Secret.replace(/[\s=-]/g, "").toUpperCase();
  let bits = "";
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value === -1) throw new Error("FACEBOOK_TOTP_SECRET is not a valid base32 key.");
    bits += value.toString(2).padStart(5, "0");
  }
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

/**
 * Waits for the person to log in by hand in a visible browser window (including 2FA and any
 * security check). Returns true once logged in, false if the window was closed first.
 * Clears the automatic-login back-off, since a fresh manual login is the fix for it.
 */
export async function waitForManualLogin(
  context: BrowserContext, page: Page, profileDir: string, retrieveCode = waitForFacebookEmailCode,
): Promise<boolean> {
  const loginStartedAt = new Date();
  // A saved cookie can survive a security checkpoint. Load Facebook before checking it.
  await page.goto("https://www.facebook.com/", { waitUntil: "domcontentloaded", timeout: 45_000 });

  // Fill in the saved email and password (if configured), but leave submitting, 2FA and any
  // security check to the person.
  const credentials = facebookCredentials();
  const alreadyLoggedIn = await loggedInNow(page);
  if (alreadyLoggedIn) {
    // Nothing to do but clear any pause, so scans resume.
    rmSync(failureMarker(profileDir), { force: true });
    rmSync(verificationMarker(profileDir), { force: true });
    console.log(`Already logged in; nothing to do. Session in ${profileDir}\n`);
    return true;
  }
  if (credentials && !/checkpoint|two_step/.test(page.url())) {
    try {
      const email = page.locator('input[name="email"]:visible').first();
      const password = page.locator('input[name="pass"]:visible').first();
      await email.waitFor({ timeout: 10_000 });
      await typeIntoField(page, email, credentials.email);
      await typeIntoField(page, password, credentials.password);
      console.log(`Filled in ${maskEmail(credentials.email)} and your password from .env.local.`);
      console.log("Click Log in, then finish any code or security check in the window.");
    } catch {
      console.log("Couldn't find the login form to fill in; log in by hand in the window.");
    }
  } else {
    console.log("Log in to Facebook in the browser window (complete any 2FA or security check).");
  }
  console.log("Close the window to cancel.\n");

  let closed = false;
  const cancelled = new AbortController();
  const onClose = () => {
    closed = true;
    cancelled.abort();
  };
  context.on("close", onClose);
  // Closing the window closes the page before (or without) the whole browser.
  page.on("close", onClose);
  let triedEmailCode = false;
  // Require a usable page as well as the cookie, then recheck after redirects settle.
  while (!closed) {
    const recipient = process.env.FACEBOOK_EMAIL?.trim();
    if (!triedEmailCode && recipient && emailCodesEnabled() && emailConfig() && await isEmailCodeScreen(page).catch(() => false)) {
      triedEmailCode = true;
      try {
        const code = await retrieveEmailCode(loginStartedAt, recipient, cancelled.signal, retrieveCode);
        if (code && !closed && await isEmailCodeScreen(page).catch(() => false)) await submitLoginCode(page, code);
        else if (!closed) console.log("No fresh Facebook login code arrived; enter it manually in the browser.");
      } catch {
        if (!closed) console.log("Couldn't retrieve the email login code; enter it manually in the browser.");
      }
    }
    if (await loggedInNow(page).catch(() => false)) {
      await page.waitForTimeout(3000).catch(() => {}); // let Facebook finish writing the session
      if (!closed && await loggedInNow(page).catch(() => false)) {
        rmSync(failureMarker(profileDir), { force: true });
        rmSync(verificationMarker(profileDir), { force: true });
        console.log(`Logged in. Session saved to ${profileDir}\n`);
        return true;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}

function failureMarker(profileDir: string) {
  return path.join(profileDir, ".leadscout-login-failed");
}

function verificationMarker(profileDir: string) {
  return path.join(profileDir, ".leadscout-verification-required");
}

export function facebookVerificationRequired(profileDir: string): boolean {
  return existsSync(verificationMarker(profileDir));
}

export function markFacebookVerificationRequired(profileDir: string): void {
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(verificationMarker(profileDir), new Date().toISOString());
}

async function isLoggedIn(context: BrowserContext) {
  const cookies = await context.cookies("https://www.facebook.com");
  return cookies.some((cookie) => cookie.name === "c_user");
}

/**
 * Makes sure the browser is logged in, logging in with the env credentials if needed.
 * Throws FacebookSessionError (which stops the scan) if it can't.
 */
export async function ensureLoggedIn(context: BrowserContext, page: Page, profileDir: string): Promise<void> {
  if (facebookVerificationRequired(profileDir)) {
    throw new FacebookSessionError("Facebook browser scans are paused for verification. Run `npm run facebook:login` and complete the check in Chrome.");
  }
  if (await isLoggedIn(context)) {
    await page.goto("https://www.facebook.com/", { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (!await loggedInNow(page)) {
      markFacebookVerificationRequired(profileDir);
      throw new FacebookSessionError(
        "The saved Facebook session needs a login or security check. Run `npm run facebook:login` and complete it in the browser.",
      );
    }
    fbLog("session: using saved login");
    return;
  }
  fbLog("session: no saved login (or it expired)");

  const credentials = facebookCredentials();
  if (!credentials) {
    throw new FacebookSessionError(
      "Not logged in to Facebook. Run `npm run facebook:login`, or set FACEBOOK_EMAIL and FACEBOOK_PASSWORD.",
    );
  }

  const marker = failureMarker(profileDir);
  try {
    const failedAt = Date.parse(readFileSync(marker, "utf8"));
    if (Date.now() - failedAt < LOGIN_RETRY_HOURS * 60 * 60 * 1000) {
      throw new FacebookSessionError(
        `Automatic Facebook login failed recently; not retrying until ${LOGIN_RETRY_HOURS}h have passed. ` +
          "Run `npm run facebook:login` to log in by hand now.",
      );
    }
  } catch (err) {
    if (err instanceof FacebookSessionError) throw err; // otherwise: no marker, carry on
  }

  fbLog(`login: logging in as ${maskEmail(credentials.email)} with FACEBOOK_EMAIL / FACEBOOK_PASSWORD`);
  try {
    await logIn(page, credentials);
    rmSync(marker, { force: true });
    fbLog("login: success; session saved for next time");
  } catch (err) {
    fbLog(`login: FAILED at ${await describePage(page).catch(() => "unknown page")}`);
    fbLog(`login: won't retry automatically for ${LOGIN_RETRY_HOURS}h (npm run facebook:login resets this)`);
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(marker, new Date().toISOString());
    if (/checkpoint/.test(new URL(page.url()).pathname)) markFacebookVerificationRequired(profileDir);
    throw err instanceof FacebookSessionError ? err : new FacebookSessionError(`Facebook login failed: ${String(err)}`);
  }
}

// Type one character at a time with varied pauses and normal keyboard events.
async function typeIntoField(page: Page, field: Locator, value: string) {
  await field.click();
  await field.press("ControlOrMeta+A");
  await field.press("Backspace");
  for (const character of value) {
    await field.pressSequentially(character, { delay: 60 + Math.floor(Math.random() * 101) });
  }
  await page.waitForTimeout(200 + Math.floor(Math.random() * 251));
}

async function logIn(page: Page, credentials: NonNullable<ReturnType<typeof facebookCredentials>>) {
  const loginStartedAt = new Date();
  await page.goto("https://www.facebook.com/login/", { waitUntil: "domcontentloaded", timeout: 45_000 });
  fbLog(`login: opened ${await describePage(page)}`);

  const email = page.locator('input[name="email"]').first();
  const password = page.locator('input[name="pass"]').first();
  await email.waitFor({ timeout: 15_000 });
  await typeIntoField(page, email, credentials.email);
  await typeIntoField(page, password, credentials.password);
  await Promise.all([
    page.waitForLoadState("domcontentloaded").catch(() => {}),
    // Facebook's login form also contains hidden submit inputs; click the visible button.
    page.locator('button[name="login"]:visible, button[type="submit"]:visible, input[type="submit"]:visible').first().click(),
  ]);
  await page.waitForTimeout(5000);
  fbLog(`login: submitted; now at ${await describePage(page)}`);

  if (await loggedInNow(page)) return;

  // Two-factor code screen.
  const codeInput = loginCodeInput(page);
  if (await codeInput.count()) {
    let code: string | null;
    if (await isEmailCodeScreen(page) && emailCodesEnabled() && emailConfig()) {
      code = await retrieveEmailCode(loginStartedAt, credentials.email);
    } else if (credentials.totpSecret && !await isEmailCodeScreen(page)) {
      fbLog("login: entering authenticator code");
      code = totp(credentials.totpSecret);
    } else {
      throw new FacebookSessionError(
        "Facebook asked for a code. Configure IMAP_PASSWORD for email codes or FACEBOOK_TOTP_SECRET for authenticator codes, or run `npm run facebook:login`.",
      );
    }
    if (!code) throw new FacebookSessionError("No fresh Facebook email login code arrived within 90 seconds. Run `npm run facebook:login` and enter the code manually.");
    await submitLoginCode(page, code);
    await page.waitForTimeout(5000);
    // "Remember this browser?" — saying yes avoids a code prompt on every login.
    await page
      .locator('#checkpointSubmitButton, div[role="button"]:has-text("Trust this device"), div[role="button"]:has-text("Save")')
      .first()
      .click({ timeout: 3000 })
      .catch(() => {});
    await page.waitForTimeout(3000);
    fbLog(`login: after two-factor, at ${await describePage(page)}`);
    if (await loggedInNow(page)) return;
  }

  if (await page.locator('input[name="pass"]').count()) {
    throw new FacebookSessionError("Facebook rejected the login. Check FACEBOOK_EMAIL / FACEBOOK_PASSWORD.");
  }
  throw new FacebookSessionError(
    "Facebook wants extra verification (security check or captcha). Run `npm run facebook:login` and complete it by hand.",
  );
}

const emailCodesEnabled = () => process.env.FACEBOOK_EMAIL_CODES_ENABLED === "true";

function loginCodeInput(page: Page) {
  return page.locator('input[name="approvals_code"]:visible, input[name="code"]:visible, input[autocomplete="one-time-code"]:visible, input[inputmode="numeric"]:visible').first();
}

async function isEmailCodeScreen(page: Page): Promise<boolean> {
  if (!await loginCodeInput(page).count()) return false;
  const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  return /\bcode\b/i.test(text) && /\bemail\b|e-mail|emailed|\binbox\b/i.test(text);
}

async function retrieveEmailCode(since: Date, recipient: string, signal?: AbortSignal, retrieveCode = waitForFacebookEmailCode) {
  fbLog("login: waiting for a fresh email code in the configured mailbox (up to 90 seconds)");
  return retrieveCode(since, recipient, { signal });
}

async function submitLoginCode(page: Page, code: string) {
  await typeIntoField(page, loginCodeInput(page), code);
  await page.locator('#checkpointSubmitButton:visible, button[type="submit"]:visible, div[role="button"]:has-text("Continue"):visible').first().click();
  fbLog("login: submitted verification code");
}

async function loggedInNow(page: Page) {
  const url = new URL(page.url());
  if (!/^(www\.|m\.)?facebook\.com$/i.test(url.hostname) || /checkpoint|two_step|login/.test(url.pathname)) return false;
  if (await page.locator('input[name="email"]:visible, input[name="pass"]:visible').count() || await loginCodeInput(page).count()) return false;
  const cookies = await page.context().cookies("https://www.facebook.com");
  return cookies.some((cookie) => cookie.name === "c_user");
}
