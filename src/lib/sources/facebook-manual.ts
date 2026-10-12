import { z } from "zod";
import { isFacebookUrl, normalizeFacebookUrl } from "./normalize";
import { SourceInputError, type ManualLeadSource, type RawPost } from "./types";

export const facebookManualInput = z.object({
  url: z.string().trim().min(1, "Post URL is required"),
  text: z.string().trim().min(10, "Paste the post text (at least a few words)").max(10000),
  channel: z.string().trim().max(200).optional().nullable(),
  authorName: z.string().trim().max(200).optional().nullable(),
});

export type FacebookManualInput = z.infer<typeof facebookManualInput>;

/** A Facebook post the user found and pasted in by hand. No scraping or automation. */
export const facebookManualSource: ManualLeadSource<FacebookManualInput> = {
  id: "facebook-manual",
  label: "Facebook (pasted)",
  kind: "manual",
  async collect(input) {
    const parsed = facebookManualInput.safeParse(input);
    if (!parsed.success) throw new SourceInputError(parsed.error.issues[0]?.message ?? "Invalid input");
    const { url, text, channel, authorName } = parsed.data;

    if (!isFacebookUrl(url)) throw new SourceInputError("That doesn't look like a Facebook URL.");
    const normalizedUrl = normalizeFacebookUrl(url);

    const post: RawPost = {
      source: "facebook",
      externalId: normalizedUrl,
      url: normalizedUrl,
      text,
      channel: channel || null,
      authorName: authorName || null,
    };
    return [post];
  },
};
