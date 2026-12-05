#!/usr/bin/env node
'use strict';
/*
 * Pocket Code backend. Plain Node.js, no dependencies.
 *   node server.js [workspace-folder]
 * Env: PORT (3000), HOST (127.0.0.1; use 0.0.0.0 to open it from a phone on your network),
 *      TOKEN (fixed access token), RUN_TIMEOUT (seconds, default 300)
 * WARNING: this server runs commands and compilers on your machine as you.
 * Keep HOST on 127.0.0.1 unless you trust everyone who can reach the port.
 */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');

const ROOT_ARG = process.argv.slice(2).find(a => !a.startsWith('-'));
const ROOT = path.resolve(ROOT_ARG || process.env.WORKSPACE || path.join(__dirname, 'workspace'));
const PORT = +(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
// The token is kept in a file so an installed app / bookmark keeps working after a restart.
const TOKEN_FILE = path.join(__dirname, '.pocketcode-token');
const TOKEN = process.env.TOKEN || (() => {
  try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); if (/^[a-f0-9]{16,}$/.test(t)) return t } catch (e) {}
  const t = crypto.randomBytes(16).toString('hex');
  try { fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 }) } catch (e) {}
  return t;
})();
const RUN_TIMEOUT = (+process.env.RUN_TIMEOUT || 300) * 1000;
const PUB = path.join(__dirname, 'public');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pocketcode-'));
const WIN = process.platform === 'win32';
const MAXF = 1e6, MAXT = 24e6;
fs.mkdirSync(ROOT, { recursive: true });
const REAL = fs.realpathSync(ROOT);
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }) } catch (e) {} });
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

/* ---------- sample workspace (only for a new, empty folder) ---------- */
const SEED = {
  'README.md': '# Pocket Code workspace\n\nOpen a file, then press **F5** (or the play button) to compile and run it.\nSupported: C, C++, Java, Go, Rust, Python, JavaScript, TypeScript, shell, Ruby, PHP, Lua, Perl.\nHTML files open in a live preview.\n',
  'hello.c': '#include <stdio.h>\n\nint main(void) {\n    char name[64];\n    printf("What is your name? ");\n    fflush(stdout);\n    if (scanf("%63s", name) == 1)\n        printf("Hello, %s!\\n", name);\n    return 0;\n}\n',
  'hello.cpp': '#include <iostream>\n#include <vector>\n#include <numeric>\n\nint main() {\n    std::vector<int> v{1, 2, 3, 4, 5};\n    std::cout << "sum = " << std::accumulate(v.begin(), v.end(), 0) << "\\n";\n}\n',
  'hello.py': 'name = input("Your name: ")\nprint(f"Hello, {name}!")\nprint(sum(range(10)))\n',
  'Hello.java': 'public class Hello {\n    public static void main(String[] args) {\n        System.out.println("Hello from Java " + System.getProperty("java.version"));\n    }\n}\n',
  'hello.js': 'const nums = [1, 2, 3, 4];\nconsole.log("squares:", nums.map(n => n * n));\nconsole.log("node", process.version);\n',
  'hello.go': 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello from Go")\n}\n',
  'hello.rs': 'fn main() {\n    println!("Hello from Rust");\n}\n',
  'index.html': '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>Hello</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <h1>Hello, Pocket Code</h1>\n  <button id="btn">Tap me</button>\n  <script src="script.js"><\/script>\n</body>\n</html>\n',
  'style.css': 'body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #101418; color: #e8eef4; }\nbutton { padding: 10px 18px; border: 0; border-radius: 6px; background: #3794ff; color: #fff; font-size: 16px; }\n',
  'script.js': 'let n = 0;\ndocument.getElementById("btn").onclick = () => console.log("tapped", ++n);\n',
};
if (!ROOT_ARG && fs.readdirSync(ROOT).length === 0) for (const [k, v] of Object.entries(SEED)) fs.writeFileSync(path.join(ROOT, k), v);

