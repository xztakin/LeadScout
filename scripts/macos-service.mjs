// Runs LeadScout in the background on macOS: starts at login, restarts after a crash, and adds a
// menu bar icon (open the dashboard, start/stop the bot, restart, show the log).
//
// Usage: npm run service:install               (build, install and start; the scanning bot starts too)
//        npm run service:install -- --no-scan  (the bot stays off until you start it from the menu or dashboard)
//        npm run service:install -- --skip-build
//        npm run service:uninstall             (stop and remove both; the database and settings stay)
//        npm run service:status
//
// Two launchd agents in ~/Library/LaunchAgents: com.leadscout.server (scripts/run.mjs start, which
// also runs Ollama) and com.leadscout.tray (the menu bar icon, ~/Applications/LeadScout.app).
// The app's output goes to data/logs/leadscout.log (rotated at 10 MB). Re-run the install after
// moving the project or changing Node versions (the agent remembers this Node's path).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = os.homedir();
const AGENTS = path.join(HOME, "Library", "LaunchAgents");
const SERVER = "com.leadscout.server";
const TRAY = "com.leadscout.tray";
const SERVER_PLIST = path.join(AGENTS, `${SERVER}.plist`);
const TRAY_PLIST = path.join(AGENTS, `${TRAY}.plist`);
const APP = path.join(HOME, "Applications", "LeadScout.app");
const APP_BINARY = path.join(APP, "Contents", "MacOS", "LeadScout");
const LOG_DIR = path.join(ROOT, "data", "logs");
const LOG_FILE = path.join(LOG_DIR, "leadscout.log");
const DOMAIN = `gui/${process.getuid()}`;
// Tells the launcher (scripts/run.mjs) that the coming stop is a reinstall, so the alerts channel
// gets one "restarted to apply an update" line instead of "stopped" + "started".
const RESTART_MARKER = path.join(ROOT, "data", ".leadscout-restarting");

const [command = "status", ...flags] = process.argv.slice(2);

if (process.platform !== "darwin") fail("This sets up a macOS background service; on Linux see DEPLOY.md.");

function fail(message) {
  rmSync(RESTART_MARKER, { force: true });
  console.error(message);
  process.exit(1);
}

function run(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...options });
}

function loaded(label) {
  return run("launchctl", ["print", `${DOMAIN}/${label}`]).status === 0;
}

function unload(label) {
  if (loaded(label)) run("launchctl", ["bootout", `${DOMAIN}/${label}`]);
}

function load(plist) {
  const r = run("launchctl", ["bootstrap", DOMAIN, plist]);
  if (r.status !== 0) fail(`launchctl bootstrap ${plist} failed: ${r.stderr.trim()}`);
}

/** The port the app listens on: PORT in .env.local, else 3000. */
function appPort() {
  try {
    const match = readFileSync(path.join(ROOT, ".env.local"), "utf8").match(/^PORT=(\d+)/m);
    if (match) return Number(match[1]);
  } catch {
    // no .env.local
  }
  return 3000;
}

function portInUse(port) {
  return run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"]).stdout.trim().length > 0;
}

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function plist(dict) {
  const value = (v) =>
    typeof v === "boolean" ? `<${v}/>`
      : typeof v === "number" ? `<integer>${v}</integer>`
        : Array.isArray(v) ? `<array>${v.map((x) => value(x)).join("")}</array>`
          : typeof v === "object" ? `<dict>${Object.entries(v).map(([k, x]) => `<key>${xml(k)}</key>${value(x)}`).join("")}</dict>`
            : `<string>${xml(String(v))}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${value(dict)}</plist>
`;
}

