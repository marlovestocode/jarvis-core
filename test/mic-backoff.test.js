'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// a fake Electron: the hidden mic window records the commands sent to the mic page
const handlers = {};
const sent = [];
let lastWin = null;
class FakeWin {
  constructor() { this.webContents = { send: (_ch, c) => sent.push(c) }; this.destroyed = false; lastWin = this; }
  loadFile() {} on() {} isDestroyed() { return this.destroyed; } destroy() { this.destroyed = true; }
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
