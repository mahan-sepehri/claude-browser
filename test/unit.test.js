// Unit tests that run on every OS (`npm test`). The Windows-only ones are
// skipped elsewhere and run on the windows-latest CI runner.
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const platform = require("../daemon/platform.js");
const { displayPath, fromUrlPath } = require("../daemon/sourcemap.js");

const onWindows = { skip: process.platform !== "win32" && "Windows only" };

// ---------- source paths ----------

test("Windows paths written as URL paths lose their leading slash", () => {
  assert.strictEqual(fromUrlPath("/C:/proj/src/App.tsx"), "C:/proj/src/App.tsx");
  assert.strictEqual(fromUrlPath("/d:\\proj\\a.ts"), "d:\\proj\\a.ts");
  assert.strictEqual(fromUrlPath("/Users/me/proj/a.ts"), "/Users/me/proj/a.ts");
  assert.strictEqual(fromUrlPath("src/a.ts"), "src/a.ts");
});

test("Vite /@fs/ URLs of a Windows project", () => {
  assert.strictEqual(displayPath("http://localhost:5173/@fs/C:/proj/src/App.tsx?t=1", ""), "C:/proj/src/App.tsx");
  assert.strictEqual(displayPath("http://localhost:5173/@fs/Users/me/proj/src/App.tsx", ""), "/Users/me/proj/src/App.tsx");
  // Spaces in the folder are URL-encoded by the dev server.
  assert.strictEqual(displayPath("http://localhost:5173/@fs/C:/My%20Projects/app/src/App.tsx", ""), "C:/My Projects/app/src/App.tsx");
});

test("webpack / Next source paths of a Windows project", () => {
  const bundle = "http://localhost:3000/_next/static/chunks/app/page.js";
  assert.strictEqual(displayPath(bundle, "webpack:///C:/proj/src/app/page.tsx"), "C:/proj/src/app/page.tsx");
  assert.strictEqual(displayPath(bundle, "file:///C:/proj/src/app/page.tsx"), "C:/proj/src/app/page.tsx");
  assert.strictEqual(displayPath(bundle, "webpack://_N_E/./src/app/page.tsx"), "src/app/page.tsx");
  assert.strictEqual(displayPath(bundle, "file:///Users/me/proj/src/page.tsx"), "/Users/me/proj/src/page.tsx");
});

test("the `file:line:col` of a pick parses with a drive letter", () => {
  // The same pattern as resolveSource (extension.js) and srcFile (daemon.js).
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec("C:\\proj\\src\\App.tsx:12:5");
  assert.deepStrictEqual([m[1], m[2], m[3]], ["C:\\proj\\src\\App.tsx", "12", "5"]);
  assert.ok(path.win32.isAbsolute(m[1]));
});

// ---------- MCP registration ----------

test("registration with the editor's runtime tells it to act as Node", () => {
  const args = platform.mcpAddArgs({ nodePath: "C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\Cursor.exe", env: { ELECTRON_RUN_AS_NODE: "1" }, script: "C:\\Users\\a\\.sidepick\\mcp-server.js" });
  assert.deepStrictEqual(args, ["mcp", "add", "--scope", "user", "sidepick", "-e", "ELECTRON_RUN_AS_NODE=1", "--", "C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\Cursor.exe", "C:\\Users\\a\\.sidepick\\mcp-server.js"]);
  // The env option takes several values: the server name must come before it.
  assert.ok(args.indexOf("sidepick") < args.indexOf("-e"));
  assert.deepStrictEqual(platform.mcpAddArgs({ nodePath: "/usr/local/bin/node", script: "/x/mcp-server.js" }), ["mcp", "add", "--scope", "user", "sidepick", "--", "/usr/local/bin/node", "/x/mcp-server.js"]);
});

test("broken registrations (the editor without ELECTRON_RUN_AS_NODE) are recognized", () => {
  const broken = platform.mcpEntryBroken;
  assert.strictEqual(broken({ command: "C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\Cursor.exe", args: ["x"] }), true);
  assert.strictEqual(broken({ command: "C:\\Program Files\\Microsoft VS Code\\Code.exe", args: ["x"] }), true);
  assert.strictEqual(broken({ command: "/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)", args: ["x"] }), true);
  assert.strictEqual(broken({ command: "C:\\Users\\a\\AppData\\Local\\Programs\\cursor\\Cursor.exe", env: { ELECTRON_RUN_AS_NODE: "1" } }), false);
  assert.strictEqual(broken({ command: "/opt/homebrew/bin/node", args: ["x"] }), false);
  assert.strictEqual(broken({ command: "C:\\Program Files\\nodejs\\node.exe" }), false);
  assert.strictEqual(broken(null), false);
});

