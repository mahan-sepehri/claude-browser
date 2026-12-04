// End-to-end smoke test: starts a real engine and Chrome, drives a page, kills
// the engine with Chrome left behind on its profile, starts again, and talks
// to the MCP server over stdio like Claude Code does.
//
//   node test/smoke.js
//
// Runs in a throwaway SIDEPICK_HOME on its own port, so it never touches the
// real ~/.sidepick or a running engine. Needs an installed Chrome / Edge
// (SIDEPICK_SMOKE_BROWSER=auto downloads Sidepick's own instead).
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "sidepick-smoke-"));
const PORT = 47400 + Math.floor(Math.random() * 400);
process.env.SIDEPICK_HOME = HOME;
process.env.SIDEPICK_PORT = String(PORT);
process.env.SIDEPICK_ENGINE = process.env.SIDEPICK_SMOKE_BROWSER || "system";
const ARTIFACTS = process.env.SIDEPICK_SMOKE_OUT || path.join(HOME, "out");
fs.mkdirSync(ARTIFACTS, { recursive: true });

const { ensureEngine, stopEngine, callTool, PID_FILE, LOG_FILE } = require("../daemon/launcher.js");
const platform = require("../daemon/platform.js");
const chromium = require("../daemon/chromium.js");

const PROFILE = path.join(HOME, "profile");
const PROFILE_FLAG = `--user-data-dir=${PROFILE}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
async function step(name, fn) {
  const t = Date.now();
  process.stdout.write(`… ${name}\n`);
  try {
    await fn();
    results.push({ name, ok: true });
    process.stdout.write(`✔ ${name} (${Date.now() - t} ms)\n`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    process.stdout.write(`✖ ${name}: ${e.stack || e.message}\n`);
    throw e;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// ---------- a page to drive ----------
const PAGE = `<!doctype html><title>Sidepick smoke</title>
<h1 id="h">waiting</h1><button id="go" onclick="document.getElementById('h').textContent='clicked'">Go</button>
<script>console.log("smoke page loaded")</script>`;
const site = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(PAGE);
});

let engine;
const tool = async (name, args) => {
  const r = await callTool(engine.port, engine.token, name, args || {});
  const textOut = (r.content || []).filter(c => c.type === "text").map(c => c.text).join("\n");
  if (r.isError || r.error) throw new Error(`${name} failed: ${textOut || JSON.stringify(r)}`);
  return { ...r, text: textOut };
};

async function driveThePage(siteUrl) {
  const nav = await tool("navigate", { url: siteUrl });
  assert(/Sidepick smoke/.test(nav.text), `navigate did not reach the page: ${nav.text}`);
  const snap = await tool("snapshot");
  assert(/Go/.test(snap.text), `snapshot has no button: ${snap.text.slice(0, 300)}`);
  await tool("wait", { selector: "#go", timeout: 10000 });
  const clicked = await tool("click", { selector: "#go" });
  try {
    await tool("wait", { text: "clicked", timeout: 5000 });
  } catch {
    const ev = await tool("evaluate", { expression: "document.getElementById('h').textContent" });
    throw new Error(`the click did not land (${clicked.text}); the heading says ${ev.text}`);
  }
}

function engineRecordedPid() {
  try {
    return Number(fs.readFileSync(PID_FILE, "utf8").trim()) || null;
  } catch {
    return null;
  }
}

// Windows: a console app's window is reported as its main window.
function hasVisibleWindow(pid) {
  if (process.platform !== "win32") return false;
  const { execFileSync } = require("child_process");
  const out = execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).MainWindowHandle`], { encoding: "utf8", windowsHide: true }).trim();
  return out !== "" && out !== "0";
}

