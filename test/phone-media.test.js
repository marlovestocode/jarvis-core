'use strict';
// Phone app phases 2 to 5: hold-to-talk, Jarvis's voice, photos, push pings and the inbox, weather here, the globe's home pin.
// Synthetic audio, images and endpoints only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createPhone } = require('../src/core/phone');
const { createPush, createInbox, endpointOk, vapidHeader } = require('../src/core/phone/push');
const { pcmOf, jpegOf, wavBytes, STATIC } = require('../src/core/phone/server');
const { createPolicy } = require('../src/core/net/policy');
const { loadConfig } = require('../src/core/config');
const globeTex = require('../scripts/make-phone-globe');
const { createSoftPasskey } = require('./helpers/soft-passkey');

const HOST = 'pc.example.ts.net', ORIGIN = `https://${HOST}`, OWNER = 'owner@example.com';
const FCM = 'https://fcm.googleapis.com/fcm/send/abcDEF123_-:APA91bExampleTokenForTestsOnly';

async function setup(deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone3-'));
  const alerts = [];
  const phone = createPhone({ dir, chat: deps.chat || (async t => `echo: ${t}`), port: 0, alert: t => alerts.push(t), ...deps });
  await phone.start();
  function req(p, { method = 'POST', body = {}, token, accept } = {}) {
    const h = { host: HOST, 'tailscale-user-login': OWNER, 'x-forwarded-for': '100.101.102.103' };
    if (method === 'POST') { h['content-type'] = 'application/json'; h.origin = ORIGIN; }
    if (token) h.authorization = `Bearer ${token}`;
    if (accept) h.accept = accept;
    return new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: phone.address().port, path: p, method, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => { const buf = Buffer.concat(chunks), text = buf.toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* ndjson or audio */ } resolve({ status: res.statusCode, buf, text, json, type: res.headers['content-type'] }); });
      });
      q.on('error', reject);
      if (method === 'POST') q.end(JSON.stringify(body)); else q.end();
    });
  }
  const pk = createSoftPasskey();
  async function login() {
    const code = phone.newCode().code;
    const s = await req('/api/pair/start', { body: { code } });
    await req('/api/pair/finish', { body: { ...pk.create({ challenge: s.json.challenge, origin: ORIGIN, rpId: HOST }), name: 'Pixel' } });
    const u = await req('/api/unlock/start');
    const f = await req('/api/unlock/finish', { body: pk.get({ challenge: u.json.challenge, origin: ORIGIN, rpId: HOST }) });
    assert.strictEqual(f.status, 200, f.text);
    return f.json.token;
  }
  return { dir, phone, req, login, alerts, done: () => { phone.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// one second of a quiet synthetic tone, base64 16-bit PCM
function tone(sec = 1) {
  const pcm = new Int16Array(16000 * sec);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(3000 * Math.sin(i / 8));
  return Buffer.from(pcm.buffer).toString('base64');
}
const lines = text => text.trim().split('\n').map(l => JSON.parse(l));

// ---------- Phase 2: voice ----------
test('hold-to-talk: the PC hears the audio, sends the words back first, then the reply', async () => {
  let got = null;
  const s = await setup({ voice: { transcribe: async (pcm, rate) => { got = { n: pcm.length, rate, type: pcm.constructor.name }; return 'is it raining'; } }, chat: async t => `reply to ${t}` });
  try {
    const token = await s.login();
    const r = await s.req('/api/voice', { token, body: { audio: tone(1) }, accept: 'application/x-ndjson' });
    assert.strictEqual(r.status, 200);
    const out = lines(r.text);
    assert.deepStrictEqual(out[0], { heard: 'is it raining' });
    assert.deepStrictEqual(out.at(-1), { reply: 'reply to is it raining' });
    assert.deepStrictEqual(got, { n: 16000, rate: 16000, type: 'Int16Array' });
    // not streaming: one JSON answer with both
    const j = await s.req('/api/voice', { token, body: { audio: tone(1) } });
    assert.strictEqual(j.json.heard, 'is it raining');
    assert.strictEqual(j.json.reply, 'reply to is it raining');
  } finally { s.done(); }
});

test('hold-to-talk: nothing heard is a gentle error, not a turn; bad audio and no session are refused', async () => {
  let turns = 0;
  const s = await setup({ voice: { transcribe: async () => '' }, chat: async () => { turns++; return 'x'; } });
  try {
    const token = await s.login();
    const r = await s.req('/api/voice', { token, body: { audio: tone(1) }, accept: 'application/x-ndjson' });
    assert.match(lines(r.text).at(-1).error, /didn't catch that/);
    assert.strictEqual(turns, 0);
    assert.strictEqual((await s.req('/api/voice', { token, body: { audio: 'not base64!!' } })).status, 400);
    assert.strictEqual((await s.req('/api/voice', { token, body: { audio: tone(0.1) } })).status, 400);   // too short
    assert.strictEqual((await s.req('/api/voice', { body: { audio: tone(1) } })).status, 401);
  } finally { s.done(); }
});

test('hold-to-talk: a smart reminder goes back as words only when the phone keeps reminders itself', async () => {
  let turns = 0;
  const s = await setup({ voice: { transcribe: async () => 'remind me to take the trash out when I get home' }, chat: async t => { turns++; return `reply to ${t}`; } });
  try {
    const token = await s.login();
    const r = await s.req('/api/voice', { token, body: { audio: tone(1), localReminders: true }, accept: 'application/x-ndjson' });
    const out = lines(r.text);
    assert.deepStrictEqual(out[0], { heard: 'remind me to take the trash out when I get home', local: 'reminder' });
    assert.deepStrictEqual(out.at(-1), { reply: '', local: true });
    assert.strictEqual(turns, 0);
    // an older phone that doesn't ask: the PC answers as before
    const old = await s.req('/api/voice', { token, body: { audio: tone(1) }, accept: 'application/x-ndjson' });
    assert.match(lines(old.text).at(-1).reply, /^reply to remind me/);
    assert.strictEqual(turns, 1);
  } finally { s.done(); }
});

test('isPhoneReminder: an ask and a home or rain trigger', () => {
  const { isPhoneReminder } = require('../src/core/phone/server');
  assert.ok(isPhoneReminder('Remind me to call mom when I get home'));
  assert.ok(isPhoneReminder('let me know when it stops raining'));
  assert.ok(isPhoneReminder('remind me to grab the umbrella before it rains'));
  assert.ok(!isPhoneReminder('remind me at 5 pm to call mom'));
  assert.ok(!isPhoneReminder('is it going to rain when I get home'));
});

test('pcmOf takes 16-bit PCM from 0.3 to 30 seconds only', () => {
  assert.strictEqual(pcmOf(tone(1)).length, 16000);
  assert.strictEqual(pcmOf(Buffer.alloc(16000 * 2 * 31).toString('base64')), null);
  assert.strictEqual(pcmOf(Buffer.alloc(16001).toString('base64')), null);   // odd byte count
  assert.strictEqual(pcmOf(123), null);
});

test('a reply in Jarvis\'s voice comes back as a WAV file; without the voice, 503', async () => {
  const s = await setup({ speak: async text => ({ pcm: new Int16Array(240).fill(text.length), rate: 24000 }) });
  try {
    const token = await s.login();
    const r = await s.req('/api/speak', { token, body: { text: 'Clear tonight.' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.type, 'audio/wav');
    assert.strictEqual(r.buf.toString('latin1', 0, 4), 'RIFF');
    assert.strictEqual(r.buf.readUInt32LE(24), 24000);
    assert.strictEqual(r.buf.length, 44 + 480);
    assert.strictEqual((await s.req('/api/speak', { token, body: { text: '' } })).status, 400);
    assert.strictEqual((await s.req('/api/speak', { body: { text: 'hi' } })).status, 401);
  } finally { s.done(); }
  const q = await setup({ speak: async () => null });
  try { assert.strictEqual((await q.req('/api/speak', { token: await q.login(), body: { text: 'hi' } })).status, 503); } finally { q.done(); }
});

test('the phone\'s speaking speed reaches the voice, clamped; the answer length reaches the turn, only as short or detailed', async () => {
  const rates = [];
  const extras = [];
  const s = await setup({
    speak: async (text, o) => { rates.push(o?.rate); return { pcm: new Int16Array(24), rate: 24000 }; },
    voice: { transcribe: async () => 'is it raining' },
    chat: async (t, device, onStatus, extra) => { extras.push(extra.length ?? null); return 'ok'; },
  });
  try {
    const token = await s.login();
    for (const rate of [1.3, 9, 0.1, 'fast', undefined]) await s.req('/api/speak', { token, body: { text: 'Hi.', rate } });
    assert.deepStrictEqual(rates, [1.3, 1.6, 0.7, 1, 1]);
    for (const length of ['short', 'detailed', 'novel', undefined]) await s.req('/api/chat', { token, body: { text: 'why', length } });
    await s.req('/api/voice', { token, body: { audio: tone(1), length: 'short' } });
    assert.deepStrictEqual(extras, ['short', 'detailed', null, null, 'short']);
  } finally { s.done(); }
});

test('wavBytes writes a mono 16-bit header', () => {
  const w = wavBytes(new Int16Array([1, -1]), 16000);
  assert.strictEqual(w.toString('latin1', 8, 12), 'WAVE');
  assert.strictEqual(w.readUInt16LE(22), 1);
  assert.strictEqual(w.readUInt16LE(34), 16);
  assert.strictEqual(w.readUInt32LE(40), 4);
});

// ---------- Phase 4: photos and location ----------
test('a photo goes to the local model in memory; only a JPEG is taken; a failure is said plainly', async () => {
  let seen = null;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
  const s = await setup({ photo: async (img, q) => { seen = { len: img.length, q, isBuf: Buffer.isBuffer(img) }; if (q === 'fail') throw new Error('the GPU has no room'); return 'A red mug on a desk.'; } });
  try {
    const token = await s.login();
    const r = await s.req('/api/photo', { token, body: { image: jpeg.toString('base64'), text: 'what is this' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.reply, 'A red mug on a desk.');
    assert.deepStrictEqual(seen, { len: jpeg.length, q: 'what is this', isBuf: true });
    assert.strictEqual((await s.req('/api/photo', { token, body: { image: Buffer.from('GIF89a........').toString('base64') } })).status, 400);
    assert.match((await s.req('/api/photo', { token, body: { image: jpeg.toString('base64'), text: 'fail' } })).json.reply, /no room/);
    assert.strictEqual((await s.req('/api/photo', { body: { image: jpeg.toString('base64') } })).status, 401);
    assert.ok(!fs.readdirSync(s.dir).some(f => /\.jpe?g$/i.test(f)), 'no photo is written to disk');
  } finally { s.done(); }
});

test('jpegOf checks the JPEG start bytes and the size', () => {
  assert.ok(jpegOf(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200)]).toString('base64')));
  assert.strictEqual(jpegOf(Buffer.alloc(200).toString('base64')), null);
  assert.strictEqual(jpegOf(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1600 * 1024)]).toString('base64')), null);
});

test('weather here: the location is rounded to about 1 km before it is used; a bad one is refused', async () => {
  let got = null;
  const s = await setup({ here: async (lat, lon) => { got = [lat, lon]; return 'Here: 61°F, cloudy.'; } });
  try {
    const token = await s.login();
    const r = await s.req('/api/here', { token, body: { lat: 32.448736, lon: -99.733144 } });
    assert.strictEqual(r.json.text, 'Here: 61°F, cloudy.');
    assert.deepStrictEqual(got, [32.45, -99.73]);
    assert.strictEqual((await s.req('/api/here', { token, body: { lat: 200, lon: 0 } })).status, 400);
    assert.strictEqual((await s.req('/api/here', { token, body: { lat: 'x', lon: 0 } })).status, 400);
    assert.strictEqual((await s.req('/api/here', { body: { lat: 1, lon: 1 } })).status, 401);
  } finally { s.done(); }
});

// ---------- Phase 5: globe ----------
test('the globe gets the home pin, and the texture and globe files are served', async () => {
  const s = await setup({ globe: () => ({ home: { name: 'Hometown', lat: 10, lon: 20 } }) });
  try {
    const token = await s.login();
    assert.deepStrictEqual((await s.req('/api/globe', { token })).json, { home: { name: 'Hometown', lat: 10, lon: 20 } });
    for (const p of ['/globe.js', '/rec-worklet.js', '/globe-earth.png']) {
      const r = await s.req(p, { method: 'GET' });
      assert.strictEqual(r.status, 200, p);
      assert.strictEqual(r.type, STATIC.get(p)[1]);
    }
  } finally { s.done(); }
});

test('the globe texture builder round-trips a grey PNG', () => {
  const px = new Uint8Array(8 * 4).map((_, i) => i * 7);
  const img = globeTex.decodePng(globeTex.encodeGrey(8, 4, px));
  assert.deepStrictEqual([img.width, img.height, img.ch], [8, 4, 1]);
  assert.deepStrictEqual([...img.data], [...px]);
});

// ---------- Phase 3: push and inbox ----------
test('only Chrome\'s FCM push addresses are accepted', () => {
  assert.ok(endpointOk(FCM));
  assert.ok(endpointOk('https://fcm.googleapis.com/wp/abcdefghijklmnopqrstuvwxyz'));
  for (const bad of [
    'http://fcm.googleapis.com/fcm/send/abcdefghijklmnopqrstuvwxyz',
    'https://fcm.googleapis.com.evil.example/fcm/send/abcdefghijklmnopqrstuvwxyz',
    'https://updates.push.services.mozilla.com/wpush/v2/abcdefghijklmnopqrstuvwxyz',
    'https://user:pw@fcm.googleapis.com/fcm/send/abcdefghijklmnopqrstuvwxyz',
    'https://fcm.googleapis.com:8443/fcm/send/abcdefghijklmnopqrstuvwxyz',
    'https://fcm.googleapis.com/fcm/send/short',
    'https://fcm.googleapis.com/fcm/send/abcdefghijklmnopqrstuvwxyz?x=1',
    'https://127.0.0.1/fcm/send/abcdefghijklmnopqrstuvwxyz',
    'https://FCM.googleapis.com/fcm/send/abcdefghijklmnopqrstuvwxyz',
  ]) assert.strictEqual(endpointOk(bad), false, bad);
});

test('the VAPID token is an ES256 JWT for the push service, under 24 h, with no personal contact', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64url');
  const now = Date.UTC(2026, 11, 5);
  const h = vapidHeader({ endpoint: FCM, privateKey, publicKey: raw, now });
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h);
  assert.ok(m, h);
  assert.strictEqual(m[4], raw);
  const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
  assert.strictEqual(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp * 1000 - now <= 24 * 3600e3 && claims.exp * 1000 > now);
  assert.match(claims.sub, /^mailto:jarvis-phone@example\.invalid$/);
  assert.ok(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
});

