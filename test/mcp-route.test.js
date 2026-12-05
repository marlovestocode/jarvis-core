// Plan 24 Task 3: the core side of the globe MCP surface (src/mcp/route.js behind src/core/bridge.js).
// Spec: docs/specs/2026-12-01-globe-mcp.md sections 1 to 3 and 8. A real bridge on a free port, real tool records (stub feeds from the globe fixtures),
// spy records where a test must see that nothing ran.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startBridge } = require('../src/core/bridge');
const { createBus } = require('../src/core/bus');
const { createMcpRoute } = require('../src/mcp/route');
const { createMcpRecords } = require('../src/mcp/tools');
const { TOOL_NAMES } = require('../src/mcp/surface');
const { createGlobeTools } = require('../src/core/tools/globe');
const { REMOTE_TOOL_NAMES } = require('../src/core/tools/registry');
const { createPolicy } = require('../src/core/net/policy');
const { createFetcher } = require('../src/core/net/fetcher');
const { DEFAULTS } = require('../src/core/config');
const { realTools } = require('./helpers/tool-deps');

const FX = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'globe', `${n}.json`), 'utf8'));
const HOME = { lat: 30.5, lon: -97.4 };
const FIXTURE_NOW = FX('flights').t + 1000;
const READ = ['globe_count', 'globe_list', 'globe_followup', 'globe_whats_this', 'globe_launches'];
const ACTION = ['globe_focus', 'globe_track', 'globe_filter_flights'];

function freePort() { return new Promise(res => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }

function stubBridges() {
  const bodies = { '/flights': FX('flights'), '/ships': FX('ships'), '/world': FX('world') };
  return { get: async (name, p) => (Object.hasOwn(bodies, p) ? { ok: true, body: bodies[p] } : { ok: false, reason: 'path not allowed' }) };
}
function stubDeps(o = {}) {
  const config = { ...DEFAULTS, location: { ...DEFAULTS.location, ...HOME }, ...(o.online === false ? { online: { ...DEFAULTS.online, enabled: false } } : {}) };
  const bus = createBus(), events = [];
  bus.on('globe', e => events.push(e));
  return { localBridges: stubBridges(), fetcher: o.fetcher || { getJson: async () => ({ data: { results: [] } }) }, getConfig: () => config, bus, events, wallpaperClients: () => 1, now: () => FIXTURE_NOW, kiwix: { available: () => false, info: async () => ({}) }, viewState: null };
}

// records with the real schemas and descriptions, but a run that only records the call; plus names that must never be reachable
function spyRecords(calls, extra = []) {
  const real = createMcpRecords(stubDeps());
  const spied = real.map(r => ({ ...r, run: async (args, ctx) => { calls.push({ name: r.name, args, ctx }); return `ran ${r.name}`; } }));
  const never = ['memory_list', 'recall_chats', 'files_read', 'pc_open', 'stockman_state', 'self_config', 'lookup_knowledge', 'radio_play', 'radio_stop']
    .map(name => ({ name, description: 'x', params: { type: 'object', properties: {} }, run: async () => { calls.push({ name }); return 'LEAK'; } }));
  return [...spied, ...never, ...extra];
}

function raw(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, resp => {
      let text = '';
      resp.on('data', d => { text += d; });
      resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body: text }));
    });
    r.on('error', rej);
    r.end(body);
  });
}