/* ---------- helpers ---------- */
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });
function safe(rel) {
  rel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(ROOT, rel);
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) throw httpErr(400, 'Path is outside the workspace');
  let probe = abs; while (!fs.existsSync(probe) && probe !== ROOT) probe = path.dirname(probe);
  const real = fs.realpathSync(probe);
  if (real !== REAL && !real.startsWith(REAL + path.sep)) throw httpErr(400, 'Path escapes the workspace');
  return abs;
}
const relOf = abs => path.relative(ROOT, abs).split(path.sep).join('/');
const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(b) };
const readBody = (req, max = 25e6) => new Promise((ok, no) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(httpErr(413, 'Body too large')); req.destroy() } else c.push(d) }); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no) });
const readJSON = async req => { const b = await readBody(req); try { return b.length ? JSON.parse(b.toString('utf8')) : {} } catch (e) { throw httpErr(400, 'Invalid JSON') } };
const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
const has = c => { if (WIN) return false; try { execFileSync('bash', ['-c', 'command -v ' + c], { stdio: 'ignore' }); return true } catch (e) { return false } };
const TOOLS = {};
['node', 'python3', 'gcc', 'g++', 'clang', 'clang++', 'javac', 'java', 'go', 'rustc', 'cargo', 'git', 'bash', 'ruby', 'php', 'lua', 'perl', 'tsx', 'stdbuf'].forEach(t => TOOLS[t] = has(t));
const NODE_MAJOR = +process.versions.node.split('.')[0];
function tokEq(a, b) { a = Buffer.from(String(a || '')); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b) }
const cookieTok = req => { const m = /(?:^|;\s*)pc=([A-Za-z0-9]+)/.exec(req.headers.cookie || ''); return m && m[1] };
const LOOP = ['127.0.0.1', '::1', 'localhost'];
const hostOk = req => !LOOP.includes(HOST) || LOOP.includes((req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, ''));
const originOk = req => { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host } catch (e) { return false } };

/* ---------- workspace snapshot ---------- */
const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', 'target', '.next', '.cache', '.idea', '.gradle']);
function snapshot() {
  const files = {}, dirs = [], skipped = []; let total = 0, count = 0;
  (function walk(abs, rel, depth) {
    let ents; try { ents = fs.readdirSync(abs, { withFileTypes: true }) } catch (e) { return }
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (SKIP.has(e.name)) { skipped.push(r + '/'); continue } dirs.push(r); if (depth < 12) walk(path.join(abs, e.name), r, depth + 1) }
      else if (e.isFile()) {
        const fp = path.join(abs, e.name); let st; try { st = fs.statSync(fp) } catch (x) { continue }
        if (count >= 4000 || st.size > MAXF || total + st.size > MAXT) { skipped.push(r); continue }
        const b = fs.readFileSync(fp); if (b.includes(0)) { skipped.push(r); continue }
        files[r] = b.toString('utf8'); total += st.size; count++;
      }
    }
  })(ROOT, '', 0);
  return { files, dirs, skipped };
}

/* ---------- compile & run ---------- */
function runCommand(rel, mode, args) {
  const abs = safe(rel); if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { error: 'File not found: ' + rel };
  const dir = path.dirname(abs), file = path.basename(abs), ext = path.extname(file).toLowerCase(), stem = path.basename(file, ext);
  const f = q(file), out = q(path.join(TMP, crypto.createHash('md5').update(abs).digest('hex').slice(0, 10)));
  const build = mode === 'build', a = args ? ' ' + args : '';
  const run = bin => (TOOLS.stdbuf ? 'stdbuf -oL -eL ' : '') + bin + a;
  const cc = TOOLS.gcc ? 'gcc' : TOOLS.clang ? 'clang' : 'cc', cxx = TOOLS['g++'] ? 'g++' : TOOLS['clang++'] ? 'clang++' : 'c++';
  let cmd, need;
  switch (ext) {
    case '.js': case '.mjs': case '.cjs': need = 'node'; cmd = build ? `node --check ${f}` : `node ${f}${a}`; break;
    case '.ts': case '.mts': need = 'node';
      cmd = build ? (TOOLS.tsx ? `tsx --version >/dev/null && echo "TypeScript: no type check without tsc"` : `echo "Nothing to build for TypeScript"`)
        : NODE_MAJOR >= 22 ? `node --experimental-strip-types --no-warnings ${f}${a}` : TOOLS.tsx ? `tsx ${f}${a}` : `npx --yes tsx ${f}${a}`; break;
    case '.py': need = 'python3'; cmd = build ? `python3 -m py_compile ${f} && echo "Syntax OK"` : `python3 -u ${f}${a}`; break;
    case '.c': need = 'gcc'; cmd = `${cc} -Wall -Wextra -g ${f} -o ${out} -lm` + (build ? ' && echo "Build succeeded"' : ` && ${run(out)}`); break;
    case '.cpp': case '.cc': case '.cxx': need = 'g++'; cmd = `${cxx} -std=c++17 -Wall -Wextra -g ${f} -o ${out}` + (build ? ' && echo "Build succeeded"' : ` && ${run(out)}`); break;
    case '.java': need = 'javac'; cmd = build ? `javac -d ${q(TMP)} ${f} && echo "Build succeeded"` : `java ${f}${a}`; break;
    case '.go': need = 'go'; cmd = build ? `go build -o ${out} ${f} && echo "Build succeeded"` : `go run ${f}${a}`; break;
    case '.rs': need = 'rustc'; cmd = `rustc ${f} -o ${out}` + (build ? ' && echo "Build succeeded"' : ` && ${run(out)}`); break;
    case '.sh': case '.bash': need = 'bash'; cmd = build ? `bash -n ${f} && echo "Syntax OK"` : `bash ${f}${a}`; break;
    case '.rb': need = 'ruby'; cmd = build ? `ruby -c ${f}` : `ruby ${f}${a}`; break;
    case '.php': need = 'php'; cmd = build ? `php -l ${f}` : `php ${f}${a}`; break;
    case '.lua': need = 'lua'; cmd = `lua ${f}${a}`; break;
    case '.pl': need = 'perl'; cmd = build ? `perl -c ${f}` : `perl ${f}${a}`; break;
    default: return { error: `No runner for "${ext || file}" files` };
  }
  if (!TOOLS[need] && !(need === 'gcc' && (TOOLS.clang || TOOLS.gcc)) && !(need === 'g++' && (TOOLS['clang++'] || TOOLS['g++'])))
    return { error: `${need} is not installed on the machine running the server` };
  return { cmd, dir: relOf(dir), display: (build ? 'build ' : 'run ') + rel + (args ? ' ' + args : '') };
}

