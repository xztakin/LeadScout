// Starts Ollama (when the app uses it) together with Next.js, and stops both when either exits
// or the app is closed (Ctrl+C, closed terminal, kill), leaving no orphan processes.
//
// Usage: node scripts/run.mjs <dev|start> [next args...]   (via `npm run dev` / `npm start`)
//
// - Only manages Ollama it starts itself. If one is already running (e.g. `brew services`),
//   it's reused and left alone on exit.
// - Each child runs in its own process group, so shutdown also reaches their subprocesses
//   (Next.js workers, Ollama model runners).
// - Also stops if the process that started it (npm) exits without passing a signal on.
// - A small watchdog process cleans up even if this launcher is killed with SIGKILL.
// - Set OLLAMA_MANAGED=false to skip all of this and just run Next.js.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const STOP_GRACE_MS = 5000;

// --- watchdog mode: `run.mjs __watchdog <launcherPid> <pgid>...` --------------------------------
if (process.argv[2] === "__watchdog") {
  const launcherPid = Number(process.argv[3]);
  const groups = process.argv.slice(4).map(Number);
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  setInterval(() => {
    if (alive(launcherPid)) return;
    // Launcher died without cleaning up: stop everything it started.
    for (const pgid of groups) signalGroup(pgid, "SIGTERM");
    setTimeout(() => {
      for (const pgid of groups) signalGroup(pgid, "SIGKILL");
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

function log(message) {
  console.log(`[leadscout] ${message}`);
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
  const [mode, ...nextArgs] = process.argv.slice(2);
  if (mode !== "dev" && mode !== "start") {
    console.error("Usage: node scripts/run.mjs <dev|start> [next args...]");
    process.exit(2);
  }

  const children = []; // { name, pgid }
  let shuttingDown = false;
  let watchdog = null;

  const shutdown = async (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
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
    process.exit(code);
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => shutdown(signal === "SIGINT" ? 130 : 143));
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

  const startChild = (name, command, args, options) => {
    const child = spawn(command, args, { ...options, detached: true });
    children.push({ name, pgid: child.pid });
    child.on("exit", (code, signal) => {
      if (shuttingDown) return;
      log(`${name} exited (${signal ?? `code ${code}`}); shutting down`);
      shutdown(code ?? 1);
    });
    child.on("error", (err) => {
      if (shuttingDown) return;
      log(`couldn't start ${name}: ${err.message}`);
      shutdown(1);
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
      const logFile = openSync(path.join(logDir, "ollama.log"), "a");
      log(`starting Ollama on ${ollama.host} (log: data/ollama.log)`);
      startChild("Ollama", "ollama", ["serve"], {
        stdio: ["ignore", logFile, logFile],
        env: { ...process.env, OLLAMA_HOST: ollama.host },
      });

      const deadline = Date.now() + 30_000;
      while (!(await ollamaUp(ollama.origin))) {
        if (shuttingDown) return;
        if (Date.now() > deadline) {
          log("Ollama didn't come up within 30s; see data/ollama.log");
          return shutdown(1);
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
  startChild("Next.js", process.execPath, [nextBin, mode, ...nextArgs], { stdio: ["ignore", "inherit", "inherit"] });

  // --- watchdog -----------------------------------------------------------------------------
  watchdog = spawn(process.execPath, [SELF, "__watchdog", String(process.pid), ...children.map((c) => String(c.pgid))], {
    detached: true,
    stdio: "ignore",
  });
  watchdog.unref();
}