async function boot({ sw = {}, records, rate = { perSec: 1000, burst: 1000 }, maxRunning, hook = true, token } = {}) {
  const state = { enabled: true, globeActions: false, nearMe: false, ...sw };
  const logs = [];
  const route = createMcpRoute({ settings: { read: () => ({ ...state }) }, records: records || (() => spyRecords([])), log: l => logs.push(l), rate, maxRunning, token });
  const bus = createBus();
  const p = await freePort();
  const br = await startBridge({ bus, version: 't', ports: [p], mcp: hook ? route : null });
  const auth = { Authorization: `Bearer ${route.token}` };
  const list = (extra = {}) => raw(br.port, { path: '/ai/globe/tools', headers: { ...auth, ...extra } });
  const post = (payload, headers = {}) => raw(br.port, { method: 'POST', path: '/ai/globe/tool', headers: { ...auth, 'Content-Type': 'application/json', ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  const call = async (name, args, headers) => { const r = await post({ name, arguments: args }, headers); return { ...r, json: r.body ? JSON.parse(r.body) : null }; };
  return { state, logs, route, br, bus, auth, list, post, call, port: br.port, close: () => br.close() };
}
const withBoot = async (opts, fn) => { const b = await boot(opts); try { await fn(b); } finally { await b.close(); } };

// ---- the gate ----
test('gate: switched off (the default), both routes are 404 with an empty body, with or without the token or an Origin; no hook is the same for GET', async () => {
  await withBoot({ sw: { enabled: false } }, async b => {
    for (const headers of [{}, b.auth, { ...b.auth, Origin: 'http://localhost:5179' }, { Origin: 'null' }]) {
      const g = await raw(b.port, { path: '/ai/globe/tools', headers });
      assert.deepEqual([g.status, g.body], [404, ''], JSON.stringify(headers));
      const p = await raw(b.port, { method: 'POST', path: '/ai/globe/tool', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
      assert.deepEqual([p.status, p.body], [404, '']);
    }
  });
  await withBoot({ hook: false }, async b => {
    assert.equal((await raw(b.port, { path: '/ai/globe/tools', headers: b.auth })).status, 404);
    assert.equal((await raw(b.port, { method: 'POST', path: '/ai/globe/tool', headers: b.auth, body: '{}' })).status, 405, 'a core without the hook has nothing here');
  });
});

test('gate: a wrong Host header is 403', async () => {
  await withBoot({}, async b => {
    for (const host of ['evil.example', 'evil.example:80', `127.0.0.1:${b.port + 1}`]) {
      assert.equal((await raw(b.port, { path: '/ai/globe/tools', headers: { ...b.auth, Host: host } })).status, 403, host);
    }
    assert.equal((await raw(b.port, { path: '/ai/globe/tools', headers: { ...b.auth, Host: `localhost:${b.port}` } })).status, 200);
  });
});

test('gate: EVERY Origin is 403 even with the right token, on both routes', async () => {
  await withBoot({}, async b => {
    for (const o of ['null', 'file://', 'http://localhost:5179', `http://127.0.0.1:${b.port}`, `http://localhost:${b.port}`, 'https://evil.example', '']) {
      const g = await raw(b.port, { path: '/ai/globe/tools', headers: { ...b.auth, Origin: o } });
      assert.equal(g.status, 403, `GET Origin ${JSON.stringify(o)}`);
      const p = await b.post({ name: 'globe_count', arguments: { layer: 'flights' } }, { Origin: o });
      assert.equal(p.status, 403, `POST Origin ${JSON.stringify(o)}`);
      assert.ok(!Object.keys(g.headers).some(h => h.startsWith('access-control')), 'no CORS header');
    }
  });
});

test('gate: a missing, wrong, short, long or odd token is 401 with the same body; nothing throws', async () => {
  await withBoot({}, async b => {
    const bodies = new Set();
    for (const authorization of [undefined, '', 'Bearer', 'Bearer ', `Bearer ${'0'.repeat(64)}`, 'Bearer short', `Bearer ${b.route.token}x`, `Bearer ${b.route.token.slice(1)}`, `bearer ${b.route.token}`, `Basic ${b.route.token}`, b.route.token, `Bearer ${'é'.repeat(40)}`, `Bearer ${'a'.repeat(5000)}`]) {
      const r = await raw(b.port, { path: '/ai/globe/tools', headers: authorization === undefined ? {} : { Authorization: authorization } });
      assert.equal(r.status, 401, String(authorization).slice(0, 30));
      bodies.add(r.body);
      const p = await b.post({ name: 'globe_count', arguments: { layer: 'flights' } }, { Authorization: authorization ?? '' });
      assert.equal(p.status, 401);
      bodies.add(p.body);
    }
    assert.equal(bodies.size, 1, 'one identical body for every refusal');
    assert.equal((await b.list()).status, 200, 'the right token works');
  });
});

test('gate: methods and types: OPTIONS 405 with no CORS header, the wrong verb on each path 405, text/plain 415, over 4 KB 413, bad JSON 400, rate 429', async () => {
  await withBoot({ rate: { perSec: 0.0001, burst: 8 } }, async b => {
    const opt = await raw(b.port, { method: 'OPTIONS', path: '/ai/globe/tool', headers: b.auth });
    assert.equal(opt.status, 405);
    assert.ok(!Object.keys(opt.headers).some(h => h.startsWith('access-control')));
    assert.equal((await raw(b.port, { method: 'OPTIONS', path: '/ai/globe/tools', headers: b.auth })).status, 405);
    assert.equal((await raw(b.port, { path: '/ai/globe/tool', headers: b.auth })).status, 405);
    assert.equal((await raw(b.port, { method: 'POST', path: '/ai/globe/tools', headers: { ...b.auth, 'Content-Type': 'application/json' }, body: '{}' })).status, 405);
    assert.equal((await raw(b.port, { method: 'DELETE', path: '/ai/globe/tool', headers: b.auth })).status, 405);
    assert.equal((await raw(b.port, { method: 'POST', path: '/ai/globe/tool', headers: { ...b.auth, 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await raw(b.port, { method: 'POST', path: '/ai/globe/tool', headers: b.auth, body: '{}' })).status, 415, 'no content type at all');
    assert.equal((await raw(b.port, { method: 'POST', path: '/ai/globe/tool', headers: { ...b.auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' })).status, 415);
    assert.equal((await b.post(JSON.stringify({ name: 'globe_count', arguments: { place: 'x'.repeat(5000) } }))).status, 413);
    assert.equal((await b.post('{ nope')).status, 400);
    assert.equal((await b.post('null')).status, 404, 'a body with no name is no tool');
    assert.equal((await b.post(JSON.stringify({ name: 'globe_count', arguments: [] }))).status, 400);
    assert.equal((await b.post(JSON.stringify({ name: 'globe_count', arguments: 'x' }))).status, 400);
  });
  await withBoot({ rate: { perSec: 0.0001, burst: 3 } }, async b => {
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await b.post({ name: 'globe_count', arguments: { layer: 'flights' } })).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  });
});

test('gate: at most two calls run at once; a third is 429 until one finishes', async () => {
  const gates = [];
  const slow = { name: 'globe_launches', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, timeoutMs: 5000, run: () => new Promise(res => gates.push(res)) };
  await withBoot({ records: [slow], rate: { perSec: 100, burst: 100 } }, async b => {
    const one = b.call('globe_launches', {}), two = b.call('globe_launches', {});
    while (gates.length < 2) await new Promise(r => setTimeout(r, 5));
    const three = await b.call('globe_launches', {});
    assert.equal(three.status, 429);
    gates.forEach(g => g('Next launch: none.'));
    assert.equal((await one).json.status, 'ok');
    assert.equal((await two).json.status, 'ok');
    const again = b.call('globe_launches', {});
    while (gates.length < 3) await new Promise(r => setTimeout(r, 5));
    gates[2]('x');
    assert.equal((await again).status, 200);
  });
});

// ---- the allowlist ----
test('allowlist: the list is the read five with the switches off, plus the three actions with globeActions; in table order', async () => {
  await withBoot({}, async b => {
    const l = JSON.parse((await b.list()).body);
    assert.deepEqual(l.tools.map(t => t.name), READ);
    for (const t of l.tools) assert.deepEqual(Object.keys(t).sort(), ['annotations', 'description', 'inputSchema', 'name', 'title']);
    b.state.globeActions = true;
    assert.deepEqual(JSON.parse((await b.list()).body).tools.map(t => t.name), [...READ, ...ACTION]);
    b.state.enabled = false;
    assert.equal((await b.list()).status, 404);
  });
});

test('allowlist: against the real catalog only the eight are reachable; every other tool name is 404 {"error":"tool"} with a valid token and everything on', async () => {
  const catalog = realTools(['globe_count']).length ? (() => { const { loadGroups, buildCatalog } = require('../src/core/skills'); const { toolDeps } = require('./helpers/tool-deps'); return buildCatalog(loadGroups(toolDeps())).tools; })() : [];
  const names = catalog.map(t => t.name);
  assert.ok(names.length > 100, `a real catalog (${names.length} tools)`);
  for (const n of ['memory_list', 'recall_chats', 'lookup_knowledge', 'radio_play', 'radio_stop', 'self_config']) assert.ok(names.includes(n), n);
  assert.ok(names.includes('file_info') && names.includes('memory_about') && names.some(n => n.startsWith('stockman_')));
  await withBoot({ sw: { globeActions: true, nearMe: true }, records: catalog, rate: { perSec: 1000, burst: 1000 }, maxRunning: 50 }, async b => {
    assert.deepEqual(JSON.parse((await b.list()).body).tools.map(t => t.name), [...READ, ...ACTION]);
    for (const n of names.filter(x => !TOOL_NAMES.includes(x))) {
      const r = await b.call(n, {});
      assert.deepEqual([r.status, r.body], [404, '{"error":"tool"}'], n);
    }
    for (const n of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '', ' globe_count', 'GLOBE_COUNT', 'globe_count\u0000']) assert.equal((await b.call(n, {})).status, 404, JSON.stringify(n));
    for (const bad of [5, null, ['globe_count'], { a: 1 }, true]) assert.equal((await b.post({ name: bad, arguments: {} })).status, 404);
    assert.equal((await b.post('{"__proto__":{"name":"globe_count"}}')).status, 404, 'a name inherited through __proto__ is no name');
  });
});

test('allowlist: no other record runs, even when core has one of that name (spies), and REMOTE_TOOLS holds none of the eight', async () => {
  const calls = [];
  await withBoot({ sw: { globeActions: true, nearMe: true }, records: spyRecords(calls) }, async b => {
    for (const n of ['memory_list', 'recall_chats', 'files_read', 'pc_open', 'stockman_state', 'self_config', 'lookup_knowledge', 'radio_play', 'radio_stop']) {
      assert.equal((await b.call(n, {})).status, 404, n);
    }
    assert.deepEqual(calls, []);
    const ok = await b.call('globe_count', { layer: 'flights' });
    assert.equal(ok.json.text, 'ran globe_count');
    assert.deepEqual(calls.map(c => c.name), ['globe_count']);
  });
  for (const n of TOOL_NAMES) assert.ok(!REMOTE_TOOL_NAMES.includes(n), `${n} is not a remote (Discord) tool`);
});

test('allowlist: with globeActions off the three action names are 404 {"error":"tool"} and nothing runs; flipping a switch applies at the next call', async () => {
  const calls = [];
  await withBoot({ records: spyRecords(calls) }, async b => {
    for (const n of ACTION) assert.deepEqual([(await b.call(n, {})).status, (await b.call(n, {})).body], [404, '{"error":"tool"}'], n);
    assert.deepEqual(calls, []);
    b.state.globeActions = true;
    assert.equal((await b.call('globe_track', {})).json.text, 'ran globe_track');
    assert.equal((await b.call('globe_focus', { action: 'zoom_in' })).json.text, 'ran globe_focus');
    b.state.globeActions = false;
    assert.equal((await b.call('globe_track', {})).status, 404, 'off again at once');
    // nearMe the same
    assert.match((await b.call('globe_count', { layer: 'flights', place: 'near me' })).json.text, /outside clients cannot/);
    b.state.nearMe = true;
    assert.equal((await b.call('globe_count', { layer: 'flights', place: 'near me' })).json.text, 'ran globe_count');
  });
});

// ---- the argument screen ----
test('screen: an unlisted key is an error and the tool does not run (near_me, show, when, time_mode, speed, __proto__, anything)', async () => {
  const calls = [];
  await withBoot({ records: spyRecords(calls) , rate: { perSec: 1000, burst: 1000 } }, async b => {
    const bad = [['globe_count', { layer: 'flights', near_me: true }], ['globe_list', { layer: 'flights', show: true }], ['globe_followup', { refine: 'closest', show: true }], ['globe_count', { layer: 'flights', zzz: 1 }]];
    for (const [name, args] of bad) {
      const r = await b.call(name, args);
      assert.equal(r.status, 200);
      assert.equal(r.json.status, 'error', JSON.stringify(args));
      assert.match(r.json.text, /^Could not/);
    }
    b.state.globeActions = true;
    for (const args of [{ place: 'Tokyo', when: '2100' }, { place: 'Tokyo', time_mode: 'run' }, { action: 'zoom_in', speed: 5 }, { action: 'time' }]) {
      const r = await b.call('globe_focus', args);
      assert.equal(r.json.status, 'error', JSON.stringify(args));
    }
    const proto = await b.post('{"name":"globe_count","arguments":{"layer":"flights","__proto__":{"near_me":true}}}');
    assert.equal(JSON.parse(proto.body).status, 'error');
    assert.deepEqual(calls, [], 'no tool ran');
    assert.equal((await b.call('globe_count', { layer: 'flights', near_me: true })).json.text.includes('near_me'), false, 'the answer does not teach the field');
  });
});

test('screen: the home words in place are refused while nearMe is off (any case, spacing, marks) and accepted when it is on; a real place always passes', async () => {
  const calls = [];
  await withBoot({ records: spyRecords(calls), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const words = ['Home', ' here ', 'NEAR ME', 'my area', 'Nearby', 'local', 'overhead', 'my location', '', '   ', 'near-me', 'Home!', 'the home'];
    for (const place of words) {
      const r = await b.call('globe_list', { layer: 'flights', place });
      assert.equal(r.json.status, 'error', JSON.stringify(place));
      assert.match(r.json.text, /outside clients cannot ask/);
    }
    assert.deepEqual(calls, []);
    for (const place of ['Texas', 'Houston', 'Gulf of Mexico', 'homestead']) assert.equal((await b.call('globe_list', { layer: 'flights', place })).json.status, 'ok', place);
    b.state.nearMe = true;
    for (const place of ['Home', ' here ', 'NEAR ME']) assert.equal((await b.call('globe_list', { layer: 'flights', place })).json.status, 'ok', place);
    assert.equal((await b.call('globe_list', { layer: 'flights', near_me: true })).json.status, 'ok');
    b.state.nearMe = false; b.state.globeActions = true;
    assert.equal((await b.call('globe_focus', { place: 'home' })).json.status, 'error', 'globe_focus too');
    assert.equal((await b.call('globe_focus', { action: 'home' })).json.status, 'ok', 'the action home just moves the camera');
  });
});

test('screen: a wrong type, enum or missing required field is an error line and the tool does not run', async () => {
  const calls = [];
  await withBoot({ records: spyRecords(calls) }, async b => {
    for (const args of [{ layer: 'weather' }, { layer: 5 }, {}, { layer: 'flights', place: 7 }, { layer: 'flights', radius_mi: 'far' }]) {
      const r = await b.call('globe_count', args);
      assert.equal(r.json.status, 'error', JSON.stringify(args));
      assert.match(r.json.text, /was not run/);
    }
    assert.deepEqual(calls, []);
    assert.equal((await b.call('globe_launches', { when: 'tomorrow' })).json.status, 'error');
    assert.equal((await b.call('globe_whats_this', { about: 'everything' })).json.status, 'error');
  });
});

// ---- what comes back ----
test('answer: shape { status, untrusted, text }; untrusted for the read five, trusted for the actions; the SOURCE DATA wrapper is kept', async () => {
  await withBoot({ sw: { globeActions: true }, records: createMcpRecords(stubDeps()), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const r = await b.call('globe_count', { layer: 'flights', place: 'Texas' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/json');
    assert.deepEqual(Object.keys(r.json).sort(), ['status', 'text', 'untrusted']);
    assert.equal(r.json.untrusted, true);
    assert.equal(r.json.status, 'ok');
    assert.match(r.json.text, /^SOURCE DATA \(/);
    assert.ok(r.json.text.endsWith('\n"""'));
    const z = await b.call('globe_focus', { action: 'zoom_in' });
    assert.deepEqual([z.json.status, z.json.untrusted], ['ok', true], 'globe_focus carries geocoder place names');
    assert.equal(z.json.text, 'The globe is zooming in.');
    const t = await b.call('globe_filter_flights', { clear: true });
    assert.equal(t.json.untrusted, false);
    assert.ok(!Object.keys(r.headers).some(h => h.startsWith('access-control')));
  });
});

test('answer: a tool that says "Could not ..." is soft_fail; a tool that throws is status error (never a dropped connection, never its message)', async () => {
  const soft = { name: 'globe_launches', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, run: async () => 'Could not read the launch list.' };
  const boom = { name: 'globe_whats_this', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, run: async () => { throw new Error('SECRET C:\\Users\\x\\file'); } };
  const bad = { name: 'globe_followup', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, run: () => { throw new Error('sync SECRET'); } };
  await withBoot({ records: [soft, boom, bad], rate: { perSec: 1000, burst: 1000 } }, async b => {
    assert.equal((await b.call('globe_launches', {})).json.status, 'soft_fail');
    for (const n of ['globe_whats_this', 'globe_followup']) {
      const r = await b.call(n, {});
      assert.equal(r.status, 200);
      assert.equal(r.json.status, 'error');
      assert.ok(!r.body.includes('SECRET'), 'no error text');
    }
  });
});

test('behaviour: whats_this is called with no turn (the live view state) and an AbortSignal; the tool is aborted at its own timeoutMs; a caller that goes away aborts it', async () => {
  let seen = null;
  const spy = { name: 'globe_whats_this', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, run: async (args, ctx) => { seen = ctx; return 'ok'; } };
  let sig = null;
  const hang = { name: 'globe_launches', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, timeoutMs: 80, run: (args, ctx) => { sig = ctx.signal; return new Promise(() => {}); } };
  let sig2 = null;
  const lingers = { name: 'globe_count', description: 'x', params: { type: 'object', properties: { layer: { type: 'string' } }, additionalProperties: false }, timeoutMs: 5000, run: (args, ctx) => { sig2 = ctx.signal; return new Promise(() => {}); } };
  await withBoot({ records: [spy, hang, lingers], rate: { perSec: 1000, burst: 1000 } }, async b => {
    await b.call('globe_whats_this', {});
    assert.ok(seen.signal instanceof AbortSignal);
    assert.equal(seen.turn, undefined);
    assert.equal(seen.globe, undefined, 'no turn snapshot: the tool reads the live state');
    const r = await b.call('globe_launches', {});
    assert.equal(r.json.status, 'error');
    assert.match(r.json.text, /took too long/);
    assert.equal(sig.aborted, true);
    await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: b.port, method: 'POST', path: '/ai/globe/tool', headers: { ...b.auth, 'Content-Type': 'application/json' } });
      req.on('error', () => {});
      req.end(JSON.stringify({ name: 'globe_count', arguments: { layer: 'flights' } }));
      const t0 = Date.now();
      (function wait() { if (sig2) { req.destroy(); resolve(); } else if (Date.now() - t0 > 3000) reject(new Error('never started')); else setTimeout(wait, 10); })();
    });
    await new Promise(r => setTimeout(r, 100));
    assert.equal(sig2.aborted, true, 'the tool was aborted when the caller left');
  });
});

test('behaviour: with online.enabled false the globe tools say so, and globe_focus makes no request and moves nothing', async () => {
  let fetched = 0;
  const cfg = () => ({ ...DEFAULTS, online: { ...DEFAULTS.online, enabled: false } });
  const fetcher = createFetcher({ policy: createPolicy(cfg), bus: createBus(), cacheDir: path.join(require('node:os').tmpdir(), 'mcp-route-cache'), fetch: async () => { fetched++; throw new Error('must not be called'); } });
  const deps = stubDeps({ online: false, fetcher });
  await withBoot({ sw: { globeActions: true }, records: createMcpRecords(deps), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const c = await b.call('globe_count', { layer: 'flights' });
    assert.equal(c.json.status, 'soft_fail');
    assert.match(c.json.text, /online lookups are off/);
    const f = await b.call('globe_focus', { place: 'Tokyo' });
    assert.notEqual(f.json.status, 'ok', f.json.text);
    assert.match(f.json.text, /off|could not|not live/i);
    assert.equal(fetched, 0);
    assert.deepEqual(deps.events.filter(e => e.op === 'focus'), [], 'nothing was sent to the globe');
  });
});

test('behaviour: an action with no wallpaper connected returns the tool\'s own "did NOT" line', async () => {
  const deps = { ...stubDeps(), wallpaperClients: () => 0 };
  await withBoot({ sw: { globeActions: true }, records: createMcpRecords(deps) }, async b => {
    const r = await b.call('globe_focus', { action: 'zoom_in' });
    assert.match(r.json.text, /did NOT move/);
  });
});

// ---- home ----
test('home: with a home inside the fake view and feeds, no read tool result has the home coordinates, and none says "of home" while nearMe is off', async () => {
  await withBoot({ records: createMcpRecords(stubDeps()), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const asks = [['globe_count', { layer: 'flights' }], ['globe_count', { layer: 'flights', place: 'Texas' }], ['globe_count', { layer: 'ships', place: 'Gulf of Mexico' }], ['globe_list', { layer: 'flights', place: 'Texas', limit: 10 }],
      ['globe_list', { layer: 'ships', place: 'Texas' }], ['globe_followup', { refine: 'closest' }], ['globe_followup', { refine: 'highest' }], ['globe_whats_this', {}], ['globe_whats_this', { about: 'view' }], ['globe_launches', {}], ['globe_launches', { when: 'week' }]];
    for (const [name, args] of asks) {
      const r = await b.call(name, args);
      assert.equal(r.status, 200, name);
      const t = r.json.text;
      assert.ok(!/30\.5|97\.4|-97\.|30\.50/.test(t.replace(/\d+\.\d+\s*(?:ft|kt|mi)/g, '')), `${name} ${JSON.stringify(args)}: ${t.slice(0, 200)}`);
      assert.ok(!/of home|near home|your home/i.test(t), `${name}: ${t.slice(0, 200)}`);
    }
  });
});

test('home: with nearMe on a near-me list is allowed and says "of home" once, as by voice', async () => {
  await withBoot({ sw: { nearMe: true }, records: createMcpRecords(stubDeps()), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const r = await b.call('globe_list', { layer: 'flights', near_me: true });
    assert.equal(r.json.status, 'ok');
    assert.match(r.json.text, /of home/);
    assert.ok(!/30\.5|97\.4/.test(r.json.text));
  });
});

// ---- isolation ----
test('isolation: the voice follow-up memory and the MCP one do not see each other, in both directions', async () => {
  const deps = stubDeps();
  const voice = createGlobeTools({ localBridges: deps.localBridges, fetcher: deps.fetcher, getConfig: deps.getConfig, bus: deps.bus, wallpaperClients: deps.wallpaperClients, now: deps.now });
  const voiceList = voice.find(t => t.name === 'globe_list'), voiceFollow = voice.find(t => t.name === 'globe_followup');
  await withBoot({ sw: { nearMe: true }, records: createMcpRecords(deps), rate: { perSec: 1000, burst: 1000 } }, async b => {
    const first = await voiceList.run({ layer: 'flights', near_me: true }, {});
    assert.match(String(first.text ?? first), /of home/, 'the voice list is about home');
    const f1 = await b.call('globe_followup', { refine: 'closest' });
    assert.equal(f1.json.status, 'soft_fail');
    assert.match(f1.json.text, /don't have a recent list/);
    // the other way
    const l = await b.call('globe_list', { layer: 'flights', place: 'Texas' });
    assert.equal(l.json.status, 'ok');
    const fv = await voiceFollow.run({ refine: 'closest' }, {});
    assert.ok(!/Texas/.test(String(fv.text ?? fv)) || /recent list/.test(String(fv.text ?? fv)));
    assert.match(String(fv.text ?? fv), /of home|recent list/);
    // and over MCP the follow-up finds its own list
    const f2 = await b.call('globe_followup', { refine: 'highest' });
    assert.equal(f2.json.status, 'ok');
  });
});

// ---- the token and the log ----
test('token: new at each route, 64 hex; one log line per call with name, status and ms and nothing else; the token is in no answer, log line or stream frame', async () => {
  const a = createMcpRoute({ settings: { read: () => ({ enabled: true }) }, records: [] }), c = createMcpRoute({ settings: { read: () => ({ enabled: true }) }, records: [] });
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.notEqual(a.token, c.token);
  const spy = { name: 'globe_count', description: 'x', params: { type: 'object', properties: { layer: { type: 'string' }, place: { type: 'string' } }, additionalProperties: false }, run: async () => 'RESULTWORDXYZ' };
  await withBoot({ records: [spy] }, async b => {
    const frames = await new Promise(res => {
      let text = '';
      const r = http.get({ host: '127.0.0.1', port: b.port, path: '/ai/stream' }, resp => { resp.on('data', d => { text += d; }); });
      r.on('error', () => {});
      setTimeout(async () => {
        const bodies = [];
        bodies.push((await b.call('globe_count', { layer: 'flights', place: 'Zanzibarquux' })).body);
        bodies.push((await b.call('globe_count', { layer: 'flights', place: 'Zanzibarquux', bogus: 1 })).body);
        bodies.push((await b.post('{bad')).body, (await raw(b.port, { path: '/ai/globe/tools', headers: { Authorization: 'Bearer wrong' } })).body);
        b.bus.emit('log', { level: 'info', text: 'x' });
        setTimeout(() => { r.destroy(); res({ text, bodies }); }, 100);
      }, 100);
    });
    assert.deepEqual(b.logs.length, 2, 'one line per call that reached a tool name');
    assert.match(b.logs[0], /^mcp: globe_count ok \d+ ms$/);
    assert.match(b.logs[1], /^mcp: globe_count error \d+ ms$/);
    for (const s of [...b.logs, frames.text, ...frames.bodies]) assert.ok(!s.includes(b.route.token), 'token leaked');
    for (const s of b.logs) { assert.ok(!/Zanzibarquux|RESULTWORDXYZ|bogus/.test(s), s); }
  });
});

// ---- the bridge keeps its other routes ----
test('bridge: the other routes are untouched by the hook (hello, the old origin rule on /ai/globe/state)', async () => {
  await withBoot({}, async b => {
    const hello = await raw(b.port, { path: '/ai/hello' });
    assert.deepEqual(JSON.parse(hello.body), { app: 'jarvis-core', version: 't' });
    assert.equal((await raw(b.port, { path: '/ai/hello', headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await raw(b.port, { path: '/ai/globe/other', headers: b.auth })).status, 404);
    assert.equal((await raw(b.port, { path: '/ai/globe/tools/', headers: b.auth })).status, 404, 'exact paths only');
  });
});

// ---- the two halves together: the real stdio process against the real route ----
test('end to end: the stdio process lists and calls through the link file, and its action-off, access-off and refused lines match what core answers', async () => {
  const os = require('node:os');
  const { spawn } = require('node:child_process');
  const { writeLink } = require('../src/mcp/link');
  const { LINES } = require('../src/mcp/globe-mcp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-e2e-'));
  const b = await boot({ records: createMcpRecords(stubDeps()) });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'globe-mcp.js')], { env: { ...process.env, JARVIS_DATA_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', d => { out += d; });
  child.stderr.setEncoding('utf8').on('data', d => { err += d; });
  const ask = async (msg, id) => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...msg })}\n`); for (let i = 0; i < 400; i++) { const hit = out.split('\n').filter(Boolean).map(l => JSON.parse(l)).find(m => m.id === id); if (hit) return hit; await new Promise(r => setTimeout(r, 15)); } throw new Error('no answer'); };
  try {
    writeLink(dir, { port: b.port, token: b.route.token });
    await ask({ method: 'initialize', params: { protocolVersion: '2025-11-25' } }, 1);
    const l = await ask({ method: 'tools/list' }, 2);
    assert.deepEqual(l.result.tools.map(t => t.name), READ);
    const c = await ask({ method: 'tools/call', params: { name: 'globe_count', arguments: { layer: 'flights', place: 'Texas' } } }, 3);
    assert.equal(c.result.isError, false);
    assert.match(c.result.content[0].text, /^SOURCE DATA \(/);
    assert.equal(c.result._meta['jarvis/untrusted'], true);
    const bad = await ask({ method: 'tools/call', params: { name: 'globe_count', arguments: { layer: 'flights', place: 'home' } } }, 4);
    assert.equal(bad.result.isError, true);
    assert.match(bad.result.content[0].text, /outside clients cannot ask/);
    assert.equal((await ask({ method: 'tools/call', params: { name: 'globe_focus', arguments: { action: 'zoom_in' } } }, 5)).result.content[0].text, LINES.actionOff);
    b.state.globeActions = true;
    const act = await ask({ method: 'tools/call', params: { name: 'globe_focus', arguments: { action: 'zoom_in' } } }, 6);
    assert.equal(act.result.isError, false);
    assert.equal(act.result.content[0].text, 'The globe is zooming in.');
    b.state.enabled = false;
    assert.equal((await ask({ method: 'tools/call', params: { name: 'globe_count', arguments: { layer: 'flights' } } }, 7)).result.content[0].text, LINES.accessOff);
    b.state.enabled = true;
    writeLink(dir, { port: b.port, token: 'f'.repeat(64) });
    assert.equal((await ask({ method: 'tools/call', params: { name: 'globe_count', arguments: { layer: 'flights' } } }, 8)).result.content[0].text, LINES.refused);
    assert.ok(!out.includes(b.route.token) && !err.includes(b.route.token));
  } finally {
    child.stdin.end();
    await new Promise(r => child.on('close', r));
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('limits: a tool that outlives its timeout keeps its slot until it settles, so slow tools cannot exceed the cap', async () => {
  let finish;
  const slow = { name: 'globe_launches', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, timeoutMs: 50, run: () => new Promise(res => { finish = res; }) };
  const fast = { name: 'globe_whats_this', description: 'x', params: { type: 'object', properties: {}, additionalProperties: false }, run: async () => 'ok' };
  await withBoot({ records: [slow, fast], maxRunning: 1 }, async b => {
    const r = await b.call('globe_launches', {});
    assert.match(r.json.text, /took too long/, 'the caller got the timeout answer');
    const busy = await b.call('globe_whats_this', {});
    assert.equal(busy.status, 429, 'the timed-out tool still holds the only slot');
    assert.deepEqual(busy.json, { error: 'busy' });
    finish('late');
    await new Promise(res => setTimeout(res, 30));
    assert.equal((await b.call('globe_whats_this', {})).status, 200, 'the slot is back once the tool settled');
  });
});

test('limits: a client that stalls its body gets 408 after bodyTimeoutMs and frees its slot', async () => {
  const state = { enabled: true, globeActions: false, nearMe: false };
  const route = createMcpRoute({ settings: { read: () => ({ ...state }) }, records: () => spyRecords([]), rate: { perSec: 1000, burst: 1000 }, maxRunning: 1, bodyTimeoutMs: 100 });
  const br = await startBridge({ bus: createBus(), version: 't', ports: [await freePort()], mcp: route });
  try {
    const auth = { Authorization: `Bearer ${route.token}` };
    const stalled = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: br.port, method: 'POST', path: '/ai/globe/tool', headers: { ...auth, 'Content-Type': 'application/json', 'Content-Length': '50' } }, resp => { resp.resume(); resp.on('end', () => resolve(resp.statusCode)); });
      req.on('error', reject);
      req.write('{"name":');   // never finished
      setTimeout(() => reject(new Error('no answer')), 2000).unref();
    });
    assert.equal(stalled, 408);
    const ok = await raw(br.port, { method: 'POST', path: '/ai/globe/tool', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'globe_launches', arguments: {} }) });
    assert.equal(ok.status, 200, 'the single slot was released');
  } finally { await br.close(); }
});