const procs = new Map();
function emit(p, ev) { p.events.push(ev); if (p.events.length > 8000) p.events.splice(0, 2000); for (const r of p.subs) sse(r, ev) }
const sse = (res, ev) => { try { res.write('data: ' + JSON.stringify(ev) + '\n\n') } catch (e) {} };
function killProc(p, sig = 'SIGTERM') {
  if (!p.child || p.done) return;
  try { WIN ? execFile('taskkill', ['/pid', String(p.child.pid), '/T', '/F']) : process.kill(-p.child.pid, sig) } catch (e) { try { p.child.kill(sig) } catch (x) {} }
  if (sig === 'SIGTERM') setTimeout(() => killProc(p, 'SIGKILL'), 2500).unref();
}
function startExec(spec) {
  let cmd, display, cwdRel = String(spec.cwd || '');
  if (spec.run) { const r = runCommand(String(spec.run), spec.mode, String(spec.args || '')); if (r.error) throw httpErr(400, r.error); cmd = r.cmd; display = r.display; cwdRel = r.dir }
  else { cmd = String(spec.cmd || ''); display = cmd; if (!cmd.trim()) throw httpErr(400, 'Empty command') }
  const cwd = safe(cwdRel), id = crypto.randomBytes(6).toString('hex'), cwdFile = path.join(TMP, 'cwd_' + id);
  const env = { ...process.env, PYTHONUNBUFFERED: '1', TERM: 'dumb', PC_CWDFILE: cwdFile, NO_COLOR: '' };
  delete env.NO_COLOR;
  for (const [k, v] of Object.entries(spec.env || {})) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = String(v);
  const p = { id, events: [], subs: new Set(), child: null, done: false, t0: Date.now() };
  procs.set(id, p);
  emit(p, { k: 'start', d: display });
  let child;
  try {
    child = WIN ? spawn('cmd.exe', ['/d', '/s', '/c', cmd], { cwd, env })
      : spawn('bash', ['-c', cmd + '\n__pc=$?\npwd > "$PC_CWDFILE" 2>/dev/null\nexit $__pc'], { cwd, env, detached: true });
  } catch (e) { p.done = true; emit(p, { k: 'e', d: String(e.message) + '\n' }); emit(p, { k: 'exit', code: 127, cwd: cwdRel, ms: 0 }); return p }
  p.child = child;
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', d => emit(p, { k: 'o', d }));
  child.stderr.on('data', d => emit(p, { k: 'e', d }));
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => { emit(p, { k: 'e', d: `\n[timed out after ${RUN_TIMEOUT / 1000}s]\n` }); killProc(p) }, RUN_TIMEOUT);
  let fin = false;
  const finish = (code, signal) => {
    if (fin) return; fin = true; clearTimeout(timer); p.done = true;
    let cw = cwdRel; try { const a = fs.readFileSync(cwdFile, 'utf8').trim(); fs.rmSync(cwdFile, { force: true }); const r = fs.realpathSync(a); if (r === REAL || r.startsWith(REAL + path.sep)) cw = path.relative(REAL, r).split(path.sep).join('/') } catch (e) {}
    emit(p, { k: 'exit', code, signal, cwd: cw, ms: Date.now() - p.t0 });
    for (const r of p.subs) try { r.end() } catch (e) {}
    setTimeout(() => procs.delete(id), 10 * 60 * 1000).unref();
  };
  child.on('error', e => { emit(p, { k: 'e', d: String(e.message) + '\n' }); finish(127, null) });
  child.on('close', (code, signal) => finish(code, signal));
  return p;
}

