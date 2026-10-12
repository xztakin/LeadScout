export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SCAN_INTERVAL_MINUTES) {
    const { startScheduler } = await import("./lib/scanner/scheduler");
    startScheduler();
  }
}
