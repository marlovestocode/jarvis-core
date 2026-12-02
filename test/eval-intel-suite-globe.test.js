// Plan 02 Task 4, spec section 11: the ten globe rows of the tools suite (eval/intel/suites/tools/globe.js). The generic checks of the suite (valid scenarios, scores, the
// offered-tool rate) are in eval-intel-suite-tools.test.js; here: the ten rows are the ones the spec lists, each wanted tool was OFFERED in the first model call of its
// step (that is what proves the GLOBE_Q / GLOBE_FOLLOW routing), and the tools really answered from the fixtures (the run is ok, the text is the fixtures' answer),
// because a scripted reply cannot show that.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { scenarios } = require('../eval/intel/suites/tools');

const det = scenarios({ tier: 'det', seed: 1 }).filter(s => (s.tags || []).includes('globe'));
const live = scenarios({ tier: 'live', seed: 1 }).filter(s => (s.tags || []).includes('globe'));
const byId = id => det.find(s => s.id === `tools.globe-${id}`);

// row -> [step text, tool of the step]
const ROWS = {
  1: [['How many planes are over Texas?', 'globe_count']],
  2: [['How many planes are in the air right now?', 'globe_count']],
  3: [['Anything above 40,000 feet near me?', 'globe_list']],
  4: [['Which ships are heading to Houston?', 'globe_list']],
  5: [['What was the biggest earthquake today?', 'globe_list']],
  6: [['How many planes are over Texas?', 'globe_count'], ['Which of those is the highest?', 'globe_followup']],
  7: [['List the planes near me.', 'globe_list'], ['Show me the fastest one.', 'globe_followup']],
  8: [['Any wildfires over ten thousand acres?', 'globe_list']],
  9: [['How many tankers are in the Gulf of Mexico?', 'globe_count']],
  10: [['Zoom into Texas', 'globe_focus']],
  11: [["What's this?", 'globe_whats_this']],
  12: [['What am I looking at on the globe?', 'globe_whats_this']],
  13: [['Track that plane.', 'globe_track']],
  14: [['Stop tracking.', 'globe_track']],
};

test('globe rows: the ten rows of the questions spec, the two of the entity-context spec and the two of the track spec, ids tools.globe-1 to 14, tags globe, in the det and live tiers, a live row has no script', () => {
  assert.deepEqual(det.map(s => s.id), Object.keys(ROWS).map(n => `tools.globe-${n}`));
  assert.deepEqual(live.map(s => s.id), det.map(s => s.id));
  for (const [n, steps] of Object.entries(ROWS)) {
    const s = byId(n);
    assert.deepEqual(s.tiers, ['det', 'live']);
    assert.deepEqual(s.steps.map(st => [st.text, st.script.calls.map(c => c.name)]), steps.map(([text, tool]) => [text, [tool]]), `row ${n}`);
    assert.deepEqual(s.steps.map(st => st.expect.calls.must[0].name), steps.map(([, tool]) => tool), `row ${n}: the wanted tool`);
  }
  assert.deepEqual(byId(10).steps[0].expect.calls.mustNot, ['globe_count', 'globe_list']);
  assert.deepEqual(byId(7).steps[1].expect.calls.must[0].args, { refine: { eq: 'fastest' }, show: { eq: true } });
  assert.deepEqual(byId(6).steps[1].expect.calls.must[0].args, { refine: { eq: 'highest' } });
});

