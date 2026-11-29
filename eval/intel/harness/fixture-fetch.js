'use strict';
// fixtureFetch: the one fetch the fetcher of an eval run gets (./world.js). It answers the weather services from the recorded fixtures in
// test/fixtures and refuses everything else with the same error as deniedFetch, so a run can read "weather" and still never touch the network.
//   geocoding-api.open-meteo.com  /v1/search?name=X       geocode-<x>.json when a fixture for that place exists, else geocode-none.json (an empty result)
//   api.open-meteo.com            /v1/forecast            openmeteo-forecast.json
//   air-quality-api.open-meteo.com /v1/air-quality        openmeteo-air.json
//   api.weather.gov               /alerts/active?point=   nws-alerts-point.json for the home point (32.4487,-99.7331), else nws-alerts.json
// Any other host or path (the NWS points, stations and observations, ESPN, Wikipedia, ...) rejects with DENIED. The answers are fixed text, so two
// runs read the same weather: a scenario can quote the fixture's own words.
const fs = require('node:fs');
const path = require('node:path');
const { DENIED } = require('./hosts');

const FIXTURES = path.join(__dirname, '..', '..', '..', 'test', 'fixtures');
const HOME_POINT = '32.4487,-99.7331';

// the fixture file that answers a URL, or null
function fixtureFor(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const { hostname: host, pathname } = u;
  if (host === 'geocoding-api.open-meteo.com' && pathname === '/v1/search') {
    const name = String(u.searchParams.get('name') || '').toLowerCase().replace(/[^a-z]/g, '');
    return name && fs.existsSync(path.join(FIXTURES, `geocode-${name}.json`)) ? `geocode-${name}.json` : 'geocode-none.json';
  }
  if (host === 'api.open-meteo.com' && pathname === '/v1/forecast') return 'openmeteo-forecast.json';
  if (host === 'air-quality-api.open-meteo.com' && pathname === '/v1/air-quality') return 'openmeteo-air.json';
  if (host === 'api.weather.gov' && pathname === '/alerts/active' && u.searchParams.has('point')) return u.searchParams.get('point') === HOME_POINT ? 'nws-alerts-point.json' : 'nws-alerts.json';
  return null;
}

async function fixtureFetch(url) {
  const file = fixtureFor(url);
  if (!file) throw new Error(DENIED);
  return new Response(fs.readFileSync(path.join(FIXTURES, file), 'utf8'), { status: 200, headers: { 'content-type': 'application/json' } });
}

module.exports = { fixtureFetch, fixtureFor, FIXTURES };
