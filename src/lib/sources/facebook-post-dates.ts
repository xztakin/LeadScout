/**
 * Cross-checks Facebook post dates against post IDs.
 *
 * A group's post times come from a hover tooltip, which can go wrong: a tooltip that stays stuck on
 * screen gives every following post the same time, and a fallback timestamp in the card can be a
 * comment's. Within one group, numeric post IDs grow with time (checked on real data: 1 exception
 * in ~900 consecutive posts, by under 3 days), so posts with trustworthy dates, from this read and
 * earlier scans, date the rest: a post can't be from today if a post with a higher ID in the same
 * group is from last month.
 *
 * IDs from different groups aren't comparable; use one checker per group.
 */

export interface DatePoint {
  /** Numeric post id (as a string: they exceed JavaScript's safe integer range). */
  id: string;
  /** Epoch milliseconds. */
  time: number;
}

/** Slack for posts edited, re-sorted or out of order by a little. */
const TOLERANCE_MS = 3 * 24 * 60 * 60 * 1000;
/** Known points must span at least this long before extrapolating from their rate. */
const MIN_SPAN_MS = 12 * 60 * 60 * 1000;

/** The numeric id in a group post link (…/groups/<group>/posts/<id>), or null (e.g. pfbid links). */
export function numericPostId(permalink: string | null | undefined): string | null {
  const match = permalink?.match(/\/posts\/(\d{6,})/);
  return match ? match[1] : null;
}

export class PostDateChecker {
  private points: { id: bigint; time: number }[];
  private added: DatePoint[] = [];
  corrected = 0;

  constructor(known: DatePoint[] = []) {
    this.points = known.map((p) => ({ id: BigInt(p.id), time: p.time })).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** Trustworthy points found during this read, to save for later scans. */
  newPoints(): DatePoint[] {
    return this.added;
  }

  /** Nearest known points below and above an id. */
  private neighbors(id: bigint) {
    let lower: { id: bigint; time: number } | undefined;
    let upper: { id: bigint; time: number } | undefined;
    for (const p of this.points) {
      if (p.id < id) lower = p;
      else if (p.id > id) {
        upper = p;
        break;
      }
    }
    return { lower, upper };
  }

  /**
   * Where the ids put this post in time: interpolated between the nearest known points, or
   * extrapolated back at the group's id growth rate for posts older than all of them (ids grow at a steady rate: checked on
   * real data, extrapolation was off by under 6 hours for 90% of posts). Null with too few points.
   */
  private predict(id: bigint): number | null {
    const { lower, upper } = this.neighbors(id);
    if (lower && upper) {
      const span = Number(upper.id - lower.id);
      return span > 0 ? lower.time + (Number(id - lower.id) / span) * (upper.time - lower.time) : lower.time;
    }
    const first = this.points[0];
    const last = this.points[this.points.length - 1];
    if (!first || !last || last.time - first.time < MIN_SPAN_MS || last.id <= first.id) return null;
    // Only backwards: newer than every known post, a guess could land in the future, and newer
    // posts are the ones to keep anyway (the bounds check below handles them).
    if (lower) return null;
    const msPerId = (last.time - first.time) / Number(last.id - first.id);
    return first.time - Number(first.id - id) * msPerId;
  }

  /**
   * The post's date: `claimed` if it fits what the ids say, otherwise the ids' estimate (or null
   * if they can't tell). `trusted`: the claim came from a fresh tooltip, so once it checks out it
   * becomes a reference point for other posts.
   */
  check(postId: string | null, claimed: Date | null, trusted: boolean): Date | null {
    if (!postId) return claimed;
    const id = BigInt(postId);
    const predicted = this.predict(id);
    const { lower, upper } = this.neighbors(id);
    const fits =
      claimed !== null &&
      (predicted !== null
        ? Math.abs(claimed.getTime() - predicted) <= TOLERANCE_MS
        : (!lower || claimed.getTime() >= lower.time - TOLERANCE_MS) && (!upper || claimed.getTime() <= upper.time + TOLERANCE_MS));

    if (fits) {
      if (trusted) this.addPoint(id, claimed.getTime());
      return claimed;
    }
    if (claimed !== null) this.corrected++;
    if (predicted !== null) return new Date(predicted);
    // Too few points to extrapolate: fall back to a bound.
    if (upper && !lower) return new Date(upper.time); // at most as new as the oldest known post
    if (lower && !upper && claimed) return new Date(lower.time); // at least as new as the newest
    return null;
  }

  private addPoint(id: bigint, time: number) {
    const index = this.points.findIndex((p) => p.id > id);
    if (index === -1) this.points.push({ id, time });
    else this.points.splice(index, 0, { id, time });
    this.added.push({ id: id.toString(), time });
  }
}
