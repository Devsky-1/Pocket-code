/* Vercel serverless function: optional online compiler for browser mode.
   Vercel cannot run gcc, javac, go or rustc, so this forwards the source to a Judge0 server.
   It is OFF until you set RUNNER_URL, for example  RUNNER_URL=https://ce.judge0.com
   Optional: RUNNER_KEY (sent as RUNNER_KEY_HEADER, default X-Auth-Token), RUNNER_TIMEOUT_MS. */
'use strict';
const MAX_SRC = 100 * 1024, MAX_IN = 20 * 1024;
const EXT = { c: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', java: 'java', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', lua: 'lua', pl: 'perl', py: 'python', js: 'javascript' };
const NAME = { c: /^C \(GCC/i, cpp: /^C\+\+ \(GCC/i, java: /^Java \(OpenJDK/i, go: /^Go \(/i, rust: /^Rust \(/i, ruby: /^Ruby \(/i, php: /^PHP \(/i, lua: /^Lua \(/i, perl: /^Perl \(/i, python: /^Python \(3/i, javascript: /^JavaScript \(Node/i };
const FALLBACK = { c: 50, cpp: 54, java: 62, go: 60, rust: 73, ruby: 72, php: 68, lua: 64, perl: 85, python: 71, javascript: 63 };
let langCache = null, langAt = 0;
const hits = new Map();

const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)) };
const headers = () => { const h = { 'Content-Type': 'application/json' }; if (process.env.RUNNER_KEY) h[process.env.RUNNER_KEY_HEADER || 'X-Auth-Token'] = process.env.RUNNER_KEY; return h };

async function langId(base, kind) {
  try {
    if (!langCache || Date.now() - langAt > 6 * 3600e3) { const r = await fetch(base + '/languages', { headers: headers(), signal: AbortSignal.timeout(8000) }); if (r.ok) { langCache = await r.json(); langAt = Date.now() } }
    if (langCache) { const m = langCache.filter(l => NAME[kind] && NAME[kind].test(l.name)).sort((a, b) => b.id - a.id)[0]; if (m) return m.id }
  } catch (e) {}
  return FALLBACK[kind];
}
function sameOrigin(req) {
  const o = req.headers.origin; if (!o) return true;
  try { return new URL(o).host === req.headers.host } catch (e) { return false }
}
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let s = ''; for await (const c of req) { s += c; if (s.length > MAX_SRC + MAX_IN + 4096) throw Object.assign(new Error('Request too large'), { status: 413 }) }
  return JSON.parse(s || '{}');
}

module.exports = async function handler(req, res) {
  const base = String(process.env.RUNNER_URL || '').replace(/\/+$/, '');
  if (req.method === 'GET') return send(res, 200, { ok: !!base, runner: base ? 'judge0' : null });
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!base) return send(res, 503, { error: 'No online compiler is configured on this deployment (set RUNNER_URL).' });
  if (!sameOrigin(req)) return send(res, 403, { error: 'Bad origin' });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x', now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000);
  if (h.length >= 20) return send(res, 429, { error: 'Too many runs. Wait a minute.' }); h.push(now); hits.set(ip, h); if (hits.size > 5000) hits.clear();
  let b; try { b = await body(req) } catch (e) { return send(res, e.status || 400, { error: e.message || 'Bad request' }) }
  const path = String(b.path || ''), code = String(b.code || ''), stdin = String(b.stdin || '');
  const kind = EXT[(path.split('.').pop() || '').toLowerCase()];
  if (!kind || kind === 'python' || kind === 'javascript') return send(res, 400, { error: 'Unsupported file type' });
  if (!code.trim()) return send(res, 400, { error: 'Empty source' });
  if (Buffer.byteLength(code) > MAX_SRC) return send(res, 413, { error: 'Source is larger than 100 KB' });
  if (Buffer.byteLength(stdin) > MAX_IN) return send(res, 413, { error: 'Input is larger than 20 KB' });
  let src = code;
  if (kind === 'java') { const m = /public\s+(?:final\s+|abstract\s+)*(?:class|interface|enum|record)\s+(\w+)/.exec(code); if (m && m[1] !== 'Main') src = code.replace(new RegExp('\\b' + m[1] + '\\b', 'g'), 'Main') }
  try {
    const id = await langId(base, kind);
    const r = await fetch(base + '/submissions?base64_encoded=false&wait=true', { method: 'POST', headers: headers(), body: JSON.stringify({ source_code: src, language_id: id, stdin }), signal: AbortSignal.timeout(Number(process.env.RUNNER_TIMEOUT_MS) || 25000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return send(res, 502, { error: 'Compiler service said: ' + (d.error || r.status) });
    const st = d.status || {};
    send(res, 200, { stdout: d.stdout || '', stderr: d.stderr || '', compile_output: d.compile_output || '', exit_code: d.exit_code == null ? (st.id === 3 ? 0 : null) : d.exit_code, time: d.time, message: d.message || (st.id && st.id !== 3 ? st.description : '') });
  } catch (e) { send(res, 504, { error: e.name === 'TimeoutError' || e.name === 'AbortError' ? 'The compiler service timed out' : 'Could not reach the compiler service: ' + e.message }) }
};