function screenshotDesktop(name) {
  const { execFileSync } = require("child_process");
  const file = path.join(ARTIFACTS, name);
  if (process.platform === "darwin") {
    try {
      execFileSync("/usr/sbin/screencapture", ["-x", file], { timeout: 20000 });
      console.log("  desktop screenshot:", file);
    } catch (e) {
      console.log("  desktop screenshot failed:", e.message.split("\n")[0]);
    }
    return;
  }
  if (process.platform !== "win32") return;
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); $bmp.Save($env:SHOT_FILE)`;
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { env: { ...process.env, SHOT_FILE: file }, timeout: 20000, windowsHide: true });
    console.log("  desktop screenshot:", file);
  } catch (e) {
    console.log("  desktop screenshot failed:", e.message.split("\n")[0]);
  }
}

async function main() {
  await new Promise(r => site.listen(0, "127.0.0.1", r));
  const siteUrl = `http://127.0.0.1:${site.address().port}/`;
  console.log(`platform ${process.platform}/${process.arch}, node ${process.version}, home ${HOME}, port ${PORT}`);

  await step("a browser is available", async () => {
    const b = await chromium.pickBrowser(process.env.SIDEPICK_ENGINE);
    console.log("  browser:", b.kind, b.executablePath || "(will download)");
  });

  await step("the engine starts", async () => {
    engine = await ensureEngine({ port: PORT, nodePath: process.execPath });
    assert(engine.started, "an engine was already running on the test port");
  });

  await step("the engine has no console window (Windows)", async () => {
    const pid = engineRecordedPid();
    assert(pid, "no engine pid file");
    assert(!hasVisibleWindow(pid), `the engine (pid ${pid}) has a visible window`);
  });

  await step("navigate, snapshot, click, evaluate", () => driveThePage(siteUrl));

  await step("screenshot returns an image", async () => {
    const r = await tool("screenshot");
    const img = (r.content || []).find(c => c.type === "image");
    assert(img && img.data && img.data.length > 1000, "no image in the screenshot result");
    fs.writeFileSync(path.join(ARTIFACTS, "page.png"), Buffer.from(img.data, "base64"));
  });

  await step("Chrome's window is visible (Windows)", async () => {
    if (process.platform !== "win32") return;
    // Puppeteer starts Chrome with windowsHide, and on Windows that hides its window.
    let shown = false;
    for (let i = 0; i < 10 && !shown; i++) {
      shown = platform.findByCommandLine(PROFILE_FLAG).some(pid => hasVisibleWindow(pid));
      if (!shown) await sleep(500);
    }
    assert(shown, "Chrome is running but none of its windows is visible");
  });

  screenshotDesktop("desktop-running.png");

  let leftover;
  await step("an engine killed hard, with a Chrome left on its profile", async () => {
    const pid = engineRecordedPid();
    process.kill(pid, "SIGKILL"); // the engine only: no clean shutdown, no tree kill
    await sleep(1000);
    // Windows ends a killed engine's children with it, so start the stray Chrome ourselves.
    if (!platform.findByCommandLine(PROFILE_FLAG).length) {
      const b = await chromium.pickBrowser(process.env.SIDEPICK_ENGINE);
      leftover = spawn(b.executablePath, [PROFILE_FLAG, "--no-first-run", "--no-default-browser-check", "about:blank"], { detached: true, stdio: "ignore" });
      leftover.unref();
      await sleep(3000);
    }
    assert(platform.findByCommandLine(PROFILE_FLAG).length, "no Chrome is running on the profile to test with");
  });

  await step("a new engine clears the stray Chrome and works", async () => {
    engine = await ensureEngine({ port: PORT, nodePath: process.execPath });
    await driveThePage(siteUrl);
  });

  await step("the MCP server answers over stdio", async () => {
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "..", "mcp", "server.js")], env: { ...process.env }, stderr: "inherit" });
    const client = new Client({ name: "sidepick-smoke", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const names = tools.map(t => t.name);
      assert(names.includes("browser_navigate") && names.includes("browser_snapshot"), `tools missing: ${names.join(", ")}`);
      const r = await client.callTool({ name: "browser_navigate", arguments: { url: siteUrl } });
      const txt = (r.content || []).map(c => c.text || "").join("\n");
      assert(!r.isError && /Sidepick smoke/.test(txt), `browser_navigate over MCP failed: ${txt}`);
    } finally {
      await client.close();
    }
  });

  await step("stopping the engine leaves no Chrome behind", async () => {
    await stopEngine(PORT);
    for (let i = 0; i < 20 && platform.findByCommandLine(PROFILE_FLAG).length; i++) await sleep(250);
    const left = platform.findByCommandLine(PROFILE_FLAG);
    assert(!left.length, `Chrome still running: ${left.join(", ")}`);
  });
}

main()
  .then(() => finish(0))
  .catch(() => finish(1));

async function finish(code) {
  site.close();
  if (code) {
    screenshotDesktop("desktop-failed.png");
    console.log("  Chrome processes on the profile:", platform.findByCommandLine(PROFILE_FLAG).join(", ") || "none");
  }
  try {
    await stopEngine(PORT);
  } catch {}
  platform.killByCommandLine(PROFILE_FLAG);
  try {
    fs.copyFileSync(LOG_FILE, path.join(ARTIFACTS, "engine.log"));
  } catch {}
  if (code) {
    try {
      console.log("\n----- engine.log (tail) -----\n" + fs.readFileSync(LOG_FILE, "utf8").split("\n").slice(-60).join("\n"));
    } catch {}
  }
  console.log(`\n${results.filter(r => r.ok).length}/${results.length} steps passed. Artifacts: ${ARTIFACTS}`);
  process.exit(code);
}