test('a ping is an empty POST to the subscribed address, only when the policy allows; 410 drops the address', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jpush-'));
  try {
    const calls = [];
    let status = 201, allow = true;
    const push = createPush({ file: path.join(dir, 'p.json'), sleep: async () => {}, allowed: () => (allow ? { ok: true } : { ok: false, reason: 'phone lookups are off' }), fetch: async (url, o) => { calls.push({ url, o }); return { ok: status < 300, status }; } });
    const key = push.publicKey();
    assert.strictEqual(Buffer.from(key, 'base64url').length, 65);
    assert.strictEqual(push.publicKey(), key, 'the key is kept');
    assert.strictEqual(createPush({ file: path.join(dir, 'p.json') }).publicKey(), key, 'and survives a restart');
    assert.ok(!fs.readFileSync(path.join(dir, 'p.json'), 'utf8').includes('BEGIN'), 'no PEM lying around');
    assert.strictEqual(push.subscribe('d1', 'https://evil.example/fcm/send/abcdefghijklmnopqrstuvwxyz').ok, false);
    assert.ok(push.subscribe('d1', FCM).ok);
    assert.deepStrictEqual(await push.ping(), { sent: 1, failed: 0 });
    assert.strictEqual(calls[0].url, FCM);
    assert.strictEqual(calls[0].o.body, undefined, 'no payload');
    assert.strictEqual(calls[0].o.headers['Content-Length'], '0');
    assert.match(calls[0].o.headers.Authorization, /^vapid t=/);
    allow = false;
    assert.deepStrictEqual(await push.ping(), { sent: 0, failed: 1 });
    assert.strictEqual(calls.length, 1, 'refused by the policy: nothing sent');
    allow = true; status = 410;
    await push.ping();
    assert.strictEqual(push.count(), 0, 'gone address dropped');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pings inside a minute are coalesced into one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jpush-'));
  try {
    let t = 1e6, n = 0, waited = [];
    const push = createPush({ file: path.join(dir, 'p.json'), now: () => t, sleep: async ms => { waited.push(ms); t += ms; }, allowed: () => ({ ok: true }), fetch: async () => { n++; return { ok: true, status: 201 }; } });
    push.subscribe('d1', FCM);
    await push.ping();
    assert.strictEqual(n, 1);
    const a = push.ping(), b = push.ping();
    assert.strictEqual(a, b, 'one pending ping');
    await a;
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(waited, [0, 60000], 'the second waited out the minute');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('notify fills the inbox the phone reads once; nothing before pairing; unpair forgets the push address', async () => {
  const sentTo = [];
  const s = await setup({ allowed: () => ({ ok: true }), fetch: async url => { sentTo.push(url); return { ok: true, status: 201 }; } });
  try {
    assert.strictEqual(s.phone.notify('before pairing'), false);
    const token = await s.login();
    assert.strictEqual((await s.req('/api/push/subscribe', { token, body: { endpoint: 'https://evil.example/x' } })).status, 400);
    assert.strictEqual((await s.req('/api/push/subscribe', { token, body: { endpoint: FCM } })).status, 200);
    const k = await s.req('/api/push/key', { token });
    assert.strictEqual(Buffer.from(k.json.key, 'base64url').length, 65);
    assert.strictEqual(k.json.on, true);
    assert.ok(s.phone.notify('Reminder: call the dentist.', 'reminder'));
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(sentTo, [FCM]);
    const box = await s.req('/api/inbox', { token });
    assert.deepStrictEqual(box.json.items.map(i => [i.text, i.kind]), [['Reminder: call the dentist.', 'reminder']]);
    assert.deepStrictEqual((await s.req('/api/inbox', { token })).json.items, [], 'read once');
    assert.strictEqual((await s.req('/api/inbox')).status, 401);
    assert.strictEqual(s.phone.status().push.phones, 1);
    s.phone.stop();
    assert.strictEqual(s.phone.notify('phone access off'), false, 'nothing queued while phone access is off');
    s.phone.unpair(s.phone.status().devices[0].id);
    assert.strictEqual(s.phone.status().push.phones, 0);
  } finally { s.done(); }
});

test('a refused stranger also lands in the owner\'s phone inbox; while paused, nothing is queued', async () => {
  const s = await setup();
  try {
    const token = await s.login();
    // a stranger: another tailnet login, five bad tries
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => {
        const q = http.request({ host: '127.0.0.1', port: s.phone.address().port, path: '/api/hello', method: 'GET', headers: { host: HOST, 'tailscale-user-login': 'stranger@example.com', 'x-forwarded-for': '100.64.0.9' } }, res => { res.resume(); res.on('end', resolve); });
        q.end();
      });
    }
    const items = (await s.req('/api/inbox', { token })).json.items;
    assert.ok(items.some(i => i.kind === 'security'), JSON.stringify(items));
    s.phone.panic('a test');
    assert.strictEqual(s.phone.notify('while paused'), false);
  } finally { s.done(); }
});

test('the inbox keeps the newest 30 for a day', () => {
  let t = 0;
  const box = createInbox({ now: () => t });
  for (let i = 0; i < 40; i++) box.add(`n${i}`);
  assert.strictEqual(box.size(), 30);
  t = 25 * 3600e3;
  assert.deepStrictEqual(box.take(), []);
  assert.strictEqual(box.add('   '), false);
});

// ---------- the allowlist entry ----------
test('fcm.googleapis.com is allowed only as source phone, and online.phone is off by default', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jcfg-'));
  try {
    const config = loadConfig(dir);
    assert.strictEqual(config.online.phone, false);
    const off = createPolicy(() => config);
    assert.strictEqual(off.allowed(FCM, 'phone').ok, false);
    const on = createPolicy(() => ({ ...config, online: { ...config.online, phone: true } }));
    assert.strictEqual(on.allowed(FCM, 'phone').ok, true);
    assert.strictEqual(on.allowed('https://fcm.googleapis.com:444/x', 'phone').ok, false);
    assert.strictEqual(on.allowed('https://android.googleapis.com/gcm/send/x', 'phone').ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('hold-to-talk: an unsure guess is sent back to check, and no turn runs', async () => {
  let turns = 0;
  const s = await setup({ voice: { transcribe: async () => 'x', hear: async () => ({ text: 'playing a script to Dallas', unsure: true }) }, chat: async () => { turns++; return 'x'; } });
  try {
    const token = await s.login();
    const r = await s.req('/api/voice', { token, body: { audio: tone(1) }, accept: 'application/x-ndjson' });
    const out = lines(r.text);
    assert.deepStrictEqual(out[0], { heard: 'playing a script to Dallas', unsure: true });
    assert.deepStrictEqual(out.at(-1), { reply: '', unsure: true });
    const j = await s.req('/api/voice', { token, body: { audio: tone(1) } });
    assert.strictEqual(j.json.heard, 'playing a script to Dallas');
    assert.strictEqual(j.json.unsure, true);
    assert.strictEqual(turns, 0);
  } finally { s.done(); }
});
