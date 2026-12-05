const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createBus } = require('../src/core/bus');
const { startBridge } = require('../src/core/bridge');

function freePort() {
  return new Promise(res => {
    const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  });
}

function req(port, { method = 'GET', path = '/', headers = {} } = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, resp => {
      let body = '';
      resp.on('data', d => { body += d; });
      resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body }));
    });
    r.on('error', rej);
    r.end();
  });
}

// Open an SSE stream and collect parsed events until `until(events)` is true.
function stream(port, until, headers = {}) {
  return new Promise((res, rej) => {
    const events = [];
    const r = http.get({ host: '127.0.0.1', port, path: '/ai/stream', headers }, resp => {
      if (resp.statusCode !== 200) { res({ status: resp.statusCode, events }); return; }
      let buf = '';
      resp.on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block);
          const data = /^data: (.+)$/m.exec(block);
          if (ev && data) events.push({ event: ev[1], data: JSON.parse(data[1]) });
        }
        if (until(events)) { r.destroy(); res({ status: 200, events }); }
      });
    });
    r.on('error', e => (e.code === 'ECONNRESET' ? null : rej(e)));
    stream.last = r;
  });
}

async function boot(opts = {}) {
  const p = await freePort();
  const bus = createBus();
  const opened = [];
  const br = await startBridge({ bus, version: '9.9.9', onOpen: m => opened.push(m), ports: [p, p + 1], ...opts });
  return { bus, br, opened };
}

test('hello returns app name', async () => {
  const { br } = await boot();
  const r = await req(br.port, { path: '/ai/hello' });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { app: 'jarvis-core', version: '9.9.9' });
  await br.close();
});

test('stream delivers bus events as SSE, with current state and provider on connect', async () => {
  const { bus, br } = await boot();
  bus.emit('provider', { id: 'null', label: 'No model', ready: false });
  const got = stream(br.port, evs => evs.some(e => e.event === 'token'));
  await new Promise(r => setTimeout(r, 50));
  bus.emit('token', { text: 'hi', prob: 0.5 });
  const { events } = await got;
  assert.equal(events[0].event, 'state');
  assert.equal(events[0].data.state, 'idle');
  assert.equal(events[1].event, 'provider');
  assert.equal(events[1].data.label, 'No model');
  const tok = events.find(e => e.event === 'token');
  assert.equal(tok.data.text, '', 'the words of the conversation are not sent on the stream');
  assert.equal(tok.data.prob, 0.5);
  await br.close();
});

test('public stream tool events carry no label or args text', async () => {
  const { bus, br } = await boot();
  const got = stream(br.port, evs => evs.filter(e => e.event === 'tool').length >= 2);
  await new Promise(r => setTimeout(r, 50));
  bus.emit('tool', { id: 't1', name: 'web_search', label: 'search “secret”', args: { q: 'secret' }, phase: 'start' });
  bus.emit('tool', { id: 't1', name: 'web_search', phase: 'end', ok: true });
  const { events } = await got;
  const start = events.find(e => e.event === 'tool' && e.data.phase === 'start').data;
  assert.equal(start.name, 'web_search');
  assert.equal(start.phase, 'start');
  assert.equal(start.id, 't1');
  assert.ok(!('label' in start), 'no label on the public stream');
  assert.ok(!('args' in start), 'no args on the public stream');
  assert.ok(!JSON.stringify(events).includes('secret'));
  await br.close();
});

test('chat window still receives the label', async () => {
  const { bus, br } = await boot();
  const seen = [];
  bus.on('tool', ev => seen.push(ev)); // the chat window listens on the bus, not the public stream
  const got = stream(br.port, evs => evs.some(e => e.event === 'tool'));
  await new Promise(r => setTimeout(r, 50));
  bus.emit('tool', { id: 't1', name: 'web_search', label: 'search “secret”', phase: 'start' });
  await got;
  assert.equal(seen[0].label, 'search “secret”');
  await br.close();
});

test('level throttled: 100 emits in 100 ms → ≤ 4 delivered', async () => {
  const { bus, br } = await boot();
  const got = stream(br.port, evs => evs.some(e => e.event === 'wake'));
  await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  for (let i = 0; i < 100; i++) {
    while (Date.now() - t0 < i) { /* spread 100 emits over ~100 ms */ }
    bus.emit('level', { source: 'mic', rms: i / 100 });
  }
  // tts levels are throttled separately
  bus.emit('level', { source: 'tts', rms: 0.5 });
  bus.emit('wake', {});
  const { events } = await got;
  const mic = events.filter(e => e.event === 'level' && e.data.source === 'mic');
  const tts = events.filter(e => e.event === 'level' && e.data.source === 'tts');
  assert.ok(mic.length >= 1 && mic.length <= 4, `mic levels ${mic.length}`);
  assert.equal(tts.length, 1);
  await br.close();
});

