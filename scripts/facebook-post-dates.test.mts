// Checks PostDateChecker (src/lib/sources/facebook-post-dates.ts), including today's failure: a
// stuck tooltip that dated old posts in "Utah Hair & Makeup Artists" as 8:15 AM today.
// Run: npx tsx --conditions=react-server --tsconfig tsconfig.json scripts/facebook-post-dates.test.mts
import assert from "node:assert/strict";
import { numericPostId, PostDateChecker } from "@/lib/sources/facebook-post-dates";

const day = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);
let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok   ${name}`);
};

test("reads numeric ids from group post links", () => {
  assert.equal(numericPostId("https://facebook.com/groups/914720125277178/posts/27841142202208272"), "27841142202208272");
  assert.equal(numericPostId("https://www.facebook.com/groups/x/posts/pfbid02abc"), null);
  assert.equal(numericPostId(null), null);
});

// Real points from that group (ids and dates from the database).
const history = [
  { id: "27200000000000000", time: at("2026-07-20T12:00:00Z").getTime() },
  { id: "28690000000000000", time: at("2026-10-06T12:00:00Z").getTime() },
  { id: "28800000000000000", time: at("2026-10-12T12:00:00Z").getTime() },
];

test("a wrong 'today' on a July post is replaced by an estimate from its id", () => {
  const checker = new PostDateChecker(history);
  const d = checker.check("27841142202208272", at("2026-10-13T14:15:00Z"), false)!;
  assert.ok(d < at("2026-09-01T00:00:00Z"), `estimated ${d.toISOString()}`);
  assert.ok(d > at("2026-07-20T00:00:00Z"));
  assert.equal(checker.corrected, 1);
});

test("a correct date that fits the ids is kept and becomes a reference point", () => {
  const checker = new PostDateChecker(history);
  const d = checker.check("28750000000000000", at("2026-10-09T10:00:00Z"), true)!;
  assert.equal(d.toISOString(), "2026-10-09T10:00:00.000Z");
  assert.equal(checker.newPoints().length, 1);
});

test("an untrusted date is used but not remembered", () => {
  const checker = new PostDateChecker(history);
  checker.check("28750000000000000", at("2026-10-09T10:00:00Z"), false);
  assert.equal(checker.newPoints().length, 0);
});

test("no date at all: estimated from the ids when they bracket it", () => {
  const checker = new PostDateChecker(history);
  const d = checker.check("28745000000000000", null, false)!;
  assert.ok(Math.abs(d.getTime() - at("2026-10-09T12:00:00Z").getTime()) < day, d.toISOString());
});

test("no date and newer than every known post: unknown (kept for the AI)", () => {
  const checker = new PostDateChecker(history);
  assert.equal(checker.check("29000000000000000", null, false), null);
});

test("first scan of a group (no history): a later trusted point corrects the stuck dates after it", () => {
  const checker = new PostDateChecker();
  // Newest post, real tooltip.
  assert.ok(checker.check("28800000000000000", at("2026-10-13T14:15:00Z"), true));
  // An older post whose real tooltip says August: becomes a point.
  checker.check("28000000000000000", at("2026-08-22T17:15:00Z"), true);
  // Stuck tooltip claims today for an id below the August point: contradicted, estimated as old.
  const d = checker.check("27841142202208272", at("2026-10-13T14:15:00Z"), false)!;
  assert.ok(d <= at("2026-08-23T00:00:00Z"), d.toISOString());
});

test("small disorder (within 3 days) is tolerated", () => {
  const checker = new PostDateChecker(history);
  const d = checker.check("28795000000000000", at("2026-10-14T09:00:00Z"), true)!;
  assert.equal(d.toISOString(), "2026-10-14T09:00:00.000Z");
});

test("older than every known point: extrapolated from the group's id rate (today's July post)", () => {
  // Real ids and tooltip dates from "Utah Hair & Makeup Artists" (Oct 9-13 only).
  const recent = [
    { id: "28745000000000000", time: at("2026-10-09T12:00:00Z").getTime() },
    { id: "28800000000000000", time: at("2026-10-13T12:00:00Z").getTime() },
  ];
  const checker = new PostDateChecker(recent);
  const d = checker.check("27841142202208272", at("2026-10-13T14:15:00Z"), false)!;
  assert.ok(d < at("2026-09-01T00:00:00Z"), `estimated ${d.toISOString()}`);
});

test("a stuck tooltip's date is rejected even with no older reference point", () => {
  const recent = [
    { id: "5581600988730915", time: at("2026-10-04T12:00:00Z").getTime() },
    { id: "5590000000000000", time: at("2026-10-12T12:00:00Z").getTime() },
  ];
  const checker = new PostDateChecker(recent);
  // "Utah wedding items": claimed Oct 8 6:08 AM like 15 others; its id says mid-September.
  const d = checker.check("5552748974949450", at("2026-10-08T06:09:00Z"), false)!;
  assert.ok(d < at("2026-09-25T00:00:00Z"), d.toISOString());
});

console.log(`\n${n}/${n} passed`);
