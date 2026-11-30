'use strict';
// Tests for the fixture-backed fetch of the intelligence-eval harness (eval/intel/harness/fixture-fetch.js): the weather services are answered from
// the recorded fixtures, every other URL is refused like the denied fetch, and a whole weather tool call through the real orchestrator reads a fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixtureFetch, fixtureFor, FIXTURES } = require('../eval/intel/harness/fixture-fetch');
const { DENIED } = require('../eval/intel/harness/hosts');
const { createHarness } = require('../eval/intel/harness');
const { validateScenario } = require('../eval/intel/schema');

const read = name => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

test('fixture fetch: each weather service URL is answered with the body of its fixture', async () => {
  const cases = [
    ['https://geocoding-api.open-meteo.com/v1/search?name=Dallas&count=10', 'geocode-dallas.json'],
    ['https://geocoding-api.open-meteo.com/v1/search?name=Springfield&count=10', 'geocode-springfield.json'],
    ['https://geocoding-api.open-meteo.com/v1/search?name=Qwxzzyplk&count=10', 'geocode-none.json'],
    ['https://api.open-meteo.com/v1/forecast?latitude=32.78&longitude=-96.8', 'openmeteo-forecast.json'],
    ['https://air-quality-api.open-meteo.com/v1/air-quality?latitude=32.78&longitude=-96.8', 'openmeteo-air.json'],
    ['https://api.weather.gov/alerts/active?point=32.4487,-99.7331', 'nws-alerts-point.json'],
    ['https://api.weather.gov/alerts/active?point=32.7831,-96.8067', 'nws-alerts.json'],
  ];
  for (const [url, file] of cases) {
    assert.equal(fixtureFor(url), file, url);
    const res = await fixtureFetch(url);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), read(file), url);
  }
});

test('fixture fetch: any other URL is refused with the denied-network error, and nothing is read for it', async () => {
  const urls = [
    'https://example.com/',
    'https://en.wikipedia.org/w/api.php?action=query',
    'https://api.weather.gov/points/32.4487,-99.7331',                // the NWS points and stations are not fixtured
    'https://api.weather.gov/alerts/active',                          // no point: not a known query
    'https://api.open-meteo.com/v1/archive',
    'http://api.open-meteo.com/v1/forecast',                          // not https
    'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard',
    'not a url',
  ];
  for (const url of urls) {
    assert.equal(fixtureFor(url), null, url);
    await assert.rejects(() => fixtureFetch(url), { message: DENIED }, url);
  }
  assert.equal(DENIED, 'network disabled in eval');
});

test('fixture fetch: a get_weather call through the real orchestrator is answered from the fixtures (and the global fetch stays denied)', async () => {
  const scenario = {
    id: 'harness.fixtures.weather', suite: 'tools', title: 'one weather call answered from a fixture', tiers: ['det'],
    steps: [{ kind: 'user', text: "What's the weather in Dallas?", script: { calls: [{ name: 'get_weather', args: { place: 'Dallas' } }], reply: '{{result:get_weather}}' } }],
  };
  assert.deepEqual(validateScenario(scenario), { ok: true });
  const { trace } = await createHarness({ tier: 'det' }).run(scenario);
  assert.equal(trace.error, undefined);
  const runs = trace.turns[0].toolRuns.filter(r => r.name === 'get_weather');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].ok, true);
  assert.match(runs[0].text, /Weather for Dallas, Texas \(source: Open-Meteo/);
  assert.match(trace.turns[0].reply, /Dallas, Texas/);
  assert.deepEqual(trace.leaks, []);
});

test('fixture fetch: a place with no geocode fixture is "not found" from the fixture, and a service with no fixture (ESPN) gets nothing from the network', async () => {
  const run = async (name, args, text) => {
    const scenario = { id: 'harness.fixtures.' + name, suite: 'tools', title: name, tiers: ['det'], steps: [{ kind: 'user', text, script: { calls: [{ name, args }], reply: '{{result:' + name + '}}' } }] };
    return (await createHarness({ tier: 'det' }).run(scenario)).trace.turns[0];
  };
  const unknownPlace = await run('get_weather', { place: 'Qwxzzyplk' }, "What's the weather in Qwxzzyplk?");
  assert.match(unknownPlace.toolRuns[0].text, /couldn't find a place called "Qwxzzyplk"/, "the geocode answer is the fixture's empty result");
  const scores = await run('sports_scores', { team: 'Cowboys' }, 'What did the Cowboys score?');
  assert.match(scores.toolRuns[0].text, /No games found for Cowboys/, 'ESPN has no fixture: the refused fetch reads as "no games", never as data');
});