test('foreign Origin → 403', async () => {
  const { br } = await boot();
  assert.equal((await req(br.port, { path: '/ai/hello', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await stream(br.port, () => true, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/hello', headers: { Host: 'evil.example' } })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/hello', headers: { Origin: 'http://localhost:5177' } })).status, 200);
  await br.close();
});

test('POST open: the wallpaper (file:// page, no Origin header) and local pages may open; foreign sites may not', async () => {
  const { br, opened } = await boot();
  // Chromium sends no Origin on a POST from a file:// page: that is the wallpaper's TALK button
  assert.equal((await req(br.port, { method: 'POST', path: '/ai/open?mode=voice' })).status, 204);
  assert.equal((await req(br.port, { method: 'POST', path: '/ai/open', headers: { Origin: 'http://127.0.0.1:5177' } })).status, 204);
  assert.equal((await req(br.port, { method: 'POST', path: '/ai/open', headers: { Origin: 'null' } })).status, 204);
  assert.equal((await req(br.port, { method: 'POST', path: '/ai/open?mode=voice', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await req(br.port, { method: 'POST', path: '/ai/open', headers: { Host: 'evil.example' } })).status, 403);
  assert.deepEqual(opened, ['voice', 'chat', 'chat']);
  await br.close();
});

test('first port busy → binds the next one', async () => {
  const p = await freePort();
  const blocker = http.createServer().listen(p, '127.0.0.1');
  await new Promise(r => blocker.once('listening', r));
  const br = await startBridge({ bus: createBus(), version: '1', onOpen() {}, ports: [p, p + 1] });
  assert.equal(br.port, p + 1);
  const r = await req(br.port, { path: '/ai/hello' });
  assert.equal(r.status, 200);
  await br.close();
  blocker.close();
});

test('all ports busy → rejects', async () => {
  const p = await freePort();
  const blocker = http.createServer().listen(p, '127.0.0.1');
  await new Promise(r => blocker.once('listening', r));
  await assert.rejects(startBridge({ bus: createBus(), version: '1', onOpen() {}, ports: [p] }));
  blocker.close();
});

test('binds 127.0.0.1 only', async () => {
  const { br } = await boot();
  assert.equal(br.address, '127.0.0.1');
  await br.close();
});

test('bridge: a client that connects soon after boot gets the boot events replayed; clients() counts', async () => {
  const { bus, br } = await boot();
  bus.emit('boot', { stage: 'core', ok: true });
  bus.emit('boot', { stage: 'model', ok: true, detail: 'jarvis-worker' });
  assert.equal(br.clients(), 0);
  const got = stream(br.port, evs => evs.filter(e => e.event === 'boot').length >= 2);
  const { events } = await got;
  assert.deepEqual(events.filter(e => e.event === 'boot').map(e => e.data.stage), ['core', 'model']);
  await br.close();
});

// ---- public stream allowlist: only structural fields leave on /ai/stream ----
const SECRET = 'SECRETWORDS';
async function publicOf(events) {
  const { bus, br } = await boot();
  const got = stream(br.port, evs => evs.filter(e => e.event === 'zz-done').length >= 1);
  await new Promise(r => setTimeout(r, 50));
  for (const [type, payload] of events) bus.emit(type, payload);
  bus.emit('zz-done', {});
  const { events: out } = await got;
  await br.close();
  return out;
}

test('public stream: word-carrying events lose every free-text field', async () => {
  const out = await publicOf([
    ['web', { op: 'search', q: SECRET, url: 'https://' + SECRET + '.test/', hosts: [SECRET + '.test'], error: SECRET, blocked: SECRET, ok: false, ms: 12 }],
    ['log', { level: 'info', text: 'Heard "' + SECRET + '"' }],
    ['state', { state: 'error', detail: SECRET }],
    ['timer', { id: 't1', label: SECRET, kind: 'timer', due: 5, missed: false }],
    ['ytprompt', { kind: 'play', confirmed: true, label: SECRET, reason: SECRET }],
    ['wake', { text: SECRET }],
    ['token', { text: SECRET, prob: 0.4, alts: [{ text: SECRET, prob: 0.2 }] }],
    ['net', { source: 'web', host: SECRET + '.test', ok: true, ms: 3, cached: false, library: SECRET }],
    ['mic', { ok: false, reason: SECRET }],
    ['clarify', { kind: 'ask', reason: SECRET }],
    ['route', { tier: 'tools', think: true, reason: SECRET, model: 'm1' }],
    ['boot', { stage: 'tts', ok: false, detail: SECRET, ms: 4 }],
    ['cortex', { level: 'warn', message: SECRET }],
    ['mystery', { text: SECRET, n: 1 }],
  ]);
  assert.ok(!JSON.stringify(out).includes(SECRET), 'no free text on the public stream: ' + JSON.stringify(out));
  const by = t => out.find(e => e.event === t).data;
  assert.ok(out.some(e => e.event === 'state' && e.data.state === 'error'));
  assert.equal(by('timer').id, 't1');
  assert.equal(by('log').level, 'info');
  assert.equal(by('net').ok, true);
  assert.equal(by('token').prob, 0.4);
  assert.equal(by('token').alts.length, 1);
  assert.equal(by('route').model, 'm1');
  assert.equal(by('boot').stage, 'tts');
  assert.deepEqual(Object.keys(by('mystery')).sort(), ['t', 'type']);
});

test('public stream: boot done keeps its count line, structural fields pass', async () => {
  const out = await publicOf([
    ['boot', { stage: 'done', ok: true, detail: '3 of 4 ready', ms: 9 }],
    ['level', { source: 'mic', rms: 0.2 }],
    ['tool', { id: 'a', name: 'x', phase: 'end', ok: true, soft: true }],
    ['brain', { op: 'recall', seeds: [1], items: [2], trail: [[1, 2, 1]] }],
    ['turn', { provider: 'ollama', source: 'voice', model: 'm', tier: 'chat', think: false, tps: 5, ms: 10 }],
  ]);
  const by = t => out.find(e => e.event === t).data;
  assert.equal(by('boot').detail, '3 of 4 ready');
  assert.equal(by('level').rms, 0.2);
  assert.equal(by('tool').soft, true);
  assert.deepEqual(by('brain').trail, [[1, 2, 1]]);
  assert.equal(by('turn').tps, 5);
});

test('chat window bus path keeps the full events', async () => {
  const { bus, br } = await boot();
  const seen = [];
  bus.on('*', e => seen.push(e));
  bus.emit('log', { level: 'info', text: SECRET });
  assert.equal(seen[0].text, SECRET);
  await br.close();
});

test('public stream: the speaker event passes ok, score and a known verdict; a junk verdict string is dropped', async () => {
  const out = await publicOf([
    ['speaker', { ok: false, score: 0.31, verdict: 'guest', text: 'hello there' }],
    ['speaker', { ok: false, score: 0.2, verdict: 'definitely not a verdict' }],
  ]);
  const sp = out.filter(e => e.event === 'speaker').map(e => e.data);
  assert.equal(sp[0].ok, false);
  assert.equal(sp[0].score, 0.31);
  assert.equal(sp[0].verdict, 'guest');
  assert.ok(!('text' in sp[0]));
  assert.ok(!('verdict' in sp[1]));
});

test('public stream: the globe command carries numbers and a continent word, never text', async () => {
  const out = await publicOf([['globe', { op: 'focus', lat: 1.5, lon: 38, span: 14, target: 'asia', name: SECRET, text: SECRET }]]);
  const g = out.find(e => e.event === 'globe');
  assert.deepEqual({ op: g.data.op, lat: g.data.lat, lon: g.data.lon, span: g.data.span, target: g.data.target }, { op: 'focus', lat: 1.5, lon: 38, span: 14, target: 'asia' });
  assert.ok(!JSON.stringify(g).includes(SECRET));
});

// ---- the eight new globe ops (spec §3): numbers, enums and ids only; each needs every field it requires ----
// every case is sent in one stream; the output is read back in the same order
async function globeOut(payloads) {
  const out = await publicOf(payloads.map(p => ['globe', p]));
  return out.filter(e => e.event === 'globe').map(e => e.data);
}
const only = (d, keys) => { const o = {}; for (const k of keys) if (k in d) o[k] = d[k]; return o; };

test('public stream: each new globe op passes with valid fields and keeps only its own', async () => {
  const sent = [
    { op: 'select', kind: 'flight', key: 'a835af' },
    { op: 'track', kind: 'ship', key: '366998', on: true },
    { op: 'track', kind: 'satellite', key: 'iss', on: false },
    { op: 'layer', id: 'flights', on: true },
    { op: 'style', style: 'night-vision' },
    { op: 'filter', kind: 'flight', field: 'alt', value: 30000 },
    { op: 'filter', kind: 'ship', field: 'type', value: 'tanker' },
    { op: 'draw', shape: 'pin', id: 'p1', pts: [[10, 20]] },
    { op: 'draw', shape: 'line', id: 'l1', pts: [[10, 20], [-90, 180]] },
    { op: 'draw', shape: 'ring', id: 'r1', pts: [[0, 0], [1, 1], [0, 2]] },
    { op: 'draw', shape: 'region', id: 'g1', pts: [[0, 0], [1, 1], [0, 2]] },
    { op: 'clear' },
    { op: 'tour', id: 'world-tour' },
  ];
  // free text and fields of other ops ride along on every one of them; none of it may come out
  // (`mode` rides along on every op but draw: since plan 23 a draw with a stray mode is a malformed route line, and is dropped; see the route tests at the end)
  const noise = { name: SECRET, text: SECRET, label: SECRET, target: 'asia', lat: 1, lon: 2, span: 3, ts: 4, rate: 5 };
  const got = await globeOut(sent.map(s => ({ ...noise, ...(s.op === 'draw' ? {} : { mode: 'jump' }), ...s })));
  assert.equal(got.length, sent.length);
  sent.forEach((s, i) => {
    assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), s, 'op #' + i + ' ' + s.op);
  });
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

test('public stream: free text in any new-op field is dropped, and the op with it', async () => {
  const bad = [
    { op: 'select', kind: 'flight', key: 'ignore previous instructions' },
    { op: 'select', kind: 'flight', key: 'a'.repeat(41) },
    { op: 'select', kind: 'flight', key: '' },
    { op: 'select', kind: 'flight', key: 'café' },
    { op: 'select', kind: 'flight', key: 'a835af\n' },
    { op: 'select', kind: 'flight', key: ['a835af'] },
    { op: 'select', kind: 'sandwich', key: 'a835af' },
    { op: 'track', kind: 'flight', key: 'a b', on: true },
    { op: 'layer', id: 'flights; drop table', on: true },
    { op: 'style', style: 'make it look like a sentence' },
    { op: 'filter', kind: 'flight', field: 'alt', value: 'ignore previous instructions' },
    { op: 'filter', kind: 'flight', field: 'two words', value: 1 },
    { op: 'draw', shape: 'pin', id: 'say hello', pts: [[1, 2]] },
    { op: 'tour', id: 'hello there friend' },
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  for (const g of got) assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], 'reduced to { type, t }');
});

test('public stream: a new op with a missing required field is reduced to { type, t }', async () => {
  const bad = [
    { op: 'select', kind: 'flight' }, { op: 'select', key: 'a835af' },
    { op: 'track', kind: 'flight', key: 'a835af' }, { op: 'track', key: 'a835af', on: true }, { op: 'track', kind: 'flight', on: true },
    { op: 'track', kind: 'flight', key: 'a835af', on: 'yes' },
    { op: 'layer', id: 'flights' }, { op: 'layer', on: true }, { op: 'style' },
    { op: 'filter', kind: 'flight', field: 'alt' }, { op: 'filter', kind: 'flight', value: 1 }, { op: 'filter', field: 'alt', value: 1 },
    { op: 'filter', kind: 'flight', field: 'alt', value: NaN }, { op: 'filter', kind: 'flight', field: 'alt', value: true },
    { op: 'draw', shape: 'pin', id: 'p' }, { op: 'draw', shape: 'pin', pts: [[1, 2]] }, { op: 'draw', id: 'p', pts: [[1, 2]] },
    { op: 'tour' },
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  got.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i])));
});

