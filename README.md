<div align="center">

<img src="docs/images/icon.png" width="96" alt="Sidepick icon">

# Sidepick

**A shared browser for Claude Code, next to VS Code and Cursor.**
You and Claude see and drive the same tab. Point at anything on the page, and Claude knows exactly which element and which line of code you mean.

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/mahan-sepehri.sidepick.svg?label=VS%20Code%20Marketplace&color=007ACC)](https://marketplace.visualstudio.com/items?itemName=mahan-sepehri.sidepick)
[![Open VSX](https://img.shields.io/open-vsx/v/mahan-sepehri/sidepick?label=Open%20VSX&color=a60ee5)](https://open-vsx.org/extension/mahan-sepehri/sidepick)
[![Installs](https://vsmarketplacebadges.dev/installs-short/mahan-sepehri.sidepick.svg?label=installs)](https://marketplace.visualstudio.com/items?itemName=mahan-sepehri.sidepick)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/mahan-sepehri/sidepick?label=Open%20VSX%20downloads)](https://open-vsx.org/extension/mahan-sepehri/sidepick)
<br>
[![Works with Claude Code for VS Code](https://img.shields.io/badge/works%20with-Claude%20Code%20for%20VS%20Code-d97757)](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC?logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![Cursor](https://img.shields.io/badge/Cursor-supported-000000)](https://cursor.com/)
[![MCP](https://img.shields.io/badge/MCP-23%20browser%20tools-6b5bf0)](#-what-claude-can-do-mcp-tools)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[Install](#-install) · [Features](#-features) · [Claude's tools](#-what-claude-can-do-mcp-tools) · [How it works](#-how-it-works) · [FAQ](#-faq) · [Full reference](docs/REFERENCE.md)

<br>

https://github.com/user-attachments/assets/2bd13403-87bb-4067-b45f-41e20c832765

<br>

<img src="docs/images/hero.jpg" alt="Claude Code chat in the editor on the left, the shared Chrome window on the right with its toolbar and an element picked" width="100%">

</div>

---

## Why

Claude Code is great at writing frontend code, but it works blind: it can't see what your page looks like, and you end up describing things like *"the second card in the pricing section, the one with the purple border"*.

**Sidepick fixes that.** It opens a real Chrome window next to your editor and connects it to Claude Code over MCP:

- 🎯 **Pick an element** and a short card lands in your Claude Code prompt: what it is, where it sits on the page, and the **component and source line** that renders it. About 100 tokens, no screenshot needed.
- 👀 **Claude sees what you see.** It navigates, clicks, types, scrolls, reads the console and network, and screenshots the *same* tab you're looking at. No separate headless browser you can't watch.
- ✅ **Claude checks its own work.** After an edit, `browser_verify` waits for hot reload, then reports what changed in the element (size, styles, text), shows before/after images, and lists new console errors.
- 🧰 **A front-end toolbox** for you too: side-by-side mobile/tablet/desktop, measure spacing, fill forms with valid test data, sweep through screen sizes, open the page on your phone, real Chrome DevTools.

Built for the official **[Claude Code for VS Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code)** extension, in **VS Code** and **Cursor**. Works with any web stack; React gets extra superpowers (component names, props, hooks, source lines).

---

## 🚀 Install

**You need:** VS Code 1.90+ or Cursor, the [Claude Code extension](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code), and [Node.js](https://nodejs.org/) 18+.

### Option A: from the extension store (recommended)

Search **Sidepick** in the Extensions view and click **Install**. Store installs update themselves.

| Editor | Store | Link |
|---|---|---|
| VS Code | VS Code Marketplace | [mahan-sepehri.sidepick](https://marketplace.visualstudio.com/items?itemName=mahan-sepehri.sidepick) |
| Cursor, VSCodium, Windsurf | Open VSX | [mahan-sepehri/sidepick](https://open-vsx.org/extension/mahan-sepehri/sidepick) |

Or from a terminal:

```bash
code --install-extension mahan-sepehri.sidepick
```

```bash
cursor --install-extension mahan-sepehri.sidepick
```

The first time you install anything from a new publisher, VS Code asks whether you trust it. That's normal for every publisher you haven't used before, and it only asks once.

### Option B: let your agent do it

Paste this into Claude Code:

```text
Install the Sidepick extension for me:
1. Install it from the extension store: `cursor --install-extension mahan-sepehri.sidepick` if I'm in Cursor, otherwise `code --install-extension mahan-sepehri.sidepick`.
2. Register its MCP server with Claude Code at user scope:
   claude mcp add --scope user sidepick -- node ~/.sidepick/mcp-server.js
   (that file is created when the extension first starts; if it's missing, ask me to reload the editor window first)
3. Tell me to run "Developer: Reload Window" and start a new Claude Code session.
```

### After installing

1. **Connect it to Claude Code:** after a reload, Sidepick asks *"Register its browser tools with Claude Code?"* → click **Register**. (Or run **Sidepick: Register MCP Server with Claude Code** from the Command Palette.)
2. **Open it:** <kbd>Ctrl</kbd>+<kbd>⌘</kbd>+<kbd>B</kbd> on macOS, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>B</kbd> on Windows/Linux, or click **🌐 Browser** in the status bar.
3. **Start a new Claude Code session** so it picks up the `browser_*` tools. Try: *"open localhost:3000 and tell me what's broken"*.

> On first start the engine downloads its own Chromium ("Chrome for Testing", about 200 MB, once) into `~/.sidepick/chromium`. Until then it uses an installed Chrome, Edge or Brave if there is one.

### Option C: from a .vsix file

For machines that can't reach the stores. A `.vsix` install doesn't update itself.

1. **Download** `sidepick-<version>.vsix` from the [latest release](https://github.com/mahan-sepehri/sidepick/releases/latest).
2. **Install it:** in the editor, open the Command Palette → **Extensions: Install from VSIX…** and pick the file. Or from a terminal:

   ```bash
   code --install-extension sidepick-*.vsix
   ```

   ```bash
   cursor --install-extension sidepick-*.vsix
   ```

3. Then follow [After installing](#after-installing).

### Option D: from source

```bash
git clone https://github.com/mahan-sepehri/sidepick.git
cd sidepick && npm install && ./ship.sh
```

`ship.sh` packages the `.vsix` and installs it into Cursor or VS Code, whichever CLI it finds.

---

## ✨ Features

### 🎯 Pick an element → Claude knows the code

Click the crosshair in the page's toolbar (or <kbd>⌥</kbd><kbd>⇧</kbd><kbd>P</kbd>, or **Sidepick: Pick Element** in the editor) and click anything. A **pick card** is @-mentioned in your Claude Code prompt:

```text
[Picked in the browser — pick 3] option “Team $12/seat”, 117×64, selected
In: main › form “Create your workspace” › Plan, 2 of 3
Page: Orbit — Create your workspace — localhost:5173/signup
Component: <PlanOption> · Code: src/signup/PlanPicker.tsx:41
More only if needed: browser_inspect({pick: 3, aspect: styles|rules|layout|animation|events|html|react|source})
```

Then just say *"make this stand out more"*. Claude edits the right file without searching for it, and fetches styles, CSS rules, layout, event listeners or React props only when the task needs them.

- <kbd>↑</kbd>/<kbd>↓</kbd> widen to the parent / narrow back, <kbd>Shift</kbd>-click keeps picking, <kbd>Esc</kbd> cancels.
- Works on disabled buttons, icons inside buttons, shadow DOM and same-origin iframes. The page never receives the click.
- Source lines come from React's debug info mapped through your dev server's source maps (Vite, webpack, Next.js). No plugin or project setup.

### ✅ Claude verifies its own changes

`browser_verify` closes the loop: it waits for your dev server's hot reload (Vite, webpack, Next.js), lets the page settle, then reports the build error or overlay if there is one, finds the picked element again and diffs its **size, position, text, classes and computed styles**, attaches **before/after** pictures, and lists console errors and failed requests that appeared since the change.

### 📱 Side by side: mobile, tablet, desktop at once

One click shows the page at three sizes, live. Navigation, scrolling and in-app route changes follow the pane you're using; logins are shared. Phone and tablet panes behave like **touch devices** (touch events, `hover: none`, momentum scrolling). Click a pane's label for other devices (iPhone SE, iPad mini, Full HD…) or a custom size.

<img src="docs/images/side-by-side.jpg" alt="Side-by-side view with mobile, tablet and desktop panes" width="100%">

### 🧰 The in-page toolbar

<img src="docs/images/toolbar.gif" alt="Toolbar demo: measure, fill form, open on my phone" width="100%">

| Tool | What it does |
|---|---|
| 📏 **Measure** (or hold <kbd>⌥</kbd>) | Hover for size, padding and margin with the px value of every side. Click one element, hover another: distances between them. |
| 📝 **Fill this form** | Fills the form with realistic test data that passes validation: names, emails, phone numbers, IBANs with valid check digits, published test card numbers, postal codes, dates, selects, checkboxes. Also **Fill with long text** (overflow testing) and **Clear**. Works with React-controlled inputs. |
| ↔️ **Sweep sizes** | Animates the page from QHD down through laptops, tablets and phones to 320 px, pausing on each real device size. Finds the breakpoint that breaks. |
| 📲 **Open on my phone** | QR code of the current page with `localhost` swapped for your LAN address, plus a hint if your dev server only listens on localhost. |
| ✏️ **Mark up** (<kbd>⌥</kbd><kbd>⇧</kbd><kbd>S</kbd>) | Draw boxes and arrows on the page, add a note, send it to Claude with the elements under each mark. |
| 🔴 **Errors badge** | Console errors and failed requests, with stacks mapped to your source. Click one to send it to Claude. |
| 🛠 **DevTools** | The real Chrome DevTools for the shared tab. |

<table><tr>
<td><img src="docs/images/measure-hover.jpg" alt="Measure: padding values on hover"></td>
<td><img src="docs/images/measure-distance.jpg" alt="Measure: distance between two elements"></td>
</tr><tr>
<td><img src="docs/images/fill-after.jpg" alt="Form filled with test data"></td>
<td><img src="docs/images/phone.jpg" alt="QR code to open the page on a phone"></td>
</tr></table>

### …and everything you'd expect from a browser

It *is* Chrome, in its own window: tabs and popups (OAuth works), the address bar, downloads, file uploads, camera and microphone, zoom, native `<select>`/date/color pickers and the real DevTools, plus a start page listing the dev servers running on your machine, light/dark `prefers-color-scheme`, hard reload, clear site data, and logins that persist across restarts. Claude works in it without ever taking your mouse, keyboard or window focus, and several Claude chats can use it at once, each in its own tab. If Chrome crashes or stops answering, the engine restarts it and reopens your tabs.

See the **[full reference](docs/REFERENCE.md)** for every detail.

---

## 🤖 What Claude can do (MCP tools)

Once registered, every Claude Code session gets these tools, all acting on the tab you're watching. A call with an argument a tool doesn't have is refused with the list of the ones it takes, so Claude corrects itself instead of running the tool without it.

| Tool | Purpose |
|---|---|
| `browser_navigate` · `browser_tabs` | Go to a URL, back/forward/reload; list, open, switch and close tabs |
| `browser_snapshot` | Accessibility tree of the page with `ref`s to act on (cheap, text only) |
| `browser_screenshot` | Screenshot of the page, an element, or all device sizes at once (`viewports: true`) |
| `browser_click` · `browser_type` · `browser_press` · `browser_hover` · `browser_scroll` · `browser_select` · `browser_upload` | Interact like a user |
| `browser_wait` | Wait for text, a selector, a JavaScript expression, or a fixed time |
| `browser_evaluate` | Run JavaScript in the page (up to 60 seconds; longer work is started and then waited for with `browser_wait`) |
| `browser_console` | Console messages and exceptions, stacks mapped to source |
| `browser_network` | Requests the page made, filterable; full headers, bodies and timing for one (secrets masked) |
| `browser_picked` | What you picked, marked up or sent from the browser |
| `browser_inspect` | Details of a pick: `styles`, `rules`, `layout`, `animation`, `events`, `html`, `react`, `source` |
| `browser_react` | React component, props, hooks and context for an element or a component by name |
| `browser_verify` | Check a code change after hot reload: element diff, before/after, new errors |
| `browser_viewport` | Fixed device size, custom sizes, or the side-by-side view |
| `browser_downloads` | Files the page downloaded |
| `browser_status` · `browser_restart` | Engine health; restart the browser and reopen tabs |

**Example prompts**

- *"Open localhost:5173, sign up with test data and tell me if anything errors."*
- *"This button (pick) overflows on mobile. Fix it and verify on all three sizes."*
- *"Why is this request failing? Check the network tab."*
- *"Compare the spacing of these two cards and make them consistent."*

---

## 🧩 How it works

```
 VS Code / Cursor window ──ws──┐
 (more editor windows) ───ws──┤
                              ├── engine (Node) ── Chrome window (its own profile)
 Claude Code ── MCP stdio ────┘   127.0.0.1 only, random token
             (mcp/server.js)
```

- A small **engine** owns one Chromium, shown as a normal window you tile next to the editor. The editor extension and Claude Code's MCP server both talk to it, so there's exactly one tab you both drive, and picks land in the prompt of the editor window you used last.
- It starts on demand (from the editor or from Claude's first tool call) and exits after 45 idle minutes. It listens on `127.0.0.1` only and every connection needs the token in `~/.sidepick/token`.
- The browser has its own profile in `~/.sidepick/profile`: your logins persist, and your everyday Chrome is never touched.

### Settings

| Setting | Default | |
|---|---|---|
| `sidepick.homeUrl` | *(start page)* | URL to open when nothing is restored |
| `sidepick.onPick` | `mention` | Put the pick card in the prompt, copy it, or both |
| `sidepick.browser` | `auto` | `auto` downloads its own Chromium; `system` uses installed Chrome/Edge/Brave |
| `sidepick.chromePath` | | A specific Chromium-based executable |
| `sidepick.port` | `47321` | Local engine port |
| `sidepick.nodePath` | *(auto)* | Node.js used for the engine |

### Commands

**Sidepick: Open** · **Pick Element** · **Side by Side** · **Restart Browser Engine** · **Register MCP Server with Claude Code**

---

## ❓ FAQ

<details>
<summary><b>Does this work with the Claude Code CLI in a terminal?</b></summary>

Yes. The MCP tools work in any Claude Code session that has the server registered (it's user scope, so every project). Picks are delivered into the prompt of the Claude Code **VS Code extension**; from the CLI, ask Claude to call `browser_picked`, or set `sidepick.onPick` to `clipboard` and paste.
</details>

<details>
<summary><b>How is this different from Playwright MCP or Cursor's browser?</b></summary>

Playwright-style MCP servers drive a browser you usually don't watch, and you can't point at things. Sidepick is one tab that you and Claude share: you see every action live, you can take over at any moment, and picking an element hands Claude the component and source line directly. It also has front-end tools (verify after hot reload, React inspector, network bodies, side-by-side devices) tuned for the edit → check loop.
</details>

<details>
<summary><b>Which platforms are supported?</b></summary>

macOS and Windows. Both are tested on every change (unit tests, and a smoke test that starts the engine and Chrome and drives a page over MCP), and Windows 11 was also tested by hand in VS Code: picking into the Claude prompt, the start page's dev servers, the camera tool and the browser tools. Linux should work but is untested. Keeping the Chrome window from taking focus while Claude works is tested on macOS only. Reports and fixes are welcome.
</details>

<details>
<summary><b>Is anything sent anywhere?</b></summary>

No. Everything runs locally: the engine binds to `127.0.0.1` with a token, and pages only go where you (or Claude) navigate. The only download is the one-time Chromium build from Google's Chrome for Testing storage.
</details>

<details>
<summary><b>Claude doesn't see the browser tools.</b></summary>

Start a *new* Claude Code session after registering. Check with `claude mcp list` that `sidepick` is listed; if not, run **Sidepick: Register MCP Server with Claude Code**. Engine logs are in `~/.sidepick/engine.log`.
</details>

<details>
<summary><b>VS Code asked whether I trust the publisher. Is that normal?</b></summary>

Yes. Since VS Code 1.97, the first install from any publisher you haven't used before asks you to confirm you trust it. It asks once per publisher; updates don't ask again. Sidepick is published as `mahan-sepehri`, from the [source in this repository](https://github.com/mahan-sepehri/sidepick) by its [release workflow](.github/workflows/release.yml).
</details>

<details>
<summary><b>I installed a .vsix before. Should I switch to the store version?</b></summary>

Yes, so you get updates: uninstall Sidepick, reload the window, then install it from the Extensions view. Your settings, logins and the downloaded Chromium stay in `~/.sidepick`.
</details>

<details>
<summary><b>I had "Claude Browser" installed. What changes?</b></summary>

Sidepick is the same extension under a new name (since 0.35). Uninstall **Claude Browser**, install Sidepick and reload the window; if the old one is still there, Sidepick offers to remove it. On its first start it moves `~/.claude-browser` to `~/.sidepick`, so your logins, history and the downloaded Chromium stay. Then click **Register** when it asks: the MCP server is now called `sidepick` (the tools are still `browser_*`). Settings are now `sidepick.*` instead of `claudeBrowser.*`; set them again if you had changed any.
</details>

<details>
<summary><b>Is it safe to browse anything in it?</b></summary>

Treat it as a development browser, not a hardened one: Claude can run JavaScript in the page and read its network traffic. Use it for your apps and docs, not your bank.
</details>

---

## 🤝 Contributing

Issues and pull requests are welcome. The code is plain JavaScript with no build step:

| Path | What |
|---|---|
| `extension.js` | Editor side: commands, picks → Claude Code prompt, MCP registration |
| `daemon/daemon.js` | The engine: Chromium, tabs, Claude sessions, every tool |
| `daemon/inpage.js` · `daemon/ui.js` · `daemon/fill.js` · `daemon/shell.html` | Scripts injected into pages: picking, React inspection, toolbar, form filler; the side-by-side page |
| `mcp/server.js` | MCP server that forwards Claude's tool calls to the engine |

See [docs/REFERENCE.md](docs/REFERENCE.md#build-from-source) for running a separate test engine while you hack on it.

## License

[MIT](LICENSE). Not affiliated with or endorsed by Anthropic; "Claude" and "Claude Code" are Anthropic's trademarks, used here to say what this works with.
