import "server-only";
import { ImapFlow } from "imapflow";
import { reportProblem, reportRecovered } from "@/lib/ops-alerts";
import { emailConfig } from "./facebook-email";

/**
 * Watches the Facebook notification folder (IMAP_MAILBOX) over a long-lived IMAP connection and
 * calls `onNewMail` as soon as an email arrives (IMAP IDLE: the server pushes "new message"), so a
 * Facebook group post is analyzed and alerted on within seconds instead of at the next scan.
 * Reconnects with backoff if the connection drops; posts to the alerts channel if it keeps failing.
 * Scheduled scans still read the folder too, as a backstop.
 */

interface WatcherState {
  client: ImapFlow | null;
  stopped: boolean;
  retryTimer: NodeJS.Timeout | null;
  debounce: NodeJS.Timeout | null;
  failures: number;
}

// One watcher per app process, even across Next.js module reloads.
const globalForWatch = globalThis as unknown as { leadScoutEmailWatch?: WatcherState };

const log = (message: string) => console.log(`[facebook-email] ${message}`);

export function emailWatchEnabled(): boolean {
  return process.env.IMAP_ENABLED === "true" && emailConfig() !== null && process.env.FACEBOOK_EMAIL_WATCH !== "false";
}

export function startEmailWatcher(onNewMail: () => Promise<unknown>): void {
  if (!emailWatchEnabled() || (globalForWatch.leadScoutEmailWatch && !globalForWatch.leadScoutEmailWatch.stopped)) return;
  const state: WatcherState = { client: null, stopped: false, retryTimer: null, debounce: null, failures: 0 };
  globalForWatch.leadScoutEmailWatch = state;

  // Several emails often land together: wait a moment, then process them in one go.
  const trigger = () => {
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(() => {
      state.debounce = null;
      onNewMail().catch((err) => log(`processing new email failed: ${err instanceof Error ? err.message : err}`));
    }, 3000);
  };

  const connect = async () => {
    if (state.stopped) return;
    const config = emailConfig();
    if (!config) return;
    const client = new ImapFlow({
      host: config.host, port: config.port, secure: true,
      auth: { user: config.email, pass: config.password },
      logger: false,
      // Keep the connection in IDLE so the server tells us about new mail right away.
      maxIdleTime: 4 * 60 * 1000,
    });
    state.client = client;
    client.on("error", () => {}); // handled through "close"
    client.on("exists", (data: { count: number; prevCount: number }) => {
      if (data.count > data.prevCount) {
        log(`new email in ${config.mailbox}; checking it now`);
        trigger();
      }
    });
    client.on("close", () => {
      if (state.client === client) state.client = null;
      if (!state.stopped) scheduleReconnect("connection closed");
    });
    try {
      await client.connect();
      await client.mailboxOpen(config.mailbox, { readOnly: true });
      if (state.failures > 0) reportRecovered("email-watch", "Instant Facebook email checks are working again");
      state.failures = 0;
      log(`watching ${config.mailbox} for new Facebook emails`);
      // Catch anything that arrived while disconnected.
      trigger();
    } catch (err) {
      client.close();
      scheduleReconnect(err instanceof Error ? err.message : String(err));
    }
  };

  const scheduleReconnect = (reason: string) => {
    if (state.stopped || state.retryTimer) return;
    state.failures++;
    const delay = Math.min(30_000 * 2 ** Math.min(state.failures - 1, 4), 10 * 60 * 1000); // 30s … 8 min
    log(`watcher disconnected (${reason}); reconnecting in ${Math.round(delay / 1000)}s`);
    if (state.failures >= 3) {
      reportProblem("email-watch", "Instant Facebook email checks are down", `${reason}. Scheduled scans still read the folder.`);
    }
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      void connect();
    }, delay);
  };

  void connect();
}

export function stopEmailWatcher(): void {
  const state = globalForWatch.leadScoutEmailWatch;
  if (!state || state.stopped) return;
  state.stopped = true;
  if (state.retryTimer) clearTimeout(state.retryTimer);
  if (state.debounce) clearTimeout(state.debounce);
  state.client?.logout().catch(() => state.client?.close());
  state.client = null;
  log("stopped watching for new Facebook emails");
}
