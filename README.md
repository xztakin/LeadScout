# LeadScout

AI-assisted lead finding for a local service business. LeadScout watches the sources you set up for people looking for what you do, scores each post 0–100, drafts a short reply (or, for job listings, an inquiry message), and pings you on Discord when a strong one shows up. You review it in the dashboard, copy the reply, post it yourself, and track what happens.

```
sources (scheduled) ─┐
                     ├─► keyword filter ─► AI: is it a lead? score ─► AI: draft reply ─► database ─► Discord alert
pasted posts ────────┘                                                                       │
                                                         dashboard: review → copy → post yourself → track outcome
```

LeadScout never posts or comments anywhere. Reading Facebook groups directly is an opt-in source that's off by default (see [Facebook groups (browser, opt-in)](#facebook-groups-browser-opt-in) for the risks).

## Stack

Next.js 15 (App Router) · TypeScript · Tailwind CSS 4 · SQLite (local file) · a local LLM through Ollama, or the OpenAI API

## Setup

### 1. Install

```bash
npm install
cp .env.example .env.local
```

### 2. Database

Nothing to set up. LeadScout uses a local SQLite file, `data/leadscout.db` (change with `DATABASE_PATH`), created on first start with the settings for Kissed by Kenzie, including Utah subreddits, job searches, and keywords. Change them anytime on the **Settings** page.

- **Back up:** copy `data/leadscout.db` while the app is stopped.
- **Start over:** `npm run db:reset` deletes the file; it's re-created with default settings on the next start.
- **Old leads are deleted automatically:** leads still New or Dismissed after 7 days are removed (checked hourly). Leads you responded to are kept so outcome tracking and analytics keep working. Set `LEAD_RETENTION_DAYS` (0 = keep everything) and `LEAD_RETENTION_KEEP_ACTIVE=false` (delete those too) to change this. Deleted posts are remembered for 30 days so scans don't alert on them again.

### 3. AI model

**Local (default, free, nothing leaves your machine):**

```bash
brew install ollama        # or download from ollama.com
```

That's it: with no `OPENAI_API_KEY` set, `npm run dev` / `npm start` start Ollama for you, download the model on first run (~8 GB), and stop Ollama again when the app closes (Ctrl+C, closing the terminal, or a crash), leaving no background processes. If Ollama itself stops while the app is running, it's restarted automatically (up to 5 times in 10 minutes) instead of taking the app down. Ollama's output goes to `data/ollama.log`. If an Ollama is already running (e.g. `brew services start ollama`), LeadScout uses it and leaves it running. Set `OLLAMA_MANAGED=false` to never start one. Analyzing a post takes about 10–20 seconds on an Apple Silicon Mac. To try a different model, set `LLM_MODEL` (e.g. `gemma3:27b` writes noticeably better replies if you have 32 GB+ of RAM). Any server with an OpenAI-compatible API works too, such as LM Studio: set `LLM_PROVIDER=openai-compatible` and `LLM_BASE_URL`.

**OpenAI:** set `OPENAI_API_KEY` (and optionally `LLM_MODEL`, default `gpt-5.4-mini`). Replies are more polished than with small local models.

Check your model before relying on it. This runs eight sample posts (real leads, a self-promoting MUA, a retail job, an out-of-state request…) and prints the scores and replies, no database needed:

```bash
npm run check:llm
```

### 4. Run

```bash
npm run dev      # or: npm run build && npm start
```

Open http://localhost:3000. The scanning bot doesn't run yet, so you can browse leads and the Audit page without it touching Facebook. Press **Start** in the dashboard's scanning panel to turn it on, or start the app with it on:

```bash
npm start -- --scan          # or: npm run dev -- --scan
```

### Run in the background on a Mac

```bash
npm run service:install               # build, then start at every login (scanning bot on)
npm run service:install -- --no-scan  # same, but the bot waits for Start
npm run service:status
npm run service:uninstall             # remove it (database and settings stay)
```

This adds a magnifying-glass icon to the menu bar. From there you can:
- see whether the app and its bot are running, and when the next scan is
- open the dashboard or the Audit page
- start or stop the bot
- restart or stop LeadScout
- open the log, `data/logs/leadscout.log`, which is rotated at 10 MB

LeadScout restarts itself after a crash. **Stop LeadScout** keeps it stopped until you choose **Start LeadScout** or log in again.

