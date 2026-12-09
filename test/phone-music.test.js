'use strict';
// The PC's music on the phone (src/core/phone/music.js and the /api/music routes). Synthetic players and keys only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createPhoneStore } = require('../src/core/phone/store');
const { createGate } = require('../src/core/phone/gate');
const { createPairing } = require('../src/core/phone/pairing');
const { createPhoneServer } = require('../src/core/phone/server');
const { createPhoneMusic, parseLrc, artOf, sameSig } = require('../src/core/phone/music');
const native = require('../src/core/phone/native');

const HOSTNAME = 'pc.example.ts.net';
const ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com';

function fakeYtm(over = {}) {
  const calls = [];
  const st = { loggedIn: true, playing: { videoId: 'abcDEF12345', title: 'Song One', artist: 'Band', album: 'Record', state: 1, time: 42.5, duration: 200, like: 'INDIFFERENT' },
    queue: { index: 0, items: [{ title: 'Song One' }, { title: 'Song Two', artist: 'Band' }], automix: [{ title: 'Song Three', artist: 'Other' }], repeat: 'NONE' }, ...over };
  return {
    calls, st, connected: true,
    status: async () => st,
    like: async v => { calls.push(['like', v]); st.playing.like = v; return { ok: true, value: v }; },
    repeat: async m => { calls.push(['repeat', m]); st.queue.repeat = { none: 'NONE', list: 'ALL', track: 'ONE' }[m]; return { ok: true }; },
    shuffle: async () => { calls.push(['shuffle']); return { ok: true }; },
    resumeBlocked: async () => { calls.push(['resume']); return true; },
  };
}
function fakeMedia(sessions = []) {
  const acts = [];
  return { acts, state: async () => ({ sessions, system: { volume: 0.4, muted: false } }), act: async c => { acts.push(c); return { ok: true }; } };
}

test('parseLrc: stamps to milliseconds, several stamps on one line, tags skipped, sorted', () => {
  const lines = parseLrc('[ar:Band]\n[00:12.50] first\n[00:05.00][01:00.25] chorus\n[00:20.123]last\nno stamp');
  assert.deepStrictEqual(lines, [{ t: 5000, text: 'chorus' }, { t: 12500, text: 'first' }, { t: 20123, text: 'last' }, { t: 60250, text: 'chorus' }]);
  assert.deepStrictEqual(parseLrc(''), []);
});

