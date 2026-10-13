# Deploying LeadScout to a server

LeadScout runs as three Docker containers: the app (with Chrome for Facebook), Ollama (the AI), and optionally Caddy (HTTPS). Everything that matters lives in two folders next to `docker-compose.yml`: `data/` (the database) and `facebook-profile/` (the Facebook login).

## 1. Pick a server

- **Linux with Docker**, e.g. an Ubuntu 24.04 VPS.
- **Memory:**
  - **With the local AI (Ollama):** 16 GB of RAM or more. `gemma3:12b` needs about 9 GB, and Chrome with a few tabs about 2 GB. Without a GPU, each post takes much longer to analyze than on your Mac (expect 30 to 90 seconds); with an NVIDIA GPU it's similar or faster.
  - **With OpenAI instead:** 4 GB is plenty. Set `OPENAI_API_KEY` and you can remove the `ollama` service.
- **Disk:** 20 GB (the AI model is about 8 GB).

## 2. Install and configure

```bash
# on the server
curl -fsSL https://get.docker.com | sh
git clone <your repo> leadscout && cd leadscout   # or copy the project folder over with rsync
cp .env.example .env.production
nano .env.production
```

In `.env.production`, set at least:

```
DASHBOARD_PASSWORD=<a long password>        # required: the dashboard is otherwise open
APP_URL=https://leads.yourdomain.com          # links in alerts
SCAN_INTERVAL_MINUTES=15                     # the container starts with scanning on (npm start -- --scan)
DISCORD_BOT_TOKEN=...
DISCORD_CHANNEL_ID=...
NOTIFY_EMAIL_TO=contact@kissedbykenzie.com
IMAP_...=...                                  # same as your .env.local, if you use email
FACEBOOK_SCRAPER_ENABLED=true
FACEBOOK_EMAIL=...
FACEBOOK_PASSWORD=...
FACEBOOK_TOTP_SECRET=...                      # or FACEBOOK_EMAIL_CODES_ENABLED=true (see step 4)
FACEBOOK_HEADLESS=false                       # Chrome runs on a virtual screen in the container
```

Leave `LLM_BASE_URL` unset; the compose file points the app at the `ollama` container. `DATABASE_PATH`, `FACEBOOK_PROFILE_DIR`, the browser and the time zone (`TZ`, default America/Denver) are set by the container.

## 3. Start it

```bash
docker compose up -d --build
docker compose exec ollama ollama pull gemma3:12b     # one time, about 8 GB
docker compose logs -f app                            # watch the scans
```

**HTTPS:** point a domain at the server, then:

```bash
DOMAIN=leads.yourdomain.com docker compose --profile https up -d
```

Caddy gets the certificate automatically. Without a domain, reach the dashboard through an SSH tunnel instead: `ssh -L 3000:localhost:3000 you@server`, then open http://localhost:3000.

## 4. Log in to Facebook on the server

Your Mac's login can't be copied over: Chrome encrypts its saved session with the Mac's keychain. On the server, LeadScout logs in with `FACEBOOK_EMAIL` / `FACEBOOK_PASSWORD` on its first Facebook scan. For two-factor, either:

- set `FACEBOOK_TOTP_SECRET` (your authenticator app's setup key; check it with `npm run facebook:code`), or
- set `FACEBOOK_EMAIL_CODES_ENABLED=true`, and LeadScout reads the login code Facebook emails to your IMAP mailbox.

Facebook is warier of logins from a new location, especially a data center. Expect a security check on the first login. If the scan log says Facebook wants verification, approve the login from the Facebook app on your phone ("Was this you?"), then restart the app (`docker compose restart app`).

## 5. Day to day

| Task | Command |
| --- | --- |
| See the scan log | `docker compose logs -f app` |
| Update after code changes | `git pull && docker compose up -d --build` |
| Restart | `docker compose restart app` |
| Back up the database | `docker compose stop app && cp -r data "backup-$(date +%F)" && docker compose start app` |
| Run a LeadScout command | `docker compose exec app npm run facebook:tier` |

The app restarts on its own after a crash or reboot (`restart: unless-stopped`).

## Without Docker

On a plain Linux server: install Node 24, Google Chrome (or `npx playwright install --with-deps chromium` and `FACEBOOK_BROWSER_CHANNEL=chromium`), Ollama, and `xvfb`. Then run `npm ci && npm run build`, and start the app with `xvfb-run -a npm start` from a systemd service with `Restart=always`. With `FACEBOOK_HEADLESS=true`, `xvfb-run` isn't needed.