After pulling code changes, run `npm run service:install` again to rebuild and restart it. Do the same if you move the project folder or switch Node versions.

## Automatic lead finding

Each source below is optional; set up whichever you want. The dashboard's **Automatic scanning** panel shows each source's status, what the last run found, and any errors, and has **Start** / **Stop** buttons for the bot plus **Scan once** for a single run.

Every scan: fetch new posts → skip anything older than 14 days or already seen → keep posts mentioning one of your **keywords** (Settings) → AI analysis and reply → save → Discord alert if the score is at or above **Notify at score**. At most 25 posts per source are analyzed per run (`SCAN_MAX_ANALYSES_PER_SOURCE`); the rest wait for the next run.

### Facebook groups (browser, opt-in)

Meta removed the Groups API in April 2024, so there's no permitted way for an app to read Facebook group posts. This source reads the newest posts in groups you've joined using a real Chromium browser logged into your account. Off unless you turn it on.

> **Read this first.** Automated access breaks Facebook's terms. Accounts caught doing it typically get a security checkpoint first, then temporary feature blocks, and sometimes get disabled, which would cut you off from these groups. Using a secondary account that has joined the same groups limits the damage. This source keeps a low profile (read-only, one group at a time, at most hourly by default) and stops the moment Facebook asks for a login or security check, but it does not and will not try to evade Facebook's bot detection. Facebook's page structure changes often, so expect it to need occasional fixes.

1. **Join** the groups where people ask for makeup artists (local wedding, moms, buy/sell/trade, and film/crew groups in Utah County and Salt Lake).
2. In `.env.local`: `FACEBOOK_SCRAPER_ENABLED=true`.
3. Log in, either way:
   - **By hand (recommended):** `npm run facebook:login`. A browser window opens; log in yourself (including 2FA). It closes on its own when you're in. The session is saved in `.facebook-profile/` (gitignored); LeadScout never sees your password.
   - **Automatically:** set `FACEBOOK_EMAIL` and `FACEBOOK_PASSWORD` in `.env.local`. LeadScout logs in on its own whenever the saved session is missing or expired. If the account uses an authenticator app for two-factor, also set `FACEBOOK_TOTP_SECRET` to the app's setup key (check it with `npm run facebook:code`) (the text code shown under the QR code when you add the authenticator in Facebook's **Accounts Center → Password and security → Two-factor authentication**) and LeadScout generates the codes. SMS two-factor can't be automated. It stops at captchas and "confirm it's you" screens, and after any failed login it waits 24 hours before trying again, since repeated failed logins get accounts locked. Your password sits in plain text in `.env.local`, so keep that file private; using a secondary account is wiser here.
4. Add the group URLs on the Settings page (e.g. `https://www.facebook.com/groups/utahcountybrides`), or let LeadScout find them: `npm run facebook:groups -- --save` adds every group the account has joined.
5. Start the app. The scan panel shows "Facebook groups (browser, opt-in)" with its last run and any errors.

Groups marked **Pending approval — skipped** are saved in the database and excluded from scans. The dashboard lists each skipped group with a link. Once Facebook approves a join request, click **Resume scanning (after approval)** to include that group again; the app does not automatically check membership approval.

Each run opens each group sorted by new posts and scrolls until it reaches posts older than `FACEBOOK_LOOKBACK_DAYS` (default 7), the feed runs out, or it hits `FACEBOOK_MAX_SCROLLS` (default 50). It then expands "See more" and reads each post's text, author, link, and time; posts older than the lookback window are dropped. The posts then go through the same keyword filter, dedup, scoring, and Discord alerts as every other source. Runs happen at most every `FACEBOOK_SCAN_INTERVAL_MINUTES` (default 60, minimum 30), even if you click **Scan now**.

**Group tiers.** Not every group is scanned every run. Groups are ranked by the leads they've produced (history kept 180 days, independent of lead cleanup):

| Tier | Rule | Scanned |
| --- | --- | --- |
| hot | 2+ leads in 30 days, or a lead scoring 70+ in 30 days | every run (`FACEBOOK_SCAN_INTERVAL_MINUTES`) |
| warm | a lead in the last 90 days, or a new group (first 3 scans) | every `FACEBOOK_WARM_EVERY_HOURS` (3) |
| cold | no leads in 90 days | every `FACEBOOK_COLD_EVERY_HOURS` (12) |

