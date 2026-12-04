// Sidepick — editor side. Starts the shared engine (Chrome runs as its
// own window next to the editor), and turns element picks made in that window
// into Claude Code prompt context.
"use strict";

const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { findNode, findClaude, runCli, mcpAddArgs, mcpEntryBroken, PASTE_KEY } = require("./daemon/platform.js");
const { ensureEngine, stopEngine, migrateLegacyHome, writeConfig, HOME } = require("./daemon/launcher.js");

// A small log of what the editor side does (bridge, picks, mentions), next to
// the engine's own log, for troubleshooting.
const EXT_LOG = path.join(HOME, "extension.log");
function xlog(...parts) {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    if (fs.existsSync(EXT_LOG) && fs.statSync(EXT_LOG).size > 512 * 1024) fs.renameSync(EXT_LOG, EXT_LOG + ".1");
    const text = parts.map(p => (p instanceof Error ? p.stack || p.message : typeof p === "string" ? p : JSON.stringify(p))).join(" ");
    fs.appendFileSync(EXT_LOG, `[${new Date().toISOString()}] ${text}\n`);
  } catch {}
}
let engine = null;
let ensuring = null;

function cfg() {
  return vscode.workspace.getConfiguration("sidepick");
}

// Prefer a real Node; fall back to the editor's own runtime.
function nodeRuntime() {
  const p = findNode((cfg().get("nodePath") || "").trim());
  if (p) return { nodePath: p, env: {} };
  return { nodePath: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

async function getEngine(force) {
  if (engine && !force) return engine;
  if (!ensuring) {
    const { nodePath, env } = nodeRuntime();
    syncConfig();
    ensuring = ensureEngine({ port: cfg().get("port"), nodePath, env })
      .then(e => (engine = e))
      .finally(() => (ensuring = null));
  }
  return ensuring;
}

// The engine reads its settings from a file, because the MCP server (which has
// no access to editor settings) may be the one that starts it.
function syncConfig() {
  const c = cfg();
  const custom = (c.get("chromePath") || "").trim();
  return writeConfig({ homeUrl: (c.get("homeUrl") || "").trim(), browser: custom || c.get("browser") || "auto" });
}

// ---------- the bridge to the engine ----------
// A light connection to the engine that receives picks made in the Chrome
// window (and tells the engine which editor window was focused last).
let bridge = null; // { ws, id }
let bridgeTimer = null;
let bridgeOff = false; // the extension is shutting down
function connectBridge() {
  if (bridge && bridge.ws.readyState <= 1) return;
  clearTimeout(bridgeTimer);
  getEngine()
    .then(e => {
      const WebSocket = require("ws");
      const ws = new WebSocket(`ws://127.0.0.1:${e.port}/ws?token=${encodeURIComponent(e.token)}&role=bridge`);
      const b = { ws, id: null, queue: [] };
      bridge = b;
      ws.on("open", () => {
        if (vscode.window.state.focused) ws.send(JSON.stringify({ t: "focus" }));
        for (const m of b.queue.splice(0)) ws.send(JSON.stringify(m));
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        let msg;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (msg.t === "hello") {
          b.id = msg.id;
          xlog("bridge connected", b.id);
        } else if (msg.t === "picked") {
          xlog("picked", msg.kind || "element", msg.id || "", msg.requester === b.id ? "for this window" : `for ${msg.requester} (this window is ${b.id})`);
          if (msg.requester === b.id) onPick(msg).catch(err => xlog("pick failed", err));
        } else if (msg.t === "toast" && msg.text && vscode.window.state.focused) vscode.window.setStatusBarMessage(`Sidepick: ${msg.text}`, 5000);
      });
      ws.on("close", () => {
        if (bridge === b) bridge = null;
        // The engine exited (idle or restart): come back.
        if (!bridgeOff)
          bridgeTimer = setTimeout(() => {
            engine = null;
            connectBridge();
          }, 3000);
      });
      ws.on("error", () => {});
    })
    .catch(() => {
      if (!bridgeOff) bridgeTimer = setTimeout(connectBridge, 10000);
    });
}

function disconnectBridge() {
  bridgeOff = true;
  clearTimeout(bridgeTimer);
  if (bridge) {
    const b = bridge;
    bridge = null;
    try {
      b.ws.close();
    } catch {}
  }
}

function bridgeSend(msg) {
  connectBridge();
  const b = bridge;
  if (!b) return setTimeout(() => bridge && bridgeSend(msg), 500);
  if (b.ws.readyState === 1) b.ws.send(JSON.stringify(msg));
  else b.queue.push(msg);
}

async function restartEngine() {
  await stopEngine(cfg().get("port"));
  engine = null;
  await getEngine(true);
}

// ---------- picks → Claude Code ----------
function resolveSource(src) {
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(src || "");
  if (!m) return null;
  const [, file, line, col] = m;
  if (/node_modules/.test(file)) return null;
  const candidates = path.isAbsolute(file) ? [file] : (vscode.workspace.workspaceFolders || []).map(f => path.join(f.uri.fsPath, file));
  const hit = candidates.find(c => fs.existsSync(c));
  return hit ? { file: hit, line: Number(line), col: Number(col || 1) } : null;
}

// ---------- which Claude Code session gets the pick ----------
// claude-vscode.insertAtMention delivers to every *visible* Claude session and,
// when none is visible, reveals the one opened last, which is not necessarily
// the one you are working in. So remember the session tab you last used and
// keep it visible while the mention is inserted.
const isClaudeTab = tab => !!tab && tab.input instanceof vscode.TabInputWebview && /claudeVSCodePanel$/.test(tab.input.viewType);
let lastClaudeTab = null; // { tab, label, viewColumn }

function trackClaudeTab() {
  const g = vscode.window.tabGroups.activeTabGroup;
  if (g && isClaudeTab(g.activeTab)) lastClaudeTab = { tab: g.activeTab, label: g.activeTab.label, viewColumn: g.viewColumn };
}

function findClaudeTab() {
  const all = vscode.window.tabGroups.all.flatMap(g => g.tabs.filter(isClaudeTab));
  if (!all.length) return null;
  if (lastClaudeTab) {
    const hit =
      all.find(t => t === lastClaudeTab.tab) ||
      all.find(t => t.label === lastClaudeTab.label && t.group.viewColumn === lastClaudeTab.viewColumn) ||
      all.find(t => t.label === lastClaudeTab.label);
    if (hit) return hit;
  }
  // Never used one in this window yet: a visible one, else the active one in its group.
  return all.find(t => t.group.activeTab === t && t.group.isActive) || all.find(t => t.group.activeTab === t) || null;
}

const FOCUS_GROUP = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
async function revealTab(tab) {
  const g = tab.group;
  if (g.activeTab === tab) return true;
  const name = FOCUS_GROUP[g.viewColumn - 1];
  const index = g.tabs.indexOf(tab);
  if (!name || index < 0) return false;
  await vscode.commands.executeCommand(`workbench.action.focus${name}EditorGroup`);
  await vscode.commands.executeCommand("workbench.action.openEditorAtIndex", index);
  return tab.group.activeTab === tab || vscode.window.tabGroups.all.some(x => x.activeTab && isClaudeTab(x.activeTab) && x.activeTab.label === tab.label);
}

// Move the workbench's focus to the Claude prompt (its editor tab or side bar
// view). insertAtMention only posts the mention into Claude's webview and
// leaves focus in the source file we opened to make the selection.
async function focusClaude(session) {
  const run = (cmd, ...a) => vscode.commands.executeCommand(cmd, ...a).then(() => true, () => false);
  const tab = session && findClaudeTab();
  if (tab) {
    const name = FOCUS_GROUP[tab.group.viewColumn - 1];
    const index = tab.group.tabs.indexOf(tab);
    if (name && index >= 0) {
      await run(`workbench.action.focus${name}EditorGroup`);
      await run("workbench.action.openEditorAtIndex", index);
    }
  } else if (!(await run("claudeVSCodeSidebarSecondary.focus"))) {
    await run("claudeVSCodeSidebar.focus");
  }
  // claude-vscode.focus puts the cursor in the prompt, but it also mentions the
  // active editor's selection: only call it once no text editor holds one.
  const ed = vscode.window.activeTextEditor;
  if (!ed || ed.selection.isEmpty) await run("claude-vscode.focus");
}

// Set after a pick made while Cursor was in the background; see onPick.
let pendingRefocus = null;
async function replayFocus() {
  const p = pendingRefocus;
  pendingRefocus = null;
  if (!p || Date.now() - p.at > 15 * 60 * 1000) return;
  const ed = vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === p.uri);
  if (!ed) return;
  // Only when focus is still where the pick left it: the Claude tab is the
  // active editor or, with Claude in the side bar, the picked file is. (Cursor
  // keeps reporting the last text editor as activeTextEditor while a webview
  // editor is active, so the tab groups are what tell.)
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const stillThere = p.session ? isClaudeTab(tab) : !!tab && tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === p.uri;
  if (!stillThere) return;
  await vscode.window.showTextDocument(ed.document, { viewColumn: ed.viewColumn, preserveFocus: false, preview: true });
  await focusClaude(p.session);
}

// ---------- pick cards → Claude Code ----------
// A pick is a few lines of text (what the element is, where it is, its source
// line when known). Claude Code's extension can only @-mention files, so the
// card is written to a small file and that file is mentioned: it works for any
// site and any project, in VS Code and Cursor, with no tool call.
const PICKS_DIR = path.join(HOME, "picks");

function writePickFile(name, text) {
  fs.mkdirSync(PICKS_DIR, { recursive: true });
  const file = path.join(PICKS_DIR, name);
  fs.writeFileSync(file, text.endsWith("\n") ? text : text + "\n");
  // Keep the last 40.
  try {
    const all = fs.readdirSync(PICKS_DIR).map(f => ({ f, t: fs.statSync(path.join(PICKS_DIR, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of all.slice(40)) fs.rmSync(path.join(PICKS_DIR, f), { force: true });
  } catch {}
  return file;
}

async function mentionFile(file) {
  const session = findClaudeTab();
  if (session) await revealTab(session).catch(() => false);
  await vscode.commands.executeCommand("claude-vscode.addToChat", vscode.Uri.file(file));
  await focusClaude(session);
  return session;
}

async function deliverPickCard(pick, mode) {
  if (mode === "clipboard" || mode === "both") await vscode.env.clipboard.writeText(pick.report);
  if (mode !== "mention" && mode !== "both") {
    vscode.window.setStatusBarMessage("$(target) Pick copied — paste it into the Claude prompt", 4000);
    return;
  }
  const file = writePickFile(`pick-${pick.id || Date.now()}.md`, pick.report);
  xlog("pick card written", file);
  try {
    const session = await mentionFile(file);
    xlog("pick mentioned in Claude Code", session ? session.label : "");
    vscode.window.setStatusBarMessage(`$(target) Pick ${pick.id || ""} added to the Claude prompt${session ? ` (${session.label})` : ""}`, 4000);
  } catch (err) {
    xlog("mention failed, copied instead", err);
    await vscode.env.clipboard.writeText(pick.report);
    vscode.window.setStatusBarMessage("$(target) Claude Code isn't available — pick copied to the clipboard instead", 5000);
  }
}

async function onPick(pick) {
  const mode = cfg().get("onPick");
  const chain = (pick && pick.chain) || [];
  const isErrors = pick && pick.kind === "errors";
  const isShot = pick && pick.kind === "annotation";
  if (!isErrors && !isShot) return deliverPickCard(pick, mode);
  // If the DOM element is written inside the definition of the component
  // right above it (e.g. <p> inside Typography.tsx), the useful place is
  // where that component is used.
  let start = 0;
  if (chain.length > 1 && chain[0].name.startsWith("<") && chain[0].src) {
    const file = path.basename(chain[0].src.split(":")[0]).replace(/\.[jt]sx?$/, "");
    if (file === chain[1].name && chain[1].src) start = 1;
  }
  let target = null;
  let name = "";
  // The engine marks the usage outside shared components (pick.target); try it first.
  const order = Number.isInteger(pick && pick.target) && pick.target >= 0 && chain[pick.target]
    ? [chain[pick.target], ...chain.filter((_, i) => i !== pick.target)]
    : [...chain.slice(start), ...chain.slice(0, start)];
  for (const c of order) {
    target = resolveSource(c.src);
    if (target) {
      name = c.name;
      break;
    }
  }

  // No source line to mention: hand Claude the report itself as a file.
  if (!target && (mode === "mention" || mode === "both")) {
    if (!isShot && mode === "both") await vscode.env.clipboard.writeText(pick.report);
    try {
      await mentionFile(writePickFile(`${isShot ? "marks" : "errors"}-${Date.now()}.md`, pick.report));
      vscode.window.setStatusBarMessage(isShot ? `$(device-camera) Marked area added to the Claude prompt — the screenshot is on the clipboard too (${PASTE_KEY})` : "$(bug) Error report added to the Claude prompt", 5000);
      return;
    } catch {}
  }
  // An annotated screenshot is already on the clipboard as an image: keep it there.
  if (!isShot && (mode === "clipboard" || mode === "both" || !target)) {
    await vscode.env.clipboard.writeText(pick.report);
  }

  if ((mode === "mention" || mode === "both") && target) {
    const doc = await vscode.workspace.openTextDocument(target.file);
    const session = findClaudeTab();
    let sessionCol;
    if (session) {
      await revealTab(session).catch(() => false);
      sessionCol = session.group.viewColumn;
    }
    // Open the source in another group than the session's, so both stay in view.
    const column = vscode.window.tabGroups.all.map(g => g.viewColumn).find(c => c !== sessionCol) || (sessionCol ? vscode.ViewColumn.Beside : vscode.ViewColumn.One);
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: column, preserveFocus: false, preview: true });
    const lineIdx = Math.max(0, Math.min(doc.lineCount - 1, target.line - 1));
    const text = doc.lineAt(lineIdx).text;
    const start = new vscode.Position(lineIdx, Math.min(text.length, Math.max(0, target.col - 1)));
    const end = new vscode.Position(lineIdx, text.length);
    editor.selection = new vscode.Selection(start, end);
    editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    try {
      await vscode.commands.executeCommand("claude-vscode.insertAtMention");
      await focusClaude(session);
      // The editor is in the background during a pick (the click was in
      // Chrome). Focusing the source editor then marks Monaco focused without a
      // real focus event, and moving focus to Claude fires no blur, so the file
      // keeps its blinking caret and gets ⌘V / ⌘A even after you click the
      // prompt. Replay the focus change once Cursor is in front again.
      pendingRefocus = vscode.window.state.focused ? null : { uri: doc.uri.toString(), session: !!session, at: Date.now() };
      vscode.window.setStatusBarMessage(isShot ? `$(device-camera) Marked area added to the Claude prompt at ${path.basename(target.file)}:${target.line} — the screenshot is on the clipboard too (${PASTE_KEY})` : isErrors ? `$(bug) ${pick.count > 1 ? `${pick.count} errors` : "Error"} added to the Claude prompt at ${path.basename(target.file)}:${target.line}${session ? ` (${session.label})` : ""}` : `$(target) ${name} added to the Claude prompt${session ? ` (${session.label})` : ""}`, 4000);
    } catch {
      vscode.window.setStatusBarMessage(`$(target) ${name} selected — Claude Code command not available`, 4000);
    }
  } else if (isShot) {
    vscode.window.setStatusBarMessage(`$(device-camera) Annotated screenshot copied — paste it into the Claude prompt (${PASTE_KEY}); Claude gets the marked elements from the browser`, 6000);
  } else if (!target) {
    vscode.window.setStatusBarMessage(isErrors ? "$(bug) Error report copied (no source line in this workspace) — paste it into the Claude prompt" : "$(target) Element report copied (no source location in this workspace) — paste it, or ask Claude to read the pick", 5000);
  } else {
    vscode.window.setStatusBarMessage("$(target) Element report copied — paste it into the Claude prompt", 4000);
  }
}

// ---------- MCP registration with Claude Code ----------
// Claude Code is pointed at a small file in ~/.sidepick that loads the
// MCP server of whatever version is installed, so the registration survives
// extension updates (each version lives in its own folder).
const MCP_SHIM = path.join(HOME, "mcp-server.js");
function writeMcpShim(extPath) {
  const body = `// Written by the Sidepick extension: runs the MCP server of the installed version.\n"use strict";\nrequire(${JSON.stringify(path.join(extPath, "mcp", "server.js"))});\n`;
  try {
    fs.mkdirSync(HOME, { recursive: true });
    if (!fs.existsSync(MCP_SHIM) || fs.readFileSync(MCP_SHIM, "utf8") !== body) fs.writeFileSync(MCP_SHIM, body);
  } catch (e) {
    console.error("[sidepick]", e);
  }
}

// The `claude` CLI: on PATH, else the one bundled with the Claude Code extension.
function claudeCli() {
  const p = findClaude();
  if (p) return p;
  const ext = vscode.extensions.getExtension("anthropic.claude-code");
  if (ext) {
    for (const rel of ["resources/native-binary/claude.exe", "resources/native-binary/claude"]) {
      const p = path.join(ext.extensionPath, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return "";
}

// The name the MCP server was registered under before 0.35 ("Claude Browser").
const LEGACY_MCP = "claude-browser";
function mcpEntry(name = "sidepick") {
  try {
    const conf = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude.json"), "utf8"));
    return (conf.mcpServers && conf.mcpServers[name]) || null;
  } catch {
    return null;
  }
}
const mcpRegistered = name => !!mcpEntry(name);

// Runs `claude mcp add` itself (no terminal: its shell may be PowerShell, cmd
// or bash, and each quotes differently).
async function registerMcp() {
  const { nodePath, env } = nodeRuntime();
  const cli = claudeCli();
  const addArgs = mcpAddArgs({ nodePath, env, script: MCP_SHIM });
  const shown = ["claude", ...addArgs].map(a => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(" ");
  if (!cli) {
    xlog("register: no claude CLI found");
    const copy = "Copy command";
    const a = await vscode.window.showErrorMessage("Sidepick: the Claude Code CLI (claude) was not found. Install Claude Code, or run this command in a terminal:", { modal: true, detail: shown }, copy);
    if (a === copy) await vscode.env.clipboard.writeText(shown);
    return false;
  }
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Sidepick: registering with Claude Code…" }, async () => {
    // Remove an earlier registration first, under this name and under the old one.
    for (const n of [LEGACY_MCP, "sidepick"]) await runCli(cli, ["mcp", "remove", "--scope", "user", n]);
    const r = await runCli(cli, addArgs);
    xlog("register:", cli, addArgs, "→", r.code, r.out.slice(0, 500));
    if (r.code === 0) {
      vscode.window.showInformationMessage("Sidepick: registered with Claude Code. Start a new Claude Code session to get the browser_* tools.");
      return true;
    }
    const copy = "Copy command";
    const a = await vscode.window.showErrorMessage(`Sidepick: registering with Claude Code failed: ${r.out.slice(0, 300)}`, copy);
    if (a === copy) await vscode.env.clipboard.writeText(shown);
    return false;
  });
}

async function offerMcpRegistration(context) {
  // A registration that starts the editor instead of Node never worked: offer to replace it, once per version.
  const broken = mcpEntryBroken(mcpEntry());
  if (broken) {
    const key = `mcpRepairOffered-${require("./package.json").version}`;
    if (context.globalState.get(key)) return;
    context.globalState.update(key, true);
    const fix = "Register again";
    const a = await vscode.window.showWarningMessage("Sidepick: its registration with Claude Code starts the editor instead of Node, so the browser tools don't load. Register it again?", fix);
    if (a === fix) await registerMcp();
    return;
  }
  if (mcpRegistered() || context.globalState.get("mcpOfferDismissed")) return;
  const yes = "Register";
  const never = "Don't ask again";
  const a = await vscode.window.showInformationMessage(
    mcpRegistered(LEGACY_MCP)
      ? "Sidepick is the new name of Claude Browser. Register its browser tools with Claude Code again under the new name? The old registration no longer works."
      : "Sidepick: register its browser tools with Claude Code (user scope, every project)? Claude can then see and drive the same tab you do.",
    yes,
    never
  );
  if (a === yes) registerMcp();
  else if (a === never) context.globalState.update("mcpOfferDismissed", true);
}

// "Claude Browser" is this extension under its name before 0.35. The two must
// not run side by side: they would fight over the engine's port.
const OLD_EXTENSION = "mahan-sepehri.claude-browser";
// Nothing may be written to the new folder before the old one is moved, so this goes to the console only.
const xlogSafe = (...a) => console.warn("[sidepick]", ...a.map(x => (x instanceof Error ? x.message : x)));
async function retireOldExtension() {
  const go = "Remove and reload";
  const a = await vscode.window.showWarningMessage("Sidepick is the new name of Claude Browser. The old “Claude Browser” extension is still running in this window: remove it and reload the window? Sidepick starts after that.", go);
  if (a !== go) return;
  try {
    await vscode.commands.executeCommand("workbench.extensions.uninstallExtension", OLD_EXTENSION);
  } catch (err) {
    // Already uninstalled, but it keeps running in this window until the reload.
    xlogSafe("old extension:", err);
  }
  await vscode.commands.executeCommand("workbench.action.reloadWindow");
}

async function activate(context) {
  if (vscode.extensions.getExtension(OLD_EXTENSION)) {
    retireOldExtension().catch(err => console.error("[sidepick]", err));
    return;
  }
  // Before anything is written to the new folder: bring over the old one.
  const moved = await migrateLegacyHome(cfg().get("port"));
  xlog("activate", require("./package.json").version, vscode.env.appName, moved ? "(moved ~/.claude-browser to ~/.sidepick)" : "");
  writeMcpShim(context.extensionPath);
  setTimeout(() => offerMcpRegistration(context).catch(() => {}), 3000);
  trackClaudeTab();
  context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(trackClaudeTab), vscode.window.tabGroups.onDidChangeTabGroups(trackClaudeTab));

  context.subscriptions.push(
    vscode.commands.registerCommand("sidepick.open", url => bridgeSend({ t: "show", url: typeof url === "string" ? url : undefined })),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration("sidepick") && syncConfig()) vscode.window.setStatusBarMessage("Sidepick: setting saved, applies after “Restart Browser Engine”", 5000);
    }),
    vscode.commands.registerCommand("sidepick.pick", () => bridgeSend({ t: "pick", on: true })),
    vscode.commands.registerCommand("sidepick.multi", () => bridgeSend({ t: "multiToggle" })),
    vscode.commands.registerCommand("sidepick.restartDaemon", async () => {
      try {
        await restartEngine();
        vscode.window.setStatusBarMessage("Sidepick engine restarted", 3000);
      } catch (err) {
        vscode.window.showErrorMessage(`Sidepick: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("sidepick.registerMcp", registerMcp),
    // Versions before 0.34 (as "Claude Browser") showed the browser in an editor panel: close one a workspace still remembers.
    vscode.window.registerWebviewPanelSerializer("claudeBrowser.panel", { deserializeWebviewPanel: async p => p.dispose() })
  );

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.text = "$(globe) Browser";
  item.tooltip = "Open Sidepick (shared with Claude Code)";
  item.command = "sidepick.open";
  item.show();
  context.subscriptions.push(item);

  // Listen for picks from the Chrome window from the start.
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState(st => {
      if (st.focused && bridge && bridge.ws.readyState === 1) bridge.ws.send(JSON.stringify({ t: "focus" }));
      if (st.focused && pendingRefocus) replayFocus().catch(err => console.error("[sidepick]", err));
    }),
    { dispose: disconnectBridge }
  );
  syncConfig();
  connectBridge();
}

function deactivate() {}

module.exports = { activate, deactivate };
