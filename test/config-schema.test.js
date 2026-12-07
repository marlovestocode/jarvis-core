'use strict';
// Config schema, configVersion and migrations (blueprint section 5). merge() still decides what is kept; the schema names what it refuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS, CONFIG_VERSION, MIGRATIONS, schema, validateConfig, migrate, loadConfig, saveConfig, inspectConfig } = require('../src/core/config');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-cfgs-'));
const put = (d, obj) => fs.writeFileSync(path.join(d, 'config.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));

test('defaults and their meaning are unchanged: the security switches keep their values', () => {
  assert.equal(DEFAULTS.online.broker, false);
  assert.equal(DEFAULTS.online.alerts, false);
  assert.equal(DEFAULTS.online.finance, true);
  assert.equal(DEFAULTS.online.enabled, true);
  assert.equal(DEFAULTS.speakerMode, 'guest');
  assert.equal(DEFAULTS.speakerGate, true);
  assert.equal(DEFAULTS.provider, 'null');
  assert.equal(DEFAULTS.configVersion, CONFIG_VERSION);
  assert.equal(CONFIG_VERSION, 4);
});

test('a v0 file (no configVersion) loads with its values unchanged and is not logged as a problem', () => {
  const d = tmp(), lines = [];
  put(d, { provider: 'ollama', voiceRate: 1.2, wakeEnabled: true, online: { weather: false, broker: true }, speakerMode: 'block', user: { name: 'Sam' } });
  const c = loadConfig(d, { log: l => lines.push(l) });
  assert.equal(c.provider, 'ollama');
  assert.equal(c.voiceRate, 1.2);
  assert.equal(c.online.weather, false);
  assert.equal(c.online.broker, true);
  assert.equal(c.online.finance, true);
  assert.equal(c.speakerMode, 'block');
  assert.equal(c.user.name, 'Sam');
  assert.equal(c.configVersion, 4);
  assert.deepEqual(lines, ['config: migrated config.json from version 0 to 1 (stamp configVersion)', 'config: migrated config.json from version 1 to 2 (voice piper to kokoro)', 'config: migrated config.json from version 2 to 3 (screen vision on the main model)', 'config: migrated config.json from version 3 to 4 (whisper prompt v0 to v2)']);
});

test('the file gains configVersion on the next save, and a current file loads silently', () => {
  const d = tmp();
  put(d, { voiceRate: 1.1 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'config.json'), 'utf8')).configVersion, undefined);
  saveConfig(d, loadConfig(d));
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'config.json'), 'utf8')).configVersion, 4);
  const lines = [];
  assert.equal(loadConfig(d, { log: l => lines.push(l) }).voiceRate, 1.1);
  assert.deepEqual(lines, []);
});

test('v1 -> v2: a saved Piper voice moves to Kokoro once; another choice is kept, and Piper chosen after that sticks', () => {
  const d = tmp();
  put(d, { configVersion: 1, engines: { stt: 'whisper', tts: 'piper', wake: 'whisper' } });
  const c = loadConfig(d);
  assert.equal(c.engines.tts, 'kokoro');
  assert.equal(c.engines.stt, 'whisper');
  put(d, { configVersion: 1, engines: { tts: 'windows' } });
  assert.equal(loadConfig(d).engines.tts, 'windows');
  put(d, { configVersion: 2, engines: { tts: 'piper' } });
  assert.equal(loadConfig(d).engines.tts, 'piper');
  assert.deepEqual(migrate({ configVersion: 1 }).raw, { configVersion: 1 }, 'a file with no engines is left alone');
});

test('v2 to v3: screen vision moves to the main model; the old default capture size 1280 becomes 1024, a hand-set size stays', () => {
  const d = tmp();
  put(d, { configVersion: 2, vision: { model: 'jarvis-vision', keepAlive: '1m', maxEdge: 1280 } });
  const c = loadConfig(d);
  assert.deepEqual(c.vision, { maxEdge: 1024, maxTokens: 300 });
  assert.equal(migrate({ configVersion: 2, vision: { maxEdge: 800 } }).raw.vision.maxEdge, 800);
  assert.deepEqual(migrate({ configVersion: 2 }).raw, { configVersion: 2 }, 'a file with no vision is left alone');
});

test('migrations: ordered, one step each, and every version up to the current one has a step', () => {
  MIGRATIONS.forEach((m, i) => { assert.equal(m.from, i); assert.equal(m.to, i + 1); assert.equal(typeof m.run, 'function'); });
  assert.equal(MIGRATIONS.at(-1).to, CONFIG_VERSION);
  assert.deepEqual(migrate({ a: 1 }), { raw: { a: 1 }, from: 0, to: CONFIG_VERSION });
  assert.equal(migrate({ configVersion: -3 }).from, 0);
  assert.equal(migrate({ configVersion: 'x' }).from, 0);
  assert.equal(migrate(null).to, CONFIG_VERSION);
});

