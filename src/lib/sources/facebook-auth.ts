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

  // With saved credentials, step through the profile picker, password and authenticator code once
  // each; any security check, or anything Facebook rejects, is left to the person in the window.
  const credentials = facebookCredentials();
  const alreadyLoggedIn = await loggedInNow(page);
  if (alreadyLoggedIn) {
    // Nothing to do but clear any pause, so scans resume.
    rmSync(failureMarker(profileDir), { force: true });
    rmSync(verificationMarker(profileDir), { force: true });
    console.log(`Already logged in; nothing to do. Session in ${profileDir}\n`);
    return true;
  }
  // Fill in the login form once it shows (after the saved-profile picker, if Facebook shows that).
  let filledCredentials = false;
  const fillCredentials = async () => {
    if (!credentials || filledCredentials || /checkpoint|two_step/.test(page.url())) return;
    const password = page.locator('input[name="pass"]:visible, input[type="password"]:visible').first();
    if (!await password.count()) return;
    filledCredentials = true;
    const email = page.locator('input[name="email"]:visible').first();
    if (await email.count()) await typeIntoField(page, email, credentials.email);
    await typeIntoField(page, password, credentials.password);
    console.log(`Filled in ${await email.count() ? `${maskEmail(credentials.email)} and ` : ""}your password from .env.local and clicked Log in.`);
    // One click only; if Facebook rejects the password, the person takes over in the window.
    await loginButton(page).click().catch(() => console.log("Couldn't click Log in; click it in the window."));
  };
  await page.locator('input[name="pass"]:visible, input[type="password"]:visible, :text("Use another profile")').first().waitFor({ timeout: 10_000 }).catch(() => {});
  await fillCredentials().catch(() => {});
  if (!filledCredentials) {
    console.log(credentials && await loginScreen(page).catch(() => "other") === "profile"
      ? "Continuing as the saved Facebook profile."
      : "Log in to Facebook in the browser window (complete any 2FA or security check).");
  }
  if (credentials?.totpSecret) console.log("The authenticator code will be entered for you (FACEBOOK_TOTP_SECRET).");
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
  let clickedProfile = false;
  let triedAuthenticator = false;
  let leftDeviceApproval = false;
  let choseAuthenticator = false;
  // Require a usable page as well as the cookie, then recheck after redirects settle.
  while (!closed) {
    // Each of these happens at most once; anything after a rejection is left to the person.
    const screen = await loginScreen(page).catch(() => "other" as const);
    if (screen === "profile" && credentials && !clickedProfile) {
      clickedProfile = true;
      await continueButton(page).click().catch(() => {});
    } else if (screen === "device-approval" && credentials?.totpSecret && !leftDeviceApproval) {
      leftDeviceApproval = true;
      await tryAnotherWayButton(page).click().catch(() => {});
    } else if (screen === "choose-method" && credentials?.totpSecret && !choseAuthenticator) {
      choseAuthenticator = true;
      await chooseAuthenticatorApp(page).then(() => console.log("Chose the authentication app to confirm it's you."), () => {});
    } else if (screen === "credentials") {
      await fillCredentials().catch(() => {});
    } else if (screen === "authenticator" && credentials?.totpSecret && !triedAuthenticator) {
      triedAuthenticator = true;
      try {
        await submitLoginCode(page, await freshTotp(credentials.totpSecret));
        console.log("Entered the authenticator code.");
      } catch {
        if (!closed) console.log("Couldn't enter the authenticator code; enter it manually in the browser.");
      }
    }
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
  // A logged-out session that still has its cookie (Facebook showing the saved-profile picker, as on
  // Oct 28) gets one automatic login attempt before pausing; a security check pauses right away.
  let loggedOutWithCookie = false;
  if (await isLoggedIn(context)) {
    await page.goto("https://www.facebook.com/", { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (await loggedInNow(page)) {
      fbLog("session: using saved login");
      return;
    }
    const checkpoint = /checkpoint/.test(new URL(page.url()).pathname);
    if (checkpoint || !facebookCredentials()) {
      markFacebookVerificationRequired(profileDir);
      throw new FacebookSessionError(
        "The saved Facebook session needs a login or security check. Run `npm run facebook:login` and complete it in the browser.",
      );
    }
    loggedOutWithCookie = true;
    fbLog("session: saved login was signed out; trying the automatic login once");
  } else {
    fbLog("session: no saved login (or it expired)");
  }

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
      if (loggedOutWithCookie) markFacebookVerificationRequired(profileDir);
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
    // What Facebook said (e.g. "The login code you entered doesn't match"), and a screenshot to look at.
    const pageText = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    const notice = pageText.split("\n").map((line) => line.trim())
      .find((line) => /incorrect|doesn.t match|didn.t match|try again|invalid|expired|wrong|too many/i.test(line));
    if (notice) fbLog(`login: Facebook says: "${notice.slice(0, 160)}"`);
    const shot = path.join(profileDir, "login-failure.png");
    if (await page.screenshot({ path: shot, fullPage: true }).then(() => true, () => false)) fbLog(`login: screenshot saved to ${shot}`);
    fbLog(`login: won't retry automatically for ${LOGIN_RETRY_HOURS}h (npm run facebook:login resets this)`);
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(marker, new Date().toISOString());
    if (loggedOutWithCookie || /checkpoint/.test(new URL(page.url()).pathname)) markFacebookVerificationRequired(profileDir);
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

type LoginScreen = "profile" | "credentials" | "email-code" | "authenticator" | "choose-method" | "device-approval" | "trust" | "other";

/**
 * Which step of Facebook's login flow the page shows. Besides the classic email + password form:
 * the saved-profile picker ("Niko Zhang · Continue / Use another profile"), the authenticator page
 * ("Go to your authentication app", /two_step_verification/two_factor/), the method picker its
 * "Try another way" opens ("Choose a way to confirm it's you": notification on another device,
 * authentication app, backup code), the device-approval wait, and "Trust this device".
 */
async function loginScreen(page: Page): Promise<LoginScreen> {
  if (await page.locator('input[name="pass"]:visible, input[type="password"]:visible').count()) return "credentials";
  if (await loginCodeInput(page).count()) return (await isEmailCodeScreen(page)) ? "email-code" : "authenticator";
  const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  if (/choose a way to confirm/i.test(text) && /authentication app/i.test(text)) return "choose-method";
  if (/two_step_verification|two_factor|checkpoint/.test(page.url()) && await tryAnotherWayButton(page).count() &&
    /another device|check your notifications|approve (the|this) login|waiting for approval/i.test(text)) return "device-approval";
  if (/use another profile/i.test(text) && await continueButton(page).count()) return "profile";
  if (/trust this (device|browser)|remember (this )?browser|save (your )?(login|browser)/i.test(text)) return "trust";
  return "other";
}

/** The visible Log in button: Facebook's classic form, or the "Log into your Meta Account" box. */
function loginButton(page: Page) {
  return page.locator([
    'button[name="login"]:visible', 'button[type="submit"]:visible', 'input[type="submit"]:visible',
    'div[role="button"]:has-text("Log in"):visible', 'button:has-text("Log in"):visible',
  ].join(", ")).first();
}

function tryAnotherWayButton(page: Page) {
  return page.locator('div[role="button"]:has-text("Try another way"):visible, button:has-text("Try another way"):visible, a:has-text("Try another way"):visible').first();
}

/** On "Choose a way to confirm it's you": select "Authentication app", then Continue. */
async function chooseAuthenticatorApp(page: Page) {
  const radio = page.getByRole("radio", { name: /authentication app/i });
  if (await radio.count()) await radio.first().check({ force: true }).catch(() => radio.first().click());
  else await page.getByText(/^Authentication app$/i).first().click();
  await page.waitForTimeout(500 + Math.floor(Math.random() * 500));
  await continueButton(page).click();
}

function continueButton(page: Page) {
  return page.locator([
    'div[role="button"]:has-text("Continue"):visible', 'button:has-text("Continue"):visible',
    'a[role="button"]:has-text("Continue"):visible', '[aria-label="Continue"]:visible',
  ].join(", ")).first();
}

/** The current authenticator code, waiting for the next one if this one has under 5 seconds left. */
async function freshTotp(secret: string): Promise<string> {
  const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
  if (secondsLeft < 5) await new Promise((resolve) => setTimeout(resolve, (secondsLeft + 1) * 1000));
  return totp(secret);
}

async function logIn(page: Page, credentials: NonNullable<ReturnType<typeof facebookCredentials>>) {
  const loginStartedAt = new Date();
  await page.goto("https://www.facebook.com/login/", { waitUntil: "domcontentloaded", timeout: 45_000 });
  fbLog(`login: opened ${await describePage(page)}`);

  // Walk the flow one screen at a time. Each step is done at most once: a second password or
  // code attempt after a rejection is what gets accounts locked, so stop and report instead.
  const done = new Set<LoginScreen>();
  for (let step = 0; step < 8; step++) {
    if (await loggedInNow(page)) return;
    const screen = await loginScreen(page);
    if (screen === "other" || done.has(screen)) break;
    done.add(screen);
    fbLog(`login: ${screen} screen`);
    if (screen === "profile") {
      await continueButton(page).click();
    } else if (screen === "device-approval" || screen === "choose-method") {
      // Without an authenticator key there's nothing to choose; a person has to approve or enter a code.
      if (!credentials.totpSecret) {
        throw new FacebookSessionError("Facebook wants the login approved on another device. Set FACEBOOK_TOTP_SECRET, or run `npm run facebook:login`.");
      }
      if (screen === "device-approval") await tryAnotherWayButton(page).click();
      else await chooseAuthenticatorApp(page);
    } else if (screen === "credentials") {
      const email = page.locator('input[name="email"]:visible').first();
      if (await email.count()) await typeIntoField(page, email, credentials.email);
      await typeIntoField(page, page.locator('input[name="pass"]:visible, input[type="password"]:visible').first(), credentials.password);
      // Facebook's login form also contains hidden submit inputs; click the visible button.
      await loginButton(page).click();
    } else if (screen === "email-code") {
      if (!emailCodesEnabled() || !emailConfig()) {
        throw new FacebookSessionError("Facebook emailed a login code. Configure IMAP_PASSWORD for email codes, or run `npm run facebook:login`.");
      }
      const code = await retrieveEmailCode(loginStartedAt, credentials.email);
      if (!code) throw new FacebookSessionError("No fresh Facebook email login code arrived within 90 seconds. Run `npm run facebook:login` and enter the code manually.");
      await submitLoginCode(page, code);
    } else if (screen === "authenticator") {
      if (!credentials.totpSecret) {
        throw new FacebookSessionError("Facebook asked for an authenticator code. Set FACEBOOK_TOTP_SECRET, or run `npm run facebook:login`.");
      }
      fbLog("login: entering authenticator code");
      await submitLoginCode(page, await freshTotp(credentials.totpSecret));
    } else if (screen === "trust") {
      // "Trust this device?" — yes, so the next login doesn't ask for a code again.
      await page
        .locator('#checkpointSubmitButton:visible, div[role="button"]:has-text("Trust this device"):visible, div[role="button"]:has-text("Save"):visible, button:has-text("Trust"):visible')
        .first()
        .click({ timeout: 3000 })
        .catch(() => {});
    }
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(5000);
    fbLog(`login: now at ${await describePage(page)}`);
  }
  if (await loggedInNow(page)) return;

  if (await loginCodeInput(page).count()) {
    throw new FacebookSessionError("Facebook didn't accept the login code. Run `npm run facebook:login` and enter it by hand.");
  }
  if (await page.locator('input[name="pass"], input[type="password"]').count()) {
    throw new FacebookSessionError("Facebook rejected the login. Check FACEBOOK_EMAIL / FACEBOOK_PASSWORD.");
  }
  throw new FacebookSessionError(
    "Facebook wants extra verification (security check or captcha). Run `npm run facebook:login` and complete it by hand.",
  );
}

const emailCodesEnabled = () => process.env.FACEBOOK_EMAIL_CODES_ENABLED === "true";

function loginCodeInput(page: Page) {
  const selectors = [
    'input[name="approvals_code"]:visible', 'input[name="code"]:visible', 'input[autocomplete="one-time-code"]:visible',
    'input[inputmode="numeric"]:visible',
  ];
  // The newer two-step pages ("Go to your authentication app") use a plain text box labelled "Code".
  if (/two_step_verification|two_factor|checkpoint/.test(page.url())) {
    // (Not radio buttons: the "Choose a way to confirm it's you" picker has a "Backup code" radio.)
    selectors.push('input[aria-label*="code" i]:not([type="radio"]):not([type="checkbox"]):not([type="hidden"]):visible','input[type="text"]:visible', 'input[type="tel"]:visible', 'input[type="number"]:visible');
  }
  return page.locator(selectors.join(", ")).first();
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
  await page.locator('#checkpointSubmitButton:visible, button[type="submit"]:visible, div[role="button"]:has-text("Continue"):visible, button:has-text("Continue"):visible').first().click();
  fbLog("login: submitted verification code");
}

async function loggedInNow(page: Page) {
  const url = new URL(page.url());
  if (!/^(www\.|m\.)?facebook\.com$/i.test(url.hostname) || /checkpoint|two_step|login/.test(url.pathname)) return false;
  if (await page.locator('input[name="email"]:visible, input[name="pass"]:visible, input[type="password"]:visible').count() || await loginCodeInput(page).count()) return false;
  // The saved-profile picker ("Continue / Use another profile") can show with a stale c_user cookie.
  if (await page.locator(':text("Use another profile"):visible').count()) return false;
  const cookies = await page.context().cookies("https://www.facebook.com");
  return cookies.some((cookie) => cookie.name === "c_user");
}
