# Pocket Code

A VS Code style editor for your phone or desktop. The UI is plain HTML, CSS and JavaScript.
The backend is one plain Node.js file with no dependencies. Files live on disk, code is compiled
and run by the real compilers on the machine running the server, and git is real git.

## Start

    node server.js                 # uses ./workspace (sample files are created the first time)
    node server.js ~/my-project    # open an existing folder

The server prints an address like `http://localhost:3000/?token=...`. Open that exact address.
The token is stored in a cookie so nobody else who can reach the port can use the editor.

### Use it from your phone

    HOST=0.0.0.0 node server.js

It also prints a `Phone:` address on your network. Open it in your phone's browser.
Only do this on a network you trust. This server runs commands as your user.
On Android you can run the whole thing on the phone with Termux (`pkg install nodejs python clang git`).

Options (environment variables): `PORT` (3000), `HOST` (127.0.0.1), `TOKEN`, `RUN_TIMEOUT` seconds (300).

## What it does

| Feature | How |
|---|---|
| Write | Editor with syntax colours, auto indent, auto-close brackets, find and replace, tabs, 60+ VS Code shortcuts |
| Compile and run | F5 builds and runs C, C++, Java, Go, Rust, Python, JS, TS, shell, Ruby, PHP, Lua, Perl |
| Input | Programs that read stdin work. Type into the Output panel while the program runs |
| Terminal | Real shell commands in the workspace (`cd` is remembered). Ctrl+C stops the running command |
| Errors | gcc, clang, javac, go, rustc, Python and Node errors appear in Problems and mark the line |
| Git | Real git: init, stage, unstage, discard, commit, diff, history |
| Emmet | In HTML and CSS files type an abbreviation and press Tab: `!`, `ul>li*3>a`, `div.card>h2{Title}+p`, `form:post>input:email`, `m10-20`, `df`, `jcc`. Tab again jumps to the next empty attribute |
| HTML helpers | Auto-closing tags (`<div>` then `>` adds `</div>`, `</` completes), wrap, remove and rename tag, snippet picker, cheat sheet (Ctrl+Alt+H) |
| Preview | HTML opens in a live preview with its CSS and JS. `console.log` shows in Output |
| Files | Explorer, search across files, import from your device, download, rename, delete |

Shortcuts: Ctrl+Shift+P command palette, Ctrl+P open file, F5 run, Ctrl+Shift+B build only,
Shift+F5 stop, Ctrl+` terminal, Ctrl+B sidebar, Ctrl+/ comment, Alt+Up/Down move line. Ctrl+E expand Emmet, Ctrl+Alt+W wrap with abbreviation, Ctrl+Alt+J snippets. Full list: Ctrl+K then Ctrl+S.

## Themes and settings

Open Settings (gear icon, or Ctrl+,). It has a search box and four groups.

- **Appearance:** 17 themes with previews (Dark, Light, Tokyo Night, Dracula, Monokai, High contrast, One Dark, GitHub Dark and Light, Solarized Dark and Light, Nord, Gruvbox, Catppuccin, Rosé Pine, Midnight AMOLED), separate themes for Auto in dark and light mode, accent color (presets or any color), density, animation level, status bar.
- **Editor:** font (JetBrains Mono, Fira Code, Source Code Pro, IBM Plex Mono, Roboto Mono, system), size, line height, ligatures, tab size, spaces, word wrap, line numbers, indent guides, current-line highlight, scroll past end, auto close brackets, Emmet on or off.
- **Files and run:** auto save and delay, save on leaving the app, warn before closing with unsaved changes, trim whitespace, final newline, clear output on run, open the panel on run, terminal font size.
- **Phone and touch:** key bar, floating run button (and left-handed placement), bottom bar labels, edge swipe, vibration, keep screen awake.
- Settings can be exported as text and imported on another device.

## Install it as an app

- **Desktop window:** `./start.sh` (Mac/Linux), `Pocket Code.command` (Mac, double-click) or `start.bat` (Windows). This starts the server and opens it in its own app window (Chrome, Edge, Chromium or Brave). Closing the window stops the server.
- **Phone or any browser:** open the page over HTTPS (for example the Vercel deployment below) and use **Install App** from the command palette, or the browser menu: *Install app* (Android/Chrome/Edge) or *Share, Add to Home Screen* (iPhone). It then opens full screen with its own icon.
- The server keeps its access token in `.pocketcode-token`, so bookmarks and installed apps keep working across restarts.

## Deploy on Vercel

Vercel hosts static files and short serverless functions. It cannot run a long-lived server, a shell, gcc/javac/go/rustc, or keep a disk. So the Vercel version runs in **browser mode**, which switches on by itself when no Pocket Code server answers:

| Feature | Browser mode (Vercel) | Local server (`node server.js`) |
|---|---|---|
| Files | Saved in this browser (IndexedDB). Download as ZIP from the command palette | Real folder on your machine |
| JavaScript | Runs in the page (sandboxed), with `readline`, `fs`, `path`, `require("./file")` | Real Node.js |
| Python | Runs in the page with Pyodide (standard library only, no pip packages) | Real Python |
| C, C++, Java, Go, Rust, Ruby, PHP, Lua, Perl | Only if you set `RUNNER_URL` (see below); sends the source to an online compiler | Your own compilers |
| Terminal | Small built-in shell: ls, cat, cd, mkdir, rm, mv, cp, grep, echo, node, python, git | Real shell |
| Git | Simulated snapshots (init, stage, commit, diff, history) | Real git |
| HTML preview | Yes | Yes |

Deploy:

1. Put this folder in a Git repository and import it at vercel.com/new, **or** run `npx vercel` in this folder and `npx vercel --prod` when ready. No build step or framework is needed; `vercel.json` already serves `public/`.
2. Optional online compiler: in Project Settings, Environment Variables, add `RUNNER_URL` set to a Judge0 server (for example `https://ce.judge0.com`, which is public and rate limited; for real use host your own or use a paid Judge0 endpoint). If it needs a key, also set `RUNNER_KEY` (and `RUNNER_KEY_HEADER` if it is not `X-Auth-Token`). Without `RUNNER_URL` the compiled languages show a clear message instead of running.
3. Open the deployed URL on your phone and install it.

Notes: input for Python in browser mode is interactive because the site sends cross-origin isolation headers; if your host does not, `input()` reads a batch (type the lines, press Ctrl+D). Browser data can be cleared by the browser, so download a ZIP backup now and then. The `api/run.js` function limits source to 100 KB, input to 20 KB and 20 runs per minute per visitor, but anyone who can open your site can use your `RUNNER_URL` quota; leave it unset if you do not want that.

## Limits

- The terminal runs one command at a time (no full-screen programs such as vim).
- This is a custom editor, not Monaco: no multi-cursor, IntelliSense or minimap.
- Files larger than 1 MB and binary files are listed as skipped and not opened.
- Compilers must be installed on the machine running the server.
