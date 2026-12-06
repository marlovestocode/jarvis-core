const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS, loadConfig, saveConfig } = require('../src/core/config');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-cfg-'));

test('config: missing file → DEFAULTS', () => {
  assert.deepEqual(loadConfig(tmp()), DEFAULTS);
  assert.equal(DEFAULTS.provider, 'null');
  assert.equal(DEFAULTS.port, 47801);
  assert.deepEqual(DEFAULTS.hotkeys, { chat: 'Control+Space', voice: 'Control+Shift+Space' });
});

test('config: unknown keys dropped, bad types → default for that key', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({
    voiceRate: 'x', bogus: 1, wakeEnabled: true, engines: { stt: 'foo', tts: 5, extra: 'y' }, hotkeys: 'nope', micDeviceId: 'abc',
  }));
  const c = loadConfig(d);
  assert.equal(c.voiceRate, 1.0);
  assert.equal('bogus' in c, false);
  assert.equal(c.wakeEnabled, true);
  assert.deepEqual(c.engines, { stt: 'foo', tts: 'kokoro', wake: 'whisper' });
  assert.deepEqual(c.hotkeys, DEFAULTS.hotkeys);
  assert.equal(c.micDeviceId, 'abc');
});

test('config: saveConfig then loadConfig round-trips', () => {
  const d = tmp();
  const c = { ...DEFAULTS, voiceRate: 1.5, hotkeys: { chat: 'Control+Alt+J', voice: 'Control+Shift+Space' } };
  saveConfig(d, c);
  assert.deepEqual(loadConfig(d), c);
});

test('config: corrupt JSON → DEFAULTS and file renamed config.broken.json', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), '{not json');
  assert.deepEqual(loadConfig(d), DEFAULTS);
  assert.equal(fs.existsSync(path.join(d, 'config.broken.json')), true);
  assert.equal(fs.existsSync(path.join(d, 'config.json')), false);
});

test('config: DEFAULTS is not mutated by callers', () => {
  const c = loadConfig(tmp());
  c.engines.stt = 'zzz';
  assert.equal(DEFAULTS.engines.stt, 'whisper');
});

test('config: vad is silero by default (Gate 1); only silero or energy are kept', () => {
  assert.equal(DEFAULTS.vad, 'silero');
  for (const [v, want] of [['silero', 'silero'], ['energy', 'energy'], ['foo', 'silero'], [3, 'silero']]) {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ vad: v }));
    assert.equal(loadConfig(d).vad, want, String(v));
  }
});

test('config: sttModel defaults to small.en and sttGpu to true; a bare .bin file name is kept, anything else refused', () => {
  assert.equal(DEFAULTS.sttModel, 'ggml-small.en-q5_1.bin');
  assert.equal(DEFAULTS.sttGpu, true);
  for (const [v, want] of [['ggml-base.en.bin', 'ggml-base.en.bin'], ['../evil.bin', 'ggml-small.en-q5_1.bin'], ['x.exe', 'ggml-small.en-q5_1.bin'], [5, 'ggml-small.en-q5_1.bin']]) {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ sttModel: v }));
    assert.equal(loadConfig(d).sttModel, want, String(v));
  }
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ sttGpu: 'yes' }));
  assert.equal(loadConfig(d).sttGpu, true);
});

test('config: sttPrompt is v2 by default; only v0, v1, v2 or none are kept', () => {
  assert.equal(DEFAULTS.sttPrompt, 'v2');
  for (const [v, want] of [['v1', 'v1'], ['v2', 'v2'], ['none', 'none'], ['v9', 'v2'], [1, 'v2']]) {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ sttPrompt: v }));
    assert.equal(loadConfig(d).sttPrompt, want, String(v));
  }
});

test('config: an older file saying v0 (the old default) moves to v2 once; v0 chosen in a current file stays', () => {
  const old = tmp();
  fs.writeFileSync(path.join(old, 'config.json'), JSON.stringify({ configVersion: 3, sttPrompt: 'v0' }));
  assert.equal(loadConfig(old).sttPrompt, 'v2');
  const now = tmp();
  fs.writeFileSync(path.join(now, 'config.json'), JSON.stringify({ configVersion: 4, sttPrompt: 'v0' }));
  assert.equal(loadConfig(now).sttPrompt, 'v0');
});

test('config: wakeInterrupt is now by default; now or sentence are kept', () => {
  assert.equal(DEFAULTS.wakeInterrupt, 'now');
  for (const [v, want] of [['sentence', 'sentence'], ['now', 'now'], ['later', 'now'], [true, 'now']]) {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ wakeInterrupt: v }));
    assert.equal(loadConfig(d).wakeInterrupt, want, String(v));
  }
});

