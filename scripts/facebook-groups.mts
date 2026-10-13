// Lists the Facebook groups the LeadScout account has joined, with their URLs.
// Usage: npm run facebook:groups            (print them)
//        npm run facebook:groups -- --save  (also add them to Settings → Facebook groups)
// Uses the same browser profile as the Facebook groups source; if there's no saved login, it opens
// a window for you to log in by hand first. Stop the app first (only one browser can use the
// profile at a time).
import type { BrowserContext, Page } from "playwright";
import { fbLog, waitForManualLogin } from "@/lib/sources/facebook-auth";
import { facebookProfileDir, facebookHeadless, openFacebookBrowser } from "@/lib/sources/facebook-browser";
import { scrollFacebookFeed, pauseToRead } from "@/lib/sources/facebook-scroll";

export interface JoinedGroup {
  name: string;
  url: string;
}

// Paths under /groups/ that are Facebook pages, not groups.
const NOT_GROUPS = new Set(["feed", "discover", "joins", "create", "notifications", "search", "you", "category"]);

/** Reads group links from the joined-groups page. Runs in the browser; kept self-contained. */
export function extractGroupLinks(root: Element): { href: string; text: string }[] {
  return Array.from(root.querySelectorAll('a[href*="/groups/"]')).map((a) => ({
    href: (a as HTMLAnchorElement).href,
    text: ((a as HTMLElement).innerText || a.getAttribute("aria-label") || "").trim(),
  }));
}

export function toJoinedGroups(links: { href: string; text: string }[]): JoinedGroup[] {
  const groups = new Map<string, JoinedGroup>();
  for (const { href, text } of links) {
    // Only links to a group itself (/groups/<id>/), not to posts or members inside one.
    const match = href.match(/facebook\.com\/groups\/([^/?#]+)\/?(?:[?#]|$)/i);
    if (!match || NOT_GROUPS.has(match[1].toLowerCase())) continue;
    const url = `https://www.facebook.com/groups/${match[1]}`;
    const name = text
      .split("\n")[0]
      .replace(/\s*(You last visited|Last active|Last visited|\d+ new posts?).*$/i, "")
      .trim();
    // The same group is linked several times (image, name, "visit"); keep the best name.
    const existing = groups.get(url);
    if (!existing || (!existing.name && name) || (name && name.length > existing.name.length && name.length < 120)) {
      groups.set(url, { name: name.length < 120 ? name : existing?.name ?? "", url });
    }
  }
  return [...groups.values()];
}

async function readJoinedGroups(page: Page): Promise<JoinedGroup[]> {
  await page.goto("https://www.facebook.com/groups/joins/?nav_source=tab", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  const main = page.locator('[role="main"]').first();
  const scrollArea = (await main.count()) ? main : page.locator("body");
  let stalls = 0;
  // The list loads as you scroll.
  // Smaller movements need more passes to cover the joined-groups list.
  for (let i = 0; i < 24; i++) {
    const before = await page.evaluate(() => window.scrollY);
    await scrollFacebookFeed(page, scrollArea);
    await pauseToRead(page);
    const after = await page.evaluate(() => window.scrollY);
    stalls = after === before ? stalls + 1 : 0;
    if (stalls >= 3) break;
  }
  const links = (await main.count()) ? await main.evaluate(extractGroupLinks) : await page.locator("body").evaluate(extractGroupLinks);
  return toJoinedGroups(links);
}

async function main() {
  const save = process.argv.includes("--save");
  const profileDir = facebookProfileDir();
  const open = (headless: boolean) => openFacebookBrowser(profileDir, headless);

  let context: BrowserContext = await open(facebookHeadless());
  const hasSession = (await context.cookies("https://www.facebook.com")).some((c) => c.name === "c_user");
  if (!hasSession) {
    // Log in by hand in a visible window, then keep using that window.
    fbLog("no saved login; opening a browser window for you to log in");
    await context.close();
    context = await open(false);
    const loginPage = context.pages()[0] ?? (await context.newPage());
    if (!(await waitForManualLogin(context, loginPage, profileDir))) {
      console.log("Window closed before login finished; nothing changed.");
      return;
    }
  }
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    fbLog("reading your joined groups...");
    const groups = await readJoinedGroups(page);
    if (groups.length === 0) {
      console.log("No groups found. Facebook's layout may have changed; set FACEBOOK_HEADLESS=false to watch.");
      return;
    }
    console.log(`\nFound ${groups.length} group(s):\n`);
    for (const g of groups) console.log(`  ${g.name || "(no name)"}\n    ${g.url}`);

    if (save) {
      const { getSettings, saveSettings } = await import("@/lib/db/settings");
      const settings = await getSettings();
      const existing = new Set(settings.facebook_groups.map((u) => u.replace(/\/+$/, "").toLowerCase()));
      const added = groups.map((g) => g.url).filter((u) => !existing.has(u.toLowerCase()));
      const { updated_at: _updatedAt, ...rest } = settings;
      void _updatedAt;
      await saveSettings({ ...rest, facebook_groups: [...settings.facebook_groups, ...added] });
      console.log(`\nAdded ${added.length} new group(s) to Settings (${groups.length - added.length} were already there).`);
    } else {
      console.log("\nRun with --save to add them to Settings, or copy the URLs into Settings → Facebook groups.");
    }
  } finally {
    await context.close().catch(() => {});
  }
}

if (process.argv[1]?.endsWith("facebook-groups.mts")) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