test('artOf: only allowed image hosts, else the video still; nothing for a bad id', () => {
  assert.strictEqual(artOf({ art: 'https://lh3.googleusercontent.com/x=w120', videoId: 'abcDEF12345' }), 'https://lh3.googleusercontent.com/x=w120');
  assert.strictEqual(artOf({ art: 'https://evil.example/x.jpg', videoId: 'abcDEF12345' }), 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg');
  assert.strictEqual(artOf({ videoId: '../../x' }), null);
});

test('now: YouTube Music first, with up next, like and repeat; the system volume from Windows', async () => {
  const m = createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia(), now: () => 1000 });
  const st = await m.now();
  assert.strictEqual(st.source, 'ytmusic');
  assert.strictEqual(st.playing, true);
  assert.deepStrictEqual(st.track, { id: 'abcDEF12345', title: 'Song One', artist: 'Band', album: 'Record', art: 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg', duration: 200 });
  assert.strictEqual(st.position, 42.5);
  assert.strictEqual(st.volume, 0.4);
  assert.strictEqual(st.repeat, 'none');
  assert.deepStrictEqual(st.next.map(n => n.title), ['Song Two', 'Song Three']);
  assert.ok(st.sig.includes('abcDEF12345'));
});

test('now: falls back to a Windows player, then to nothing playing', async () => {
  const media = fakeMedia([{ app: 'Spotify', title: 'Other', artist: 'Them', status: 'paused', current: true, position: 10, duration: 100, can: { seek: true } }]);
  let st = await createPhoneMusic({ ytm: null, media }).now();
  assert.strictEqual(st.source, 'pc');
  assert.strictEqual(st.app, 'Spotify');
  assert.strictEqual(st.playing, false);
  assert.strictEqual(st.can.like, false);
  st = await createPhoneMusic({ ytm: null, media: fakeMedia() }).now();
  assert.strictEqual(st.track, null);
  assert.strictEqual(st.ok, true);
});

test('control: transport goes to the media service on the YouTube tab; like and repeat to YouTube Music; bad input refused', async () => {
  const ytm = fakeYtm(), media = fakeMedia();
  const m = createPhoneMusic({ ytm, media });
  assert.strictEqual((await m.control({ action: 'toggle' })).ok, true);
  assert.deepStrictEqual(media.acts.pop(), { action: 'pause', app: 'youtube' });
  await m.control({ action: 'next' });
  assert.deepStrictEqual(media.acts.pop(), { action: 'next', app: 'youtube' });
  await m.control({ action: 'seek', value: 90 });
  assert.deepStrictEqual(media.acts.pop(), { action: 'seek', to: 90, app: 'youtube' });
  await m.control({ action: 'volume', value: 1.7 });
  assert.deepStrictEqual(media.acts.pop(), { action: 'volume', set: 1 });
  const liked = await m.control({ action: 'like', value: 'LIKE' });
  assert.strictEqual(liked.like, 'LIKE');
  await m.control({ action: 'repeat', value: 'track' });
  assert.deepStrictEqual(ytm.calls.at(-1), ['repeat', 'track']);
  assert.strictEqual((await m.control({ action: 'rm -rf' })).ok, false);
  assert.strictEqual((await m.control({ action: 'like', value: 'LOVE' })).ok, false);
  assert.strictEqual((await m.control({ action: 'volume', value: 'loud' })).ok, false);
});

test('control: play that Chrome blocks is retried with the Windows play key', async () => {
  const ytm = fakeYtm();
  ytm.st.playing.state = 2;
  const media = fakeMedia();
  media.act = async c => { media.acts.push(c); return { ok: false, message: 'Chrome didn\'t play' }; };
  const r = await createPhoneMusic({ ytm, media }).control({ action: 'play' });
  assert.deepStrictEqual(ytm.calls.at(-1), ['resume']);
  assert.notStrictEqual(r.ok, false);
});

test('wait: returns at once when the phone is behind, and when the song changes', async () => {
  const ytm = fakeYtm();
  let t = 0;
  // the song plays on (its position follows the clock), then changes after 6 s
  const m = createPhoneMusic({ ytm, media: fakeMedia(), now: () => t, sleep: async ms => { t += ms; ytm.st.playing.time = 42.5 + t / 1000; if (t > 6000) ytm.st.playing = { ...ytm.st.playing, videoId: 'zzzZZZ99999', title: 'New' }; } });
  const first = await m.wait('old');
  assert.strictEqual(first.track.title, 'Song One');
  const next = await m.wait(first.sig, 25000);
  assert.strictEqual(next.track.title, 'New');
  assert.ok(t > 6000 && t < 25000);
});

test('sameSig: playback moving on is the same; a seek, a pause or another song is not', () => {
  assert.strictEqual(sameSig('ytmusic|a|1|0.4@1000', 'ytmusic|a|1|0.4@1002'), true);
  assert.strictEqual(sameSig('ytmusic|a|1|0.4@1000', 'ytmusic|a|1|0.4@1040'), false);
  assert.strictEqual(sameSig('ytmusic|a|1|0.4@1000', 'ytmusic|a|0|0.4@1000'), false);
  assert.strictEqual(sameSig('ytmusic|a|1|0.4@1000', ''), false);
});

test('lyrics: synced lines from LRCLIB, cached per song; plain when there are no stamps', async () => {
  let asked = 0;
  const lyrics = { get: async () => { asked++; return { ok: true, rec: { title: 'Song One', artist: 'Band', text: 'a\nb', synced: '[00:01.00] a\n[00:03.00] b' } }; } };
  const m = createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia(), lyrics });
  const a = await m.lyrics();
  assert.deepStrictEqual(a.lines, [{ t: 1000, text: 'a' }, { t: 3000, text: 'b' }]);
  await m.lyrics();
  assert.strictEqual(asked, 1);
  const plain = await createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia(), lyrics: { get: async () => ({ ok: true, rec: { title: 'x', text: 'just words', synced: '' } }) } }).lyrics();
  assert.strictEqual(plain.plain, 'just words');
});

