import assert from "node:assert/strict";
import test from "node:test";
import { parseFacebookNotification } from "../src/lib/sources/facebook-email-parser.ts";
import { collectFacebookEmails } from "../src/lib/sources/facebook-email.ts";
import { parseFacebookLoginCode, waitForFacebookEmailCode } from "../src/lib/sources/facebook-email-code.ts";
import { waitForManualLogin, ensureLoggedIn, markFacebookVerificationRequired, facebookVerificationRequired, FacebookSessionError } from "../src/lib/sources/facebook-auth.ts";
import { chromium } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const received = new Date();
function email({
  from = "notification@facebookmail.com", subject = "Jane posted in Utah Brides", html = '<p>Looking for a makeup artist in Lehi for my wedding.</p><a href="https://www.facebook.com/groups/123/permalink/456/?ref=email">View post</a><p>This message was sent to private@example.com</p>',
} = {}) {
  return Buffer.from(`From: Facebook <${from}>\r\nTo: private@example.com\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`);
}

test("extracts post snippet, attribution and canonical URL without mailbox footer", async () => {
  const post = await parseFacebookNotification(email(), received);
  assert.equal(post?.url, "https://facebook.com/groups/123/posts/456");
  assert.equal(post?.externalId, post?.url);
  assert.equal(post?.source, "facebook");
  assert.equal(post?.channel, "Utah Brides");
  assert.equal(post?.authorName, "Jane");
  assert.equal(post?.postedAt, received.toISOString());
  assert.match(post!.text, /Looking for a makeup artist/);
  assert.doesNotMatch(post!.text, /private@example\.com/);
});

test("rejects unrelated, misleading sender, security emails and ambiguous digests", async () => {
  for (const from of ["person@example.com", "notification@facebookmail.com.evil.test", "facebookmail.com@evil.test"]) {
    assert.equal(await parseFacebookNotification(email({ from }), received), null);
  }
  assert.equal(await parseFacebookNotification(email({ subject: "Your Facebook login code" }), received), null);
  assert.equal(await parseFacebookNotification(email({ html: "<p>Account notification without a group post</p>" }), received), null);
  assert.equal(await parseFacebookNotification(email({ html: '<p>Makeup requests</p><a href="https://facebook.com/groups/123/posts/456/">One</a><a href="https://facebook.com/groups/123/posts/789/">Two</a>' }), received), null);
});

test("unwraps email links and multi_permalinks to match browser post IDs", async () => {
  for (const link of [
    "https://www.facebook.com/n/?groups%2F123%2Fpermalink%2F456%2F&ref=email",
    "https://www.facebook.com/groups/123?multi_permalinks=456&amp;ref=email",
    "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.facebook.com%2Fgroups%2F123%2Fposts%2F456%2F",
  ]) {
    const post = await parseFacebookNotification(email({ html: `<p>Looking for a makeup artist in Utah.</p><a href="${link}">View</a>` }), received);
    assert.equal(post?.url, "https://facebook.com/groups/123/posts/456");
  }
});

const config = { host: "imap.hostinger.com", port: 993, email: "private@example.com", password: "not-a-real-password", mailbox: "INBOX" };
function fakeClient(uids: number[], { validity = 1n, failSource = false, size = 500, from = "notification@facebookmail.com", source = email(), date = received } = {}) {
  const calls: { readonly?: boolean; searched?: unknown; sources: number[]; loggedOut: boolean } = { sources: [], loggedOut: false };
  const client = {
    async connect() {},
    async mailboxOpen(_name: string, options: { readOnly: boolean }) { calls.readonly = options.readOnly; return { uidValidity: validity }; },
    async search(query: unknown, options: { uid: boolean }) { assert.equal(options.uid, true); calls.searched = query; return uids; },
    async fetchOne(uid: number, query: { source?: boolean }, options: { uid: boolean }) {
      assert.equal(options.uid, true);
      if (query.source) {
        calls.sources.push(uid);
        if (failSource) throw new Error("connection lost");
        return { source };
      }
      return { size, internalDate: date, envelope: { from: [{ address: from }] } };
    },
    async logout() { calls.loggedOut = true; },
    close() {},
  };
  return { client: client as unknown as NonNullable<Parameters<typeof collectFacebookEmails>[3]>, calls };
}

test("reads in UID order, stays read-only, filters skipped groups and handles cursors", async () => {
  const first = fakeClient([2, 1]);
  const result = await collectFacebookEmails(config, null, new Set(), first.client);
  assert.equal(first.calls.readonly, true);
  assert.equal(first.calls.loggedOut, true);
  assert.deepEqual(first.calls.sources, [1, 2]);
  assert.equal(result.posts.length, 2);
  const next = fakeClient([2, 3]); // even if server returns UID at prior boundary
  const continued = await collectFacebookEmails(config, result.cursor, new Set(["123"]), next.client);
  assert.deepEqual(next.calls.sources, [3]);
  assert.equal(continued.posts.length, 0);
  assert.equal((continued.cursor as { lastUid: number }).lastUid, 3);
  const reset = fakeClient([1], { validity: 2n });
  await collectFacebookEmails(config, result.cursor, new Set(), reset.client);
  assert.deepEqual(reset.calls.sources, [1]);
  const accountChange = fakeClient([1]);
  await collectFacebookEmails({ ...config, email: "new@example.com" }, result.cursor, new Set(), accountChange.client);
  assert.deepEqual(accountChange.calls.sources, [1]);
});