test('config: endSilenceMs (700 = old) is clamped to 300..1500; continuationGuard is a boolean, off until Gate 4', () => {
  assert.equal(DEFAULTS.endSilenceMs, 700);
  assert.equal(DEFAULTS.continuationGuard, false);
  for (const [v, want] of [[550, 550], [100, 300], [9000, 1500], ['x', 700]]) {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ endSilenceMs: v, continuationGuard: true }));
    const c = loadConfig(d);
    assert.equal(c.endSilenceMs, want, String(v));
    assert.equal(c.continuationGuard, true);
  }
});

test('config: memory and cortex defaults (W1 E9) and bad values fall back', () => {
  const { DEFAULTS, loadConfig } = require('../src/core/config');
  assert.deepEqual({ ...DEFAULTS.memory }, { autoCapture: true, usePastChats: true });
  assert.deepEqual({ ...DEFAULTS.cortex }, { embedModel: 'nomic-embed-text', wallpaperLabels: true });
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'jcfgm-'));
  require('node:fs').writeFileSync(require('node:path').join(dir, 'config.json'), JSON.stringify({ memory: { autoCapture: 'yes', usePastChats: false }, cortex: { embedModel: 'bad model; rm -rf' } }));
  const c = loadConfig(dir);
  assert.deepEqual(c.memory, { autoCapture: true, usePastChats: false });
  assert.equal(c.cortex.embedModel, 'nomic-embed-text');
  require('node:fs').writeFileSync(require('node:path').join(dir, 'config.json'), JSON.stringify({ cortex: { embedModel: 'mxbai-embed-large:latest' } }));
  assert.equal(loadConfig(dir).cortex.embedModel, 'mxbai-embed-large:latest');
});

test('settings: applyPatch takes the memory switches and refuses non-booleans', () => {
  const { DEFAULTS } = require('../src/core/config');
  const { applyPatch } = require('../src/core/settings');
  const cur = JSON.parse(JSON.stringify(DEFAULTS));
  const ok = applyPatch(cur, { memory: { autoCapture: false, usePastChats: false } }, { providers: new Map(), engines: {} });
  assert.deepEqual(ok.config.memory, { autoCapture: false, usePastChats: false });
  assert.deepEqual(ok.errors, []);
  const bad = applyPatch(cur, { memory: { autoCapture: 'no' } }, { providers: new Map(), engines: {} });
  assert.equal(bad.config.memory.autoCapture, true);
  assert.equal(bad.errors.length, 1);
});

test('library.dir defaults to C:\\JarvisData\\library', () => {
  assert.equal(DEFAULTS.library.dir, 'C:\\JarvisData\\library');
  assert.equal(loadConfig(tmp()).library.dir, 'C:\\JarvisData\\library');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ library: { dir: 'D:\\Books\\zim' } }));
  assert.equal(loadConfig(d).library.dir, 'D:\\Books\\zim');
});

test('relative library.dir is rejected with a reported key', () => {
  const { inspectConfig } = require('../src/core/config');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ library: { dir: 'library\\here' } }));
  assert.equal(loadConfig(d).library.dir, 'C:\\JarvisData\\library');
  assert.ok(inspectConfig(d).ignored.includes('library.dir'));
});

test('speaker mode and learning keys: defaults', () => {
  assert.equal(DEFAULTS.speakerMode, 'guest');
  assert.equal(DEFAULTS.speakerGuestBelow, 0.30);
  assert.equal(DEFAULTS.speakerLearn, true);
  assert.equal(DEFAULTS.speakerLearnAbove, 0.60);
  const c = loadConfig(tmp());
  assert.equal(c.speakerMode, 'guest');
  assert.equal(c.speakerGuestBelow, 0.30);
  assert.equal(c.speakerLearn, true);
  assert.equal(c.speakerLearnAbove, 0.60);
});

test('speaker mode and learning keys: valid values are kept', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ speakerMode: 'block', speakerGuestBelow: 0.2, speakerLearn: false, speakerLearnAbove: 0.7 }));
  const c = loadConfig(d);
  assert.equal(c.speakerMode, 'block');
  assert.equal(c.speakerGuestBelow, 0.2);
  assert.equal(c.speakerLearn, false);
  assert.equal(c.speakerLearnAbove, 0.7);
});

