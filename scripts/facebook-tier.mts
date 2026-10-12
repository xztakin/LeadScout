// Pins a Facebook group to a scan tier, or returns it to automatic ranking.
// Usage: npm run facebook:tier -- <group url> <hot|warm|cold|auto>
//        npm run facebook:tier                 (list all groups with their tiers)
// Pinning makes the group due on the next scan. Works with the app running or stopped.
import { getSettings } from "@/lib/db/settings";
import { setChannelTier } from "@/lib/db/channel-stats";
import { facebookBaseMinutes, rankChannels } from "@/lib/scanner/group-tiers";
import { facebookGroupId } from "@/lib/sources/facebook-group-id";

const [url, tierArg] = process.argv.slice(2);
const settings = await getSettings();

if (url) {
  const tier = tierArg?.toLowerCase();
  if (!["hot", "warm", "cold", "auto"].includes(tier ?? "")) {
    console.error("Usage: npm run facebook:tier -- <group url> <hot|warm|cold|auto>");
    process.exit(2);
  }
  const key = facebookGroupId(url);
  if (!settings.facebook_groups.some((g) => facebookGroupId(g) === key)) {
    console.error(`That group isn't in Settings → Facebook groups, so it won't be scanned. Add it first.`);
    process.exit(1);
  }
  setChannelTier("facebook", key, tier === "auto" ? null : (tier as "hot" | "warm" | "cold"));
  console.log(tier === "auto" ? `Group ${key} is back on automatic ranking.` : `Group ${key} pinned to ${tier}; it's due on the next scan.\n`);
}

for (const g of rankChannels("facebook", settings.facebook_groups, facebookGroupId, facebookBaseMinutes())) {
  const next = g.due ? "due now" : `next ${new Date(g.nextDueAt!).toLocaleString()}`;
  console.log(`${g.tier.padEnd(4)}  ${(g.name ?? g.url).slice(0, 45).padEnd(45)}  ${g.reason}; ${next}`);
}
