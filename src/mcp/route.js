'use strict';
// The core side of the globe MCP surface (spec section 3): two authenticated routes that bridge.js hands over to `handle`.
//   GET  /ai/globe/tools   { tools: [ { name, title, description, inputSchema, annotations } ] } for the current switches
//   POST /ai/globe/tool    { name, arguments } -> { status: 'ok' | 'soft_fail' | 'error', untrusted, text }
// The MCP process is not the security boundary, this is. Checks, in this order (bridge.js has already refused a wrong Host with 403):
//   1. mcp.enabled false                          404, empty (the stdio process reads this as "outside access is off")
//   2. any Origin header, even null or localhost  403 (a browser always sends one; the MCP process never does)
//   3. wrong method                               405 (so OPTIONS never gets CORS headers: there are none, on any answer)
//   4. Authorization: Bearer <token>              401, the same body for a missing and a wrong token (timingSafeEqual, length first)
//   POST only: Content-Type application/json 415; token bucket 429; at most 2 running (a timed-out tool keeps its slot until it settles) 429; body <= 4 KB 413, a body not finished in 5 s 408; strict JSON 400
//   5. name in the table (surface.js) for the current tier, else 404 {"error":"tool"}; arguments an object, else 400
//   6. argument screen BEFORE anything runs: an unlisted key, a wrong type or enum, or a home word in `place` (unless mcp.nearMe) is a status 'error' answer
//   7. tool.run(args, { signal }) with NO ctx.turn, aborted at the tool's own timeoutMs or when the caller goes away
// The switches are read from mcp.json at every call. One log line per call: `mcp: <name> <status> <ms> ms`, never the arguments, the result or the token.
const crypto = require('node:crypto');
const { surfaceTool } = require('./surface');
const { toMcpTools } = require('./adapter');
const { checkArgs } = require('../core/tools/args');
const { toResult } = require('../core/tools/result');
const { isHomeWord } = require('../core/globe/area');

const PATH_TOOLS = '/ai/globe/tools';
const PATH_TOOL = '/ai/globe/tool';
const BODY_MAX = 4096;
const HOME_LINE = 'Could not use that place: it means where the user is, and outside clients cannot ask about that.';
const TIMEOUT_LINE = 'Could not finish: that took too long.';
const FAILED_LINE = 'Could not finish: the tool failed.';
const OFFLINE_FOCUS = /^Online lookups are off, so I could not check\./;
const OFFLINE_LINE = 'Could not check: online lookups are off.';