test('a file from a newer build is read for what it knows and says so', () => {
  const d = tmp(), lines = [];
  put(d, { configVersion: 9, voiceRate: 1.3, futureThing: true });
  const c = loadConfig(d, { log: l => lines.push(l) });
  assert.equal(c.voiceRate, 1.3);
  assert.equal(c.futureThing, undefined);
  assert.equal(c.configVersion, CONFIG_VERSION);
  assert.match(lines[0], /version 9, newer than this build/);
  assert.equal(inspectConfig(d).config.configVersion, CONFIG_VERSION);
});

test('an invalid security value falls back to the default, with a log line, never a crash', () => {
  const d = tmp(), lines = [];
  put(d, { online: { broker: 'yes', alerts: 1, finance: null, weather: false }, speakerMode: 'allow', speakerThreshold: 5, speakerGuestBelow: 0.9, vad: 'x', wakeInterrupt: 7 });
  const c = loadConfig(d, { log: l => lines.push(l) });
  assert.equal(c.online.broker, false);   // the Alpaca switch stays OFF unless it is a real boolean true
  assert.equal(c.online.alerts, false);
  assert.equal(c.online.finance, true);
  assert.equal(c.online.weather, false);  // the valid one is kept
  assert.equal(c.speakerMode, 'guest');
  assert.equal(c.speakerThreshold, DEFAULTS.speakerThreshold);
  assert.equal(c.vad, 'silero');
  assert.equal(c.wakeInterrupt, 'now');
  const text = lines.join('\n');
  for (const k of ['online.broker', 'online.alerts', 'online.finance', 'speakerMode', 'speakerThreshold', 'speakerGuestBelow', 'vad', 'wakeInterrupt']) assert.match(text, new RegExp(`config: ${k.replace('.', '\\.')} `), k);
  assert.doesNotMatch(text, /online\.weather/);
});

test('garbage never crashes the load: wrong shapes everywhere give the defaults', () => {
  const d = tmp();
  for (const raw of ['[]', '"x"', '7', 'null', JSON.stringify({ online: 5, hotkeys: [], proactive: null, news: { feeds: 'x' }, pc: { apps: [] }, engines: 'a', brief: { newsCount: 'many', lastDate: 3 }, ollama: { host: 1 } })]) {
    put(d, raw);
    const c = loadConfig(d, { log: () => {} });
    assert.deepEqual(c, DEFAULTS, raw);
    fs.rmSync(path.join(d, 'config.broken.json'), { force: true });
  }
  put(d, '{not json');
  assert.deepEqual(loadConfig(d), DEFAULTS);
});

test('the schema covers every default, with enums and ranges on the security-relevant ones', () => {
  for (const k of Object.keys(DEFAULTS)) assert.ok(schema.properties[k], `schema lacks ${k}`);
  for (const [k, s] of Object.entries(schema.sections)) for (const sub of Object.keys(DEFAULTS[k])) assert.ok(s.properties[sub], `schema lacks ${k}.${sub}`);
  assert.deepEqual(schema.properties.speakerMode.enum, ['guest', 'block']);
  assert.equal(schema.sections.online.properties.broker.type, 'boolean');
  assert.equal(schema.sections.online.properties.finance.type, 'boolean');
  assert.equal(schema.sections.online.properties.alerts.type, 'boolean');
  assert.equal(schema.properties.speakerThreshold.minimum, 0.2);
  assert.equal(schema.properties.speakerThreshold.maximum, 0.9);
});

test('whatever the file holds, what merge() keeps always passes the schema', () => {
  const d = tmp();
  const junk = [null, 0, -1, 1e9, 0.5, 'x', '', 'block', true, false, [], {}, [1], { a: 1 }];
  let seed = 7;
  const pick = () => junk[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % junk.length];
  for (let i = 0; i < 60; i++) {
    const raw = {};
    for (const [k, def] of Object.entries(DEFAULTS)) {
      if (def && typeof def === 'object' && !Array.isArray(def)) raw[k] = Object.fromEntries(Object.keys(def).map(s => [s, pick()]));
      else raw[k] = pick();
    }
    put(d, raw);
    const c = loadConfig(d, { log: () => {} });
    assert.deepEqual(validateConfig(c), [], JSON.stringify(raw).slice(0, 120));
    fs.rmSync(path.join(d, 'config.broken.json'), { force: true });
  }
});

test('validateConfig names the path and the problem', () => {
  const got = validateConfig({ online: { broker: 'no' }, speakerMode: 'x', speakerThreshold: 0.05, proactive: { quietStart: '9pm' }, hotkeys: 'nope' });
  const by = Object.fromEntries(got.map(p => [p.path, p.problem]));
  assert.match(by['online.broker'], /boolean/);
  assert.match(by.speakerMode, /one of guest, block/);
  assert.match(by.speakerThreshold, /below 0\.2/);
  assert.match(by['proactive.quietStart'], /wrong form/);
  assert.match(by.hotkeys, /object/);
  assert.deepEqual(validateConfig({}), []);
  assert.deepEqual(validateConfig(null), []);
});
