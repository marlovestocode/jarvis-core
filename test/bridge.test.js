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
