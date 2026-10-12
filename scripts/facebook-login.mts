// Opens a browser window to log in to Facebook (including 2FA) for the opt-in Facebook groups source.
// The session is saved in FACEBOOK_PROFILE_DIR (default .facebook-profile/).
// Usage: npm run facebook:login
import { waitForManualLogin } from "@/lib/sources/facebook-auth";
import { facebookProfileDir, openFacebookBrowser } from "@/lib/sources/facebook-browser";

const profileDir = facebookProfileDir();
const context = await openFacebookBrowser(profileDir, false);
const page = context.pages()[0] ?? (await context.newPage());

const loggedIn = await waitForManualLogin(context, page, profileDir);
if (loggedIn) {
  console.log("You're logged in. You can close this terminal; LeadScout will use this session.");
  await context.close();
} else {
  console.log("Window closed before login finished; nothing changed.");
}
