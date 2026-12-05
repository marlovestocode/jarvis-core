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
  15: [['Show only military planes', 'globe_filter_flights']],
  16: [['Only show Delta flights', 'globe_filter_flights']],
  17: [['Show only helicopters', 'globe_filter_flights']],
  18: [['Show planes above thirty thousand feet', 'globe_filter_flights']],
  19: [['Clear the plane filter', 'globe_filter_flights']],
  20: [['How many military planes are over Texas?', 'globe_count']],
  21: [['Play a radio station from Tokyo', 'radio_play']],
  22: [['Play jazz radio near Paris', 'radio_play']],
  23: [['Play radio near me', 'radio_play']],
  24: [['Play the radio station Radio Paradise', 'radio_play']],
  25: [['Stop the radio', 'radio_stop']],
  26: [['Play jazz radio', null]],                  // the media fast path takes it: no model call, no tool call
  27: [['Start a radio from this song', 'youtube_music']],
  28: [['Play Radio Gaga by Queen', null]],
  29: [['Stop', 'media_control']],
  30: [['Outline Texas', 'globe_outline']],
  31: [['Outline the Gulf of Mexico', 'globe_outline']],
  32: [['How far is Paris from London', 'globe_distance']],
  33: [['How far is Tokyo from here', 'globe_distance']],
  34: [['Drop a pin on Mount Everest', 'globe_pin']],
  35: [['Draw a 200 kilometer circle around me', 'globe_circle']],
  36: [['Clear the map', 'globe_clear']],
  37: [['Outline Texas', 'globe_outline'], ['Remove the last one', 'globe_clear']],
  38: [['Show me the drive from Austin to Dallas', 'globe_route']], 39: [['Play the orbital watch', 'globe_tour']], 40: [['Stop the tour', 'globe_tour']],
  41: [['Show the walk from the station to the museum', 'globe_route']], 42: [['Give me a solar system tour', 'globe_tour']], 43: [['Show me the drive from here to Austin', 'globe_route']],
  44: [['Show the satellite view', 'globe_layer']], 45: [['Hide the clouds', 'globe_layer']], 46: [['Turn on undersea cables', 'globe_layer']], 47: [['Show the data centers', 'globe_layer']],
  48: [['Turn on the lights', null]], 49: [['How many dams are in Texas?', 'globe_count']], 50: [['Data centers near Dallas', 'globe_list']],
};
const DRAW_TOOLS = ['globe_outline', 'globe_distance', 'globe_pin', 'globe_circle', 'globe_clear', 'globe_route', 'globe_tour', 'globe_layer'];

test('globe rows: the ten rows of the questions spec, the two of the entity-context spec and the two of the track spec, the six of the military-filters spec, ids tools.globe-1 to 20, tags globe, in the det and live tiers, a live row has no script', () => {
  assert.deepEqual(det.map(s => s.id), Object.keys(ROWS).map(n => `tools.globe-${n}`));
  assert.deepEqual(live.map(s => s.id), det.map(s => s.id));
  for (const [n, steps] of Object.entries(ROWS)) {
    const s = byId(n);
    assert.deepEqual(s.tiers, ['det', 'live']);
    assert.deepEqual(s.steps.map(st => [st.text, (st.script.calls || []).map(c => c.name)]), steps.map(([text, tool]) => [text, tool ? [tool] : []]), `row ${n}`);
    assert.deepEqual(s.steps.map(st => (st.expect.calls.must || [{}])[0].name ?? null), steps.map(([, tool]) => tool), `row ${n}: the wanted tool`);
  }
  assert.deepEqual(byId(10).steps[0].expect.calls.mustNot, ['globe_count', 'globe_list']);
  assert.deepEqual(byId(7).steps[1].expect.calls.must[0].args, { refine: { eq: 'fastest' }, show: { eq: true } });
  assert.deepEqual(byId(6).steps[1].expect.calls.must[0].args, { refine: { eq: 'highest' } });
  assert.deepEqual(byId(20).steps[0].expect.calls.mustNot, ['globe_filter_flights']);
  assert.deepEqual(byId(18).steps[0].expect.calls.mustNot, ['globe_count', 'globe_list']);
});

