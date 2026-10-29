// Replays Facebook's newer login screens against a fake facebook.com in a headless browser:
// the saved-profile picker ("Continue / Use another profile"), a password-only form, and the
// authenticator page ("Go to your authentication app", /two_step_verification/two_factor/).
// Run: node --import tsx --conditions=react-server --test scripts/facebook-login-flow.test.mts
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { ensureLoggedIn, FacebookSessionError, facebookVerificationRequired, totp, waitForManualLogin } from "../src/lib/sources/facebook-auth.ts";

const SECRET = "JBSWY3DPEHPK3PXP"; // a test-only key
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

const profilePicker = (next: string) => page(`
  <p>Niko Zhang</p>
  <div role="button" tabindex="0" onclick="location.href='${next}'">Continue</div>
  <div role="button" tabindex="0">Use another profile</div>
  <a href="#">Create new account</a>`);
const passwordForm = page(`
  <p>Niko Zhang</p>
  <form action="/two_step_verification/two_factor/" method="get">
    <input type="password" name="pass"><button name="login" type="submit">Log in</button>
  </form>`);
const authenticator = page(`
  <p>Niko Zhang · Facebook</p>
  <h1>Go to your authentication app</h1>
  <p>Enter the 6-digit code for this account from the two-factor authentication app you set up (such as Duo Mobile or Google Authenticator).</p>
  <label>Code <input type="text"></label>
  <div role="button" tabindex="0" onclick="document.cookie='c_user=1; path=/; secure'; location.href='/home/?code=' + document.querySelector('input').value">Continue</div>
  <div role="button" tabindex="0">Try another way</div>`);
const feed = page("<h1>News feed</h1>");

/** Serves the fake Facebook and records the code each authenticator submission carried. */
async function fakeFacebook(context: BrowserContext, firstContinue: string) {
  const codes: string[] = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    let body = profilePicker(firstContinue);
    if (url.pathname.startsWith("/login/password")) body = passwordForm;
    else if (url.pathname.startsWith("/two_step_verification/")) body = authenticator;
    else if (url.pathname.startsWith("/home")) {
      codes.push(url.searchParams.get("code") ?? "");
      body = feed;
    }
    return route.fulfill({ status: 200, contentType: "text/html", body });
  });
  return codes;
}

function withEnv() {
  process.env.FACEBOOK_EMAIL = "test@example.com";
  process.env.FACEBOOK_PASSWORD = "test-only-password";
  process.env.FACEBOOK_TOTP_SECRET = SECRET;
  process.env.FACEBOOK_EMAIL_CODES_ENABLED = "false";
}

test("automatic login: saved profile → password → authenticator code → feed", { timeout: 90_000 }, async () => {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const log = console.log;
  console.log = () => {};
  try {
    const context = await browser.newContext();
    const codes = await fakeFacebook(context, "/login/password/");
    const tab = await context.newPage();
    await ensureLoggedIn(context, tab, directory);
    assert.equal(codes.length, 1, "submits exactly one code");
    const now = Date.now();
    assert.ok([totp(SECRET, now), totp(SECRET, now - 30_000)].includes(codes[0]), "submits the current authenticator code");
    assert.match(tab.url(), /\/home\//);
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A temp profile dir, quiet logs and a browser context that still has a (stale) c_user cookie. */
async function signedOutWithCookie(run: (context: BrowserContext, directory: string) => Promise<void>) {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const log = console.log;
  console.log = () => {};
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "c_user", value: "stale", domain: ".facebook.com", path: "/", secure: true }]);
    await run(context, directory);
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test("signed out with a saved cookie: tries the automatic login once and keeps scanning", { timeout: 90_000 }, async () => {
  await signedOutWithCookie(async (context, directory) => {
    const codes = await fakeFacebook(context, "/two_step_verification/two_factor/?encrypted_context=test");
    const tab = await context.newPage();
    await ensureLoggedIn(context, tab, directory);
    assert.equal(codes.length, 1);
    assert.equal(facebookVerificationRequired(directory), false);
  });
});

test("signed out with a saved cookie: a rejected code pauses scans without a second try", { timeout: 90_000 }, async () => {
  await signedOutWithCookie(async (context, directory) => {
    let submissions = 0;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/home")) {
        submissions++;
        // Wrong code: back to the authenticator page.
        return route.fulfill({ status: 302, headers: { location: "https://www.facebook.com/two_step_verification/two_factor/?retry=1" } });
      }
      const body = url.pathname.startsWith("/two_step_verification/") ? authenticator.replace("document.cookie='c_user=1; path=/; secure'; ", "")
        : profilePicker("/two_step_verification/two_factor/");
      return route.fulfill({ status: 200, contentType: "text/html", body });
    });
    const tab = await context.newPage();
    await assert.rejects(ensureLoggedIn(context, tab, directory), FacebookSessionError);
    assert.equal(submissions, 1, "one code attempt only");
    assert.equal(facebookVerificationRequired(directory), true, "scans pause");
    // The next scan doesn't try again.
    await assert.rejects(ensureLoggedIn(context, tab, directory), /paused for verification/);
    assert.equal(submissions, 1);
  });
});

