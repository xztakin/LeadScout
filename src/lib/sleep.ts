import "server-only";
import { spawn, type ChildProcess } from "node:child_process";

/**
 * The computer going to sleep mid-scan (a closed lid, idle sleep) freezes the browser; when macOS
 * briefly wakes for maintenance, page loads that were waiting have already timed out. These helpers
 * keep a scan from dozing off and tell sleep apart from real failures.
 */

/**
 * Starts a stopwatch for time spent asleep: the wall clock keeps running while the computer sleeps,
 * but process.hrtime (mach_absolute_time on macOS) doesn't. Returns the sleep so far, in ms.
 */
export function sleepWatch(): () => number {
  const wall = Date.now();
  const awake = process.hrtime.bigint();
  return () => Math.max(0, Date.now() - wall - Number(process.hrtime.bigint() - awake) / 1e6);
}

/**
 * Asks macOS not to idle-sleep while a scan runs (`caffeinate -i`, tied to this process so it can't
 * outlive the app). Doesn't override closing the lid. Returns a function that releases it.
 */
export function preventIdleSleep(): () => void {
  if (process.platform !== "darwin") return () => {};
  let child: ChildProcess;
  try {
    child = spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => {});
  } catch {
    return () => {};
  }
  return () => {
    child.kill();
  };
}