To override the ranking for a group, pin it: `npm run facebook:tier -- <group url> hot` (or `warm` / `cold`; `auto` unpins). Pinning also makes it due on the next scan. `npm run facebook:tier` alone lists every group with its tier and next scan.

Each run scans the due groups best-first, so the most productive groups are read before anything can interrupt a run. The scan log lists every group's tier and when it's next due, and **Analytics → Facebook groups** shows the same as a table.

Scrolling uses three to five short wheel movements per pass, covering 65–90% of a screen, followed by a varied 1.5–2.8 second reading pause. The pointer moves into the feed before scrolling, and a smooth window scroll is used if wheel events do not move the page. Smaller passes keep virtualized posts available for reading. Group discovery uses the same behavior and stops if scrolling stalls.

Login, group discovery, and scans use installed Google Chrome in a visible window with the same dedicated account profile. Playwright [supports the Chrome channel](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge), but using it does not guarantee Facebook will accept an automated session. Set `FACEBOOK_BROWSER_CHANNEL=chromium` to use Playwright's Chromium instead, or `FACEBOOK_HEADLESS=true` to opt into headless scans.

If Facebook asks for a login or security check, browser scanning pauses until you run `npm run facebook:login` and complete verification in the window. Successful manual login clears the pause. Posts read before a mid-scan checkpoint are still processed, and the dashboard explains that remaining groups were not scanned. The email backup runs separately during the pause. Posts with no detectable link are still saved, with the group as their link. This source needs the app running on your own machine (not serverless hosting).

### Facebook email backup (Hostinger IMAP)

This separate source reads Facebook group-post notification emails even when browser scanning is disabled or fails. It reads email without marking it as read, changing flags, deleting messages, or downloading linked pages. Notification snippets pass through the usual keyword filter, duplicate checks, lead scoring, and alerts. Matching Facebook post URLs prevent duplicate leads across browser and email sources. Login codes, password resets, and other account emails are excluded; emails with no direct group-post link and multi-post digests are skipped.

1. In Facebook, enable email notifications for the groups you want to monitor, delivered to your account's email address. Delivery frequency and the contents of notifications are controlled by Facebook; this backup only sees emails actually delivered, not the full group feed.
2. In `.env.local`, set `IMAP_ENABLED=true`, `IMAP_HOST=imap.hostinger.com`, `IMAP_PORT=993`, `IMAP_EMAIL=contact@nextdrawlabs.com`, `IMAP_PASSWORD` to the **mailbox password**, and `IMAP_MAILBOX=INBOX`. Hostinger's [configuration guide](https://www.hostinger.com/support/1575756-how-to-get-email-account-configuration-details-for-hostinger-email/) confirms TLS on port 993. The mailbox password is separate from `FACEBOOK_PASSWORD`.
3. Restart the app. The dashboard lists **Facebook email backup (IMAP)** independently of browser scanning. Click **Scan now** to import candidates.

The first scan checks Facebook emails received in the past 14 days, up to 100 notifications per run. Later scans continue using mailbox UIDs; changing accounts, folders, or mailbox UID validity resets the lookback. The cursor advances only after candidate posts are processed successfully, so failed analyses are retried. Checks run at most every five minutes. Groups marked pending/skipped are excluded. A notification's receipt time is used as its date, and its text is labeled as a potentially truncated snippet.

Set `FACEBOOK_EMAIL_CODES_ENABLED=true` to also retrieve Facebook login codes from this mailbox. Automatic login and `npm run facebook:login` watch for a visible **email-code** prompt, wait up to 90 seconds for a new message addressed to `FACEBOOK_EMAIL`, then type and submit its code. Only messages received after the login attempt began qualify. Codes are never logged, saved to leads, or put in the feed cursor; messages remain unread. Password-reset and email-registration codes are excluded. Authenticator prompts continue to use `FACEBOOK_TOTP_SECRET`; captchas and other security checks still require you to complete them manually. This setting is independent of `IMAP_ENABLED`, which controls the notification lead source.

### Reddit