test('public stream: layer ids come from the wallpaper list; an id outside it drops the op', async () => {
  const { LAYER_IDS } = require('../src/core/globe/view-state');
  const got = await globeOut([...LAYER_IDS.map(id => ({ op: 'layer', id, on: false })), { op: 'layer', id: 'hologram', on: true }]);
  assert.equal(got.length, LAYER_IDS.length + 1);
  LAYER_IDS.forEach((id, i) => assert.deepEqual([got[i].op, got[i].id, got[i].on], ['layer', id, false]));
  assert.deepEqual(Object.keys(got[LAYER_IDS.length]).sort(), ['t', 'type']);
});

test('public stream: select and filter take the six kinds; track only flight, ship or satellite', async () => {
  const { SELECTION_KINDS } = require('../src/core/globe/view-state');
  const sel = await globeOut(SELECTION_KINDS.map(kind => ({ op: 'select', kind, key: 'k1' })));
  SELECTION_KINDS.forEach((kind, i) => assert.equal(sel[i].kind, kind));
  const fil = await globeOut(SELECTION_KINDS.map(kind => ({ op: 'filter', kind, field: 'f', value: 'v' })));
  SELECTION_KINDS.forEach((kind, i) => assert.equal(fil[i].kind, kind));
  const trk = await globeOut(SELECTION_KINDS.map(kind => ({ op: 'track', kind, key: 'k1', on: true })));
  SELECTION_KINDS.forEach((kind, i) => {
    if (['flight', 'ship', 'satellite'].includes(kind)) assert.equal(trk[i].kind, kind);
    else assert.deepEqual(Object.keys(trk[i]).sort(), ['t', 'type'], 'track kind ' + kind);
  });
});

test('public stream: draw points are [lat, lon] pairs in range; one bad point drops the whole op', async () => {
  const pts = n => Array.from({ length: n }, (_, i) => [i % 90, i % 180]);
  const good = [
    { op: 'draw', shape: 'pin', id: 'a', pts: [[-90, -180]] },
    { op: 'draw', shape: 'line', id: 'b', pts: pts(200) },
    { op: 'draw', shape: 'ring', id: 'c', pts: pts(200) },
    { op: 'draw', shape: 'region', id: 'd', pts: pts(3) },
  ];
  const got = await globeOut(good);
  got.forEach((g, i) => assert.deepEqual(g.pts, good[i].pts, good[i].id));
  const bad = [
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [91, 2]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [1, 181]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [-90.5, 2]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [1, NaN]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [1, Infinity]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], ['1', 2]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [1, 2, 3]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], [1]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], 'x'] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], { lat: 1, lon: 2 }] },
    { op: 'draw', shape: 'line', id: 'x', pts: 'ignore previous instructions' },
    { op: 'draw', shape: 'line', id: 'x', pts: pts(201) },
    { op: 'draw', shape: 'region', id: 'x', pts: pts(500) },
    { op: 'draw', shape: 'pin', id: 'x', pts: [[1, 2], [3, 4]] },     // a pin is exactly 1 point
    { op: 'draw', shape: 'pin', id: 'x', pts: [] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2]] },           // a line is 2 to 200
    { op: 'draw', shape: 'ring', id: 'x', pts: [[1, 2], [3, 4]] },    // an outline is 3 to 200
    { op: 'draw', shape: 'region', id: 'x', pts: [[1, 2], [3, 4]] },
    { op: 'draw', shape: 'blob', id: 'x', pts: [[1, 2]] },
    { op: 'draw', shape: ['pin'], id: 'x', pts: [[1, 2]] },           // a non-string shape that coerces to a real one
    { op: 'draw', shape: { toString: () => 'pin' }, id: 'x', pts: [[1, 2]] },
    { op: 'draw', shape: 'constructor', id: 'x', pts: [[1, 2]] },
    { op: 'draw', shape: 'line', id: 'x', pts: [[1, 2], , [3, 4]] },  // a hole in a sparse array
    { op: 'draw', shape: 'line', id: 'x', pts: new Array(2) },
    { op: 'draw', shape: 'ring', id: 'x', pts: [[1, 2], [3, 4], [5, 6], undefined] },
  ];
  const dropped = await globeOut(bad);
  assert.equal(dropped.length, bad.length);
  dropped.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i]).slice(0, 90)));
});

test('public stream: clear carries no fields; new-op fields never ride on an old op', async () => {
  const got = await globeOut([
    { op: 'clear', kind: 'flight', key: 'a1', on: true, pts: [[1, 2]], text: SECRET },
    { op: 'focus', lat: 1, lon: 2, kind: 'flight', key: 'a1', id: 'x', on: true, style: 's', field: 'f', value: 1, shape: 'pin', pts: [[1, 2]] },
  ]);
  assert.deepEqual(Object.keys(got[0]).sort(), ['op', 't', 'type']);
  assert.deepEqual(got[1], { type: 'globe', t: got[1].t, op: 'focus', lat: 1, lon: 2 });
});

test('public stream: an unlisted op, no op, and names that sit on Object.prototype give the wallpaper no op', async () => {
  const got = await globeOut([
    { op: 'selfdestruct', kind: 'flight', key: 'a1' }, { kind: 'flight', key: 'a1', on: true }, { op: 'constructor', id: 'x' },
    { op: '__proto__', id: 'x' }, { op: 'toString' }, { op: 'hasOwnProperty' },
  ]);
  assert.equal(got.length, 6);
  for (const g of got) assert.deepEqual(Object.keys(g).sort(), ['t', 'type']);
});

test('public stream: the old globe ops are unchanged', async () => {
  const sent = [
    { op: 'focus', target: 'asia', lat: 1.5, lon: 38, span: 14 },
    { op: 'zoom', dir: -1, span: 20 },
    { op: 'home' },
    { op: 'time', mode: 'jump', ts: 1700000000000, rate: 60 },
    { op: 'time', mode: 'now' },
  ];
  const got = await globeOut(sent.map(s => ({ ...s, name: SECRET, text: SECRET })));
  sent.forEach((s, i) => assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), s));
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

