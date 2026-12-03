// Shared by the editor extension and the MCP server: find a running engine or
// start one (detached, so it outlives whoever started it). Also replaces an
// engine that is older than this code or that has stopped answering.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn, execFileSync } = require("child_process");

const HOME = process.env.SIDEPICK_HOME || path.join(os.homedir(), ".sidepick");
// Before 0.35 the extension was called "Claude Browser" and kept its files here.
const LEGACY_HOME = process.env.SIDEPICK_LEGACY_HOME || path.join(os.homedir(), ".claude-browser");
const NAME = "sidepick";
const LEGACY_NAME = "claude-browser";
const LOG_FILE = path.join(HOME, "engine.log");
const PID_FILE = path.join(HOME, "engine.pid");
const CONFIG_FILE = path.join(HOME, "config.json");
const VERSION = require("../package.json").version;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function health(port, timeout = 800) {
  return new Promise(resolve => {
    const req = http.get({ host: "127.0.0.1", port, path: "/health", timeout }, res => {
      let body = "";
      res.on("data", c => (body += c));
      res.on("end", () => {
        try {
          const j = JSON.parse(body);
          resolve(j && (j.name === NAME || j.name === LEGACY_NAME) ? j : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

function readToken(home = HOME) {
  return fs.readFileSync(path.join(home, "token"), "utf8").trim();
}

function cmpVersion(a, b) {
  const x = String(a || "0").split(".").map(Number);
  const y = String(b || "0").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The engine process recorded in the pid file, if it is still an engine.
function enginePid(home = HOME) {
  try {
    const pid = Number(fs.readFileSync(path.join(home, "engine.pid"), "utf8").trim());
    if (!pid || !alive(pid)) return null;
    if (process.platform !== "win32") {
      const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
      if (!/daemon[\\/]daemon\.js/.test(cmd)) return null;
    }
    return pid;
  } catch {
    return null;
  }
}

// Stops the engine for sure: ask nicely, then kill whatever is left. `home` is
// the folder the engine keeps its token and pid file in.
async function stopEngine(port, home = HOME) {
  port = port || 47321;
  const pid = enginePid(home);
  if (await health(port, 600)) {
    try {
      await shutdownEngine(port, readToken(home));
    } catch {}
    for (let i = 0; i < 20 && (await health(port, 300)); i++) await sleep(150);
  }
  if (pid && alive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await sleep(200);
  }
}

// One-time move of the files of "Claude Browser" (the name before 0.35) to the
// new folder: the browser profile with its logins, the downloaded Chromium,
// the history. Runs only while the new folder has no browser profile yet. A
// custom SIDEPICK_HOME (tests) never touches the real old folder.
const LEGACY_SKIP = new Set(["engine.pid", "mcp-server.js"]); // belong to the old install; written anew
let migration = null;
function migrateLegacyHome(port) {
  if (!migration)
    migration = (async () => {
      if (process.env.SIDEPICK_HOME && !process.env.SIDEPICK_LEGACY_HOME) return false;
      if (!fs.existsSync(LEGACY_HOME) || fs.existsSync(path.join(HOME, "profile"))) return false;
      // The old engine must let go of the profile first. Give it time to close
      // its Chrome properly (logins are written on a clean exit) before forcing it.
      const old = enginePid(LEGACY_HOME);
      if (old && (await health(port || 47321, 600))) {
        try {
          await shutdownEngine(port || 47321, readToken(LEGACY_HOME));
        } catch {}
        for (let i = 0; i < 40 && alive(old); i++) await sleep(150);
      }
      await stopEngine(port, LEGACY_HOME);
      // A Chrome it left behind still runs on the old path, where the new engine would not find it.
      if (process.platform !== "win32") {
        try {
          execFileSync("pkill", ["-9", "-f", "--", `--user-data-dir=${path.join(LEGACY_HOME, "profile")}`], { stdio: "ignore" });
          await sleep(300);
        } catch {}
      }
      const move = async (from, to) => {
        for (let i = 0; ; i++) {
          try {
            return fs.renameSync(from, to);
          } catch (e) {
            if (i === 9) throw e;
            await sleep(300);
          }
        }
      };
      if (!fs.existsSync(HOME)) {
        await move(LEGACY_HOME, HOME);
        for (const f of LEGACY_SKIP) fs.rmSync(path.join(HOME, f), { force: true });
      } else {
        // The new folder exists already (a log, a setting): bring over what it lacks.
        for (const f of fs.readdirSync(LEGACY_HOME)) {
          if (!LEGACY_SKIP.has(f) && !fs.existsSync(path.join(HOME, f))) await move(path.join(LEGACY_HOME, f), path.join(HOME, f));
        }
        // Remove the old folder only if nothing of the user's is left in it.
        for (const f of LEGACY_SKIP) fs.rmSync(path.join(LEGACY_HOME, f), { force: true });
        try {
          fs.rmdirSync(LEGACY_HOME);
        } catch {}
      }
      return true;
    })().catch(() => false);
  return migration;
}

/**
 * @param {{port?:number, nodePath?:string, env?:object}} opts
 * @returns {Promise<{port:number, token:string, started:boolean, version:string}>}
 */
async function ensureEngine({ port, nodePath, env } = {}) {
  port = port || 47321;
  await migrateLegacyHome(port);
  const h = await health(port, 1500);
  if (h && h.name === NAME && cmpVersion(h.version, VERSION) >= 0) return { port, token: readToken(), started: false, version: h.version };
  // An engine of the old name (a copy of "Claude Browser" is still running somewhere).
  if (h && h.name === LEGACY_NAME) await stopEngine(port, LEGACY_HOME);
  // Older engine still running, or one that holds the port without answering.
  else if (h || enginePid()) await stopEngine(port);

  fs.mkdirSync(HOME, { recursive: true });
  try {
    // Keep the log from growing forever.
    if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + ".1");
  } catch {}
  const out = fs.openSync(LOG_FILE, "a");
  const child = spawn(nodePath || process.execPath, [path.join(__dirname, "daemon.js")], {
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, ...(env || {}), SIDEPICK_PORT: String(port) },
  });
  child.unref();
  fs.closeSync(out);

  for (let i = 0; i < 80; i++) {
    await sleep(150);
    const up = await health(port);
    if (up && up.name === NAME) return { port, token: readToken(), started: true, version: up.version };
  }
  throw new Error(`Sidepick engine did not start on port ${port}. See ${LOG_FILE}`);
}

// How long the engine may take to answer a tool call. Nothing comes back until
// the tool is done, so the socket's idle timeout is the whole call's time.
const CALL_TIMEOUT = Number(process.env.SIDEPICK_CALL_TIMEOUT) || 120000;
// The longest browser_wait with a condition (the engine holds waits to it).
const WAIT_MAX = 600000;
// A wait may be asked to last longer than other calls: it gets its own time plus a margin.
function callTimeout(name, args) {
  if (name !== "wait" || !args) return CALL_TIMEOUT;
  return Math.max(CALL_TIMEOUT, Math.min(Number(args.timeout) || 0, WAIT_MAX) + 30000);
}

// `session` names the Claude session the call comes from, so the engine can
// keep several sessions in tabs of their own.
function callTool(port, token, name, args, session) {
  const timeout = callTimeout(name, args);
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ name, args, session: session || undefined });
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/tool",
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "x-cb-token": token },
        timeout,
      },
      res => {
        let data = "";
        res.on("data", c => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error(`Bad engine response (${res.statusCode}): ${data.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      // The call reached the engine and may still be running there: the caller must not send it again.
      const e = new Error(`The browser did not finish this call within ${Math.round(timeout / 1000)} seconds. It may still be running there; it was not sent again. Check the page before repeating it.`);
      e.timedOut = true;
      req.destroy(e);
    });
    req.end(body);
  });
}

function shutdownEngine(port, token) {
  return new Promise(resolve => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/shutdown", method: "POST", headers: { "x-cb-token": token }, timeout: 3000 }, res => {
      res.resume();
      res.on("end", resolve);
    });
    req.on("error", resolve);
    req.on("timeout", () => {
      req.destroy();
      resolve();
    });
    req.end();
  });
}

// Settings the engine reads at start (it may be started by the MCP server,
// which has no access to the editor's settings).
function writeConfig(cfg) {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    const next = JSON.stringify(cfg, null, 2);
    let prev = "";
    try {
      prev = fs.readFileSync(CONFIG_FILE, "utf8");
    } catch {}
    if (prev !== next) fs.writeFileSync(CONFIG_FILE, next);
    return prev !== next;
  } catch {
    return false;
  }
}

module.exports = { ensureEngine, stopEngine, migrateLegacyHome, callTool, callTimeout, WAIT_MAX, shutdownEngine, health, writeConfig, HOME, LOG_FILE, PID_FILE, CONFIG_FILE, VERSION };