// ---------- the routes ----------
function softPhone() {
  const mk = () => { const k = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); return { priv: k.privateKey, spki: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }; };
  const main = mk(), widget = mk();
  const sign = (key, purpose, challenge, extra = '') => crypto.sign('sha256', native.message(purpose, HOSTNAME, challenge, extra), { key: key.priv, dsaEncoding: 'der' }).toString('base64url');
  return { main, widget, sign,
    pairBody: challenge => ({ challenge, key: main.spki, widgetKey: widget.spki, signature: sign(main, 'pair', challenge, native.keyHash(widget.spki)), widgetSignature: sign(widget, 'pair-widget', challenge, native.keyHash(main.spki)), name: 'Galaxy' }) };
}

async function setup(music, tap = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-music-'));
  const store = createPhoneStore({ dir });
  const gate = createGate({ store, alert: () => {}, onAttempt: e => store.appendAttempt(e) });
  const pairing = createPairing({ store });
  const server = createPhoneServer({ gate, pairing, chat: async x => x, port: 0, music, tap });
  const { port } = await server.start();
  async function req(p, { body = {}, token, ip = '100.101.102.103' } = {}) {
    const h = { host: HOSTNAME, 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': ip, 'tailscale-user-login': OWNER };
    if (token) h.authorization = `Bearer ${token}`;
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: h }, res => { const c = []; res.on('data', x => c.push(x)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString('utf8') })); });
      q.on('error', reject); q.end(JSON.stringify(body));
    });
    let json = null; try { json = JSON.parse(r.text); } catch { /* text */ }
    return { ...r, json };
  }
  const phone = softPhone();
  const s = await req('/api/pair/start', { body: { code: pairing.newCode().code, native: true } });
  const device = (await req('/api/pair/native', { body: phone.pairBody(s.json.challenge) })).json.device;
  async function pass({ key = phone.widget, purpose = 'music', ip } = {}) {
    const c = await req('/api/music/start', { ip });
    assert.strictEqual(c.status, 200, c.text);
    return req('/api/music/pass', { body: { deviceId: device.id, challenge: c.json.challenge, signature: phone.sign(key, purpose, c.json.challenge) }, ip });
  }
  async function unlock() {
    const c = await req('/api/unlock/start', { body: { native: true } });
    const r = await req('/api/unlock/native', { body: { deviceId: device.id, challenge: c.json.challenge, signature: phone.sign(phone.main, 'unlock', c.json.challenge) } });
    assert.strictEqual(r.status, 200, r.text);
    return r.json.token;
  }
  async function stream(token, quality) {
    return new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: '/api/music/listen', method: 'POST', headers: { host: HOSTNAME, 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '100.101.102.103', 'tailscale-user-login': OWNER, authorization: `Bearer ${token}` } }, res => {
        const c = []; res.on('data', x => { c.push(x); if (Buffer.concat(c).length >= 16 + 4096) { resolve({ status: res.statusCode, body: Buffer.concat(c) }); q.destroy(); } });
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c) }));
      });
      q.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
      q.end(JSON.stringify({ quality }));
    });
  }
  return { req, pass, unlock, stream, server, device, done: () => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('music routes: the widget key gets a pass for music only; the main key, a widget signature and no token do not', async () => {
  const music = createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia() });
  const s = await setup(music);
  try {
    assert.strictEqual((await s.req('/api/music')).status, 401);
    assert.strictEqual((await s.pass({ purpose: 'widget' })).status, 401);
    const p = await s.pass();
    assert.strictEqual(p.status, 200, p.text);
    const st = await s.req('/api/music', { token: p.json.pass });
    assert.strictEqual(st.status, 200, st.text);
    assert.strictEqual(st.json.track.title, 'Song One');
    const c = await s.req('/api/music/control', { token: p.json.pass, body: { action: 'next' } });
    assert.strictEqual(c.status, 200, c.text);
    assert.strictEqual((await s.req('/api/music/control', { token: p.json.pass, body: { action: 'format' } })).status, 400);
    // a pass is no session: chat, weather and the inbox still say locked
    assert.strictEqual((await s.req('/api/chat', { token: p.json.pass, body: { text: 'hi' } })).status, 401);
    assert.strictEqual((await s.req('/api/inbox', { token: p.json.pass })).status, 401);
    // from another tailnet address it is useless
    assert.strictEqual((await s.req('/api/music', { token: p.json.pass, ip: '100.101.102.104' })).status, 401);
    // panic and unpair end it
    s.server.endMusicPasses([s.device.id]);
    assert.strictEqual((await s.req('/api/music', { token: p.json.pass })).status, 401);
  } finally { s.done(); }
});

