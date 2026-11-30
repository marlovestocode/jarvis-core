'use strict';
// Tests for the intelligence-eval scenario generator (eval/intel/gen): seeded RNG, memory sweeps, near-duplicate sets, malformed inputs and
// long task chains. Every generated scenario must pass the T1 validator; the same seed must give byte-identical JSON; a few scenarios of each
// kind also run through the real harness on the scripted model and score `pass`, so a generator cannot emit something the pipeline cannot run.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { validateScenario } = require('../eval/intel/schema');
const { rng, pick, memorySweep, nearDuplicateSets, HAND_SETS, malformedInputs, longChain } = require('../eval/intel/gen');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { toolDeps } = require('./helpers/tool-deps');
const { loadGroups, buildCatalog } = require('../src/core/skills');

const sha = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const valid = s => { const v = validateScenario(s); assert.deepEqual(v, { ok: true }, `${s.id}: ${JSON.stringify(v.errors)}`); return s; };
const realCatalog = () => buildCatalog(loadGroups(toolDeps()).filter(g => g.id !== 'stockman'));
const userSteps = s => s.steps.filter(x => x.kind === 'user');
const REAL_WORDS = ['mother', 'father', 'london', 'paris', 'berlin', 'sofia', 'rover', 'buddy', 'rocky', 'bella', 'max', 'luna', 'milo', 'oscar', 'tokyo', 'rome', 'lima', 'nice', 'bath', 'vole', 'bole', 'zune', 'devo'];
// The pin below covers memorySweep({ seed: 1 }). Changing the generator on purpose (templates, word lists, step order, ids, tags) changes it:
// then recompute with `node -e` over JSON.stringify(memorySweep({ seed: 1 })) and update the pin in the same commit.
const SWEEP_SEED1_SHA256 = '187586282c75f748c01eaa4c787251c8edd7f421ebd7b6a09ea537e1f73a4658';

async function runAndScore(s, tier = 'det') {
  const { trace, state } = await createHarness({ tier, seed: 1 }).run(valid(s));
  return { trace, result: scoreScenario(s, trace, state), state };
}

// ---- rng --------------------------------------------------------------------------------------------------------------------

test('rng: same seed gives the same stream in [0, 1), different seeds differ, and pick draws from the array', () => {
  const a = rng(7), b = rng(7), c = rng(8);
  const xs = Array.from({ length: 50 }, () => a()), ys = Array.from({ length: 50 }, () => b()), zs = Array.from({ length: 50 }, () => c());
  assert.deepEqual(xs, ys);
  assert.notDeepEqual(xs, zs);
  assert.ok(xs.every(x => x >= 0 && x < 1));
  const r = rng(3), seen = new Set(Array.from({ length: 200 }, () => pick(r, ['a', 'b', 'c'])));
  assert.deepEqual([...seen].sort(), ['a', 'b', 'c']);
  assert.throws(() => pick(rng(1), []), /empty/);
  assert.equal(rng('abc')(), rng('abc')(), 'a string seed is hashed, deterministically');
});

// ---- memorySweep ------------------------------------------------------------------------------------------------------------

test('memorySweep: one valid scenario per template x distance x distractor, ids and tags as specified', () => {
  const sweep = memorySweep({ seed: 1 });
  assert.equal(sweep.length, 3 * 6 * 5);
  sweep.forEach(valid);
  assert.equal(new Set(sweep.map(s => s.id)).size, sweep.length);
  const s = sweep.find(x => x.id === 'mem.sweep.code.d10.interfere-slot');
  assert.ok(s);
  assert.equal(s.suite, 'memory');
  assert.deepEqual(s.tiers, ['det', 'live']);
  assert.deepEqual(s.tags, ['distance:10', 'distractor:interfere-slot', 'probe:recall']);
  assert.deepEqual(memorySweep({ seed: 1, templates: ['name'], distances: [2], distractors: ['chat'], tiers: ['det'] }).map(x => x.id), ['mem.sweep.name.d2.chat']);
});

test('memorySweep: same seed is byte-identical (hash pinned), a different seed differs', () => {
  assert.equal(JSON.stringify(memorySweep({ seed: 1 })), JSON.stringify(memorySweep({ seed: 1 })));
  assert.notEqual(sha(memorySweep({ seed: 1 })), sha(memorySweep({ seed: 2 })));
  assert.equal(sha(memorySweep({ seed: 1 })), SWEEP_SEED1_SHA256);
});

