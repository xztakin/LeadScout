import { NextResponse } from "next/server";
import { jsonError, serverError } from "@/lib/api/http";
import { sendTestNotification } from "@/lib/notifications";

export async function POST() {
  try {
    const results = await sendTestNotification();
    if (results.length === 0) {
      return jsonError("No notification providers are enabled. Set DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID (or email settings) in .env.local and restart.");
    }
    return NextResponse.json({ results });
  } catch (err) {
    return serverError(err);
  }
}