test('music routes: a newer pass replaces the old one; no music on the PC is a 404 for the pass', async () => {
  const s = await setup(createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia() }));
  try {
    const a = await s.pass(), b = await s.pass();
    assert.strictEqual((await s.req('/api/music', { token: a.json.pass })).status, 401);
    assert.strictEqual((await s.req('/api/music', { token: b.json.pass })).status, 200);
  } finally { s.done(); }
  const none = await setup(null);
  try { assert.strictEqual((await none.req('/api/music/start')).status, 404); } finally { none.done(); }
});

// ---------- listening on the phone (listen.js) ----------
const { EventEmitter } = require('node:events');
const { createOpus, opusStep, OPUS_RATES, listenTargets, createAudioTap, streamTo, createAdpcm, decodeBlock, BLOCK } = require('../src/core/phone/listen');

function sine(frames, rate = 48000, hz = 440, amp = 12000) {
  const b = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) { const v = Math.round(amp * Math.sin(2 * Math.PI * hz * i / rate)); b.writeInt16LE(v, i * 4); b.writeInt16LE(-v, i * 4 + 2); }
  return b;
}

test('ADPCM: whole blocks only, a quarter of the size, and it decodes close to the original', () => {
  const enc = createAdpcm();
  const pcm = sine(BLOCK * 3 + 100);
  const blocks = enc(pcm);
  assert.strictEqual(blocks.length, 3);
  assert.strictEqual(blocks[0].length, 8 + BLOCK);
  const back = Buffer.concat(blocks.map(decodeBlock));
  let sig = 0, noise = 0;
  for (let i = 0; i < back.length; i += 2) { const a = pcm.readInt16LE(i), d = back.readInt16LE(i) - a; sig += a * a; noise += d * d; }
  const snr = 10 * Math.log10(sig / noise);
  assert.ok(snr > 20, `SNR ${snr.toFixed(1)} dB`);
  // the last 100 frames wait for the next call
  assert.strictEqual(enc(sine(BLOCK - 100)).length, 1);
});

function fakeSpawn() {
  const kids = [];
  const spawn = (cmd, args) => {
    const k = new EventEmitter(); k.args = args;
    k.stdout = new EventEmitter(); k.stderr = new EventEmitter();
    k.kill = () => { k.killed = true; k.emit('exit', null); };
    kids.push(k);
    return k;
  };
  return { spawn, kids };
}