test("`where` results: what Windows can run comes first", () => {
  assert.strictEqual(platform.pickWindowsHit(["C:\\Users\\a\\AppData\\Roaming\\npm\\claude", "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd"]), "C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd");
  assert.strictEqual(platform.pickWindowsHit(["C:\\a\\claude.cmd", "C:\\b\\claude.exe"]), "C:\\b\\claude.exe");
  assert.strictEqual(platform.pickWindowsHit(["C:\\a\\claude"]), "");
});

test("Node is looked for where Windows installers put it", () => {
  const list = platform.nodeCandidates({ isWin: true, env: { ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local", NVM_SYMLINK: "C:\\nvm4w\\nodejs" } });
  assert.ok(list.includes("C:\\Program Files\\nodejs\\node.exe"));
  assert.ok(list.includes("C:\\nvm4w\\nodejs\\node.exe"));
  assert.ok(list.includes("C:\\Users\\a\\AppData\\Local\\Volta\\bin\\node.exe"));
});

test("findNode finds a real Node on this machine", () => {
  const p = platform.findNode("");
  assert.ok(p && fs.existsSync(p), `no node found (got ${JSON.stringify(p)})`);
});

test("cmd.exe arguments are quoted, and unsafe ones refused", () => {
  assert.strictEqual(platform.cmdQuote("C:\\Program Files\\a&b\\x.js"), '"C:\\Program Files\\a&b\\x.js"');
  assert.throws(() => platform.cmdQuote('a"b'));
  assert.throws(() => platform.cmdQuote("%PATH%"));
});

// ---------- processes ----------

function startSleeper(tag) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", `--sidepick-test-tag=${tag}`], { stdio: "ignore", windowsHide: true });
  return child;
}

const exited = child => new Promise(res => (child.exitCode !== null || child.signalCode ? res() : child.once("exit", res)));

test("commandLineOf reads a process's command line", async () => {
  const tag = `cl-${process.pid}-${Date.now()}`;
  const child = startSleeper(tag);
  await new Promise(r => setTimeout(r, 300));
  try {
    assert.match(platform.commandLineOf(child.pid), new RegExp(tag));
  } finally {
    child.kill();
  }
});

test("killByCommandLine stops exactly the processes that match", async () => {
  const tag = `kill-${process.pid}-${Date.now()}`;
  const target = startSleeper(tag);
  const bystander = startSleeper(`${tag}-other`.replace("kill-", "keep-"));
  await new Promise(r => setTimeout(r, 300));
  try {
    platform.killByCommandLine(`--sidepick-test-tag=${tag}`);
    await Promise.race([exited(target), new Promise((_, rej) => setTimeout(() => rej(new Error("target still running")), 5000))]);
    assert.strictEqual(bystander.exitCode, null, "the other process was stopped too");
  } finally {
    target.kill();
    bystander.kill();
  }
});

test("killPid stops a process", async () => {
  const child = startSleeper(`pid-${Date.now()}`);
  await new Promise(r => setTimeout(r, 300));
  platform.killPid(child.pid);
  await Promise.race([exited(child), new Promise((_, rej) => setTimeout(() => rej(new Error("still running")), 5000))]);
});

test("runCli runs an npm-style .cmd shim with awkward arguments", onWindows, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidepick cli & test-"));
  const script = path.join(dir, "echo.js");
  fs.writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
  const shim = path.join(dir, "fake claude.cmd");
  fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  const args = ["mcp", "add", "--", "C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\a (b)\\x&y.js"];
  const r = await platform.runCli(shim, args);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(JSON.parse(r.out), args);
});

test("runCli reports an argument cmd.exe can't take instead of throwing", onWindows, async () => {
  const r = await platform.runCli("C:\\x\\fake.cmd", ["line\nbreak"]);
  assert.strictEqual(r.code, 1);
  assert.match(r.out, /not safe/);
});

test("runCli reports a failing program", async () => {
  const r = await platform.runCli(process.execPath, ["-e", "console.error('nope'); process.exit(3)"]);
  assert.strictEqual(r.code, 3);
  assert.match(r.out, /nope/);
});