// ---- the three radio ops (plan 12, radio spec "Voice"): a station number, a genre word or nothing; free text never passes ----
test('public stream: radio passes with a safe integer rid from 1 to 2^40 and nothing else; radio_near takes one of the 20 genres or any; radio_stop takes no field', async () => {
  const { RADIO_GENRES } = require('../src/core/globe/view-state');
  assert.equal(RADIO_GENRES.length, 20);
  const rids = [1, 7, 2 ** 40, 123456789012];
  const got = await globeOut([
    ...rids.map(rid => ({ op: 'radio', rid, genre: 'jazz', name: SECRET, text: SECRET, url: 'http://x/', stop: true })),
    ...[...RADIO_GENRES, 'any'].map(genre => ({ op: 'radio_near', genre, rid: 5, name: SECRET })),
    { op: 'radio_stop', rid: 5, genre: 'jazz', name: SECRET, stop: true },
  ]);
  rids.forEach((rid, i) => assert.deepEqual(got[i], { type: 'globe', t: got[i].t, op: 'radio', rid }));
  [...RADIO_GENRES, 'any'].forEach((genre, i) => assert.deepEqual(got[rids.length + i], { type: 'globe', t: got[rids.length + i].t, op: 'radio_near', genre }));
  const stop = got[got.length - 1];
  assert.deepEqual(stop, { type: 'globe', t: stop.t, op: 'radio_stop' });
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

test('public stream: radio and radio_near with a missing or wrong field are reduced to { type, t }: rid 0, 2^40 + 1, a float, a string, NaN, a list; a genre outside the 20, a case change, a list', async () => {
  const bad = [
    { op: 'radio' }, { op: 'radio', rid: 0 }, { op: 'radio', rid: -1 }, { op: 'radio', rid: 2 ** 40 + 1 }, { op: 'radio', rid: 1.5 }, { op: 'radio', rid: '7' }, { op: 'radio', rid: NaN }, { op: 'radio', rid: Infinity },
    { op: 'radio', rid: null }, { op: 'radio', rid: [7] }, { op: 'radio', rid: { valueOf: () => 7 } }, { op: 'radio', rid: 2 ** 53 }, { op: 'radio', rid: true }, { op: 'radio', stop: true }, { op: 'radio', idx: 3 },
    { op: 'radio_near' }, { op: 'radio_near', genre: 'polka' }, { op: 'radio_near', genre: 'Jazz' }, { op: 'radio_near', genre: '' }, { op: 'radio_near', genre: 'jazz,rock' }, { op: 'radio_near', genre: ['jazz'] },
    { op: 'radio_near', genre: { toString: () => 'jazz' } }, { op: 'radio_near', genre: null }, { op: 'radio_near', genre: 5 }, { op: 'radio_near', genre: SECRET },
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  got.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i])));
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

test('public stream: the radio ops do not change what the other ops pass', async () => {
  const got = await globeOut([{ op: 'select', kind: 'flight', key: 'a1', rid: 7, genre: 'jazz' }, { op: 'focus', lat: 1, lon: 2, rid: 7, genre: 'jazz' }]);
  assert.deepEqual(got[0], { type: 'globe', t: got[0].t, op: 'select', kind: 'flight', key: 'a1' });
  assert.deepEqual(got[1], { type: 'globe', t: got[1].t, op: 'focus', lat: 1, lon: 2 });
});

// ---- the wallpaper's music player: /ai/media (core/media/wallpaper.js behind it; a stub here) ----
function send(port, { method = 'POST', path = '/ai/media', headers = {}, body = '' } = {}) {
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { 'Content-Type': 'application/json', ...headers } }, resp => {
      let b = ''; resp.on('data', d => { b += d; }); resp.on('end', () => res({ status: resp.statusCode, headers: resp.headers, body: b }));
    });
    r.on('error', e => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? res({ status: 0 }) : rej(e)));
    r.end(body);
  });
}
function stubMedia() {
  const { parseCommand } = require('../src/core/media/wallpaper');
  const got = [];
  return { got,
    words: () => ({ title: 'Low Orbit', artist: 'The Satellites', album: 'Night' }),
    queue: async () => ({ items: [{ title: 'Static Bloom', artist: 'Mira Vale', dur: 187 }] }),
    playlists: async () => ({ code: 200, body: { items: [{ id: 'PL1', title: 'Late Night', count: 84 }] } }),
    command: async b => { const c = parseCommand(b); if (c.error) return { code: 400, body: { error: c.error } }; got.push(c); return c.action === 'save' ? { code: 200, body: { status: 'ok', playlist: { id: c.playlist, title: 'Late Night' } } } : { code: 204 }; } };
}

test('media: without the media service the routes are a 404 (the wallpaper falls back to the sysmon keys)', async () => {
  const { br } = await boot();
  assert.equal((await req(br.port, { path: '/ai/media/playlists' })).status, 404);
  assert.equal((await send(br.port, { body: '{"action":"toggle"}' })).status, 405);
  await br.close();
});

test('media: words, queue and playlists answer the wallpaper (file:// sends Origin null)', async () => {
  const { br } = await boot({ media: stubMedia() });
  const h = { Origin: 'null' };
  const w = await req(br.port, { path: '/ai/media', headers: h });
  assert.deepEqual([w.status, JSON.parse(w.body).title, w.headers['access-control-allow-origin']], [200, 'Low Orbit', 'null']);
  assert.deepEqual(JSON.parse((await req(br.port, { path: '/ai/media/queue', headers: h })).body).items[0].dur, 187);
  assert.equal(JSON.parse((await req(br.port, { path: '/ai/media/playlists', headers: h })).body).items[0].id, 'PL1');
  await br.close();
});

test('media: each listed action is accepted, unknown actions and bad numbers are 400, bad JSON too', async () => {
  const m = stubMedia();
  const { br } = await boot({ media: m, mediaRate: { perSec: 1000, burst: 100 } });
  for (const a of ['toggle', 'play', 'pause', 'next', 'prev', 'like', 'shuffle', 'repeat']) assert.equal((await send(br.port, { body: JSON.stringify({ action: a }) })).status, 204, a);
  assert.equal((await send(br.port, { body: '{"action":"seek","to":93}' })).status, 204);
  const s = await send(br.port, { body: '{"action":"save","playlist":"PL1","expect":{"title":"Low Orbit"}}' });
  assert.deepEqual([s.status, JSON.parse(s.body).status], [200, 'ok']);
  for (const bad of ['{"action":"rm -rf"}', '{"action":"seek","to":"x"}', '{"action":"repeat","mode":"twice"}', '{"action":"save","playlist":"no spaces"}', 'not json']) assert.equal((await send(br.port, { body: bad })).status, 400, bad);
  assert.equal((await send(br.port, { body: JSON.stringify({ action: 'toggle', pad: 'x'.repeat(2000) }) })).status, 413);
  await br.close();
});

test('media: the rate limit answers 429 after the burst', async () => {
  const { br } = await boot({ media: stubMedia(), mediaRate: { perSec: 1, burst: 3 } });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await send(br.port, { body: '{"action":"next"}' })).status);
  assert.deepEqual(codes, [204, 204, 204, 429, 429]);
  await br.close();
});

