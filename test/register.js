// Registers the MCP server with the real `claude` CLI exactly as the extension
// does, once with a real Node and once with Electron acting as Node (what an
// editor without Node on the machine falls back to), and checks that
// `claude mcp list` can connect to each.
//
//   CI=1 node test/register.js [path-to-electron]
//
// It changes the user-scope Claude Code config (~/.claude.json), so it only
// runs when CI is set. Registrations are named sidepick-ci-*, and removed.
"use strict";

const path = require("path");
const platform = require("../daemon/platform.js");

if (!process.env.CI) {
  console.log("Skipped: this test edits ~/.claude.json. Run it with CI=1 on a machine where that is fine.");
  process.exit(0);
}

const script = path.join(__dirname, "..", "mcp", "server.js");
const electron = process.argv[2] || "";

// `claude mcp list` checks servers only in a folder the user has trusted (it
// says "Not checked (folder not trusted)" otherwise). On a CI machine nobody
// can answer the trust dialog, so mark this folder trusted the way the dialog
// does, in ~/.claude.json. Windows paths are stored both ways to be safe.
function trustCwd() {
  const fs = require("fs");
  const os = require("os");
  const file = path.join(os.homedir(), ".claude.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  config.projects = config.projects || {};
  const cwd = process.cwd();
  for (const key of new Set([cwd, cwd.replace(/\\/g, "/")])) {
    config.projects[key] = { ...(config.projects[key] || {}), hasTrustDialogAccepted: true };
  }
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}

async function main() {
  const cli = platform.findClaude();
  if (!cli) {
    const probe = await platform.runCli(process.platform === "win32" ? "where.exe" : "sh", process.platform === "win32" ? ["claude"] : ["-c", "command -v claude"]);
    throw new Error(`claude CLI not found. Lookup said (${probe.code}): ${probe.out}\nPATH=${process.env.PATH}`);
  }
  console.log("claude CLI:", cli);
  const cases = [{ name: "sidepick-ci-node", nodePath: platform.findNode("") || process.execPath, env: {} }];
  if (electron) cases.push({ name: "sidepick-ci-electron", nodePath: electron, env: { ELECTRON_RUN_AS_NODE: "1" } });

  let failed = 0;
  for (const c of cases) {
    await platform.runCli(cli, ["mcp", "remove", "--scope", "user", c.name]);
    const add = await platform.runCli(cli, platform.mcpAddArgs({ name: c.name, nodePath: c.nodePath, env: c.env, script }));
    console.log(`add ${c.name} → ${add.code}: ${add.out}`);
    if (add.code !== 0) failed++;
  }
  trustCwd();
  const list = await platform.runCli(cli, ["mcp", "list"], { timeout: 120000 });
  console.log(`mcp list → ${list.code}:\n${list.out}`);
  for (const c of cases) {
    const line = list.out.split(/\r?\n/).find(l => l.startsWith(`${c.name}:`)) || "";
    const ok = /connected/i.test(line) && !/fail/i.test(line);
    console.log(`${ok ? "✔" : "✖"} ${c.name} ${ok ? "connects" : `does not connect: ${line || "(not listed)"}`}`);
    if (!ok) failed++;
    await platform.runCli(cli, ["mcp", "remove", "--scope", "user", c.name]);
  }
  return failed;
}

main().then(
  failed => process.exit(failed ? 1 : 0),
  e => {
    console.error(e);
    process.exit(1);
  }
);