Reads public subreddit RSS feeds without a Reddit account or API keys. Configure names under **Settings → Subreddits**. Defaults are local communities: r/Utah, r/SaltLakeCity, r/Provo, r/utahcounty, r/ogden, r/StGeorge, r/BYU, r/UVU and r/uofu. National wedding subreddits (r/weddingplanning and the like) produced no leads in testing: almost all posts are general advice from people outside the service area. Each scan reads the subreddits as one combined feed, two ways:

- **Keyword search:** posts from the past week matching your **Settings → Keywords** (`makeup OR mua OR "hair stylist" OR …`). This finds matching posts in busy subreddits that the newest-posts feed has already scrolled past.
- **Newest posts:** Reddit's search only matches exact words, so this catches typos ("makup artist") through LeadScout's typo-tolerant keyword filter.

Without a Reddit account, Reddit allows very few requests, so each scan makes one request and alternates between the two. Reddit runs every 30 minutes, so each feed is read hourly. With API credentials (below), both are read every scan.

Reads up to 100 newest posts per community and keeps posts from the past seven days. Your keywords, lead rules, and duplicate checks still apply. Checks run at most every 30 minutes with two seconds between public-feed requests. Reddit can block feeds or rate-limit them: HTTP 429 stops further requests for that scan, and the dashboard shows the problem. Any posts already fetched remain available for analysis.

If you already have approved OAuth API credentials, configuring both keys below switches the source to the API:

1. At https://www.reddit.com/prefs/apps, **create app** → type **script** → any redirect URI (e.g. `http://localhost`).
2. In `.env.local`: `REDDIT_CLIENT_ID` (under the app name), `REDDIT_CLIENT_SECRET`, `REDDIT_USERNAME` (yours, used in the User-Agent Reddit requires).

Reddit may require you to accept its Developer Terms or request API access for new apps.

### Job boards (Adzuna)

Searches Adzuna's job listings (which aggregate many job boards) for each **job search term** in Settings, in the **job board location** (seeded: "makeup artist", "hair and makeup", "special effects makeup" in Utah). Listings get an inquiry message instead of a comment reply.

1. Register at https://developer.adzuna.com for a free app ID and key.
2. In `.env.local`: `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`.

Which listings count as leads is controlled by **What counts as a lead** in Settings. The seed counts freelance, contract, and gig work from productions, photographers, theaters, brands, and events, plus staff positions only on film/TV/video productions; salon, spa, and retail jobs are excluded.

### Google Alerts / RSS

Any RSS or Atom feed. For Google Alerts: at https://www.google.com/alerts create an alert (e.g. `"makeup artist" (Provo OR Lehi OR "American Fork" OR "Salt Lake")`), open **Show options → Deliver to: RSS feed**, then copy the feed URL into **RSS feeds** in Settings. Google mostly indexes public pages, so this catches public posts, forums, and listings rather than Facebook group posts.

### Reading the scan log

Every scan (scheduled or **Scan now**) explains itself in the terminal running the app:

```
[scan] facebook-groups: running
[facebook] session: using saved login
[facebook] group 1/2: https://www.facebook.com/groups/utahcountybrides
[facebook]   feed found in "Utah County Brides"; scrolling 3 time(s)
[facebook]   read 18 post(s) (15 with a direct link)
[scan] facebook-groups: 31 fetched → 31 from the last 14 days → 4 mention a keyword → 3 not seen before → analyzing 3
[scan] facebook-groups:   LEAD [91] Bridal & wedding · Lehi · notified | "Bride needs makeup for 4 bridesmaids on June 14..."
[scan] facebook-groups:   not a lead [12] Other · Orem | "MUA advertising fall bookings"
[scan] done in 74.2s: 1 new lead(s), 1 notification(s) | ran: facebook-groups | failed: none | skipped: reddit, adzuna
```

- **skipped:** the source isn't set up; the line says what's missing.
- **FAILED:** the source broke; the line says why. For Facebook, the `[facebook]` lines above it show which page it was on (login, security check, group).
- **The keyword filter** leans toward recall (an extra AI call is cheaper than a missed lead). A post goes to the AI if it mentions a keyword (Settings → Keywords: makeup, hair, MUA, glam...), uses request wording ("looking for", "anyone know", "ISO", "need someone"...), or mentions an occasion (wedding, prom, photoshoot, film, cosplay...) and asks a question. Matching ignores capitalization, punctuation, spacing and accents ("Make-Up", "makeupartist", "quinceñera") and tolerates typos: 1 for words of 5-7 letters, 2 for 8+ ("makup", "hairstylest", "reccomendations"); words of 4 letters or fewer must match exactly so "fair" isn't "hair". `SCAN_PREFILTER=off` sends every recent post to the AI. `scripts/keyword-filter.test.mts` checks examples.
- **The funnel line** shows where posts dropped off: nothing fetched (source problem), nothing recent, no keyword matches (check **Keywords** in Settings), or all seen before (normal on repeat scans).
- Set `SCAN_DEBUG=true` to also list every skipped post and the reason.