function bucket({ perSec, burst }) {
  let tokens = burst, at = Date.now();
  return () => {
    const t = Date.now();
    tokens = Math.min(burst, tokens + (t - at) / 1000 * perSec); at = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

const plainKey = k => String(k).replace(/[^\w.-]/g, '').slice(0, 30);

/**
 * @param {{ settings: { read(): { enabled: boolean, globeActions: boolean, nearMe: boolean } },
 *           records: Array<any> | (() => Array<any>), log?: (msg: string) => void, token?: string,
 *           rate?: { perSec: number, burst: number }, maxRunning?: number, bodyTimeoutMs?: number }} o
 */
function createMcpRoute({ settings, records, log = () => {}, token = crypto.randomBytes(32).toString('hex'), rate = { perSec: 2, burst: 5 }, maxRunning = 2, bodyTimeoutMs = 5000 }) {
  const expected = Buffer.from(token, 'utf8');
  const take = bucket(rate);
  let running = 0;
  const recordList = () => { try { return (typeof records === 'function' ? records() : records) || []; } catch { return []; } };

  // no CORS header on any answer, ever
  const reply = (res, code, body) => {
    const headers = body === undefined ? { 'Cache-Control': 'no-store' } : { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    res.writeHead(code, headers);
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };

  function authorised(req) {
    const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''));
    if (!m) return false;
    const given = Buffer.from(m[1], 'utf8');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  const screen = (name, args, tool, sw) => {
    const props = tool.inputSchema.properties;
    for (const k of Object.keys(args)) {
      if (!Object.hasOwn(props, k)) return { text: k === 'near_me' ? HOME_LINE : `Could not run ${name}: it has no argument called "${plainKey(k)}".` };
    }
    const checked = checkArgs({ name, params: tool.inputSchema }, args);
    if (!checked.ok) return { text: checked.text };
    if (!sw.nearMe && typeof checked.args.place === 'string' && isHomeWord(checked.args.place)) return { text: HOME_LINE };
    return { args: checked.args };
  };

  // `pin` is called with the tool's own promise: the caller keeps the running slot until that promise settles, even after the timeout answer
  async function runTool(name, args, record, res, pin) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    let timer;
    res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });   // the caller went away: stop the tool
    let out;
    try {
      const limit = Number.isFinite(record.timeoutMs) && record.timeoutMs > 0 ? record.timeoutMs : 30000;
      const timedOut = new Promise(resolve => { timer = setTimeout(() => { ctrl.abort(); resolve('timeout'); }, limit); });
      const running = Promise.resolve().then(() => record.run(args, { signal: ctrl.signal }));
      pin(running);
      const raw = await Promise.race([running, timedOut]);   // no ctx.turn: whats_this reads the live view state
      out = raw === 'timeout' ? { status: 'error', text: TIMEOUT_LINE } : toResult(raw);
      // globe_focus's own offline answer is written for JARVIS's model ("Answer from what you know ..."): an outside client gets the plain soft failure the globe tools use
      if (out.status === 'ok' && OFFLINE_FOCUS.test(String(out.text))) out = { status: 'soft_fail', text: OFFLINE_LINE };
    } catch {
      out = { status: 'error', text: FAILED_LINE };   // never the error's own text
    } finally {
      clearTimeout(timer);
    }
    return { status: out.status === 'ok' || out.status === 'soft_fail' ? out.status : 'error', text: String(out.text ?? ''), ms: Date.now() - t0 };
  }

  function post(req, res, sw) {
    if (!/^application\/json\s*(;.*)?$/i.test(String(req.headers['content-type'] || ''))) { req.resume(); return reply(res, 415, { error: 'type' }); }
    if (!take()) { req.resume(); return reply(res, 429, { error: 'rate' }); }
    if (running >= maxRunning) { req.resume(); return reply(res, 429, { error: 'busy' }); }
    running++;
    let released = false, pinned = false;
    const release = () => { if (!released) { released = true; running--; } };
    res.on('close', () => { if (!pinned) release(); });   // a tool that is running keeps its slot until it settles (see pin)
    const chunks = []; let size = 0, over = false;
    // stalled body: free the slot and answer 408
    const stall = setTimeout(() => { if (over) return; over = true; release(); reply(res, 408, { error: 'timeout' }); req.resume(); }, bodyTimeoutMs);
    stall.unref?.();
    res.on('close', () => clearTimeout(stall));
    req.on('data', d => { if (over) return; size += d.length; if (size > BODY_MAX) { over = true; release(); reply(res, 413, { error: 'size' }); req.resume(); } else chunks.push(d); });
    req.on('error', release);
    req.on('end', async () => {
      clearTimeout(stall);
      if (over) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { release(); return reply(res, 400, { error: 'json' }); }
      try {
        const name = body && typeof body === 'object' ? body.name : undefined;
        const row = surfaceTool(name);
        const record = row ? recordList().find(r => r && r.name === name) : undefined;
        const derived = record && (row.tier === 'read' || sw.globeActions) ? toMcpTools([record], sw)[0] : undefined;
        if (!derived) { release(); return reply(res, 404, { error: 'tool' }); }
        const args = body.arguments === undefined ? {} : body.arguments;
        if (args === null || typeof args !== 'object' || Array.isArray(args)) { release(); return reply(res, 400, { error: 'arguments' }); }

        const t0 = Date.now();
        const s = screen(name, args, derived, sw);
        let answer;
        if (s.text) answer = { status: 'error', text: s.text, ms: Date.now() - t0 };
        else answer = await runTool(name, s.args, record, res, p => { pinned = true; p.then(release, release); });
        log(`mcp: ${name} ${answer.status} ${answer.ms} ms`);
        reply(res, 200, { status: answer.status, untrusted: row.untrusted, text: answer.text });
      } catch {
        reply(res, 500, { error: 'failed' });
      } finally {
        if (!pinned) release();
      }
    });
  }

  function handle(req, res) {
    try {
      const url = req.url.split('?')[0];
      const sw = settings.read();
      if (!sw.enabled) { req.resume(); return reply(res, 404); }
      if (req.headers.origin !== undefined) { req.resume(); return reply(res, 403, { error: 'origin' }); }
      if (req.method !== (url === PATH_TOOLS ? 'GET' : 'POST')) { req.resume(); return reply(res, 405); }
      if (!authorised(req)) { req.resume(); return reply(res, 401, { error: 'auth' }); }
      if (url === PATH_TOOLS) return reply(res, 200, { tools: toMcpTools(recordList(), sw) });
      return post(req, res, sw);
    } catch {
      if (!res.headersSent) reply(res, 500, { error: 'failed' });
    }
  }

  return { token, handle, owns: url => url === PATH_TOOLS || url === PATH_TOOL };
}

module.exports = { createMcpRoute, PATH_TOOLS, PATH_TOOL };