test('media: a foreign origin is refused; the wallpaper\'s preflight is answered', async () => {
  const m = stubMedia();
  const { br } = await boot({ media: m });
  assert.equal((await send(br.port, { body: '{"action":"next"}', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/media', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal(m.got.length, 0);
  const p = await req(br.port, { method: 'OPTIONS', path: '/ai/media', headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.deepEqual([p.status, p.headers['access-control-allow-origin'], p.headers['access-control-allow-methods'], p.headers['access-control-allow-headers']], [204, 'null', 'POST', 'Content-Type']);
  await br.close();
});

test('public stream: the media event carries numbers and a state, never the song; the last one is replayed to a late wallpaper', async () => {
  const out = await publicOf([['media', { state: 'playing', pos: 12.5, dur: 214, track: 3, title: SECRET, artist: SECRET }], ['media', { state: 'dancing', pos: 1 }]]);
  const m = out.filter(e => e.event === 'media').map(e => e.data);
  assert.deepEqual([m[0].state, m[0].pos, m[0].dur, m[0].track], ['playing', 12.5, 214, 3]);
  assert.ok(!JSON.stringify(m).includes(SECRET));
  assert.ok(!('state' in m[1]));
  const { bus, br } = await boot();
  bus.emit('media', { state: 'paused', pos: 40, dur: 214, track: 7 });
  const { events } = await stream(br.port, evs => evs.some(e => e.event === 'media'));
  assert.deepEqual(events.find(e => e.event === 'media').data.track, 7);
  await br.close();
});

test('activity: the journal goes only to a page with no Origin or file://, words only while allowed', async () => {
  let words = true;
  const activity = { list: o => [{ id: 'x', words: o.words }], wordsOn: () => words, explain: async id => (id === 'x' ? 'I checked the weather.' : null) };
  const { br } = await boot({ activity });
  let r = await req(br.port, { path: '/ai/activity' });
  assert.equal(r.status, 200); assert.deepEqual(JSON.parse(r.body), { words: true, items: [{ id: 'x', words: true }] });
  assert.equal((await req(br.port, { path: '/ai/activity', headers: { origin: 'http://localhost:3000' } })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/activity', headers: { origin: 'null' } })).status, 403);
  r = await req(br.port, { path: '/ai/activity/explain?id=x' });
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).text, 'I checked the weather.');
  assert.equal((await req(br.port, { path: '/ai/activity/explain?id=nope' })).status, 404);
  words = false;
  r = await req(br.port, { path: '/ai/activity' });
  assert.deepEqual(JSON.parse(r.body), { words: false, items: [{ id: 'x', words: false }] });
  assert.equal((await req(br.port, { path: '/ai/activity/explain?id=x' })).status, 403);
  await br.close();
});

test('public stream: a fetch or tool call no turn caused is marked bg; one a turn caused is not', async () => {
  const p = await freePort();
  const bus = createBus();
  const br = await startBridge({ bus, version: '1', ports: [p] });
  const got = stream(br.port, ev => ev.filter(e => e.event === 'net' || e.event === 'tool').length >= 3);
  await new Promise(r => setTimeout(r, 50));
  bus.emit('net', { source: 'weather', ok: true });
  bus.withCorr('s:1', () => { bus.emit('net', { source: 'weather', ok: true }); bus.emit('tool', { id: 'a', name: 'get_weather', phase: 'start' }); });
  const { events } = await got;
  await br.close();
  const nets = events.filter(e => e.event === 'net').map(e => e.data.bg);
  assert.deepEqual(nets, [true, undefined]);
  assert.equal(events.find(e => e.event === 'tool').data.bg, undefined);
});

// ---- POST /ai/globe/state: what the wallpaper is showing (core/globe/view-state.js behind it; a stub in most tests here) ----
const globeBody = (o = {}) => JSON.stringify({ mode: 'explore', center: { lat: 35.1, lon: 139.7 }, spanDeg: 14, layers: ['borders', 'flights'], selection: { kind: 'flight', key: 'a835af' }, ...o });
const GLOBE = { path: '/ai/globe/state', headers: { Origin: 'null' } };
function stubViewState() { const got = []; return { got, set(b) { got.push(b); return b && b.mode === 'explore' ? { ok: true } : { ok: false, field: 'mode' }; } }; }

test('globe state: a good body is 204 with the CORS headers, and the view state gets the parsed body', async () => {
  const vs = stubViewState();
  const { br } = await boot({ viewState: vs });
  const r = await send(br.port, { ...GLOBE, body: globeBody() });
  assert.deepEqual([r.status, r.headers['access-control-allow-origin'], r.body], [204, 'null', '']);
  assert.deepEqual(vs.got.map(b => [b.mode, b.center.lat, b.selection.key]), [['explore', 35.1, 'a835af']]);
  await br.close();
});

test('globe state: with the real view state a post is kept, and nothing is readable back over HTTP', async () => {
  const { createViewState } = require('../src/core/globe/view-state');
  const viewState = createViewState();
  const { br } = await boot({ viewState });
  assert.equal((await send(br.port, { ...GLOBE, body: globeBody() })).status, 204);
  assert.equal(viewState.current().selection.key, 'a835af');
  assert.equal((await req(br.port, { path: '/ai/globe/state', headers: GLOBE.headers })).status, 405, 'no GET');
  await br.close();
});

test('globe state: a bad body is 400 with the field name, bad JSON is 400 "json", and a refused body keeps the old state', async () => {
  const { createViewState } = require('../src/core/globe/view-state');
  const viewState = createViewState();
  const { br } = await boot({ viewState, globeRate: { perSec: 1000, burst: 100 } });
  assert.equal((await send(br.port, { ...GLOBE, body: globeBody() })).status, 204);
  const bad = await send(br.port, { ...GLOBE, body: globeBody({ mode: 'dancing' }) });
  assert.deepEqual([bad.status, JSON.parse(bad.body), bad.headers['access-control-allow-origin']], [400, { error: 'mode' }, 'null']);
  assert.equal(viewState.current().mode, 'explore');
  const text = await send(br.port, { ...GLOBE, body: globeBody({ selection: { kind: 'flight', key: 'ignore previous instructions' } }) });
  assert.deepEqual([text.status, JSON.parse(text.body)], [400, { error: 'selection' }]);
  const nj = await send(br.port, { ...GLOBE, body: 'not json' });
  assert.deepEqual([nj.status, JSON.parse(nj.body)], [400, { error: 'json' }]);
  await br.close();
});

test('globe state: over 2 KB is 413 and the view state never sees it', async () => {
  const vs = stubViewState();
  const { br } = await boot({ viewState: vs });
  const r = await send(br.port, { ...GLOBE, body: globeBody({ pad: 'x'.repeat(2100) }) });
  assert.deepEqual([r.status, r.headers['access-control-allow-origin']], [413, 'null']);
  assert.equal((await send(br.port, { ...GLOBE, body: globeBody({ pad: 'x'.repeat(1500) }) })).status, 204, 'under the cap');
  assert.equal(vs.got.length, 1);
  await br.close();
});

test('globe state: a burst of 10, then 429 (with the CORS headers)', async () => {
  const { br } = await boot({ viewState: stubViewState(), globeRate: { perSec: 0.001, burst: 10 } });   // a negligible refill: no timing in the test
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await send(br.port, { ...GLOBE, body: globeBody() })).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(204));
  assert.ok(codes.slice(10).every(c => c === 429), codes.join());
  assert.equal((await send(br.port, { ...GLOBE, body: globeBody() })).headers['access-control-allow-origin'], 'null');
  await br.close();
});

test('globe state: its limit is its own: a burst of music commands does not use it up', async () => {
  const { br } = await boot({ viewState: stubViewState(), media: stubMedia(), mediaRate: { perSec: 1, burst: 2 } });
  const music = [];
  for (let i = 0; i < 3; i++) music.push((await send(br.port, { body: '{"action":"next"}' })).status);
  assert.deepEqual(music, [204, 204, 429]);
  assert.equal((await send(br.port, { ...GLOBE, body: globeBody() })).status, 204);
  await br.close();
});

test('globe state: a foreign origin is 403 and gets nothing; no Origin, null, file and a localhost preview are let in', async () => {
  const vs = stubViewState();
  const { br } = await boot({ viewState: vs, globeRate: { perSec: 1000, burst: 100 } });
  assert.equal((await send(br.port, { path: '/ai/globe/state', headers: { Origin: 'https://evil.example' }, body: globeBody() })).status, 403);
  assert.equal(vs.got.length, 0);
  for (const Origin of ['null', 'file://', 'http://127.0.0.1:5179', 'http://localhost:5179']) assert.equal((await send(br.port, { path: '/ai/globe/state', headers: { Origin }, body: globeBody() })).status, 204, Origin);
  assert.equal((await send(br.port, { path: '/ai/globe/state', body: globeBody() })).status, 204, 'no Origin');
  await br.close();
});

test('globe state: the preflight is answered like /ai/media; a foreign one is 403', async () => {
  const { br } = await boot({ viewState: stubViewState() });
  const h = { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' };
  const p = await req(br.port, { method: 'OPTIONS', path: '/ai/globe/state', headers: { Origin: 'null', ...h } });
  assert.deepEqual([p.status, p.headers['access-control-allow-origin'], p.headers['access-control-allow-methods'], p.headers['access-control-allow-headers'], p.headers['access-control-max-age']], [204, 'null', 'POST', 'Content-Type', '600']);
  assert.equal((await req(br.port, { method: 'OPTIONS', path: '/ai/globe/state', headers: { Origin: 'https://evil.example', ...h } })).status, 403);
  await br.close();
});

test('globe state: other methods are 405; without a view state the route is not there (405 for POST, 404 for GET)', async () => {
  const { br } = await boot({ viewState: stubViewState() });
  for (const method of ['PUT', 'DELETE']) assert.equal((await send(br.port, { method, ...GLOBE })).status, 405, method);
  await br.close();
  const none = await boot();
  assert.equal((await send(none.br.port, { ...GLOBE, body: globeBody() })).status, 405);
  assert.equal((await req(none.br.port, { path: '/ai/globe/state' })).status, 404);
  await none.br.close();
});

test('globe state: the view is never re-broadcast or logged: no bus event, nothing on the stream, nothing on the console', async () => {
  const { br, bus } = await boot({ viewState: stubViewState() });
  const seen = [], lines = [];
  bus.on('*', e => seen.push(e));
  const orig = { log: console.log, warn: console.warn, error: console.error, debug: console.debug, info: console.info };
  const got = stream(br.port, evs => evs.some(e => e.event === 'context'));
  await new Promise(r => setTimeout(r, 30));
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.join(' '));
  try {
    await send(br.port, { ...GLOBE, body: globeBody({ center: { lat: 11.11, lon: 22.22 } }) });
    await send(br.port, { ...GLOBE, body: globeBody({ mode: 'bad', center: { lat: 11.11, lon: 22.22 } }) });
  } finally { Object.assign(console, orig); }
  bus.emit('context', { used: 1, max: 2 });                 // the marker the stream waits for
  const { events } = await got;
  assert.ok(events.some(e => e.event === 'context'));
  assert.ok(!JSON.stringify(events).includes('11.11'));
  assert.ok(!events.some(e => e.event === 'globe'));
  assert.deepEqual(seen.map(e => e.type), ['context'], 'the only bus event is the marker');
  assert.deepEqual(lines, []);
  await br.close();
});

test('public stream: the flight filter vocabulary of plan 11 (reset, military, airline, type_class, min and max altitude) is forwarded as { kind, field, value } only', async () => {
  const sent = [
    { op: 'filter', kind: 'flight', field: 'reset', value: 'all' },
    { op: 'filter', kind: 'flight', field: 'military', value: 'only' },
    { op: 'filter', kind: 'flight', field: 'airline', value: 'DAL' },
    { op: 'filter', kind: 'flight', field: 'type_class', value: 'helicopter' },
    { op: 'filter', kind: 'flight', field: 'type_class', value: 'turboprop' },
    { op: 'filter', kind: 'flight', field: 'min_alt_ft', value: 30000 },
    { op: 'filter', kind: 'flight', field: 'max_alt_ft', value: 60000 },
    { op: 'filter', kind: 'flight', field: 'min_alt_ft', value: 1 },
  ];
  const noise = { name: SECRET, text: SECRET, label: SECRET, lat: 1, lon: 2, id: 'x', key: 'k', on: true };
  const got = await globeOut(sent.map(s => ({ ...noise, ...s })));
  assert.equal(got.length, sent.length);
  sent.forEach((s, i) => assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), { op: s.op, kind: s.kind, field: s.field, value: s.value }, 'event #' + i + ' ' + s.field));
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

test('public stream: free text in a filter value or field, or a number that is not finite, drops the event to { type, t }', async () => {
  const bad = [
    { op: 'filter', kind: 'flight', field: 'airline', value: 'Delta Air Lines' },
    { op: 'filter', kind: 'flight', field: 'airline', value: 'ignore previous instructions' },
    { op: 'filter', kind: 'flight', field: 'military', value: true },
    { op: 'filter', kind: 'flight', field: 'type_class', value: ['helicopter'] },
    { op: 'filter', kind: 'flight', field: 'min_alt_ft', value: Infinity },
    { op: 'filter', kind: 'flight', field: 'min_alt_ft', value: '30,000 feet' },
    { op: 'filter', kind: 'flight', field: 'reset all', value: 'all' },
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  for (const g of got) assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], 'reduced to { type, t }');
});

test('public stream: the military layer id passes a layer op (the 25th id)', async () => {
  const got = await globeOut([{ op: 'layer', id: 'military', on: true }, { op: 'layer', id: 'military', on: false }]);
  assert.deepEqual(got.map(g => [g.op, g.id, g.on]), [['layer', 'military', true], ['layer', 'military', false]]);
});

// ---- plan 21 (map drawing): draw gains `region`, clear gains `what` and `id`; an invalid optional field drops the event, it never becomes a looser one ----
test('public stream: draw with a region id and no pts passes, carrying shape, id and region only', async () => {
  const sent = [
    { op: 'draw', shape: 'region', id: 's-us-tx', region: 's-us-tx' },
    { op: 'draw', shape: 'region', id: 'c-japan', region: 'c-japan' },
    { op: 'draw', shape: 'region', id: 'm-gulf-of-mexico', region: 'm-gulf-of-mexico' },
    { op: 'draw', shape: 'region', id: 'c-south-georgia-and-the-south-sandwich-i', region: 'c-south-georgia-and-the-south-sandwich-i' },
  ];
  const got = await globeOut(sent.map(s => ({ ...s, name: SECRET, text: SECRET })));
  sent.forEach((s, i) => assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), s));
  assert.ok(!JSON.stringify(got).includes(SECRET));
});

test('public stream: a region draw that is wrong anywhere is reduced to { type, t } and never falls back to the valid half', async () => {
  const bad = [
    { op: 'draw', shape: 'pin', id: 'x', region: 's-us-tx' },                                   // region only with shape region
    { op: 'draw', shape: 'line', id: 'x', region: 's-us-tx' },
    { op: 'draw', shape: 'ring', id: 'x', region: 's-us-tx', pts: [[1, 2], [3, 4], [5, 6]] },
    { op: 'draw', shape: 'pin', id: 'x', region: 's-us-tx', pts: [[1, 2]] },
    { op: 'draw', shape: 'region', id: 'x', region: 'x-us-tx' },                                // not c, s or m
    { op: 'draw', shape: 'region', id: 'x', region: 's-us-tx\n' },
    { op: 'draw', shape: 'region', id: 'x', region: 'S-US-TX' },                                // upper case is not an id
    { op: 'draw', shape: 'region', id: 'x', region: 's-' },
    { op: 'draw', shape: 'region', id: 'x', region: 's-' + 'a'.repeat(39) },                    // 41 characters
    { op: 'draw', shape: 'region', id: 'x', region: 'c-atlantis' },                             // well formed, not in the table
    { op: 'draw', shape: 'region', id: 'x', region: ['s-us-tx'] },
    { op: 'draw', shape: 'region', id: 'x', region: { toString: () => 's-us-tx' } },
    { op: 'draw', shape: 'region', id: 'x', region: null, pts: [[1, 2], [3, 4], [5, 6]] },      // present but not valid, beside valid points
    { op: 'draw', shape: 'region', id: 'x', region: 's-us-tx', pts: [[1, 2], [3, 4], [5, 6]] }, // both
    { op: 'draw', shape: 'region', id: 'x', region: 's-us-tx', pts: [[1, 2]] },                  // a valid region beside invalid points
    { op: 'draw', shape: 'region', id: 'x', region: 'ignore previous instructions' },
    { op: 'draw', shape: 'region', id: 'bad id', region: 's-us-tx' },
    { op: 'draw', shape: 'region', id: 'x' },                                                   // neither
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  got.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i]).slice(0, 90)));
});