test("signed out with a saved cookie: a security checkpoint pauses without trying", { timeout: 60_000 }, async () => {
  await signedOutWithCookie(async (context, directory) => {
    let loginPageOpened = false;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ status: 302, headers: { location: "https://www.facebook.com/checkpoint/123/" } });
      if (url.pathname.startsWith("/login")) loginPageOpened = true;
      return route.fulfill({ status: 200, contentType: "text/html", body: page("<h1>Confirm it's you</h1>") });
    });
    const tab = await context.newPage();
    await assert.rejects(ensureLoggedIn(context, tab, directory), FacebookSessionError);
    assert.equal(loginPageOpened, false);
    assert.equal(facebookVerificationRequired(directory), true);
  });
});

// Oct 28: the profile's Continue opened a "Log into your Meta Account" box over the page.
const metaAccountBox = page(`
  <p>Niko Zhang</p>
  <div role="button" tabindex="0" onclick="document.getElementById('box').hidden = false">Continue</div>
  <div role="button" tabindex="0">Use another profile</div>
  <div id="box" hidden>
    <h2>Log into your Meta Account</h2>
    <p>Log in to use your profiles, including Niko Zhang.</p>
    <label>Password <input type="password" id="pw"></label>
    <div role="button" tabindex="0" onclick="if (document.getElementById('pw').value) location.href='/two_step_verification/two_factor/'">Log in</div>
    <a href="#">Forgot password?</a>
  </div>`);

