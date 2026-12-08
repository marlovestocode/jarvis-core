// The model said "here in Chicago" for a user in another city of the same zone: it read the city out of the IANA zone id
// (America/Chicago) in the Now line and in get_time. Neither may carry a zone id; the zone is named by its plain name instead.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nowLine } = require('../src/core/brain/prompt');
const { timeTool } = require('../src/core/tools/time');

test('Now line and get_time name the zone, never a city from the zone id', async () => {
  const before = process.env.TZ;
  try {
    for (const tz of ['America/Chicago', 'America/New_York', 'Europe/London']) {
      process.env.TZ = tz;
      const city = tz.split('/')[1].replace('_', ' ');
      for (const out of [nowLine(new Date('2026-12-07T19:22:00')), await timeTool.run()]) {
        assert.doesNotMatch(out, /\//, `${tz}: ${out}`);
        assert.ok(!out.includes(city), `${tz}: ${out}`);
        assert.match(out, /\((?:[A-Z][a-z]+ )+Time|\(GMT[+-]\d/, `${tz}: ${out}`);
      }
    }
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});