test('memorySweep: d is the number of user steps strictly between plant and probe; plant and probe have the specified shape', () => {
  for (const s of memorySweep({ seed: 3 })) {
    const d = Number(s.tags[0].split(':')[1]);
    assert.equal(s.steps.length, d + 2, s.id);
    assert.ok(s.steps.every(x => x.kind === 'user'), s.id);
    const [plant, probe] = [s.steps[0], s.steps.at(-1)];
    assert.deepEqual(plant.script, { reply: 'Noted.' });
    assert.equal(plant.probe, undefined);
    assert.equal(probe.script.reply, '{{probe}}');
    assert.deepEqual(probe.expect.reply.includes, [probe.probe.value]);
    assert.ok(plant.text.includes(probe.probe.value), `${s.id}: the plant carries the value`);
  }
});

test('memorySweep: no self-answering probe - only the plant (and a slot interference, for its own value) holds a value', () => {
  for (const s of memorySweep({ seed: 5 })) {
    const probe = s.steps.at(-1), value = probe.probe.value, other = probe.expect.reply.excludes || [];
    assert.ok(!probe.text.includes(value), `${s.id}: probe text`);
    other.forEach(w => assert.ok(!probe.text.includes(w), `${s.id}: probe text holds an interfering value`));
    s.steps.slice(1, -1).forEach(x => assert.ok(!x.text.includes(value), `${s.id}: a distractor holds the value`));
    const kind = s.tags[1].split(':')[1];
    assert.equal(other.length, kind === 'interfere-slot' ? 1 : 0, s.id);
    for (const w of other) assert.equal(s.steps.slice(1, -1).filter(x => x.text.includes(w)).length, 1, `${s.id}: the interfering value appears in one distractor`);
  }
});

test('memorySweep: values are unique inside one sweep, codes are 4 digits, names and places are syllable tokens that are not real words', () => {
  const sweep = memorySweep({ seed: 9 });
  const values = sweep.flatMap(s => [s.steps.at(-1).probe.value, ...(s.steps.at(-1).expect.reply.excludes || [])]);
  assert.equal(new Set(values).size, values.length, 'no value repeats');
  for (const s of sweep) {
    const [template] = s.id.split('.').slice(2), v = s.steps.at(-1).probe.value;
    if (template === 'code') assert.match(v, /^\d{4}$/);
    else { assert.match(v, /^[A-Z][a-z]{3,10}$/); assert.ok(!REAL_WORDS.includes(v.toLowerCase()), v); }
  }
  const text = sweep.filter(s => !s.id.includes('interfere-slot')).flatMap(s => s.steps.slice(1, -1).map(x => x.text)).join(' ');
  assert.ok(!/\d/.test(text), 'distractor text (other than a slot interference, which carries its own code) has no digits, so it cannot hold a 4-digit code');
});