test('audio tap: starts with the first listener, sends whole frames, stops after the last leaves', async () => {
  const { spawn, kids } = fakeSpawn();
  const tap = createAudioTap({ spawn, platform: 'win32', graceMs: 10 });
  const got = []; let rate = null;
  const off = tap.on({ format: r => { rate = r; }, data: d => got.push(d), end: () => {} });
  assert.strictEqual(kids.length, 1);
  kids[0].stdout.emit('data', Buffer.from('{"rate":44100,"channels":2}\n\x01\x02\x03'));
  kids[0].stdout.emit('data', Buffer.from([4, 5, 6, 7, 8]));
  assert.strictEqual(rate, 44100);
  assert.deepStrictEqual([...Buffer.concat(got)], [1, 2, 3, 4, 5, 6, 7, 8]);
  off();
  await new Promise(r => setTimeout(r, 30));
  assert.ok(kids[0].killed);
  // not Windows: the listener is told at once
  let why = '';
  createAudioTap({ spawn, platform: 'linux' }).on({ format() {}, data() {}, end: w => { why = w; } });
  assert.match(why, /Windows/);
});

test('listen targets: the playing media app plus Jarvis, never chat apps', () => {
  const st = { sessions: [
    { id: 'Chrome', app: 'Chrome', process: 'chrome', status: 'playing' },
    { id: 'Spotify.exe', app: 'Spotify', process: null, status: 'paused' },
    { id: 'com.squirrel.Discord.Discord', app: 'Discord', process: 'discord', status: 'playing' },
  ] };
  assert.deepStrictEqual(listenTargets(st, 77), { apps: ['chrome'], pids: [77] });
  // nothing playing: every media app Windows knows (named from its id when it has no audio yet)
  st.sessions[0].status = 'paused';
  assert.deepStrictEqual(listenTargets(st, 77).apps, ['chrome', 'spotify']);
  assert.deepStrictEqual(listenTargets(null, 77), { apps: [], pids: [77] });
});

test('audio tap: captures only the target apps, and follows a new one', async () => {
  const { spawn, kids } = fakeSpawn();
  let t = { apps: ['chrome'], pids: [77] };
  const logs = [];
  const tap = createAudioTap({ spawn, platform: 'win32', graceMs: 10, watchMs: 15, targets: async () => t, log: m => logs.push(m) });
  const rates = [];
  const off = tap.on({ format: r => rates.push(r), data() {}, end() {} });
  await new Promise(r => setTimeout(r, 5));
  assert.strictEqual(kids.length, 1);
  assert.deepStrictEqual(kids[0].args.slice(-4), ['-Apps', 'chrome', '-Pids', '77']);
  kids[0].stdout.emit('data', Buffer.from('{"rate":48000,"channels":2,"mode":"apps"}\n'));
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(kids.length, 1);   // same apps: no restart
  t = { apps: ['spotify'], pids: [77] };
  await new Promise(r => setTimeout(r, 40));
  assert.strictEqual(kids.length, 2);
  assert.ok(kids[0].killed);
  assert.deepStrictEqual(kids[1].args.slice(-4), ['-Apps', 'spotify', '-Pids', '77']);
  kids[1].stdout.emit('data', Buffer.from('{"rate":48000,"channels":2,"mode":"device"}\n'));
  assert.ok(logs.some(m => /every app/.test(m)));
  off(); tap.stop();
});

function hasOpus() { try { require('opusscript'); return true; } catch { return false; } }

test('opus: 20 ms packets, length first, that decode back to the music', { skip: !hasOpus() && 'opusscript not installed' }, () => {
  const Opus = require('opusscript');
  const enc = createOpus({ Opus });
  const pcm = Buffer.alloc(960 * 4 * 50);
  for (let i = 0; i < 960 * 50; i++) { const v = Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / 48000)); pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2); }
  const packets = [...enc(pcm.subarray(0, 1000)), ...enc(pcm.subarray(1000))];
  assert.strictEqual(packets.length, 50);
  const total = packets.reduce((a, p) => a + p.length, 0);
  assert.ok(total < 50 * 400 && total > 50 * 100, `about 96 kbit/s, got ${total * 8} bits in 1 s`);
  const dec = new Opus(48000, 2);
  const out = Buffer.concat(packets.map(p => { assert.strictEqual(p.readUInt16LE(0), p.length - 2); return Buffer.from(dec.decode(p.subarray(2))); }));
  let sum = 0; for (let i = 960 * 10; i < 960 * 40; i++) sum += out.readInt16LE(i * 4) ** 2;
  assert.ok(Math.sqrt(sum / (960 * 30)) > 4000, 'the tone survives');
  enc.setLevel(3); assert.strictEqual(enc.bitrate, OPUS_RATES[3]);
  dec.delete(); enc.close();
});