const codeEmail = () => email({ subject: "Your Facebook login code", html: "<p>Use this security code to log in to Facebook: <b>012345</b></p>" });

test("accepts leading-zero login codes and rejects resets, other recipients, senders and ambiguous codes", async () => {
  assert.equal(await parseFacebookLoginCode(codeEmail(), "private@example.com"), "012345");
  assert.equal(await parseFacebookNotification(codeEmail(), received), null);
  assert.equal(await parseFacebookLoginCode(codeEmail(), "someone@example.com"), null);
  assert.equal(await parseFacebookLoginCode(email({ from: "fake@facebookmail.com.evil.test", subject: "Facebook login code", html: "Security code 012345" }), "private@example.com"), null);
  assert.equal(await parseFacebookLoginCode(email({ subject: "Reset your Facebook password", html: "Use this login code: 012345" }), "private@example.com"), null);
  assert.equal(await parseFacebookLoginCode(email({ subject: "Confirm your email", html: "Use this login code: 012345" }), "private@example.com"), null);
  assert.equal(await parseFacebookLoginCode(email({ subject: "Facebook login code", html: "Code 012345 or 987654" }), "private@example.com"), null);
});

test("code retrieval stays read-only, rejects stale codes and supports cancellation", async () => {
  process.env.IMAP_EMAIL = config.email;
  process.env.IMAP_PASSWORD = config.password;
  const since = new Date(Date.now() - 1000);
  const fresh = fakeClient([1], { source: codeEmail(), date: new Date() });
  assert.equal(await waitForFacebookEmailCode(since, config.email, { client: fresh.client, timeoutMs: 0 }), "012345");
  assert.equal(fresh.calls.readonly, true);
  assert.equal(fresh.calls.loggedOut, true);
  const stale = fakeClient([1], { source: codeEmail(), date: new Date(since.getTime() - 1) });
  assert.equal(await waitForFacebookEmailCode(since, config.email, { client: stale.client, timeoutMs: 0 }), null);
  assert.deepEqual(stale.calls.sources, []);
  const cancelled = fakeClient([1], { source: codeEmail() });
  const abort = new AbortController();
  abort.abort();
  assert.equal(await waitForFacebookEmailCode(since, config.email, { client: cancelled.client, signal: abort.signal }), null);
  assert.deepEqual(cancelled.calls.sources, []);
});

test("manual browser login types and submits a fresh mailbox code without logging it", { timeout: 15000 }, async () => {
  process.env.FACEBOOK_EMAIL_CODES_ENABLED = "true";
  process.env.FACEBOOK_EMAIL = config.email;
  process.env.FACEBOOK_PASSWORD = "";
  const browser = await chromium.launch({ headless: true });
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-email-code-"));
  const messages: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { messages.push(args.join(" ")); };
  try {
    markFacebookVerificationRequired(directory);
    const context = await browser.newContext();
    await context.addCookies([{ name: "c_user", value: "test-only", domain: ".facebook.com", path: "/", secure: true }]);
    await context.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: `
      <p>Enter the code we emailed to you.</p>
      <form><input name="code" autocomplete="one-time-code"><button type="submit">Continue</button></form>
      <script>document.querySelector('form').addEventListener('submit', event => {
        event.preventDefault(); window.submittedCode = document.querySelector('input').value;
        document.body.innerHTML = '<h1>News feed</h1>';
      });</script>` }));
    const page = await context.newPage();
    assert.equal(await waitForManualLogin(context, page, directory, async (since, recipient, options) => {
      const fake = fakeClient([1], { source: codeEmail(), date: new Date() });
      return waitForFacebookEmailCode(since, recipient, { ...options, client: fake.client });
    }), true);
    assert.equal(await page.evaluate("window.submittedCode"), "012345");
    assert.equal(facebookVerificationRequired(directory), false);
    assert.ok(messages.every((message) => !message.includes("012345")));
  } finally {
    console.log = log;
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("verification pause survives on disk and stops automatic login before browser access", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "leadscout-verification-"));
  try {
    assert.equal(facebookVerificationRequired(directory), false);
    markFacebookVerificationRequired(directory);
    assert.equal(facebookVerificationRequired(directory), true);
    await assert.rejects(ensureLoggedIn(
      {} as Parameters<typeof ensureLoggedIn>[0], {} as Parameters<typeof ensureLoggedIn>[1], directory,
    ), FacebookSessionError);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("limits batches, avoids oversized/non-Facebook body fetches and retries failures", async () => {
  const batch = fakeClient(Array.from({ length: 101 }, (_, index) => index + 1));
  const result = await collectFacebookEmails(config, null, new Set(), batch.client);
  assert.equal(batch.calls.sources.length, 100);
  assert.equal((result.cursor as { lastUid: number }).lastUid, 100);
  assert.match(result.warnings![0], /1 more notifications queued/);
  for (const options of [{ size: 2_000_000 }, { from: "other@example.com" }]) {
    const skipped = fakeClient([1], options);
    assert.equal((await collectFacebookEmails(config, null, new Set(), skipped.client)).posts.length, 0);
    assert.deepEqual(skipped.calls.sources, []);
  }
  const failed = fakeClient([1], { failSource: true });
  await assert.rejects(collectFacebookEmails(config, null, new Set(), failed.client), /could not read the mailbox/);
  assert.equal(failed.calls.loggedOut, true);
});
