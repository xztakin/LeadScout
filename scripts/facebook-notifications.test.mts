// Checks the Facebook notifications parser (src/lib/sources/facebook-notifications-parse.ts) on
// links copied from the real notifications page (2026-10-14).
// Run: npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/facebook-notifications.test.mts
import assert from "node:assert/strict";
import { matchGroup, notificationTime, parseGroupNotification } from "@/lib/sources/facebook-notifications-parse";

const now = new Date("2026-10-14T23:40:00Z");
let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok   ${name}`);
};
const groups = [
  { key: "397545423745999", name: "Utah wedding planning" },
  { key: "170514979999996", name: "All Things Wedding Utah buy/sell/trade/vendors" },
  { key: "utahweddingitems", name: "All Things Weddings Utah - Buy/Sell/Trade" },
  { key: "918835340675322", name: "Utah Wedding Bridal Shop Group" },
];

test("parses a group listing notification", () => {
  const n = parseGroupNotification(
    {
      href: "https://www.facebook.com/mp/n/?hoisted_items=3246880712170387&notif_id=1792020100226266&notif_t=group_activity&ref=notif",
      text: 'Unread Melissa Bone added a listing in Utah wedding planning: " NEW ARRIVALS! Basque-Waist Wedding Dresses! ..." 25m',
    },
    now,
  )!;
  assert.equal(n.id, "1792020100226266");
  assert.equal(n.author, "Melissa Bone");
  assert.equal(n.groupName, "Utah wedding planning");
  assert.equal(n.snippet, "NEW ARRIVALS! Basque-Waist Wedding Dresses!…");
  assert.equal(n.url, "https://www.facebook.com/marketplace/item/3246880712170387/");
  assert.equal(n.at?.toISOString(), "2026-10-14T23:15:00.000Z");
  assert.equal(matchGroup(n, groups), "397545423745999");
});

test("parses several authors and a cut-off preview", () => {
  const n = parseGroupNotification(
    {
      href: "https://www.facebook.com/mp/n/?hoisted_items=1799597214414489&notif_id=1792019677918457&notif_t=group_activity&ref=notif",
      text: 'Unread Summer N Fred Prescott and Melissa Bone listed in All Things Weddings Utah - Buy/Sell/Trade: "GET QUOTED AND SCHEDULE TODAY" 1h',
    },
    now,
  )!;
  assert.equal(n.author, "Summer N Fred Prescott and Melissa Bone");
  assert.equal(n.groupName, "All Things Weddings Utah - Buy/Sell/Trade");
  assert.equal(matchGroup(n, groups), "utahweddingitems");
});

test("parses a post notification and matches by the group in the link", () => {
  const n = parseGroupNotification(
    {
      href: "https://www.facebook.com/groups/397545423745999/posts/1234567890/?notif_id=1&notif_t=group_activity&ref=notif",
      text: 'Jane Doe posted in Some Renamed Group: "Looking for a hair and makeup artist for Oct 20" 3m',
    },
    now,
  )!;
  assert.equal(n.groupKey, "397545423745999");
  assert.equal(n.url, "https://www.facebook.com/groups/397545423745999/posts/1234567890/");
  assert.equal(matchGroup(n, groups), "397545423745999");
});

test("matches a group name cut short with ...", () => {
  assert.equal(matchGroup({ groupKey: null, groupName: "Utah Wedding Bridal..." }, groups), "918835340675322");
  assert.equal(matchGroup({ groupKey: null, groupName: "Utah Wedding" }, groups), null);
});

test("ignores join approvals, welcomes and login alerts", () => {
  const links = [
    { href: "https://www.facebook.com/groups/441824782555673/?notif_id=1&notif_t=group_request_to_participate_approved&ref=notif", text: "Unread You can now post and comment in Pageants and events in utah. 1d" },
    { href: "https://www.facebook.com/groups/918835340675322/?notif_id=2&notif_t=group_r2j_approved&ref=notif", text: "Unread Welcome to Utah Wedding Bridal... Now you can post, connect with other members and more. 2d" },
    { href: "https://www.facebook.com/login_alerts/start/?fbid=2311029272987414&s=j", text: "Unread We noticed a new login from a device or location you don't usually use. Please review. 1h" },
  ];
  for (const link of links) assert.equal(parseGroupNotification(link, now), null, link.text);
});

test("reads notification ages", () => {
  assert.equal(notificationTime("… 2d", now)?.toISOString(), "2026-10-12T23:40:00.000Z");
  assert.equal(notificationTime("… Just now", now)?.toISOString(), now.toISOString());
  assert.equal(notificationTime("no age here", now), null);
});

console.log(`\n${n} passed`);
