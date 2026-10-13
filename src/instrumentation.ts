export async function register() {
  // Scanning only starts on its own with the --scan flag (npm start -- --scan). Otherwise use the
  // dashboard's Start button.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.LEADSCOUT_AUTO_SCAN === "true") {
    const { startScheduler } = await import("./lib/scanner/scheduler");
    startScheduler(10_000); // first run shortly after startup
  }
}
