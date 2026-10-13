# LeadScout server image. Built on Playwright's image, which includes Chromium and the libraries it
# needs; its version must match the "playwright" package in package-lock.json (1.64.0).
FROM mcr.microsoft.com/playwright:v1.64.0-noble

# Build tools for better-sqlite3 if no prebuilt binary matches, and a virtual display so Chrome can
# run as a normal (non-headless) browser on a server without a screen.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ xvfb \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# In the container: use the bundled Chromium, and turn off Chrome's own sandbox (it can't start as
# root inside Docker; the container is the isolation boundary instead).
ENV NODE_ENV=production \
    FACEBOOK_BROWSER_CHANNEL=chromium \
    FACEBOOK_BROWSER_SANDBOX=false \
    DATABASE_PATH=/app/data/leadscout.db \
    FACEBOOK_PROFILE_DIR=/app/facebook-profile

VOLUME ["/app/data", "/app/facebook-profile"]
EXPOSE 3000

# xvfb-run gives Chrome a virtual screen; with FACEBOOK_HEADLESS=true it isn't needed but is harmless.
# --scan: a server should resume scanning after a restart. Remove it to start/stop from the dashboard only.
CMD ["xvfb-run", "--auto-servernum", "--server-args=-screen 0 1280x1024x24", "npm", "start", "--", "--scan"]