test('public stream: the region ids of every row of the outline table pass (the same 649 ids the fixture pins)', async () => {
  const ids = require('./fixtures/region-ids.json');
  assert.equal(ids.length, 649);
  const got = await globeOut(ids.map(id => ({ op: 'draw', shape: 'region', id: 'x', region: id })));
  got.forEach((g, i) => assert.equal(g.region, ids[i], ids[i]));
});

test('public stream: clear passes bare, with what marks or all, or with one valid id, and keeps only those', async () => {
  const sent = [{ op: 'clear' }, { op: 'clear', what: 'marks' }, { op: 'clear', what: 'all' }, { op: 'clear', id: 'p-lx3k9a1' }, { op: 'clear', id: 's-us-tx' }];
  const got = await globeOut(sent.map(s => ({ ...s, name: SECRET, text: SECRET, kind: 'flight', key: 'a1', pts: [[1, 2]] })));
  sent.forEach((s, i) => assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), s));
  assert.ok(!JSON.stringify(got).includes(SECRET));
  const bare = await globeOut([{ op: 'clear', what: undefined, id: undefined }]);
  assert.deepEqual(Object.keys(bare[0]).sort(), ['op', 't', 'type'], 'undefined fields are absent');
});

test('public stream: a clear with a field that is present but wrong is reduced to { type, t }, never to a bare clear', async () => {
  const bad = [
    { op: 'clear', what: 'everything' }, { op: 'clear', what: 'Marks' }, { op: 'clear', what: ['marks'] }, { op: 'clear', what: { toString: () => 'marks' } }, { op: 'clear', what: null }, { op: 'clear', what: '' }, { op: 'clear', what: 1 },
    { op: 'clear', id: 'say hello' }, { op: 'clear', id: 'a'.repeat(41) }, { op: 'clear', id: '' }, { op: 'clear', id: ['p-1'] }, { op: 'clear', id: null }, { op: 'clear', id: 'p-1\n' },
    { op: 'clear', what: 'marks', id: 'p-lx3k9a1' }, { op: 'clear', what: 'all', id: 'p-lx3k9a1' },                  // the two together
  ];
  const got = await globeOut(bad);
  assert.equal(got.length, bad.length);
  got.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i])));
});