function install() {
  const scan = !flags.includes("--no-scan");
  const port = appPort();
  const url = `http://localhost:${port}`;

  // Replace an older install, but don't start a second copy next to one you started by hand.
  const wasLoaded = loaded(SERVER);
  if (wasLoaded) {
    mkdirSync(path.dirname(RESTART_MARKER), { recursive: true });
    writeFileSync(RESTART_MARKER, String(Date.now()));
  }
  unload(SERVER);
  unload(TRAY);
  // The old instance takes a few seconds to shut down (it stops Next.js, then Ollama): wait for it
  // to let go of the port before deciding something else is using it.
  for (let i = 0; wasLoaded && portInUse(port) && i < 30; i++) spawnSync("sleep", ["1"]);
  if (portInUse(port)) fail(`Something is already using port ${port} (an \`npm start\` / \`npm run dev\` in a terminal?). Stop it, then run this again.`);

  if (!flags.includes("--skip-build")) {
    console.log("Building the app (npm run build)…");
    const r = run("npm", ["run", "build"], { cwd: ROOT, stdio: "inherit" });
    if (r.status !== 0) fail("Build failed; nothing was installed.");
  }

  console.log("Building the menu bar app…");
  mkdirSync(path.dirname(APP_BINARY), { recursive: true });
  writeFileSync(path.join(APP, "Contents", "Info.plist"), plist({
    CFBundleIdentifier: TRAY,
    CFBundleName: "LeadScout",
    CFBundleExecutable: "LeadScout",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: "1.0",
    LSUIElement: true, // menu bar only, no Dock icon
    LSMinimumSystemVersion: "13.0",
  }));
  try {
    execFileSync("swiftc", ["-O", "-o", APP_BINARY, path.join(ROOT, "macos", "LeadScoutTray.swift")], { stdio: "inherit" });
  } catch {
    fail("Couldn't compile the menu bar app. Install Apple's command line tools (xcode-select --install) and try again.");
  }

  mkdirSync(AGENTS, { recursive: true });
  mkdirSync(LOG_DIR, { recursive: true });
  // launchd starts agents with a bare PATH; include this Node and Homebrew (for ollama).
  const PATH = [path.dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  writeFileSync(SERVER_PLIST, plist({
    Label: SERVER,
    ProgramArguments: [process.execPath, "--env-file-if-exists=.env.local", path.join(ROOT, "scripts", "run.mjs"), "start", ...(scan ? ["--scan"] : [])],
    WorkingDirectory: ROOT,
    EnvironmentVariables: { PATH, LEADSCOUT_LOG_FILE: LOG_FILE, NODE_ENV: "production" },
    RunAtLoad: true,
    // Restart after a crash, but not after a clean stop.
    KeepAlive: { SuccessfulExit: false },
    ThrottleInterval: 30,
    // Only launcher errors land here; the app's own output goes to LEADSCOUT_LOG_FILE.
    StandardOutPath: path.join(LOG_DIR, "launchd.log"),
    StandardErrorPath: path.join(LOG_DIR, "launchd.log"),
  }));
  writeFileSync(TRAY_PLIST, plist({
    Label: TRAY,
    ProgramArguments: [APP_BINARY],
    EnvironmentVariables: { LEADSCOUT_URL: url, LEADSCOUT_SERVICE_LABEL: SERVER, LEADSCOUT_SERVICE_PLIST: SERVER_PLIST, LEADSCOUT_LOG_FILE: LOG_FILE },
    RunAtLoad: true,
    ProcessType: "Interactive",
  }));

  load(SERVER_PLIST);
  load(TRAY_PLIST);
  console.log(`
Installed. LeadScout now starts at login and runs in the background${scan ? " with the scanning bot on" : " (bot off until you start it)"}.
  Dashboard: ${url}   (or the magnifying-glass icon in the menu bar)
  Log:       ${path.relative(ROOT, LOG_FILE)}
  Remove:    npm run service:uninstall`);
}

function uninstall() {
  unload(TRAY);
  unload(SERVER);
  rmSync(SERVER_PLIST, { force: true });
  rmSync(TRAY_PLIST, { force: true });
  rmSync(APP, { recursive: true, force: true });
  console.log("Removed the background service and menu bar icon. Your database, settings and logs are untouched.");
}

function status() {
  for (const [label, file] of [[SERVER, SERVER_PLIST], [TRAY, TRAY_PLIST]]) {
    if (!existsSync(file)) {
      console.log(`${label}: not installed`);
      continue;
    }
    const info = run("launchctl", ["print", `${DOMAIN}/${label}`]).stdout;
    const state = info.match(/^\s*state = (.+)$/m)?.[1] ?? "not loaded";
    const pid = info.match(/^\s*pid = (\d+)$/m)?.[1];
    const exit = info.match(/^\s*last exit code = (.+)$/m)?.[1];
    console.log(`${label}: ${state}${pid ? ` (pid ${pid})` : ""}${exit && !pid ? `, last exit: ${exit}` : ""}`);
  }
  console.log(`log: ${path.relative(ROOT, LOG_FILE)}`);
}

if (command === "install") install();
else if (command === "uninstall") uninstall();
else if (command === "status") status();
else fail("Usage: node scripts/macos-service.mjs <install|uninstall|status> [--no-scan] [--skip-build]");