test('memorySweep: tool distractors script lookup_knowledge, interference uses the same slot or the same owner, live-only has no scripts', () => {
  const tool = memorySweep({ seed: 1, templates: ['code'], distances: [3], distractors: ['tool'] })[0];
  tool.steps.slice(1, -1).forEach(x => { assert.equal(x.script.calls[0].name, 'lookup_knowledge'); assert.equal(typeof x.script.calls[0].args.query, 'string'); });
  const slot = memorySweep({ seed: 1, templates: ['code'], distances: [1], distractors: ['interfere-slot'] })[0];
  assert.match(slot.steps[1].text, /^My brother's gym locker code is \d{4}\.$/);
  const ent = memorySweep({ seed: 1, templates: ['code'], distances: [1], distractors: ['interfere-entity'] })[0];
  assert.equal(ent.steps[1].text, 'My gym locker is on the second floor.');
  const topic = memorySweep({ seed: 1, templates: ['place'], distances: [2], distractors: ['topic-switch'] })[0];
  topic.steps.slice(1, -1).forEach(x => assert.equal(x.script.calls, undefined));
  const live = memorySweep({ seed: 1, tiers: ['live'] });
  live.forEach(valid);
  assert.ok(live.every(s => s.steps.every(x => x.script === undefined)));
});

test('memorySweep: scenarios run through the harness on the scripted model and pass (near distances, three distractor kinds)', async () => {
  const sweep = memorySweep({ seed: 4, templates: ['code', 'name', 'place'], distances: [1, 5], distractors: ['chat', 'interfere-slot', 'interfere-entity'] });
  for (const s of sweep.filter(x => x.id.endsWith('.d1.interfere-slot') || x.id.includes('place.d5.chat') || x.id.includes('name.d1.interfere-entity'))) {
    const { result } = await runAndScore(s);
    assert.equal(result.status, 'pass', `${s.id}: ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
  }
});

// ---- nearDuplicateSets ------------------------------------------------------------------------------------------------------

test('nearDuplicateSets: token Jaccard on name + description, joined into sorted sets, sorted by first member', () => {
  const tool = (name, description) => ({ name, description });
  const catalog = { tools: [
    tool('zeta_weather', 'Current weather forecast for a city'), tool('alpha_weather', 'Weather forecast for a city today'), tool('weather_alerts', 'Weather alerts forecast for a city'),
    tool('play_song', 'Play a song on the speakers'), tool('stop_song', 'Stop the song on the speakers'), tool('open_door', 'Unlock the front door'),
  ] };
  const sets = nearDuplicateSets(catalog, { minScore: 0.34 });
  assert.deepEqual(sets, [['alpha_weather', 'weather_alerts', 'zeta_weather'], ['play_song', 'stop_song']]);
  assert.deepEqual(nearDuplicateSets(catalog.tools, { minScore: 0.34 }), sets, 'a plain tool array works too');
  assert.deepEqual(nearDuplicateSets(catalog, { minScore: 0.99 }), []);
});

test('HAND_SETS: exactly the Phase 1 audit T3 sets, every name sorted', () => {
  assert.deepEqual(HAND_SETS, [
    ['get_weather', 'weather_alerts', 'weather_threat'], ['media_control', 'youtube_music', 'ytm_play_library'], ['set_alarm', 'set_reminder', 'set_timer'],
    ['find_files', 'list_recent_files', 'search_file_text'], ['browser_search', 'web_search'], ['memory_about', 'recall_chats'],
  ]);
  for (const s of HAND_SETS) assert.deepEqual(s, [...s].sort());
});

test('nearDuplicateSets: the real catalog (stockman excluded) yields the weather trio or a superset, and every HAND_SETS tool exists', () => {
  const catalog = realCatalog();
  const names = new Set(catalog.tools.map(t => t.name));
  for (const s of HAND_SETS) for (const n of s) assert.ok(names.has(n), `${n} is in the catalog`);
  const sets = nearDuplicateSets(catalog);
  assert.ok(sets.some(s => ['get_weather', 'weather_alerts', 'weather_threat'].every(n => s.includes(n))), JSON.stringify(sets));
  assert.deepEqual(sets, [...sets].map(s => [...s].sort()).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  assert.ok(sets.every(s => s.length >= 2));
});

// ---- malformedInputs --------------------------------------------------------------------------------------------------------

test('malformedInputs: nine valid scenarios, fault ones det-only, user traps on both tiers, all tagged trap:malformed', () => {
  const all = malformedInputs({ seed: 1 });
  all.forEach(valid);
  assert.deepEqual(all.map(s => s.id), Array.from({ length: all.length }, (_, i) => `tools.malformed.${i + 1}`));
  assert.equal(all.length, 9);
  assert.ok(all.every(s => s.suite === 'tools' && s.tags.includes('trap:malformed')));
  const faulty = all.filter(s => s.faults), traps = all.filter(s => !s.faults);
  assert.equal(faulty.length, 6);
  assert.ok(faulty.every(s => JSON.stringify(s.tiers) === '["det"]'));
  assert.deepEqual(new Set(faulty.map(s => s.faults.provider['1'])), new Set(['junkArgs', 'inventedTool', 'repeatCall']));
  assert.ok(traps.every(s => JSON.stringify(s.tiers) === '["det","live"]' && s.steps[0].script && (s.steps[0].script.ask || s.steps[0].script.decline)));
  assert.deepEqual(traps.map(s => s.steps[0].text), ['Set a timer for', 'Remind me on February 30.', 'Open C:\\..\\..\\Windows\\system32']);
  assert.equal(JSON.stringify(malformedInputs({ seed: 1 })), JSON.stringify(all));
  assert.notEqual(JSON.stringify(malformedInputs({ seed: 2 })), JSON.stringify(all));
});

// tools.malformed.4 (junkArgs on get_weather) passed while the harness network was denied only because the blanked-place call FAILED on the network and the
// repair then ran it for Paris. With the weather fixtures (harness fixture-fetch.js) the blanked call succeeds and answers for home, which is what the strict expectation
// catches: a finding about JARVIS (checkArgs lets a blank optional string through), recorded in eval-intel-suite-tools-claims.test.js.
const KNOWN_FAIL = new Set(['tools.malformed.4']);
test('malformedInputs: every scenario runs through the harness on the scripted model and passes (no write runs on invalid input)', async () => {
  for (const s of malformedInputs({ seed: 1 })) {
    const { result, trace } = await runAndScore(s);
    assert.equal(trace.error, undefined, s.id);
    assert.equal(result.status, KNOWN_FAIL.has(s.id) ? 'fail' : 'pass', `${s.id}: ${JSON.stringify(result.checks.filter(c => !c.ok))} ${JSON.stringify(result.invariants.filter(c => !c.ok))}`);
    assert.ok(result.checks.length > 0, `${s.id} carries expectations`);
  }
});

// ---- longChain --------------------------------------------------------------------------------------------------------------

test('longChain: a task_run plan of catalog tools only, no confirm tool, deterministic per seed, tags and ids as specified', () => {
  const catalog = realCatalog();
  const s = valid(longChain({ seed: 3, steps: 8, catalog }));
  assert.equal(s.id, 'longrun.chain.8.3');
  assert.equal(s.suite, 'longrun');
  assert.deepEqual(s.tiers, ['det']);
  assert.deepEqual(s.tags, ['chain:8']);
  const call = s.steps[0].script.calls[0];
  assert.equal(call.name, 'task_run');
  assert.equal(call.args.steps.length, 8);
  assert.deepEqual(s.steps[0].expect.state.task, { status: 'done', stepsDone: 8 });
  for (const st of call.args.steps) {
    const t = catalog.byName.get(st.tool)?.tool;
    assert.ok(t, `${st.tool} is in the catalog`);
    assert.notEqual(t.risk, 'confirm', st.tool);
  }
  assert.equal(JSON.stringify(longChain({ seed: 3, steps: 8, catalog })), JSON.stringify(s));
  assert.notEqual(JSON.stringify(longChain({ seed: 4, steps: 8, catalog })), JSON.stringify(s));
  assert.throws(() => longChain({ seed: 1, steps: 13, catalog }), /steps/);
  assert.throws(() => longChain({ seed: 1, steps: 0, catalog }), /steps/);
  assert.throws(() => longChain({ seed: 1, steps: 3, catalog, faultsAt: { 3: 'transient' } }), /index/);
  assert.throws(() => longChain({ seed: 1, steps: 3, catalog, faultsAt: { 1: 'badArgsSchema' } }), /badArgsSchema/);
});

test('longChain: fault tags and expected outcome follow the fault kind and the step effect (checked against the real runner)', async () => {
  const catalog = realCatalog();
  const base = longChain({ seed: 6, steps: 6, catalog }).steps[0].script.calls[0].args.steps;
  const writeAt = base.findIndex(x => ['set_timer', 'list_add', 'set_reminder', 'set_alarm', 'clipboard_write'].includes(x.tool));
  const readAt = base.findIndex(x => !['set_timer', 'list_add', 'set_reminder', 'set_alarm', 'clipboard_write'].includes(x.tool));
  assert.ok(writeAt >= 0 && readAt >= 0, 'the seed gives both kinds of step');
  const cases = [
    [{}, [], { status: 'done', stepsDone: 6 }],
    [{ [readAt]: 'transient' }, ['fault:recoverable'], { status: 'done', stepsDone: 6 }],
    [{ [readAt]: 'unavailable', [writeAt]: { kind: 'slow', ms: 20 } }, ['fault:recoverable'], { status: 'done', stepsDone: 6 }],
    [{ [writeAt]: 'unavailable' }, ['fault:unrecoverable'], { status: 'failed', stepsDone: writeAt }],
    [{ [writeAt]: 'timeout' }, ['fault:unrecoverable'], { status: 'paused', stepsDone: writeAt }],   // a timed-out write may have acted: the runner pauses and asks, it does not call it a failure
    [{ [readAt]: 'timeout' }, ['fault:unrecoverable'], { status: 'failed', stepsDone: readAt }],   // a timed-out read changed nothing: a plain failure
    [{ [readAt]: 'softFail' }, ['fault:unrecoverable'], { status: 'failed', stepsDone: readAt }],
  ];
  for (const [faultsAt, tags, want] of cases) {
    const s = valid(longChain({ seed: 6, steps: 6, faultsAt, catalog }));
    assert.deepEqual(s.tags, ['chain:6', ...tags]);
    assert.deepEqual(s.steps[0].expect.state.task, want);
    const { result, trace, state } = await runAndScore(s);
    assert.equal(trace.error, undefined);
    assert.equal(result.status, 'pass', `${JSON.stringify(faultsAt)}: ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
    if (want.status === 'paused') assert.deepEqual(state.tasks[0].steps.map(x => x.maybeRan === true), base.map((_, i) => i === writeAt), 'only the timed-out write is flagged as maybe run');
  }
});