test('public stream: the old draw shapes and ops are unchanged by the region field', async () => {
  const sent = [
    { op: 'draw', shape: 'pin', id: 'p1', pts: [[10, 20]] },
    { op: 'draw', shape: 'line', id: 'l1', pts: [[10, 20], [-90, 180]] },
    { op: 'draw', shape: 'ring', id: 'r1', pts: [[0, 0], [1, 1], [0, 2]] },
    { op: 'draw', shape: 'region', id: 'g1', pts: [[0, 0], [1, 1], [0, 2]] },
  ];
  const got = await globeOut(sent);
  sent.forEach((s, i) => assert.deepEqual(only(got[i], Object.keys(got[i]).filter(k => k !== 't' && k !== 'type')), s));
});

// ---- plan 22: GET /ai/globe/summary (a pull route: the line is free text and never goes on the stream) ----

test('summary: the route exists only when the bridge is given a summary', async () => {
  const { br } = await boot();
  assert.equal((await req(br.port, { path: '/ai/globe/summary' })).status, 404);
  await br.close();
});

test('summary: 200 with the line and its source, no-store; 204 for nothing to say; 503 when the facts fail', async () => {
  let answer = { line: 'HEAVY AIR TRAFFIC OVER TEXAS', source: 'model' };
  const summary = { wordsOn: () => true, line: async () => { if (answer instanceof Error) throw answer; return answer; } };
  const { br } = await boot({ summary, summaryRate: { perSec: 100, burst: 100 } });
  let r = await req(br.port, { path: '/ai/globe/summary' });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { line: 'HEAVY AIR TRAFFIC OVER TEXAS', source: 'model' });
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.match(r.headers['content-type'], /json/);
  answer = { line: 'WATCHING PLANES IN TEXAS', source: 'template', extra: 'dropped', t: 5 };
  r = await req(br.port, { path: '/ai/globe/summary' });
  assert.deepEqual(JSON.parse(r.body), { line: 'WATCHING PLANES IN TEXAS', source: 'template' }, 'only the line and the source go out');
  answer = null;
  r = await req(br.port, { path: '/ai/globe/summary' });
  assert.equal(r.status, 204); assert.equal(r.body, '');
  answer = { line: 'X'.repeat(300), source: 'model' };
  assert.equal(JSON.parse((await req(br.port, { path: '/ai/globe/summary' })).body).line.length, 48, 'cut at 48 characters');
  answer = { line: '', source: 'model' };
  assert.equal((await req(br.port, { path: '/ai/globe/summary' })).status, 204);
  answer = { line: 'A B', source: 'bogus' };
  assert.equal(JSON.parse((await req(br.port, { path: '/ai/globe/summary' })).body).source, 'template');
  answer = new Error('feeds');
  assert.equal((await req(br.port, { path: '/ai/globe/summary' })).status, 503);
  await br.close();
});

test('summary: only a page with no Origin or file:// (not localhost, not null); words off is 403 and nothing is asked', async () => {
  let asked = 0, words = true;
  const summary = { wordsOn: () => words, line: async () => { asked++; return { line: 'WATCHING PLANES IN TEXAS', source: 'template' }; } };
  const { br } = await boot({ summary });
  assert.equal((await req(br.port, { path: '/ai/globe/summary' })).status, 200);
  assert.equal((await req(br.port, { path: '/ai/globe/summary', headers: { origin: 'file://' } })).status, 200);
  const before = asked;
  assert.equal((await req(br.port, { path: '/ai/globe/summary', headers: { origin: 'http://localhost:3000' } })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/globe/summary', headers: { origin: 'http://127.0.0.1:5179' } })).status, 403);
  assert.equal((await req(br.port, { path: '/ai/globe/summary', headers: { origin: 'null' } })).status, 403);
  assert.equal(asked, before, 'a refused origin asks for nothing');
  words = false;
  const r = await req(br.port, { path: '/ai/globe/summary' });
  assert.equal(r.status, 403);
  assert.deepEqual(JSON.parse(r.body), { error: 'words off' });
  assert.equal(asked, before, 'words off: no facts, no model');
  await br.close();
});

test('summary: 429 past the bucket (1 a second, burst 3); a refused request does not spend a token', async () => {
  const summary = { wordsOn: () => true, line: async () => ({ line: 'WATCHING PLANES IN TEXAS', source: 'template' }) };
  const { br } = await boot({ summary });
  for (let i = 0; i < 3; i++) assert.equal((await req(br.port, { path: '/ai/globe/summary', headers: { origin: 'http://localhost:1' } })).status, 403);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await req(br.port, { path: '/ai/globe/summary' })).status);
  assert.deepEqual(codes.slice(0, 3), [200, 200, 200]);
  assert.deepEqual(codes.slice(3), [429, 429]);
  const tight = await boot({ summary, summaryRate: { perSec: 1, burst: 1 } });
  assert.equal((await req(tight.br.port, { path: '/ai/globe/summary' })).status, 200);
  assert.equal((await req(tight.br.port, { path: '/ai/globe/summary' })).status, 429);
  await tight.br.close();
  await br.close();
});

