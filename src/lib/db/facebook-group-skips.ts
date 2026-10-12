import "server-only";
import { db } from "./client";
import { facebookGroupId } from "@/lib/sources/facebook-group-id";

export interface FacebookGroupSkip {
  group_id: string;
  name: string;
  url: string;
  reason: string;
}

export function listFacebookGroupSkips(): FacebookGroupSkip[] {
  return db().prepare("select * from facebook_group_skips order by name").all() as FacebookGroupSkip[];
}

export function skipFacebookGroup(group: Omit<FacebookGroupSkip, "group_id">): void {
  db().prepare(`
    insert into facebook_group_skips (group_id, name, url, reason) values (@group_id, @name, @url, @reason)
    on conflict (group_id) do update set name = excluded.name, url = excluded.url, reason = excluded.reason
  `).run({ ...group, group_id: facebookGroupId(group.url) });
}

export function resumeFacebookGroup(groupId: string): void {
  db().prepare("delete from facebook_group_skips where group_id = ?").run(groupId.toLowerCase());
}

export function activeFacebookGroups(urls: string[]): string[] {
  const skipped = new Set(listFacebookGroupSkips().map((group) => group.group_id));
  return urls.filter((url) => !skipped.has(facebookGroupId(url)));
}