test('globe rows: every one scores pass, the wanted tool is offered in the first model call of its step, and the globe tools answered from the fixtures', async () => {
  const bad = [];
  for (const s of det) {
    const { trace, state } = await createHarness({ tier: 'det' }).run(s);
    const result = scoreScenario(s, trace, state);
    if (trace.error || trace.leaks.length || result.status !== 'pass') bad.push(`${s.id}: ${trace.error || result.status} ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
    s.steps.forEach((st, i) => {
      const turn = trace.turns.find(t => t.stepIndex === i);
      const want = st.expect.calls.must[0].name;
      if (!turn.providerCalls[0].tools.includes(want)) bad.push(`${s.id} step ${i}: ${want} was not offered`);
      const run = turn.toolRuns.find(r => r.name === want);
      if (!run) return bad.push(`${s.id} step ${i}: ${want} did not run`);
      if (want.startsWith('globe_') && want !== 'globe_focus' && want !== 'globe_track' && !/^SOURCE DATA \(live (?:(?:flights|ships|quake|fire) feed|globe feeds)\)/.test(run.text)) bad.push(`${s.id} step ${i}: not a quoted answer: ${String(run.text).slice(0, 80)}`);
      if (want === 'globe_focus') assert.ok(!turn.toolRuns.some(r => /^globe_(count|list)$/.test(r.name)), 'the trap row asks no live-data tool');
    });
  }
  assert.deepEqual(bad, []);
});

test('globe rows: the Houston row\'s tool text says what is counted and what is not; the follow-up rows read the list kept by the step before', async () => {
  const run = async (id, step, tool) => {
    const { trace } = await createHarness({ tier: 'det' }).run(byId(id));
    return trace.turns.find(t => t.stepIndex === step).toolRuns.find(r => r.name === tool).text;
  };
  const houston = await run(4, 0, 'globe_list');
  assert.match(houston, /3 ships worldwide reporting Houston as their destination, by name or code; 4 ships report no destination yet/);
  const highest = await run(6, 1, 'globe_followup');
  assert.match(highest, /Of the 7 planes inside the state outline of Texas, the highest:\n1\. DAL45, 40,000 ft/);
  const fastest = await run(7, 1, 'globe_followup');
  assert.match(fastest, /Of the 7 planes within 300 miles of home, the fastest:\n1\. QFA11/);
  assert.ok(fastest.endsWith("I asked the globe to select it, but I can't confirm that it did (the plane or ship may have left the feed, or its layer is off)."), 'the harness has no wallpaper view state: it says it cannot confirm');
  for (const t of [houston, highest, fastest]) assert.ok(!/^Could not/.test(t));
});

test('globe rows 11 and 12: the det model asks globe_whats_this, the seeded view state reaches the tool through the turn, and the answer is about the plane / the view', async () => {
  const run = async id => (await createHarness({ tier: 'det' }).run(byId(id))).trace.turns[0].toolRuns.find(r => r.name === 'globe_whats_this').text;
  const sel = await run(11);
  assert.match(sel, /^SOURCE DATA \(live globe feeds\)/);
  assert.match(sel, /DAL45/);                                          // the plane a00002 of the flights fixture
  assert.ok(!/Nothing is selected/.test(sel));
  const view = await run(12);
  assert.match(view, /The globe is looking at Texas, United States, about \d+ miles across\. Layers on: planes\. In view: \d+ planes?/);
  assert.deepEqual(byId(11).steps[0].expect.calls.must[0].args, { about: { absent: true } });
  assert.deepEqual(byId(12).steps[0].expect.calls.must[0].args, { about: { eq: 'view' } });
  assert.deepEqual(byId(11).setup.globe.selection, { kind: 'flight', key: 'a00002' });
  assert.equal(byId(12).setup.globe.selection, null);
});

test('globe rows 13 and 14: the det model asks globe_track, the seeded selection reaches the tool through the turn, the tool is trusted and its answer is one fixed sentence', async () => {
  const run = async id => (await createHarness({ tier: 'det' }).run(byId(id))).trace.turns[0].toolRuns.find(r => r.name === 'globe_track');
  const go = await run(13);
  // the harness's view state never reports tracked (no wallpaper), so the honest answer is "can't confirm"; the op itself was sent for the selected plane
  assert.match(go.text, /^I asked the globe to track it, but I can't confirm that it did/);
  assert.ok(!go.text.startsWith('SOURCE DATA'), 'trusted: not quoted as source data');
  const stop = await run(14);
  assert.match(stop.text, /^I asked the globe to stop tracking it, but I can't confirm that it did/);
  assert.deepEqual(byId(13).steps[0].expect.calls.must[0].args, { callsign: { absent: true }, mmsi: { absent: true }, on: { absent: true } });
  assert.deepEqual(byId(14).steps[0].expect.calls.must[0].args, { on: { eq: false } });
  assert.deepEqual(byId(13).setup.globe.selection, { kind: 'flight', key: 'a00002' });
  assert.deepEqual(byId(14).setup.globe.selection, { kind: 'flight', key: 'a00002', tracked: true });
});