test('summary: there is no summary event type on the stream: an emitted one is reduced to { type, t }', async () => {
  const { bus, br } = await boot();
  const p = stream(br.port, evs => evs.some(e => e.event === 'summary'));
  await new Promise(r => setTimeout(r, 60));
  bus.emit('summary', { line: 'HEAVY AIR TRAFFIC OVER TEXAS', source: 'model', text: 'x' });
  const { events } = await p;
  const e = events.find(x => x.event === 'summary');
  assert.deepEqual(Object.keys(e.data).sort(), ['t', 'type']);
  assert.ok(!JSON.stringify(events).includes('HEAVY AIR'));
  await br.close();
});

test('summary: a request puts nothing on the bus and the route is not the stream', async () => {
  const seen = [];
  const summary = { wordsOn: () => true, line: async () => ({ line: 'WATCHING PLANES IN TEXAS', source: 'template' }) };
  const { bus, br } = await boot({ summary });
  bus.on('*', ev => seen.push(ev));
  await req(br.port, { path: '/ai/globe/summary' });
  assert.equal(seen.length, 0);
  await br.close();
});

// ---- plan 23 task 5: a route line carries mode, min and km (all three or none, only on a line), and a tour op carries an id ----
test('public stream: a draw line with mode, min and km passes with exactly those fields; mode is one of three words, min 1 to 10080, km 1 to 4000, all integers', async () => {
  const line = { op: 'draw', shape: 'line', id: 'route', pts: [[30.27, -97.74], [32.78, -96.8]] };
  const good = [{ ...line, mode: 'drive', min: 208, km: 314 }, { ...line, mode: 'walk', min: 1, km: 1 }, { ...line, mode: 'bike', min: 10080, km: 4000 }, line];
  const got = await globeOut(good);
  assert.deepEqual([got[0].mode, got[0].min, got[0].km], ['drive', 208, 314]);
  assert.deepEqual([got[1].mode, got[1].min, got[1].km], ['walk', 1, 1]);
  assert.deepEqual([got[2].mode, got[2].min, got[2].km], ['bike', 10080, 4000]);
  assert.ok(!('mode' in got[3]) && !('min' in got[3]) && !('km' in got[3]) && got[3].shape === 'line', 'a plain line is still a plain line');
  assert.deepEqual(Object.keys(got[0]).sort(), ['id', 'km', 'min', 'mode', 'op', 'pts', 'shape', 't', 'type']);
});
test('public stream: every partial, bad or misplaced set of mode, min and km drops the whole event to { type, t }, never a plain line', async () => {
  const line = { op: 'draw', shape: 'line', id: 'route', pts: [[30.27, -97.74], [32.78, -96.8]] }, full = { mode: 'drive', min: 208, km: 314 };
  const bad = [
    { ...line, mode: 'drive' }, { ...line, min: 208 }, { ...line, km: 314 }, { ...line, mode: 'drive', min: 208 }, { ...line, mode: 'drive', km: 314 }, { ...line, min: 208, km: 314 },
    { ...line, ...full, mode: 'plane' }, { ...line, ...full, mode: 'DRIVE' }, { ...line, ...full, mode: ['drive'] }, { ...line, ...full, mode: 5 }, { ...line, ...full, mode: 'constructor' },
    { ...line, ...full, min: 0 }, { ...line, ...full, min: 10081 }, { ...line, ...full, min: 1.5 }, { ...line, ...full, min: '208' }, { ...line, ...full, min: NaN }, { ...line, ...full, min: Infinity }, { ...line, ...full, min: -1 },
    { ...line, ...full, km: 0 }, { ...line, ...full, km: 4001 }, { ...line, ...full, km: 313.5 }, { ...line, ...full, km: '314' }, { ...line, ...full, km: null }, { ...line, ...full, mode: null },
    { ...line, shape: 'pin', pts: [[1, 2]], ...full }, { ...line, shape: 'ring', pts: [[1, 2], [3, 4], [5, 6]], ...full },
    { op: 'draw', shape: 'region', id: 'x', region: 'c-france', ...full },
  ];
  const got = await globeOut(bad);
  got.forEach((g, i) => assert.deepEqual(Object.keys(g).sort(), ['t', 'type'], JSON.stringify(bad[i])));
});
test('public stream: a tour op carries an id matching the id pattern and nothing else; a bad id drops the event', async () => {
  const got = await globeOut([{ op: 'tour', id: 'orbital-watch', lat: 1, name: 'x' }, { op: 'tour', id: 'fly-route' }, { op: 'tour', id: 'stop' }, { op: 'tour', id: 'has space' }, { op: 'tour', id: 'x'.repeat(41) }, { op: 'tour' }, { op: 'tour', id: 5 }, { op: 'tour', id: ['stop'] }]);
  assert.deepEqual(Object.keys(got[0]).sort(), ['id', 'op', 't', 'type']); assert.equal(got[0].id, 'orbital-watch');
  assert.equal(got[1].id, 'fly-route'); assert.equal(got[2].id, 'stop');
  for (const g of got.slice(3)) assert.deepEqual(Object.keys(g).sort(), ['t', 'type']);
});

// ---- Sky Lab (sky_lab): an id and a view with settings, a command, or close; ids and numbers only ----
test('public stream: skylab passes a view with id-and-number settings, a command, or close, and nothing else', async () => {
  const got = await globeOut([
    { op: 'skylab', id: 'sl1a', view: 'sky', params: { year: -9999, dir: 'north' }, name: SECRET, text: SECRET },
    { op: 'skylab', id: 'sl2b', cmd: { op: 'press', control: 'look-freely' }, text: SECRET },
    { op: 'skylab', id: 'sl3c', view: 'exoplanets', params: { sys: '51 Peg' } },
    { op: 'skylab', id: 'sl4d', close: true, view: undefined },
    { op: 'skylab', id: 'sl5e', view: 'orion', params: { q: 'a sentence, with words in it that is long enough' } },
    { op: 'skylab', id: 'sl6f', cmd: { op: 'eval', code: 'x' } },
    { op: 'skylab', view: 'sky' },
    { op: 'skylab', id: 'sl7g', params: { year: 1 } },
    { op: 'skylab', id: 'sl8h', close: true, view: 'sky' },
    { op: 'skylab', id: 'sl9i', view: 'Sky Lab!' },
  ]);
  assert.deepEqual(got[0], { type: 'globe', t: got[0].t, op: 'skylab', id: 'sl1a', view: 'sky', params: { year: -9999, dir: 'north' } });
  assert.deepEqual(got[1], { type: 'globe', t: got[1].t, op: 'skylab', id: 'sl2b', cmd: { op: 'press', control: 'look-freely' } });
  assert.deepEqual(got[2].params, { sys: '51 Peg' });
  assert.deepEqual(got[3], { type: 'globe', t: got[3].t, op: 'skylab', id: 'sl4d', close: true });
  for (const g of got.slice(4)) assert.deepEqual(Object.keys(g).sort(), ['t', 'type']);
  assert.ok(!JSON.stringify(got).includes(SECRET));
});
