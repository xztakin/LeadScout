// Opens a browser window to log in to Facebook (including 2FA) for the opt-in Facebook groups source.
// The session is saved in FACEBOOK_PROFILE_DIR (default .facebook-profile/).
// Usage: npm run facebook:login
import { db } from "@/lib/db/client";
import { postOpsAlert, problemIsOpen } from "@/lib/ops-alerts";
import { facebookVerificationRequired, waitForManualLogin } from "@/lib/sources/facebook-auth";
import { facebookProfileDir, openFacebookBrowser } from "@/lib/sources/facebook-browser";

const profileDir = facebookProfileDir();
const context = await openFacebookBrowser(profileDir, false);
const page = context.pages()[0] ?? (await context.newPage());

// Was Facebook scanning paused or failing? Then a successful login is the fix: say so.
const wasBroken = facebookVerificationRequired(profileDir) || problemIsOpen("source:facebook-groups") || problemIsOpen("source:facebook-notifications");
const loggedIn = await waitForManualLogin(context, page, profileDir).catch(() => false);
await context.close().catch(() => {});

if (loggedIn && wasBroken) {
  // Make the Facebook source due now (not after its hourly limit), and ask the running app to scan
  // so the fix is confirmed right away. The app posts "✅ Resolved" once the groups are read.
  db().prepare("update source_state set last_run_at = null, last_error = null where source_id in ('facebook-groups', 'facebook-notifications')").run();
  await postOpsAlert(
    "✅ **Facebook login fixed.** Facebook group scans are resuming now; another ✅ will follow here once the groups have been read.",
  );
  const port = process.env.PORT || 3000;
  // The scan keeps running in the app after this request gives up waiting for it.
  await fetch(`http://localhost:${port}/api/scan`, { method: "POST", signal: AbortSignal.timeout(3000) }).catch(() => {});
  console.log("Posted the fix to the Discord alerts channel and started a scan to confirm it.");
}
console.log(
  loggedIn
    ? "You're logged in. LeadScout will use this session (and resumes Facebook scans if they were paused)."
    : "Window closed before login finished; nothing changed.",
);