test('opus: steps down when the network falls behind, back up once it keeps up', () => {
  assert.strictEqual(opusStep({ level: 0, backlogMs: 500, now: 5000, changedAt: 0, clearSince: 0 }), 1);
  assert.strictEqual(opusStep({ level: 1, backlogMs: 500, now: 5000, changedAt: 4000, clearSince: 0 }), 1);   // not twice in 2 s
  assert.strictEqual(opusStep({ level: 3, backlogMs: 900, now: 9000, changedAt: 0, clearSince: 0 }), 3);       // already lowest
  assert.strictEqual(opusStep({ level: 2, backlogMs: 0, now: 30000, changedAt: 10000, clearSince: 14000 }), 1);
  assert.strictEqual(opusStep({ level: 2, backlogMs: 0, now: 30000, changedAt: 20000, clearSince: 14000 }), 2);
  assert.strictEqual(opusStep({ level: 0, backlogMs: 0, now: 90000, changedAt: 0, clearSince: 1 }), 0);
});

test('stream: opus when asked and the PC can, else ADPCM; a slow network lowers the bit rate', () => {
  const made = [];
  class FakeOpus { constructor() { this.rate = 0; made.push(this); } setBitrate(b) { this.rate = b; } encode() { return Buffer.alloc(this.rate / 400); } delete() {} }
  FakeOpus.Application = { AUDIO: 2049 };
  const run = (opts, r = 48000) => {
    let l; const tap = { on: x => { l = x; return () => {}; } };
    const out = [];
    const res = Object.assign(new EventEmitter(), { headersSent: false, writableLength: 0, writeHead() { res.headersSent = true; }, write: b => out.push(b), end() {} });
    streamTo(res, tap, opts);
    l.format(r);
    return { l, out, res };
  };
  let t = 0;
  const s = run({ quality: 'opus', Opus: FakeOpus, now: () => t });
  assert.strictEqual(s.out[0][4], 2);
  assert.strictEqual(s.out[0].readUInt32LE(12), 960);
  s.l.data(Buffer.alloc(960 * 4 * 3));
  assert.strictEqual(s.out.length, 4);
  assert.strictEqual(made[0].rate, 96000);
  s.res.writableLength = 12000 * 0.6; t = 3000;   // 600 ms waiting at 96 kbit/s
  s.l.data(Buffer.alloc(960 * 4));
  assert.strictEqual(made[0].rate, 64000);
  // no Opus on the PC, or not 48 kHz: ADPCM
  assert.strictEqual(run({ quality: 'opus', Opus: null }).out[0][4], 1);
  assert.strictEqual(run({ quality: 'opus', Opus: FakeOpus }, 44100).out[0][4], 1);
});

test('stream: a restarted tap at another rate ends the stream', () => {
  let l; let ended = false;
  const tap = { on: x => { l = x; return () => {}; } };
  const res = Object.assign(new EventEmitter(), { headersSent: false, writableLength: 0, writeHead() { res.headersSent = true; }, write() {}, end() { ended = true; } });
  streamTo(res, tap, {});
  l.format(48000); l.format(48000);
  assert.strictEqual(ended, false);
  l.format(44100);
  assert.strictEqual(ended, true);
});