### Scheduling

- **Always-on machine** (your Mac, a mini PC, a VPS): run `npm start -- --scan` (or press **Start** on the dashboard). The bot runs inside the server process every `SCAN_INTERVAL_MINUTES` (default 15) until you press **Stop** or the app exits. Without `--scan`, it stays off after a restart until you press **Start**.
- **External scheduler** (cron, launchd, GitHub Actions hitting a reachable machine): set `CRON_SECRET` and call `GET /api/scan` with the header `Authorization: Bearer <CRON_SECRET>`. LeadScout needs a machine with a persistent disk for its SQLite file, so serverless hosts like Vercel aren't supported.

## Using the dashboard

1. **Get alerted** on Discord, or open the Leads page. Each lead shows its score, service, location, event date, the AI's reasoning, and a suggested reply.
2. **Edit** the reply in place if you want (edits are saved). **Regenerate** writes a new one that avoids the wording of earlier drafts.
3. **Copy response**, then **Open post** and paste it as your comment. Click **Mark responded**.
4. When they reply or book, click **They replied** / **Booked**. Use **Notes** to record the result (e.g. "Booked bridal trial, $250").
5. **Dismiss** leads you won't pursue. **Add a post manually** lets you paste a post you found yourself.

Filters: status, minimum score, service, area (priority / in service area / outside / unknown), location text, and whether to show posts the AI judged not to be leads.

Duplicates are skipped. Each saved post is stored under several keys: its source id, a fingerprint of its text (ignoring case, punctuation, and a trailing "See more"), its Facebook post number (so different link forms for one post match), and its author plus opening text (so a truncated and a full copy match). A new post matching any key from the same source is skipped before the AI sees it, including duplicates within the same scan, and keys are remembered for 30 days after a lead is cleaned up. Two different people writing similar short requests are still treated as separate leads.

**Analytics** shows leads discovered, responded to, replies, bookings, conversion rate (bookings ÷ responded), median time to respond, and a breakdown by source/group and service, so you can see which groups and sources are worth your time.

## How leads are scored

The AI doesn't pick the score. It answers factual questions about each post: the exact words where the author asks for a provider and where they advertise their own services, who wrote it (someone looking, a provider advertising, or other), their intent, service, location, and whether there's a date, several people, or paid production work. LeadScout then adds fixed points:

| Part | Points |
| --- | --- |
| Intent | hiring now 40 · asking for recommendations 38 · just considering 22 · none 0 |
| Service | bridal/wedding 25 · other offered services 20 · unspecified 15 · not offered 5 |
| Location | priority area 20 · in the radius 12–18 (closer is more) · not stated 9 · outside but asks for travel 7 · outside 2 |
| Timing & value | 5, +5 for a specific date, +5 for several people or paid production work |
| Bonus | +10 for cosplay and for film/video requests (film, movie, music video, commercial, TV), with full service points too; edit `BONUS_SERVICES` in `src/lib/ai/classify.ts` to change |

Providers advertising their own services, posts with no request (advice, opinions, product questions), and requests outside the service area (unless they ask for someone to travel) are not leads and score at most 15. Distances come from a built-in table of Utah places (`src/lib/geo/places.ts`), not the AI's guess. Each lead's "why" shows the breakdown. `scripts/lead-scoring.test.mts` checks real-world examples against the configured model.

### Evaluation set

Posts you've checked on the **Audit** page become a test set for future changes to the classifier, prompt or model:

```bash
npm run eval:snapshot                # freeze the database's current labels into data/eval/lead-eval.json
npm run eval:snapshot -- --relabel   # after more Audit corrections: update labels of posts already in the set
npm run eval                         # re-classify every post and report accuracy, precision, recall and each mistake
npm run eval -- --sample 100         # quicker: every lead plus the same 100 non-leads each time
```

