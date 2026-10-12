/** Matches the same group across trailing slashes, query strings and Facebook hosts. */
export function facebookGroupId(raw: string): string {
  const url = new URL(raw);
  const match = url.pathname.match(/^\/groups\/([^/]+)/i);
  if (!/^(www\.|m\.)?facebook\.com$/i.test(url.hostname) || !match) {
    throw new Error("Not a facebook.com/groups/... URL");
  }
  return match[1].toLowerCase();
}