test('speaker mode and learning keys: invalid values fall back and are reported', () => {
  const { inspectConfig } = require('../src/core/config');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ speakerMode: 'open', speakerGuestBelow: 0.05, speakerLearn: 'yes', speakerLearnAbove: 0.99 }));
  const c = loadConfig(d);
  assert.equal(c.speakerMode, 'guest');
  assert.equal(c.speakerGuestBelow, 0.30);
  assert.equal(c.speakerLearn, true);
  assert.equal(c.speakerLearnAbove, 0.60);
  const ign = inspectConfig(d).ignored;
  for (const k of ['speakerMode', 'speakerGuestBelow', 'speakerLearn', 'speakerLearnAbove']) assert.ok(ign.includes(k), k);
});

test('speakerGuestBelow at or above speakerThreshold falls back and is reported', () => {
  const { inspectConfig } = require('../src/core/config');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ speakerThreshold: 0.4, speakerGuestBelow: 0.4 }));
  assert.equal(loadConfig(d).speakerGuestBelow, 0.30);
  assert.ok(inspectConfig(d).ignored.includes('speakerGuestBelow'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ speakerThreshold: 0.45, speakerGuestBelow: 0.44 }));
  assert.equal(loadConfig(d).speakerGuestBelow, 0.44);
});

test('config: brief defaults', () => {
  assert.deepEqual(DEFAULTS.brief, { auto: true, onFirstWake: true, newsCount: 3, lastDate: '' });
});

test('config: brief newsCount clamps to 1-5 and lastDate must be a date or empty', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ brief: { newsCount: 9, lastDate: 'x', auto: false } }));
  const c = loadConfig(d);
  assert.equal(c.brief.newsCount, 5);
  assert.equal(c.brief.lastDate, '');
  assert.equal(c.brief.auto, false);
  assert.equal(c.brief.onFirstWake, true);
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ brief: { newsCount: 0, lastDate: '2026-11-16' } }));
  const c2 = loadConfig(d);
  assert.equal(c2.brief.newsCount, 1);
  assert.equal(c2.brief.lastDate, '2026-11-16');
});

test('config trips defaults and clamps', () => {
  assert.deepEqual(DEFAULTS.trips, { reserveFraction: 0.25, breakEveryMin: 120, mealWindows: [['11:30', '13:30'], ['17:30', '19:30']], leaveBufferMin: 5, mergeWithinMin: 30 });
  assert.equal(DEFAULTS.online.maps, true);
  const d = tmp();
  const load = trips => { fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ trips })); return loadConfig(d).trips; };
  assert.equal(load({ reserveFraction: 0.9 }).reserveFraction, 0.5);
  assert.equal(load({ reserveFraction: 0.01 }).reserveFraction, 0.1);
  assert.equal(load({ breakEveryMin: 10 }).breakEveryMin, 60);
  assert.equal(load({ breakEveryMin: 999 }).breakEveryMin, 240);
  assert.equal(load({ leaveBufferMin: -3 }).leaveBufferMin, 0);
  assert.equal(load({ leaveBufferMin: 99 }).leaveBufferMin, 30);
  assert.equal(load({ mergeWithinMin: 45 }).mergeWithinMin, 45);
  assert.equal(load({ mergeWithinMin: 999 }).mergeWithinMin, 120);
  assert.equal(load({ reserveFraction: 0.3 }).reserveFraction, 0.3);   // a fraction survives the clamp unrounded
  assert.deepEqual(load({ mealWindows: [['08:00', '09:00']] }).mealWindows, [['08:00', '09:00']]);
  for (const bad of ['x', [['25:00', '13:30']], [['11:30']], [['13:30', '11:30']], [], [['11:30', '13:30', '14:00']], [[1, 2]]]) {
    assert.deepEqual(load({ mealWindows: bad }).mealWindows, DEFAULTS.trips.mealWindows, JSON.stringify(bad));
  }
  assert.deepEqual(loadConfig(tmp()).trips, DEFAULTS.trips);
});

test('config trips: schema reports out-of-range values and DEFAULTS stays frozen-safe', () => {
  const { validateConfig } = require('../src/core/config');
  const paths = validateConfig({ trips: { reserveFraction: 0.9, breakEveryMin: 10, leaveBufferMin: 99 } }).map(p => p.path);
  assert.deepEqual(paths.sort(), ['trips.breakEveryMin', 'trips.leaveBufferMin', 'trips.reserveFraction']);
  assert.deepEqual(validateConfig({ trips: {} }), []);
  const c = loadConfig(tmp());
  c.trips.mealWindows[0][0] = '00:00';
  assert.equal(DEFAULTS.trips.mealWindows[0][0], '11:30');
});
