'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// a fake Electron: the hidden mic window records the commands sent to the mic page
const handlers = {};
const sent = [];
let lastWin = null;
const wins = [];
class FakeWin {
  constructor() { this.ev = {}; this.webContents = { send: (_ch, c) => sent.push(c), on: (ev, fn) => { this.ev['wc:' + ev] = fn; } }; this.destroyed = false; wins.push(this); lastWin = this; }
  loadFile() {} on(ev, fn) { this.ev[ev] = fn; } isDestroyed() { return this.destroyed; } destroy() { if (this.destroyed) return; this.destroyed = true; this.ev.closed?.(); }
}
const realLoad = Module._load;
Module._load = (req, ...a) => (req === 'electron' ? { BrowserWindow: FakeWin, ipcMain: { on: (ch, fn) => { handlers[ch] = fn; } } } : realLoad(req, ...a));
const { createMic } = require('../src/main/mic');
Module._load = realLoad;

function setup() {
  sent.length = 0;
  let t = 1000, dev = 'gone-mic';
  const logs = [];
  const mic = createMic({
    getDeviceId: () => dev, onFrame() {}, log: (...a) => logs.push(a.join(' ')), now: () => t,
    // as in main.js: a failure makes the state idle, and the state handler starts the mic again at once
    onStatus: s => { if (!s.ok) mic.start(); },
  });
  mic.ensure();
  const e = { sender: lastWin.webContents };
  handlers['mic:ready'](e);
  mic.start();
  const starts = () => sent.filter(c => c.cmd === 'start');
  return { mic, e, logs, starts, advance: ms => { t += ms; }, setDevice: d => { dev = d; } };
}

test('mic: a failing device is retried after a back-off, not in a tight loop, and logged once', async () => {
  const { mic, e, logs, starts, advance } = setup();
  assert.equal(starts().length, 1);
  for (let i = 0; i < 50; i++) handlers['mic:status'](e, { ok: false, reason: 'OverconstrainedError: ' });
  assert.equal(starts().length, 1, 'no instant restarts');
  assert.equal(logs.filter(l => /mic unavailable/.test(l)).length, 1, 'one log line per outage');
  advance(120000);                                  // past any back-off; the one pending timer then fires
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(starts().length, 2, 'retried once after the back-off');
  handlers['mic:status'](e, { ok: true, reason: 'the chosen microphone is not available, using the default microphone' });
  assert.ok(logs.some(l => /mic works again after 50 failed tries/.test(l)));
  assert.ok(logs.some(l => /using the default microphone/.test(l)));
  mic.destroy();
});

test('mic: choosing another device is tried at once, even during a back-off', () => {
  const { mic, e, starts, setDevice } = setup();
  handlers['mic:status'](e, { ok: false, reason: 'OverconstrainedError: ' });
  assert.equal(starts().length, 1);
  setDevice('quadcast');
  mic.start();
  assert.equal(starts().length, 2);
  assert.equal(starts()[1].deviceId, 'quadcast');
  mic.destroy();
});

test('mic: stop cancels a pending retry', async () => {
  const { mic, e, starts } = setup();
  handlers['mic:status'](e, { ok: false, reason: 'x' });
  mic.stop();
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(starts().length, 1);
  mic.destroy();
});

test('mic: a crashed mic page is dropped, its sounds fail at once, and a fresh page comes only after the back-off', async () => {
  const { mic, e, advance } = setup();
  const crashed = lastWin;
  const before = wins.length;
  // a sentence is playing when the page dies
  const playing = mic.play(new Int16Array(16000 * 5), 16000).then(() => null, err => err);
  await new Promise(r => setImmediate(r));
  const t0 = Date.now();
  crashed.ev['wc:render-process-gone']({}, { reason: 'crashed' });
  const err = await playing;
  assert.ok(Date.now() - t0 < 1000, 'the sound failed at once, not after its 8 s guard');
  assert.match(err.message, /mic page stopped/);
  assert.ok(crashed.destroyed, 'the dead window is destroyed');
  assert.equal(wins.length, before, 'no new page during the back-off');
  // frames or commands from the dead page are ignored
  handlers['mic:ready'](e);
  mic.start();
  assert.equal(wins.length, before, 'start() waits out the back-off too');
  advance(2500);
  await new Promise(r => setTimeout(r, 2100));
  assert.equal(wins.length, before + 1, 'one fresh page after the back-off');
  mic.destroy();
});

test('mic: play() waits for the page without polling and starts when it is ready', async () => {
  sent.length = 0;
  const mic = createMic({ getDeviceId: () => null, onFrame() {}, onStatus() {} });
  const p = mic.play(new Int16Array(160), 16000);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(sent.filter(c => c.cmd === 'play').length, 0, 'nothing sent before the page is ready');
  handlers['mic:ready']({ sender: lastWin.webContents });
  await new Promise(r => setImmediate(r));
  const cmd = sent.find(c => c.cmd === 'play');
  assert.ok(cmd, 'sent once the page said ready');
  handlers['mic:played']({ sender: lastWin.webContents }, { id: cmd.id, phase: 'ended' });
  await p;
  mic.destroy();
});
