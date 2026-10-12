"use client";

import { useState } from "react";
import type { Lead } from "@/lib/types";
import { api } from "./api";
import { input, label, primaryButton } from "./ui";

export function AddLeadForm({ onAdded }: { onAdded: (lead: Lead) => void }) {
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [channel, setChannel] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const { results } = await api.ingest("facebook-manual", { url, text, channel: channel || null });
      const result = results[0];
      if (!result) throw new Error("Nothing was ingested.");
      if (result.status === "error") throw new Error(result.error);
      if (result.status === "duplicate") {
        setMessage({ tone: "info", text: "Already added. This post (or one with the same text) is in your leads." });
        return;
      }
      setUrl("");
      setText("");
      onAdded(result.lead);
      setMessage({
        tone: "info",
        text: result.lead.is_legitimate
          ? `Added with a score of ${result.lead.lead_score}.`
          : `Added, but it doesn't look like a real lead (score ${result.lead.lead_score}). It's hidden unless you show non-leads.`,
      });
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : "Something went wrong" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-stone-200 bg-white p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold">Add a post</h2>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
        <div>
          <label className={label} htmlFor="post-url">Facebook post URL</label>
          <input
            id="post-url"
            className={input}
            type="url"
            required
            placeholder="https://www.facebook.com/groups/.../posts/..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <div>
          <label className={label} htmlFor="post-channel">Group / page (optional)</label>
          <input
            id="post-channel"
            className={input}
            placeholder="Utah County Brides"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          />
        </div>
      </div>
      <div className="mt-3">
        <label className={label} htmlFor="post-text">Post text</label>
        <textarea
          id="post-text"
          className={`${input} min-h-24`}
          required
          placeholder="Looking for a makeup artist for engagement photos next weekend in Provo. Any recommendations?"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button className={primaryButton} disabled={busy}>
          {busy ? "Analyzing..." : "Analyze lead"}
        </button>
        {message && (
          <p className={`text-sm ${message.tone === "error" ? "text-red-600" : "text-stone-600"}`}>{message.text}</p>
        )}
      </div>
    </form>
  );
}
