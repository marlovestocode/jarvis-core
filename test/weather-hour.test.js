// Regression (owner bug 2026-12-08, 7:35 PM): "what will the weather be like at 10pm tonight" got the 6-hour rain view
// (get_weather focus rain_timing) and Jarvis said it had no 10 PM temperature. A question about one hour now gets that hour's
// temperature, rain chance and sky: get_weather { at }, and rain_timing sent with an hour still gives the forecast.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeNet } = require('./helpers/fakenet');
const { createKnowledgeTools } = require('../src/core/tools/knowledge');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');

const p2 = n => String(n).padStart(2, '0');
const key = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:00`;
// 72 hourly rows from today 00:00 local; tomorrow 7 AM is 41°F, 30% rain, overcast (code 3), every other hour 60°F, 0%, clear (code 0)
function forecast() {
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const time = Array.from({ length: 72 }, (_, i) => key(new Date(d0.getTime() + i * 3600e3)));
  const seven = key(new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1, 7));
  const is7 = t => t === seven;
  return JSON.stringify({
    current: { time: key(new Date()), temperature_2m: 60, apparent_temperature: 60, relative_humidity_2m: 40, weather_code: 0, wind_speed_10m: 5, wind_direction_10m: 180, wind_gusts_10m: 0, is_day: 1 },
    hourly: { time, temperature_2m: time.map(t => (is7(t) ? 41 : 60)), precipitation_probability: time.map(t => (is7(t) ? 30 : 0)), weather_code: time.map(t => (is7(t) ? 3 : 0)) },
    daily: { time: [0, 1, 2].map(i => key(new Date(d0.getTime() + i * 864e5)).slice(0, 10)), temperature_2m_max: [65, 62, 64], temperature_2m_min: [40, 41, 42], weather_code: [0, 3, 0], precipitation_probability_max: [0, 30, 0] },
    minutely_15: { time: [], precipitation: [] },
  });
}

function setup() {
  const net = fakeNet([[/api\.open-meteo\.com\/v1\/forecast/, () => new Response(forecast(), { status: 200 })], [/air-quality/, '{}'], [/api\.weather\.gov/, '{"features":[]}']]);
  const tools = createKnowledgeTools({ fetcher: net.fetcher, kiwix: { available: () => false }, getConfig: () => DEFAULTS, homeWatch: null });
  return (n, a) => createToolRunner(tools).run(n, a);
}

test('get_weather at: the asked hour leads with its temperature, rain chance and sky', async () => {
  const r = await setup()('get_weather', { at: '7 am tomorrow' });
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /At 7:00 AM tomorrow: 41°F, 30% chance of rain, overcast/i);
  assert.doesNotMatch(r.text, /Next hours/, 'the hour alone, not a 48-hour list');
});

test('get_weather: focus rain_timing sent with an hour still answers that hour (the 2026-12-08 call)', async () => {
  const run = setup();
  const r = await run('get_weather', { days: 1, focus: 'rain_timing', at: '7 am tomorrow' });
  assert.match(r.text, /At 7:00 AM tomorrow: 41°F/);
  assert.match(r.text, /Rain timing/);
  const h = await run('get_weather', { days: 1, hourly: true, focus: 'rain_timing' });
  assert.match(h.text, /Next hours: /, 'hourly with rain_timing keeps the hourly temperatures');
  assert.match(h.text, /Rain timing/);
  assert.match(await run('get_weather', { at: 'banana' }).then(x => x.text), /Could not read "banana"/);
});
