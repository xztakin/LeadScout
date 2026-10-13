"use client";

import { useState } from "react";
import { secondaryButton } from "./ui";

interface SendResult {
  provider: string;
  ok: boolean;
  error?: string;
}

export function TestNotificationButton() {
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setResults(null);
    setError(null);
    try {
      const res = await fetch("/api/notifications/test", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to send");
      setResults(body.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-stone-200 bg-white p-5 shadow-sm">
      <h2 className="text-sm font-semibold">Notifications</h2>
      <p className="mt-1 text-sm text-stone-500">
        Providers are configured in <code>.env.local</code> (e.g. <code>DISCORD_BOT_TOKEN</code> and <code>DISCORD_CHANNEL_ID</code>). Send a sample lead
        to check they work.
      </p>
      <button className={`${secondaryButton} mt-3`} onClick={send} disabled={busy}>
        {busy ? "Sending..." : "Send test notification"}
      </button>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {results && (
        <ul className="mt-2 space-y-1 text-sm">
          {results.map((r) => (
            <li key={r.provider} className={r.ok ? "text-emerald-700" : "text-red-600"}>
              <span className="font-medium capitalize">{r.provider}</span>: {r.ok ? "sent" : r.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
