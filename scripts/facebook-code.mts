// Prints the current two-factor code generated from FACEBOOK_TOTP_SECRET, so you can check it
// matches your authenticator app. Usage: npm run facebook:code
import { totp } from "../src/lib/sources/facebook-auth.ts";

const secret = process.env.FACEBOOK_TOTP_SECRET?.trim();
if (!secret) {
  console.log("FACEBOOK_TOTP_SECRET isn't set in .env.local.");
  process.exit(1);
}
const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
console.log(`Current code: ${totp(secret)}  (changes in ${secondsLeft}s)`);