/* ---------- git ---------- */
const git = (args, opt = {}) => new Promise(res => execFile('git', args, { cwd: ROOT, maxBuffer: 60e6, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, ...opt }, (err, out, errout) => res({ ok: !err, out: String(out || ''), err: String(errout || '') || (err && err.message) || '' })));
async function gitStatus() {
  if (!TOOLS.git) return { init: false, noGit: true, branch: '', staged: {}, work: {}, log: [] };
  if (!(await git(['rev-parse', '--is-inside-work-tree'])).ok) return { init: false, branch: '', staged: {}, work: {}, log: [] };
  const prefix = (await git(['rev-parse', '--show-prefix'])).out.trim();
  const st = await git(['status', '--porcelain=v1', '-z', '-uall']);
  const staged = {}, work = {}, parts = st.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]; if (e.length < 4) continue;
    const X = e[0], Y = e[1]; let p = e.slice(3); if (X === 'R' || X === 'C') i++;
    if (prefix) { if (!p.startsWith(prefix)) continue; p = p.slice(prefix.length) }
    if (X === '?' && Y === '?') { work[p] = 'U'; continue }
    if (X !== ' ' && X !== '?') staged[p] = X === 'R' ? 'R' : X;
    if (Y !== ' ' && Y !== '?') work[p] = Y;
  }
  let branch = (await git(['branch', '--show-current'])).out.trim() || (await git(['rev-parse', '--short', 'HEAD'])).out.trim() || 'main';
  const lg = await git(['log', '-n', '30', '--pretty=format:%h%x1f%s%x1f%ct']);
  const log = lg.ok ? lg.out.split('\n').filter(Boolean).map(l => { const [id, msg, t] = l.split('\x1f'); return { id, msg, t: +t * 1000 } }) : [];
  return { init: true, branch, staged, work, log };
}
async function gitOp(b) {
  const paths = Array.isArray(b.paths) ? b.paths.map(p => { safe(p); return String(p).replace(/^\/+/, '') }) : [];
  let r;
  switch (b.op) {
    case 'init': r = await git(['init', '-b', 'main']); if (!r.ok) r = await git(['init']); break;
    case 'stage': r = await git(b.paths === 'all' ? ['add', '-A', '--', '.'] : ['add', '--', ...paths]); break;
    case 'unstage': r = await git(['restore', '--staged', '--', ...paths]); if (!r.ok) r = await git(['rm', '--cached', '-r', '-q', '--', ...paths]); break;
    case 'discard':
      for (const p of paths) { const tracked = (await git(['ls-files', '--error-unmatch', '--', p])).ok; if (tracked) r = await git(['restore', '--', p]); else { fs.rmSync(safe(p), { recursive: true, force: true }); r = { ok: true, out: '', err: '' } } }
      break;
    case 'commit': {
      const msg = String(b.msg || '').trim(); if (!msg) throw httpErr(400, 'Commit message is empty');
      const c = [];
      if (!(await git(['config', 'user.name'])).out.trim()) c.push('-c', 'user.name=Pocket Code');
      if (!(await git(['config', 'user.email'])).out.trim()) c.push('-c', 'user.email=pocket@localhost');
      r = await git([...c, 'commit', '-m', msg]); break;
    }
    default: throw httpErr(400, 'Unknown git operation');
  }
  if (r && !r.ok) throw httpErr(400, (r.err || r.out || 'git failed').trim().split('\n').slice(0, 3).join(' '));
  return { ok: true, out: r ? r.out : '' };
}

