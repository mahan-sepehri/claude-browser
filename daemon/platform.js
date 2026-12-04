// What differs between macOS, Linux and Windows: finding programs on the
// machine, stopping processes, running a CLI. Shared by the editor extension,
// the launcher and the engine.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, execFile } = require("child_process");

const IS_WIN = process.platform === "win32";

// Full path of a command on PATH, or "". On macOS/Linux through a login shell,
// because an editor started from the Dock does not see the PATH of the shell.
function which(cmd, { isWin = IS_WIN } = {}) {
  try {
    if (isWin) {
      // A busy machine (antivirus scanning, first logon) can take seconds here.
      const out = execFileSync("where.exe", [cmd], { encoding: "utf8", timeout: 15000, windowsHide: true });
      const hits = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      // `where` also lists npm's extensionless sh scripts: prefer what Windows can run.
      return pickWindowsHit(hits);
    }
    const p = execFileSync(process.env.SHELL || "/bin/zsh", ["-lc", `command -v ${cmd}`], { encoding: "utf8", timeout: 4000 }).trim();
    return p && fs.existsSync(p) ? p : "";
  } catch {
    return "";
  }
}

function pickWindowsHit(hits) {
  for (const ext of [".exe", ".cmd", ".bat"]) {
    const h = hits.find(x => x.toLowerCase().endsWith(ext));
    if (h) return h;
  }
  return "";
}

// Where Node is usually installed, before asking PATH.
function nodeCandidates({ isWin = IS_WIN, env = process.env } = {}) {
  if (isWin) {
    const list = [];
    for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Programs")]) {
      if (base) list.push(path.win32.join(base, "nodejs", "node.exe"));
    }
    if (env.NVM_SYMLINK) list.push(path.win32.join(env.NVM_SYMLINK, "node.exe"));
    if (env.LOCALAPPDATA) list.push(path.win32.join(env.LOCALAPPDATA, "Volta", "bin", "node.exe"));
    return list;
  }
  return ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
}

// A real Node to run the engine and the MCP server, or "".
function findNode(custom) {
  for (const c of [custom, ...nodeCandidates()]) if (c && fs.existsSync(c)) return c;
  const p = which("node");
  return p && fs.existsSync(p) ? p : "";
}

// The `claude` CLI on this machine, or "".
function findClaude() {
  const home = os.homedir();
  const known = IS_WIN
    ? [
        path.join(home, ".local", "bin", "claude.exe"), // the native installer
        process.env.APPDATA && path.join(process.env.APPDATA, "npm", "claude.cmd"), // npm install -g, default prefix
        process.env.npm_config_prefix && path.join(process.env.npm_config_prefix, "claude.cmd"),
      ].filter(Boolean)
    : [path.join(home, ".local", "bin", "claude"), path.join(home, ".claude", "local", "claude")];
  const p = which("claude");
  if (p) return p;
  return known.find(k => fs.existsSync(k)) || "";
}

// Runs a CLI and resolves { code, out }. A .cmd/.bat (npm's shims on Windows)
// can only run through cmd.exe, so its arguments are quoted for it.
function runCli(file, args, { timeout = 30000, env } = {}) {
  return new Promise(resolve => {
    const opts = { timeout, windowsHide: true, encoding: "utf8", env: env ? { ...process.env, ...env } : process.env };
    const done = (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: `${stdout || ""}${stderr || ""}`.trim() || (err ? err.message : "") });
    try {
      if (IS_WIN && /\.(cmd|bat)$/i.test(file)) {
        const line = [file, ...args].map(cmdQuote).join(" ");
        execFile(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...opts, windowsVerbatimArguments: true }, done);
      } else execFile(file, args, opts, done);
    } catch (e) {
      resolve({ code: 1, out: e.message });
    }
  });
}

// One argument for cmd.exe. Inside double quotes cmd leaves & | < > ( ) ^
// alone; only a quote, a line break or a %VAR% could change the command.
function cmdQuote(a) {
  const s = String(a);
  if (/[\r\n"%]/.test(s)) throw new Error(`argument not safe for cmd.exe: ${s}`);
  return `"${s}"`;
}

// Stops every process whose command line contains `fragment` (the engine uses
// it for "--user-data-dir=<profile>": a Chrome left behind holds the profile).
// Synchronous, best effort.
function killByCommandLine(fragment) {
  if (!fragment) return;
  try {
    if (IS_WIN) {
      // The fragment goes through the environment, never into the script text.
      const script = "$f = $env:SIDEPICK_KILL_MATCH; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
        stdio: "ignore",
        timeout: 15000,
        windowsHide: true,
        env: { ...process.env, SIDEPICK_KILL_MATCH: fragment },
      });
    } else {
      execFileSync("pkill", ["-9", "-f", "--", fragment], { stdio: "ignore", timeout: 5000 });
    }
  } catch {}
}

// Ids of the processes whose command line contains `fragment` (not this one).
function findByCommandLine(fragment) {
  try {
    let out;
    if (IS_WIN) {
      const script = "$f = $env:SIDEPICK_FIND_MATCH; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($f) } | ForEach-Object { $_.ProcessId }";
      out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 15000, windowsHide: true, env: { ...process.env, SIDEPICK_FIND_MATCH: fragment } });
    } else {
      out = execFileSync("pgrep", ["-f", "--", fragment], { encoding: "utf8", timeout: 5000 });
    }
    return out.split(/\s+/).map(Number).filter(n => n && n !== process.pid);
  } catch {
    return [];
  }
}

// The command line a process was started with, or "" when unknown.
function commandLineOf(pid) {
  try {
    if (IS_WIN) {
      return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: "utf8", timeout: 15000, windowsHide: true }).trim();
    }
    return execFileSync("ps", ["-p", String(Number(pid)), "-o", "command="], { encoding: "utf8", timeout: 5000 }).trim();
  } catch {
    return "";
  }
}

// Forces a process (and on Windows its children) to stop.
function killPid(pid) {
  if (!pid) return;
  try {
    if (IS_WIN) execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 8000, windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {}
}

module.exports = { IS_WIN, which, pickWindowsHit, nodeCandidates, findNode, findClaude, runCli, cmdQuote, killByCommandLine, killPid, commandLineOf, findByCommandLine };

// Arguments of `claude mcp add` for Sidepick's MCP server. When the runtime is
// the editor's own (Electron), it must be told to act as Node, or it opens an
// editor window instead of running the server.
function mcpAddArgs({ name = "sidepick", nodePath, env = {}, script }) {
  const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return ["mcp", "add", "--scope", "user", name, ...envArgs, "--", nodePath, script];
}

// A registration that starts the editor itself (Cursor.exe, Code…) without
// ELECTRON_RUN_AS_NODE: written by Sidepick up to 0.35.0 on machines where no
// Node was found (every Windows machine). It never worked.
function mcpEntryBroken(entry) {
  if (!entry || typeof entry.command !== "string") return false;
  const base = entry.command.split(/[\\/]/).pop();
  const editor = /^(cursor|code|code - insiders|codium|windsurf|electron)(\.exe)?$/i.test(base) || /\.app\/Contents\/MacOS\//.test(entry.command);
  return editor && !(entry.env && entry.env.ELECTRON_RUN_AS_NODE);
}

module.exports.mcpAddArgs = mcpAddArgs;
module.exports.mcpEntryBroken = mcpEntryBroken;