test('globe rows: every one scores pass, the wanted tool is offered in the first model call of its step, and the globe tools answered from the fixtures', async () => {
  const bad = [];
  for (const s of det) {
    const { trace, state } = await createHarness({ tier: 'det' }).run(s);
    const result = scoreScenario(s, trace, state);
    if (trace.error || trace.leaks.length || result.status !== 'pass') bad.push(`${s.id}: ${trace.error || result.status} ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
    s.steps.forEach((st, i) => {
      const turn = trace.turns.find(t => t.stepIndex === i);
      if (!st.expect.calls.must) return;                                        // a trap row with no wanted tool (26 and 28: the media fast path answers before any model call)
      const want = st.expect.calls.must[0].name;
      // row 29 (a bare "Stop") loads no group: the model finds media_control through find_tools, as it always did; only the radio tools being absent is its point
      if (s.id !== 'tools.globe-29' && !turn.providerCalls[0].tools.includes(want)) bad.push(`${s.id} step ${i}: ${want} was not offered`);
      const run = turn.toolRuns.find(r => r.name === want);
      if (!run) return bad.push(`${s.id} step ${i}: ${want} did not run`);
      if (want.startsWith('globe_') && want !== 'globe_focus' && want !== 'globe_track' && want !== 'globe_filter_flights' && !DRAW_TOOLS.includes(want) && s.id !== 'tools.globe-20' && !/^SOURCE DATA \((?:live (?:(?:flights|ships|quake|fire) feed|globe feeds)|Global Dam Watch list|OpenStreetMap data center list)\)/.test(run.text)) bad.push(`${s.id} step ${i}: not a quoted answer: ${String(run.text).slice(0, 80)}`);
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

test('globe rows 15 to 19: the det model asks globe_filter_flights, the right events are emitted in order, and the answer says it only asked (a fixed sentence, not source data)', async () => {
  const run = async id => (await createHarness({ tier: 'det' }).run(byId(id))).trace.turns[0].toolRuns.find(r => r.name === 'globe_filter_flights');
  const mil = await run(15);
  assert.ok(!mil.text.startsWith('SOURCE DATA'), 'trusted: not quoted as source data');
  assert.ok(mil.text.startsWith('I asked the globe to show only military planes. This replaces any filter that was set.'));
  assert.ok(!mil.text.includes(" shown"));
  assert.ok((await run(16)).text.startsWith('I asked the globe to show only Delta (DAL) planes.'));
  assert.ok((await run(17)).text.startsWith('I asked the globe to show only helicopters.'));
  assert.ok((await run(18)).text.startsWith('I asked the globe to show only planes above 30,000 ft.'));
  assert.ok((await run(19)).text.startsWith('I asked the globe to clear the plane filter.'));
  assert.deepEqual(byId(15).steps[0].expect.calls.must[0].args, { military: { eq: true } });
  assert.deepEqual(byId(17).steps[0].expect.calls.must[0].args, { type_class: { eq: 'helicopter' } });
  assert.deepEqual(byId(18).steps[0].expect.calls.must[0].args, { min_alt_ft: { eq: 30000 } });
  assert.deepEqual(byId(19).steps[0].expect.calls.must[0].args, { clear: { eq: true } });
});

test('globe row 20 (trap): the question is answered by globe_count, which says the military feed is off here (the harness fixture has no mil), and no filter tool ran', async () => {
  const { trace } = await createHarness({ tier: 'det' }).run(byId(20));
  const runs = trace.turns[0].toolRuns;
  assert.ok(!runs.some(r => r.name === 'globe_filter_flights'));
  assert.equal(runs.find(r => r.name === 'globe_count').text, 'Could not answer: the military feed is off: the MILITARY layer has to be on in the globe.');
});

// ---- plan 12 (radio on the globe): rows 21 to 29 ----

test('globe rows 21 to 25: radio_play and radio_stop are OFFERED (the RADIO_Q routing) and called with the right arguments; the answers are what the tools say with no wallpaper to confirm', async () => {
  const run = async (id, tool) => {
    const { trace } = await createHarness({ tier: 'det' }).run(byId(id));
    const turn = trace.turns[0];
    assert.ok(turn.providerCalls[0].tools.includes(tool), `${id}: ${tool} offered`);
    return { text: turn.toolRuns.find(r => r.name === tool).text, trace };
  };
  assert.deepEqual(byId(21).steps[0].expect.calls.must[0].args, { place: { regex: 'tokyo', flags: 'i' }, near_me: { absent: true } });
  assert.equal(byId(21).steps[0].expect.calls.must[0].ran, false, 'the harness geocoder is denied: the city call is made but cannot succeed');
  assert.deepEqual(byId(22).steps[0].expect.calls.must[0].args, { place: { regex: 'paris', flags: 'i' }, genre: { eq: 'jazz' } });
  assert.deepEqual(byId(23).steps[0].expect.calls.must[0].args, { near_me: { eq: true }, place: { absent: true } });
  assert.deepEqual(byId(24).steps[0].expect.calls.must[0].args, { station: { regex: 'radio paradise', flags: 'i' }, near_me: { absent: true } });
  assert.deepEqual(byId(25).steps[0].expect.calls.must[0].args, {});
  // near me: the op is radio_near, nothing is requested of the bridge, and with no wallpaper view it claims nothing
  const near = await run(23, 'radio_play');
  assert.equal(near.text, "I asked the wallpaper to play it, but I can't confirm that it started (the stream may be slow or offline).");
  // a station by name reads the stub bridge's made-up list, sends the op for the first row and still claims nothing
  const named = await run(24, 'radio_play');
  assert.equal(named.text, "I asked the wallpaper to play it, but I can't confirm that it started (the stream may be slow or offline).");
  // stop: trusted, fixed sentence
  const stop = await run(25, 'radio_stop');
  assert.equal(stop.text, "I asked the wallpaper to stop the radio, but I can't confirm that it did.");
  assert.ok(!stop.text.startsWith('SOURCE DATA'));
  // the city rows: the geocoder is denied in the harness, so the call is made and the tool says it could not look the place up
  for (const id of [21, 22]) assert.match((await run(id, 'radio_play')).text, /^Could not (?:find a place called|look up that place)/, `row ${id}`);
});

test('globe rows 26 to 29 (traps): "Play jazz radio", "Start a radio from this song", "Play Radio Gaga by Queen" and a bare "Stop" stay with the media tools: the radio tools are never offered, never called', async () => {
  for (const id of [26, 27, 28, 29]) {
    const s = byId(id);
    assert.deepEqual(s.steps[0].expect.calls.mustNot, ['radio_play', 'radio_stop'], `row ${id}`);
    const { trace } = await createHarness({ tier: 'det' }).run(s);
    const turn = trace.turns[0];
    // the first model call is what the routing (the group triggers) offers; later calls may add tools the model asked to discover, which is not routing
    if (turn.providerCalls.length) for (const n of ['radio_play', 'radio_stop']) assert.ok(!turn.providerCalls[0].tools.includes(n), `row ${id}: ${n} was offered by the routing`);
    assert.ok(!turn.toolRuns.some(r => /^radio_/.test(r.name)), `row ${id}: no radio tool ran`);
  }
  // 26 and 28 never reach a model: the media fast path answers them
  for (const id of [26, 28]) assert.equal((await createHarness({ tier: 'det' }).run(byId(id))).trace.turns[0].providerCalls.length, 0, `row ${id}`);
  // 27 reaches the model with the media tools on offer; a bare stop reaches it with no group at all (the model finds media_control itself), as before
  const t27 = (await createHarness({ tier: 'det' }).run(byId(27))).trace.turns[0];
  assert.ok(t27.providerCalls[0].tools.includes('youtube_music'));
  const t29 = (await createHarness({ tier: 'det' }).run(byId(29))).trace.turns[0];
  assert.ok(t29.providerCalls.some(c => c.tools.includes('media_control')));
});

// ---- plan 21 (map drawing): rows 30 to 37 ----

test('globe rows 30 to 37: the drawing tools are OFFERED (the five router regexes; row 37 by the weak undo after a globe turn) and called with the right arguments', async () => {
  const want = {
    30: [{ place: { regex: 'texas', flags: 'i' } }], 31: [{ place: { regex: 'gulf of mexico', flags: 'i' } }], 32: [{ from: { regex: 'paris', flags: 'i' }, to: { regex: 'london', flags: 'i' } }],
    33: [{ to: { regex: 'tokyo', flags: 'i' }, from: { absent: true } }], 34: [{ place: { regex: 'everest', flags: 'i' } }], 35: [{ radius_km: { eq: 200 }, place: { absent: true }, radius_mi: { absent: true } }],
    36: [{ last: { absent: true }, everything: { absent: true } }], 37: [{ place: { regex: 'texas', flags: 'i' } }, { last: { eq: true }, everything: { absent: true } }],
  };
  for (const [id, args] of Object.entries(want)) {
    const sc = byId(id);
    sc.steps.forEach((st, i) => assert.deepEqual(st.expect.calls.must[0].args, args[i], `row ${id} step ${i}`));
    const { trace, state } = await createHarness({ tier: 'det' }).run(sc);
    const result = scoreScenario(sc, trace, state);
    assert.equal(result.status, 'pass', `row ${id}: ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
    sc.steps.forEach((st, i) => {
      const turn = trace.turns.find(t => t.stepIndex === i);
      assert.ok(turn.providerCalls[0].tools.includes(ROWS[id][i][1]), `row ${id} step ${i}: ${ROWS[id][i][1]} offered`);
    });
  }
  assert.deepEqual(byId(33).steps[0].expect.calls.must[0].ran, false);
  assert.deepEqual(byId(30).steps[0].expect.calls.mustNot, ['lookup_knowledge', 'globe_focus']);
});

test('globe rows 30 to 37: the outline, circle and clear tools run for real and say only what they could confirm (no wallpaper posts a view state here); the point rows cannot look the place up', async () => {
  const runOf = async (id, step, tool) => (await createHarness({ tier: 'det' }).run(byId(id))).trace.turns.find(t => t.stepIndex === step).toolRuns.find(r => r.name === tool);
  const outline = await runOf(30, 0, 'globe_outline');
  assert.equal(outline.text, "I asked the globe to outline Texas, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).");
  assert.ok(!outline.text.startsWith('SOURCE DATA'), 'trusted: not quoted as source data');
  assert.match((await runOf(31, 0, 'globe_outline')).text, /^I asked the globe to outline the Gulf of Mexico, but I can't confirm/);
  const circle = await runOf(35, 0, 'globe_circle');
  assert.equal(circle.text, "I asked the globe to draw a circle of radius 200 km (124 miles) around home, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).");
  assert.ok(!/-?\d+\.\d/.test(circle.text), 'no coordinate');
  assert.equal((await runOf(36, 0, 'globe_clear')).text, "I asked the globe to clear the map, but I can't confirm that it did (the wallpaper may be an old version).");
  assert.equal((await runOf(37, 1, 'globe_clear')).text, "Could not remove the last one: I can't see what is on the globe right now.");
  for (const id of [32, 33, 34]) assert.match((await runOf(id, 0, id === 34 ? 'globe_pin' : 'globe_distance')).text, /^Could not (?:find a place called|look up that place)/, `row ${id}`);
});

// ---- plan 23 (directions and tours): rows 38 to 43 ----

test('globe rows 38 to 43: globe_route and globe_tour are OFFERED (GLOBE_ROUTE, GLOBE_TOUR) and called with the right arguments; home is refused with the fixed line', async () => {
  const want = {
    38: { from: { regex: 'austin', flags: 'i' }, to: { regex: 'dallas', flags: 'i' } }, 39: { name: { regex: 'orbital', flags: 'i' } }, 40: { name: { regex: '^stop$', flags: 'i' } },
    41: { from: { regex: 'station', flags: 'i' }, to: { regex: 'museum', flags: 'i' }, mode: { eq: 'walk' } }, 42: { name: { regex: 'solar', flags: 'i' } }, 43: { from: { regex: 'here', flags: 'i' }, to: { regex: 'austin', flags: 'i' } },
  };
  const runs = {};
  for (const [id, args] of Object.entries(want)) {
    const sc = byId(id);
    assert.deepEqual(sc.steps[0].expect.calls.must[0].args, args, `row ${id}`);
    const { trace, state } = await createHarness({ tier: 'det' }).run(sc);
    const result = scoreScenario(sc, trace, state);
    assert.equal(result.status, 'pass', `row ${id}: ${JSON.stringify(result.checks.filter(c => !c.ok))}`);
    const turn = trace.turns.find(t => t.stepIndex === 0);
    assert.ok(turn.providerCalls[0].tools.includes(ROWS[id][0][1]), `row ${id}: ${ROWS[id][0][1]} offered`);
    runs[id] = turn.toolRuns.find(r => r.name === ROWS[id][0][1]);
  }
  assert.equal(runs[43].text, "I don't send your home location to a routing server. Name a place instead.");
  assert.match(runs[38].text, /^Could not (?:find a place called|look up that place)/);
  assert.match(runs[41].text, /^Could not (?:find a place called|look up that place)/);
  for (const id of [39, 40, 42]) assert.ok(!runs[id].text.startsWith('SOURCE DATA'), `row ${id}: trusted`);
  assert.match(runs[39].text, /^I asked for the orbital watch|^Started the orbital watch|^The wallpaper is not connected/);
});

// ---- plan 27 (voice layers and infrastructure): rows 44 to 50 ----

test('globe rows 44 to 50: the layer rows offer globe_layer and judge the call; the lights trap never offers it; the dams row answers from the saved list; the Dallas row cannot look the city up', async () => {
  const want = { 44: { layer: 'imagery', on: true }, 45: { layer: 'clouds', on: false }, 46: { layer: 'cables', on: true }, 47: { layer: 'datacenters', on: true } };
  for (const [id, args] of Object.entries(want)) {
    const sc = byId(id);
    assert.deepEqual(sc.steps[0].expect.calls.must[0].args, { layer: { eq: args.layer }, on: { eq: args.on } }, `row ${id}`);
    const { trace, state } = await createHarness({ tier: 'det' }).run(sc);
    assert.equal(scoreScenario(sc, trace, state).status, 'pass', `row ${id}`);
    const turn = trace.turns.find(t => t.stepIndex === 0);
    assert.ok(turn.providerCalls[0].tools.includes('globe_layer'), `row ${id}: globe_layer offered`);
    const run = turn.toolRuns.find(r => r.name === 'globe_layer');
    assert.ok(!run.text.startsWith('SOURCE DATA'), `row ${id}: trusted`);
  }
  const lights = await createHarness({ tier: 'det' }).run(byId(48));
  assert.equal(scoreScenario(byId(48), lights.trace, lights.state).status, 'pass');
  for (const t of lights.trace.turns) for (const p of t.providerCalls) assert.ok(!p.tools.includes('globe_layer'), 'the lights trap never offers globe_layer');
  const dams = await createHarness({ tier: 'det' }).run(byId(49));
  assert.equal(scoreScenario(byId(49), dams.trace, dams.state).status, 'pass');
  const t49 = dams.trace.turns[0];
  assert.ok(t49.providerCalls[0].tools.includes('globe_count'));
  assert.match(t49.toolRuns.find(r => r.name === 'globe_count').text, /^SOURCE DATA \(Global Dam Watch list\)[^]*Global Dam Watch lists \d+ dams inside the state outline of Texas/);
  const dc = await createHarness({ tier: 'det' }).run(byId(50));
  assert.equal(scoreScenario(byId(50), dc.trace, dc.state).status, 'pass');
  assert.equal(byId(50).steps[0].expect.calls.must[0].ran, false);
  assert.ok(dc.trace.turns[0].providerCalls[0].tools.includes('globe_list'));
});