- **What it measures:** "AI" is the classifier alone. "Pipeline" also counts leads the keyword filter would drop before the AI sees them.
- **Comparing runs:** each run is saved in `data/eval/runs/`, and the report lists which posts were fixed or newly wrong since the previous run.
- **Stable results:**
  - Each post is judged as of the day it was first analyzed, so "the event has already passed" doesn't drift as time goes by.
  - The business settings saved with the set are used unless you pass `--current-settings`.
- **Privacy:** the set contains real posts, so like the database it stays out of git.

## Configuration

Everything about the business lives in the `business_settings` table and is editable on the Settings page. Nothing about a specific business is hard-coded.

| Setting | Used for |
| --- | --- |
| Business name, website, type, description | AI context and replies |
| Home location, service radius, priority locations | Location scoring; posts outside the service area are never leads |
| Services offered | Service categories and service-fit scoring |
| Response style | The voice of suggested replies |
| Minimum lead score | Default score filter on the dashboard |
| Notify at score | Threshold for notifications |
| What counts as a lead | Business-specific rules, e.g. which job posts qualify |
| Keywords | Scanned posts must mention one before the AI analyzes them |
| Subreddits, job searches, RSS feeds | What each source scans |

Credentials for each source go in `.env.local` (see `.env.example`).

## Notifications

Alerts go out as soon as each lead is found, not at the end of a scan: the Facebook source hands every post to the analyzer the moment it reads it, while it keeps reading the rest of the groups. When a new lead is a real lead and scores at or above **Notify at score** (default 70), LeadScout sends its score, summary, post excerpt, suggested reply, and a link to the original post.

### Discord

Alerts are posted by a Discord bot. The same bot lets `npm run notifications:cleanup` find and delete old alerts.

1. **Create the bot:** go to https://discord.com/developers/applications → **New Application**. Under **Bot**, click **Reset Token** and copy the token into `.env.local` as `DISCORD_BOT_TOKEN=...`.
2. **Invite it:** under **OAuth2 → URL Generator**, tick the **bot** scope. Then tick the permissions **View Channels**, **Send Messages**, **Embed Links** and **Read Message History**, plus **Manage Messages** if older alerts were posted by a webhook. Open the generated link and add the bot to your server.
3. **Pick the channel:** in Discord, turn on **User Settings → Advanced → Developer Mode**. Right-click the alerts channel → **Copy Channel ID**, and put it in `.env.local` as `DISCORD_CHANNEL_ID=...`. If the channel is private, add the bot's role to it.
4. **Test it:** restart the app, then on the **Settings** page click **Send test notification**. A sample lead should appear in the channel.

Leads arrive as an embed: the title links to the post, and the suggested reply is in a code block so it's easy to copy from your phone. Mentions in post text (like `@everyone`) never ping your server. Rate limits are retried once.

### Email

Set `NOTIFY_EMAIL_TO` (e.g. `contact@kissedbykenzie.com`). Alerts are sent over SMTP using the mailbox already configured for reading emails (`IMAP_EMAIL` / `IMAP_PASSWORD`, with `imap.<host>` turned into `smtp.<host>`, port 465), so a Hostinger mailbox needs nothing else. To send through a different account, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and optionally `NOTIFY_EMAIL_FROM`. Each email has the score and summary in the subject, the post, the suggested reply, and links to the post and dashboard.

### Other providers

- `telegram`: set `TELEGRAM_BOT_TOKEN` (from @BotFather) and `TELEGRAM_CHAT_ID`
- `console`: logs to the server output

If `NOTIFY_PROVIDERS` is empty, every provider with credentials set is used. Set it (e.g. `NOTIFY_PROVIDERS=discord,console`) to choose explicitly. Notification failures are logged and never block saving a lead.

## Architecture

