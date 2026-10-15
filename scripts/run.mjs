// Starts Ollama (when the app uses it) together with Next.js, and stops both when either exits
// or the app is closed (Ctrl+C, closed terminal, kill), leaving no orphan processes.
//
// Usage: node scripts/run.mjs <dev|start> [--scan] [next args...]   (via `npm run dev` / `npm start`)
// --scan starts the scanning bot with the server (otherwise it waits for the dashboard's Start button).
//
// - Only manages Ollama it starts itself. If one is already running (e.g. `brew services`),
//   it's reused and left alone on exit.
// - Each child runs in its own process group, so shutdown also reaches their subprocesses
//   (Next.js workers, Ollama model runners).
// - Also stops if the process that started it (npm) exits without passing a signal on.
// - If Ollama stops unexpectedly it's restarted (up to 5 times in 10 minutes) instead of
//   shutting the app down.
// - A small watchdog process cleans up even if this launcher is killed with SIGKILL; it tracks
//   the current children through data/.leadscout-processes-<pid>, so restarted ones are covered too.
// - Set OLLAMA_MANAGED=false to skip all of this and just run Next.js.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const STOP_GRACE_MS = 5000;

// LEADSCOUT_LOG_FILE (set by the macOS background service): write the app's output there instead of
// the terminal, with a timestamp on each line, keeping the file under MAX_LOG_BYTES by rotating it
// to <file>.1.
const LOG_FILE = process.env.LEADSCOUT_LOG_FILE || null;
// Set for the macOS background service (scripts/macos-service.mjs), not for `npm run dev` in a terminal.
const SERVICE = Boolean(LOG_FILE);
const MAX_LOG_BYTES = 10 * 1024 * 1024;
// Written by `npm run service:install` just before it restarts the service (see macos-service.mjs).
const RESTART_MARKER = path.join(process.cwd(), "data", ".leadscout-restarting");
/** When the reinstall that's restarting us began, if one did in the last 5 minutes. */
function restartingSince() {
  try {
    const at = Number(readFileSync(RESTART_MARKER, "utf8"));
    return Date.now() - at < 5 * 60 * 1000 ? at : null;
  } catch {
    return null;
  }
}
let logFd = null;
let logBytes = 0;
let partialLine = "";