/* ---------- static + preview ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.zip': 'application/zip', '.woff': 'font/woff', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' };
const PROXY = `<script>(function(){var P=function(t,a){try{parent.postMessage({__pc:1,t:t,a:a.map(function(x){try{return typeof x==='string'?x:typeof x==='object'&&x?JSON.stringify(x,null,1):String(x)}catch(e){return String(x)}})},'*')}catch(e){}};['log','info','warn','error','debug'].forEach(function(k){var o=console[k];console[k]=function(){P(k,[].slice.call(arguments));o.apply(console,arguments)}});window.addEventListener('error',function(e){P('error',[e.message+(e.lineno?'  (line '+e.lineno+')':'')])});window.addEventListener('unhandledrejection',function(e){P('error',['Unhandled rejection: '+(e.reason&&e.reason.message||e.reason)])})})();</script>`;
function serveFile(res, abs, inject) {
  let st; try { st = fs.statSync(abs) } catch (e) { res.writeHead(404); return res.end('Not found') }
  if (st.isDirectory()) { const ix = path.join(abs, 'index.html'); if (fs.existsSync(ix)) return serveFile(res, ix, inject); res.writeHead(404); return res.end('Not found') }
  const ext = path.extname(abs).toLowerCase(), type = MIME[ext] || 'application/octet-stream';
  const h = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (inject && ext.startsWith('.htm')) { let t = fs.readFileSync(abs, 'utf8'); t = /<head[^>]*>/i.test(t) ? t.replace(/<head[^>]*>/i, m => m + PROXY) : PROXY + t; h['Access-Control-Allow-Origin'] = '*'; res.writeHead(200, h); return res.end(t) }
  if (inject) h['Access-Control-Allow-Origin'] = '*';
  res.writeHead(200, h); fs.createReadStream(abs).pipe(res);
}

/* ---------- router ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'); let pn; try { pn = decodeURIComponent(u.pathname) } catch (e) { pn = u.pathname }
    if (!hostOk(req)) { res.writeHead(403); return res.end('Forbidden host') }
    const cookie = `pc=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
    if (tokEq(u.searchParams.get('token'), TOKEN)) { res.writeHead(302, { Location: pn, 'Set-Cookie': cookie }); return res.end() }
    const authed = tokEq(cookieTok(req), TOKEN);
    if (pn.startsWith('/api/')) {
      if (!authed) return json(res, 401, { error: 'Not authorized. Open the URL printed by the server (it contains ?token=...).' });
      if (req.method !== 'GET' && !originOk(req)) return json(res, 403, { error: 'Bad origin' });
      return await api(req, res, u, pn);
    }
    if (pn.startsWith('/preview/')) { if (!authed) { res.writeHead(401); return res.end('Not authorized') } if (/(^|\/)\.git(\/|$)/.test(pn)) { res.writeHead(403); return res.end('Forbidden') } return serveFile(res, safe(pn.slice(9)), true) }
    const f = path.resolve(PUB, '.' + path.sep + (pn === '/' ? 'index.html' : pn.replace(/^\/+/, '')));
    if (!f.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end('Forbidden') }
    serveFile(res, f, false);
  } catch (e) { if (!res.headersSent) json(res, e.code && e.code < 600 ? e.code : 500, { error: e.message }); else try { res.end() } catch (x) {} }
});

async function api(req, res, u, pn) {
  const m = req.method;
  if (pn === '/api/info' && m === 'GET') return json(res, 200, { root: ROOT, name: path.basename(ROOT), platform: process.platform, node: process.version, tools: TOOLS, timeout: RUN_TIMEOUT / 1000 });
  if (pn === '/api/snapshot' && m === 'GET') return json(res, 200, snapshot());
  if (pn === '/api/file' && m === 'PUT') { const abs = safe(u.searchParams.get('path')); if (abs === ROOT || (fs.existsSync(abs) && fs.statSync(abs).isDirectory())) throw httpErr(400, 'That path is a folder'); const b = await readBody(req); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, b); return json(res, 200, { ok: true, size: b.length }) }
  if (pn === '/api/fs' && m === 'POST') {
    const b = await readJSON(req), abs = safe(b.path);
    if (abs === ROOT && b.op !== 'mkdir') throw httpErr(400, 'Refusing to modify the workspace root');
    if (b.op === 'mkdir') fs.mkdirSync(abs, { recursive: true });
    else if (b.op === 'delete') fs.rmSync(abs, { recursive: true, force: true });
    else if (b.op === 'rename') { const to = safe(b.to); if (fs.existsSync(to)) throw httpErr(409, 'Target already exists'); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(abs, to) }
    else throw httpErr(400, 'Unknown operation');
    return json(res, 200, { ok: true });
  }
  if (pn === '/api/exec' && m === 'POST') { const p = startExec(await readJSON(req)); return json(res, 200, { id: p.id }) }
  let mt;
  if ((mt = /^\/api\/stream\/(\w+)$/.exec(pn)) && m === 'GET') {
    const p = procs.get(mt[1]); if (!p) throw httpErr(404, 'No such process');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    for (const ev of p.events) sse(res, ev);
    if (p.done) return res.end();
    p.subs.add(res); const ka = setInterval(() => { try { res.write(': ka\n\n') } catch (e) {} }, 15000);
    req.on('close', () => { clearInterval(ka); p.subs.delete(res) }); return;
  }
  if ((mt = /^\/api\/stdin\/(\w+)$/.exec(pn)) && m === 'POST') { const p = procs.get(mt[1]); if (!p || p.done) throw httpErr(404, 'Process is not running'); const b = await readJSON(req); if (b.eof) p.child.stdin.end(); else p.child.stdin.write(String(b.d || '')); return json(res, 200, { ok: true }) }
  if ((mt = /^\/api\/kill\/(\w+)$/.exec(pn)) && m === 'POST') { const p = procs.get(mt[1]); if (p) killProc(p); return json(res, 200, { ok: true }) }
  if (pn === '/api/git/status' && m === 'GET') return json(res, 200, await gitStatus());
  if (pn === '/api/git' && m === 'POST') return json(res, 200, await gitOp(await readJSON(req)));
  if (pn === '/api/git/show' && m === 'GET') {
    const p = String(u.searchParams.get('path') || ''); safe(p); const rev = u.searchParams.get('rev') === 'HEAD' ? 'HEAD:' : ':';
    const r = await git(['show', rev + './' + p.replace(/^\/+/, '')]); return json(res, 200, { text: r.ok ? r.out : '', exists: r.ok });
  }
  throw httpErr(404, 'Unknown endpoint');
}

server.requestTimeout = 0;
server.listen(PORT, HOST, () => {
  const base = `http://localhost:${PORT}/?token=${TOKEN}`;
  console.log(`\n  Pocket Code is running\n  Workspace: ${ROOT}\n\n  Open:  ${base}`);
  if (!LOOP.includes(HOST)) for (const l of Object.values(os.networkInterfaces()).flat()) if (l && l.family === 'IPv4' && !l.internal) console.log(`  Phone: http://${l.address}:${PORT}/?token=${TOKEN}`);
  console.log(`\n  Tools found: ${Object.keys(TOOLS).filter(t => TOOLS[t]).join(', ') || 'none'}`);
  console.log('  This server can run any command as your user (the terminal). Do not expose it to untrusted networks.\n');
});

/* ---------- open as an app window (node server.js --app) ---------- */
function openApp(url) {
  const home = os.homedir(), pf = process.env['ProgramFiles'] || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const cands = process.env.APP_BROWSER ? [process.env.APP_BROWSER] : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']
    : WIN ? [pf + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Google\\Chrome\\Application\\chrome.exe', pf86 + '\\Microsoft\\Edge\\Application\\msedge.exe', pf + '\\Microsoft\\Edge\\Application\\msedge.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
  const profile = path.join(home, '.pocket-code-profile');
  const tryNext = i => {
    if (i >= cands.length) { const o = process.platform === 'darwin' ? ['open', [url]] : WIN ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]; try { spawn(o[0], o[1], { stdio: 'ignore', detached: true }).on('error', () => console.log('  Open this address in your browser: ' + url)).unref() } catch (e) {} return }
    const t0 = Date.now();
    let c; try { c = spawn(cands[i], ['--app=' + url, '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--window-size=1280,820'], { stdio: 'ignore', detached: !WIN }) } catch (e) { return tryNext(i + 1) }
    let failed = false; c.on('error', () => { failed = true; tryNext(i + 1) });
    c.on('exit', () => { if (!failed && !process.env.KEEP && Date.now() - t0 > 3000) { console.log('  App window closed. Shutting down.'); process.exit(0) } });
  };
  tryNext(0);
}
if (process.argv.includes('--app') || process.env.APP === '1') server.once('listening', () => openApp(`http://localhost:${PORT}/?token=${TOKEN}`));
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try: PORT=3001 node server.js` : e.message); process.exit(1) });