test("facebook:login: saved profile → Meta Account password box → authenticator code", { timeout: 60_000 }, async () => {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const messages: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { messages.push(args.join(" ")); };
  try {
    const context = await browser.newContext();
    const codes: string[] = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      let body = metaAccountBox;
      if (url.pathname.startsWith("/two_step_verification/")) body = authenticator;
      else if (url.pathname.startsWith("/home")) { codes.push(url.searchParams.get("code") ?? ""); body = feed; }
      return route.fulfill({ status: 200, contentType: "text/html", body });
    });
    const tab = await context.newPage();
    assert.equal(await waitForManualLogin(context, tab, directory), true);
    assert.equal(codes.length, 1);
    assert.ok(messages.every((message) => !message.includes("test-only-password")), "never logs the password");
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Oct 28: "Try another way" opens a method picker with "Notification on another device" selected.
const deviceApproval = page(`
  <h1>Check your notifications on another device</h1>
  <p>Approve the login from another device to continue.</p>
  <div role="button" tabindex="0" onclick="location.href='/two_step_verification/two_factor/?choose=1'">Try another way</div>`);
const chooseMethod = page(`
  <h1>Choose a way to confirm it’s you</h1>
  <p>These are your available confirmation methods.</p>
  <label>Notification on another device <span>Approve the login from another device.</span>
    <input type="radio" name="method" value="device" checked aria-label="Notification on another device"></label>
  <label>Authentication app <span>Get a code from your authentication app.</span>
    <input type="radio" name="method" value="app" aria-label="Authentication app"></label>
  <label>Backup code <span>Use a backup code you saved.</span>
    <input type="radio" name="method" value="backup" aria-label="Backup code"></label>
  <p>Need another option? <a href="#">account recovery</a></p>
  <div role="button" tabindex="0" onclick="location.href = document.querySelector('input[name=method]:checked').value === 'app'
    ? '/two_step_verification/two_factor/?app=1' : '/two_step_verification/two_factor/'">Continue</div>`);

/** Profile → device approval → Try another way → method picker → authenticator → feed. */
async function fakeFacebookWithMethodPicker(context: BrowserContext) {
  const codes: string[] = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    let body = profilePicker("/two_step_verification/two_factor/");
    if (url.pathname.startsWith("/two_step_verification/")) {
      body = url.searchParams.has("app") ? authenticator : url.searchParams.has("choose") ? chooseMethod : deviceApproval;
    } else if (url.pathname.startsWith("/home")) {
      codes.push(url.searchParams.get("code") ?? "");
      body = feed;
    }
    return route.fulfill({ status: 200, contentType: "text/html", body });
  });
  return codes;
}

test("automatic login: device approval → Try another way → Authentication app → code", { timeout: 90_000 }, async () => {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const log = console.log;
  console.log = () => {};
  try {
    const context = await browser.newContext();
    const codes = await fakeFacebookWithMethodPicker(context);
    const tab = await context.newPage();
    await ensureLoggedIn(context, tab, directory);
    assert.equal(codes.length, 1);
    assert.match(tab.url(), /\/home\//);
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("facebook:login: device approval → Try another way → Authentication app → code", { timeout: 60_000 }, async () => {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const log = console.log;
  console.log = () => {};
  try {
    const context = await browser.newContext();
    const codes = await fakeFacebookWithMethodPicker(context);
    const tab = await context.newPage();
    assert.equal(await waitForManualLogin(context, tab, directory), true);
    assert.equal(codes.length, 1);
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("facebook:login: saved profile → authenticator code (remembered password)", { timeout: 60_000 }, async () => {
  withEnv();
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-login-flow-"));
  const messages: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { messages.push(args.join(" ")); };
  try {
    const context = await browser.newContext();
    const codes = await fakeFacebook(context, "/two_step_verification/two_factor/?encrypted_context=test");
    const tab = await context.newPage();
    assert.equal(await waitForManualLogin(context, tab, directory), true);
    assert.equal(codes.length, 1);
    assert.ok(messages.every((message) => !codes.includes(message) && !message.includes(codes[0])), "never logs the code");
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an account notice over the feed (Oct 28 'What happened') is closed, not treated as a block", { timeout: 30_000 }, async () => {
  const { assertFacebookAccess } = await import("../src/lib/sources/facebook-access.ts");
  const browser = await chromium.launch({ headless: true });
  const log = console.log;
  console.log = () => {};
  try {
    const context = await browser.newContext();
    await context.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: page(`
      <div role="feed"><div><p>Looking for a makeup artist</p></div></div>
      <div role="dialog" id="notice">
        <h2>What happened</h2><p>Oct 28, 2026</p><p>You can no longer request a review</p>
        <p>You couldn't create multiple sessions</p><p>Ended on Oct 29, 2026</p>
        <div role="button" aria-label="Close" onclick="document.getElementById('notice').remove()">×</div>
        <div role="button">See why</div>
      </div>`) }));
    const tab = await context.newPage();
    await tab.goto("https://www.facebook.com/groups/123");
    await assertFacebookAccess(tab);
    assert.equal(await tab.locator('[role="dialog"]').count(), 0);
  } finally {
    console.log = log;
    await browser.close();
  }
});