```
src/
  lib/
    sources/            Lead ingestion. Every source produces RawPosts
      types.ts            RawPost, ManualLeadSource, AutomatedLeadSource
      index.ts            Registry
      facebook-manual.ts  Pasted Facebook posts
      facebook-groups.ts  Opt-in: Facebook groups via a logged-in browser (Playwright)
      reddit.ts           Reddit official API
      adzuna.ts           Adzuna jobs API
      rss.ts              RSS/Atom feeds (Google Alerts)
      normalize.ts        URL normalization, redirect unwrapping, hashing, keyword matching
    scanner/
      scan.ts             Runs automated sources: age/dedup/keyword filters, cap, cursors, status
      scheduler.ts        In-process scan loop: dashboard Start/Stop, or --scan via src/instrumentation.ts
    ai/
      llm.ts              Provider switch (Ollama / OpenAI / OpenAI-compatible), JSON with fallbacks
      classify.ts         Lead? service, location, date, score
      respond.ts          Reply or inquiry drafting, with rule checks and one rewrite
    pipeline/
      process.ts          dedupe → classify → respond → store → notify; regenerate
    db/                 SQLite: connection + migrations + seed, leads, settings, source state, retention
    notifications/      Notifier interface + console/Discord/Telegram
    analytics.ts        Funnel and per-source/service stats
  app/
    api/leads             GET list (filters), POST manual ingest
    api/leads/[id]        PATCH status/notes/result/response
    api/leads/[id]/regenerate
    api/scan              GET source status (or run, with CRON_SECRET), POST run now
    api/settings          GET/PUT settings
    api/notifications/test
    page.tsx, analytics/, settings/
  components/           Client UI
scripts/run.mjs         Launcher for dev/start: runs Ollama + Next.js together, no orphans on exit
scripts/check-llm.mts   Sample posts through the configured model
scripts/facebook-login.mts  One-time Facebook login for the opt-in browser source
```

Schema changes go in `src/lib/db/migrations.ts` as a new numbered entry; they're applied automatically on start.

### Adding a lead source

Implement `AutomatedLeadSource` (scheduled) or `ManualLeadSource` (user input) and register it in `src/lib/sources/index.ts`. The scanner, dedup, AI, storage, notifications, dashboard, and analytics all work with it unchanged.

```ts
export const mySource: AutomatedLeadSource = {
  id: "my-source",
  label: "My source",
  kind: "automated",
  missingConfig: (settings) => (process.env.MY_SOURCE_KEY ? null : "Set MY_SOURCE_KEY."),
  async scan({ settings, cursor }) {
    const items = await fetchFromAPermittedApi(cursor);
    return {
      posts: items.map((item) => ({
        source: "my-source",
        externalId: item.id,
        url: item.url,
        text: item.text,
        channel: item.category,
        postedAt: item.createdAt,
      })),
      cursor: items.at(-1)?.id ?? cursor, // optional, saved and passed back next run
    };
  },
};
```

Prefer sources whose terms allow automated access.

### Adding a notification provider

Implement `Notifier` (`id` + `send(notification)`) in `src/lib/notifications/providers.ts` and add a case for it in `enabledNotifiers()` in `src/lib/notifications/index.ts`.

## Deploying to a server

See [DEPLOY.md](DEPLOY.md): Docker Compose with the app (Chrome runs on a virtual screen), Ollama, and optional HTTPS via Caddy.

## Security

The database is a local file that only the server process reads. The app has no user accounts: run it locally, or set `DASHBOARD_PASSWORD` before deploying it anywhere public. Source credentials (API keys) and the Facebook login profile stay on the server.

## Scripts

| Command | |
| --- | --- |
| `npm run dev` | Dev server, plus Ollama (stopped together) |
| `npm run build` / `npm start` | Production build / serve, plus Ollama (stopped together); add `-- --scan` to start the scanning bot too |
| `npm run check:llm` | Run sample posts through the configured AI model (needs Ollama running: start the app, or `ollama serve`) |
| `npm run facebook:login` | Log in to Facebook for the opt-in browser source |
| `npm run facebook:groups` | List the groups the Facebook account has joined, with URLs (`-- --save` adds them to Settings) |
| `npm run facebook:tier` | List groups with their scan tier; `-- <url> hot\|warm\|cold\|auto` pins or unpins one |
| `npm run facebook:code` | Show the current two-factor code from `FACEBOOK_TOTP_SECRET` (to check it matches your app) |
| `npm run eval:snapshot` / `npm run eval` | Save Audit labels as a test set / measure the classifier against it (see [Evaluation set](#evaluation-set)) |
| `npm run lint` / `npm run typecheck` | Checks |
| `npm run db:reset` | Delete the local database (re-created with defaults on next start) |