function rotateIfLarge(file, maxBytes = MAX_LOG_BYTES) {
  try {
    if (statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
  } catch {
    // no file yet
  }
}

function writeLog(text) {
  if (!LOG_FILE) return void process.stdout.write(text);
  if (logFd === null || logBytes > MAX_LOG_BYTES) {
    if (logFd !== null) closeSync(logFd);
    mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    rotateIfLarge(LOG_FILE, logFd === null ? MAX_LOG_BYTES : 0);
    logFd = openSync(LOG_FILE, "a");
    logBytes = statSync(LOG_FILE).size;
  }
  const lines = (partialLine + text).split("\n");
  partialLine = lines.pop();
  if (lines.length === 0) return;
  const stamp = new Date().toLocaleString("sv-SE"); // 2026-10-13 14:05:09
  const out = lines.map((line) => `${stamp} ${line}\n`).join("");
  writeSync(logFd, out);
  logBytes += Buffer.byteLength(out);
}

// --- watchdog mode: `run.mjs __watchdog <launcherPid> <pgid>...` --------------------------------
if (process.argv[2] === "__watchdog") {
  const launcherPid = Number(process.argv[3]);
  const processFile = process.argv[4];
  // The launcher rewrites this file whenever its children change (e.g. Ollama restarted).
  const currentGroups = () => {
    try {
      return JSON.parse(readFileSync(processFile, "utf8")).map(Number);
    } catch {
      return [];
    }
  };
  let groups = currentGroups();
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  setInterval(() => {
    if (alive(launcherPid)) {
      groups = currentGroups();
      return;
    }
    // Launcher died without cleaning up: stop everything it started. Re-read the list first, in
    // case it changed (e.g. Ollama restarted) since the last tick; a killed launcher leaves the file.
    groups = [...new Set([...groups, ...currentGroups()])];
    for (const pgid of groups) signalGroup(pgid, "SIGTERM");
    setTimeout(() => {
      for (const pgid of groups) signalGroup(pgid, "SIGKILL");
      rmSync(processFile, { force: true });
      process.exit(0);
    }, STOP_GRACE_MS);
  }, 1000);
} else {
  await main();
}

function signalGroup(pgid, signal) {
  try {
    process.kill(-pgid, signal);
  } catch {
    // already gone
  }
}

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

// Problem alerts to the Discord alerts channel (DISCORD_BOT_TOKEN + DISCORD_ALERTS_CHANNEL_ID).
// Crashes are always posted; starts and stops only for the background service (SERVICE).
async function opsAlert(content) {
  const token = process.env.DISCORD_BOT_TOKEN;
  const channel = process.env.DISCORD_ALERTS_CHANNEL_ID;
  if (!token || !channel) return;
  try {
    await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bot ${token}` },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    // offline or Discord down: nothing more to do
  }
}

function log(message) {
  writeLog(`[leadscout] ${message}\n`);
}

function ollamaSettings() {
  const provider = process.env.LLM_PROVIDER?.trim().toLowerCase() || (process.env.OPENAI_API_KEY ? "openai" : "ollama");
  if (provider !== "ollama" || process.env.OLLAMA_MANAGED === "false") return null;
  const baseUrl = new URL(process.env.LLM_BASE_URL || "http://localhost:11434/v1");
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(baseUrl.hostname);
  if (!local) return null; // a remote Ollama isn't ours to start
  return {
    origin: baseUrl.origin,
    host: `${baseUrl.hostname === "localhost" ? "127.0.0.1" : baseUrl.hostname}:${baseUrl.port || 11434}`,
    model: process.env.LLM_MODEL || "gemma3:12b",
  };
}

async function ollamaUp(origin) {
  try {
    const res = await fetch(`${origin}/api/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  // --scan starts repeating scans with the server; without it, start them from the dashboard.
  const nextArgs = args.filter((arg) => arg !== "--scan");
  if (nextArgs.length !== args.length) process.env.LEADSCOUT_AUTO_SCAN = "true";
  if (mode !== "dev" && mode !== "start") {
    console.error("Usage: node scripts/run.mjs <dev|start> [next args...]");
    process.exit(2);
  }

  const children = []; // { name, pgid }
  const processFile = path.join(process.cwd(), "data", `.leadscout-processes-${process.pid}`);
  const saveProcesses = () => {
    try {
      mkdirSync(path.dirname(processFile), { recursive: true });
      writeFileSync(processFile, JSON.stringify(children.map((c) => c.pgid)));
    } catch {
      // the watchdog falls back to whatever it read last
    }
  };
  let shuttingDown = false;
  let watchdog = null;

  const shutdown = async (code, alert) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (alert) await opsAlert(alert);
    // Reverse start order: the app first so it isn't mid-request to Ollama, then Ollama.
    const running = children.filter((c) => groupAlive(c.pgid)).reverse();
    if (running.length) log(`stopping ${running.map((c) => c.name).join(" and ")}...`);
    for (const child of running) {
      signalGroup(child.pgid, "SIGTERM");
      const deadline = Date.now() + STOP_GRACE_MS;
      while (groupAlive(child.pgid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      if (groupAlive(child.pgid)) {
        log(`${child.name} didn't stop in time; forcing it`);
        signalGroup(child.pgid, "SIGKILL");
      }
    }
    if (watchdog) signalGroup(watchdog.pid, "SIGKILL");
    rmSync(processFile, { force: true });
    process.exit(code);
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () =>
      shutdown(
        signal === "SIGINT" ? 130 : 143,
        // A reinstall restarts right away and says so when it's back up; no "stopped" alert for it.
        SERVICE && !restartingSince()
          ? "🔴 **LeadScout stopped** (Stop from the menu, logging out, or the Mac shutting down). No scans until it starts again."
          : null,
      ),
    );
  }

  // npm doesn't always pass signals on (e.g. SIGHUP when a terminal closes), so also stop when
  // whatever started us (npm) goes away: we get re-parented and our parent pid changes.
  const parentPid = process.ppid;
  setInterval(() => {
    if (process.ppid !== parentPid) {
      log("parent process exited");
      shutdown(129);
    }
  }, 1000).unref();

  // onUnexpectedExit: what to do if the process exits while the app is running (default: shut down).
  const startChild = (name, command, args, options, onUnexpectedExit) => {
    const child = spawn(command, args, { ...options, detached: true });
    const entry = { name, pgid: child.pid };
    children.push(entry);
    saveProcesses();
    child.on("exit", (code, signal) => {
      if (shuttingDown) return;
      const reason = signal ?? `code ${code}`;
      if (onUnexpectedExit) {
        children.splice(children.indexOf(entry), 1);
        saveProcesses();
        onUnexpectedExit(reason, code);
        return;
      }
      log(`${name} exited (${reason}); shutting down`);
      shutdown(
        code ?? 1,
        `🔴 **LeadScout crashed:** ${name} exited unexpectedly (${reason}).${SERVICE ? " It restarts on its own in about 30 seconds; if it doesn't, check data/logs/leadscout.log." : ""}`,
      );
    });
    child.on("error", (err) => {
      if (shuttingDown) return;
      log(`couldn't start ${name}: ${err.message}`);
      shutdown(1, `🔴 **LeadScout couldn't start ${name}:** ${err.message}`);
    });
    return child;
  };

  // --- Ollama -------------------------------------------------------------------------------
  const ollama = ollamaSettings();
  if (ollama) {
    if (await ollamaUp(ollama.origin)) {
      log(`using the Ollama already running at ${ollama.origin} (not managed; it keeps running after the app stops)`);
    } else if (spawnSync("ollama", ["--version"], { stdio: "ignore" }).error) {
      log("Ollama isn't installed (brew install ollama). Starting the app anyway; AI calls will fail until it's available.");
    } else {
      const logDir = path.join(process.cwd(), "data");
      mkdirSync(logDir, { recursive: true });
      rotateIfLarge(path.join(logDir, "ollama.log"), 50 * 1024 * 1024);
      const logFile = openSync(path.join(logDir, "ollama.log"), "a");
      log(`starting Ollama on ${ollama.host} (log: data/ollama.log)`);
      // If Ollama stops while the app runs (crash, or something else stopped it), start it again
      // instead of taking the app down. Give up after 5 restarts in 10 minutes.
      const restarts = [];
      const startOllama = () =>
        startChild(
          "Ollama",
          "ollama",
          ["serve"],
          { stdio: ["ignore", logFile, logFile], env: { ...process.env, OLLAMA_HOST: ollama.host } },
          (reason) => {
            const now = Date.now();
            restarts.push(now);
            while (restarts.length && restarts[0] < now - 10 * 60 * 1000) restarts.shift();
            if (restarts.length > 5) {
              log(`Ollama keeps stopping (${reason}); shutting down. See data/ollama.log`);
              shutdown(1, `🔴 **The AI model (Ollama) keeps crashing** (${reason}); LeadScout is shutting down. See data/ollama.log.`);
              return;
            }
            log(`Ollama stopped unexpectedly (${reason}); restarting it`);
            void opsAlert(`⚠️ **The AI model (Ollama) stopped unexpectedly** (${reason}); restarting it.`);
            setTimeout(() => {
              if (!shuttingDown) startOllama();
            }, 2000);
          },
        );
      startOllama();

      const deadline = Date.now() + 30_000;
      while (!(await ollamaUp(ollama.origin))) {
        if (shuttingDown) return;
        if (Date.now() > deadline) {
          log("Ollama didn't come up within 30s; see data/ollama.log");
          return shutdown(1, "🔴 **LeadScout couldn't start:** the AI model (Ollama) didn't come up within 30 seconds. See data/ollama.log.");
        }
        await new Promise((r) => setTimeout(r, 300));
      }
    }

    // Make sure the model is downloaded (first run only).
    if (!shuttingDown && (await ollamaUp(ollama.origin))) {
      const tags = await fetch(`${ollama.origin}/api/tags`).then((r) => r.json()).catch(() => ({ models: [] }));
      const names = (tags.models ?? []).flatMap((m) => [m.name, m.model]);
      const wanted = ollama.model.includes(":") ? ollama.model : `${ollama.model}:latest`;
      if (!names.includes(wanted)) {
        log(`downloading model ${ollama.model} (one time, several GB)...`);
        const pull = spawnSync("ollama", ["pull", ollama.model], {
          stdio: "inherit",
          env: { ...process.env, OLLAMA_HOST: ollama.host },
        });
        if (pull.status !== 0) log(`model download failed; run: ollama pull ${ollama.model}`);
      }
    }
  }

  if (shuttingDown) return;

  // --- Next.js ------------------------------------------------------------------------------
  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  // stdin isn't shared: Next.js runs in its own process group, and a background group reading the
  // terminal would be suspended. Output still goes to this terminal.
  if (SERVICE) {
    const bot = process.env.LEADSCOUT_AUTO_SCAN === "true" ? "scanning bot on" : "scanning bot off";
    const since = restartingSince();
    rmSync(RESTART_MARKER, { force: true });
    void opsAlert(
      since
        ? `🔄 **LeadScout restarted to apply an update** (down ${Math.max(1, Math.round((Date.now() - since) / 1000))}s, ${bot}).`
        : `🟢 **LeadScout started** with the ${bot}.`,
    );
  }
  const nextChild = startChild("Next.js", process.execPath, [nextBin, mode, ...nextArgs], {
    stdio: ["ignore", LOG_FILE ? "pipe" : "inherit", LOG_FILE ? "pipe" : "inherit"],
  });
  if (LOG_FILE) {
    nextChild.stdout.on("data", (chunk) => writeLog(chunk.toString()));
    nextChild.stderr.on("data", (chunk) => writeLog(chunk.toString()));
  }

  // --- watchdog -----------------------------------------------------------------------------
  saveProcesses();
  watchdog = spawn(process.execPath, [SELF, "__watchdog", String(process.pid), processFile], {
    detached: true,
    stdio: "ignore",
  });
  watchdog.unref();
}