test('stream: the head names the codec and rate; PCM passes through; ADPCM sends blocks', () => {
  for (const quality of ['high', 'saver']) {
    let l;
    const tap = { on: x => { l = x; return () => {}; } };
    const out = []; let status = 0;
    const res = Object.assign(new EventEmitter(), { headersSent: false, writableLength: 0, writeHead: s => { status = s; res.headersSent = true; }, write: b => out.push(b), end() {} });
    streamTo(res, tap, { quality });
    l.format(48000);
    l.data(sine(BLOCK));
    assert.strictEqual(status, 200);
    const h = out[0];
    assert.strictEqual(h.subarray(0, 4).toString(), 'JVA1');
    assert.strictEqual(h[4], quality === 'saver' ? 1 : 0);
    assert.strictEqual(h.readUInt32LE(8), 48000);
    assert.strictEqual(out[1].length, quality === 'saver' ? 8 + BLOCK : BLOCK * 4);
  }
});

test('listen routes: a ticket only from the unlocked app; the widget pass cannot listen', async () => {
  const s = await setup(createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia() }));
  try {
    const p = await s.pass();
    assert.strictEqual((await s.req('/api/music/listen/start', { token: p.json.pass })).status, 401);
    assert.strictEqual((await s.req('/api/music/listen', { token: p.json.pass })).status, 401);
  } finally { s.done(); }
});

test('listen routes: the unlocked app gets a ticket, the ticket streams the PC sound; panic ends it', async () => {
  let l = null;
  const tap = { on: x => { l = x; setImmediate(() => { x.format(48000); x.data(sine(2048)); }); return () => { l = null; }; } };
  const s = await setup(createPhoneMusic({ ytm: fakeYtm(), media: fakeMedia() }), tap);
  try {
    const token = await s.unlock();
    const t = await s.req('/api/music/listen/start', { token });
    assert.strictEqual(t.status, 200, t.text);
    const r = await s.stream(t.json.ticket, 'high');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.subarray(0, 4).toString(), 'JVA1');
    s.server.endMusicPasses();
    assert.strictEqual((await s.req('/api/music/listen', { token: t.json.ticket })).status, 401);
  } finally { s.done(); }
});

test('resampler: 192 kHz comes out at 48 kHz, a quarter of the frames, a tone kept and one above 24 kHz removed', () => {
  const { createResampler } = require('../src/core/phone/listen');
  const rs = createResampler(192000);
  assert.strictEqual(rs.rate, 48000);
  assert.strictEqual(createResampler(176400).rate, 44100);
  assert.strictEqual(createResampler(48000).push(Buffer.alloc(8)).length, 8);
  const rms = (rate, hz) => {
    const r = createResampler(192000);
    const parts = [];
    for (let c = 0; c < 10; c++) parts.push(r.push(sine(1920, 192000, hz, 10000).fill(0, 0, 0)));   // 10 chunks, odd sizes not needed: 1920 frames each
    const out = Buffer.concat(parts);
    let s = 0, n = 0;
    for (let i = 4000; i < out.length; i += 4) { const v = out.readInt16LE(i); s += v * v; n++; }
    return { frames: out.length / 4, rms: Math.sqrt(s / n) };
  };
  // sine() restarts its phase each chunk, so use one long tone instead
  const tone = hz => { const r = createResampler(192000); const b = sine(19200, 192000, hz, 10000); const out = Buffer.concat([r.push(b.subarray(0, 40000)), r.push(b.subarray(40000))]);
    let s = 0, n = 0; for (let i = 2000; i < out.length; i += 4) { const v = out.readInt16LE(i); s += v * v; n++; } return { frames: out.length / 4, rms: Math.sqrt(s / n) }; };
  const low = tone(1000), high = tone(40000);
  assert.ok(Math.abs(low.frames - 4800) <= 20, `frames ${low.frames}`);
  assert.ok(low.rms > 6500, `1 kHz kept: ${low.rms}`);
  assert.ok(high.rms < 300, `40 kHz removed: ${high.rms}`);
  void rms;
});
