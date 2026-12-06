// Network policy (spec §3): the allowlist, the master switch and per-source switches.
// Exact host match on https URLs with no userinfo, no port, no IP literals. Feed hosts come from config.
const BASE_HOSTS = Object.freeze([
  'api.open-meteo.com', 'geocoding-api.open-meteo.com', 'air-quality-api.open-meteo.com',
  'api.weather.gov', 'en.wikipedia.org', 'site.api.espn.com',
  'lrclib.net', 'api.genius.com',   // lyrics (src/core/lyrics): LRCLIB for the text, Genius only to name a song from a line
  'query1.finance.yahoo.com',       // finance (StockMan): unofficial chart API, delayed quotes and daily bars only
  'api.nasdaq.com',                 // finance (StockMan): Nasdaq-100 member list (/api/quote/list-type/nasdaq100), keyless
  // broker (StockMan, vault D23, CL-0062): Alpaca PAPER trading and market data only. There is no live-trading host here on purpose
  // (api.alpaca.markets is NOT allowed: live money is refused, D1). Source 'broker', its own switch online.broker, OFF by default.
  'gmail.googleapis.com', 'oauth2.googleapis.com', // email (src/core/email): Gmail API, OAuth2 token endpoint
  'mapservices.weather.noaa.gov', // weather (src/core/weather): NOAA radar map tiles, keyless
  'paper-api.alpaca.markets', 'data.alpaca.markets',
  // alerts (CL-0099): Discord webhook POSTs of fixed-text StockMan/jarvis failure and daily-summary lines to the user's own private channel. Source 'alerts', its own
  // switch online.alerts, OFF by default; the webhook URL (a secret) comes from the environment, never from config or the repo.
  'discord.com',
  // research (StockMan research agent, CL-0103), source 'finance': SEC EDGAR company facts (public, keyless, read-only) and per-ticker Yahoo headlines (counted, never shown).
  'data.sec.gov', 'www.sec.gov', 'feeds.finance.yahoo.com',
  // trips (spec 2026-12-01), source 'maps', switch online.maps: TomTom routes and traffic, optional Google Places stops, EPA fuel economy, NHTSA vehicle decode, EIA fuel prices
  'api.tomtom.com', 'places.googleapis.com', 'www.fueleconomy.gov', 'vpic.nhtsa.dot.gov', 'api.eia.gov',
  'places-api.foursquare.com',   // trips: rated food stops when Google Places is not set or refuses (owner OK 2026-12-06)
  // phone app push (plan 2026-12-05-phone-app, Phase 3), source 'phone', switch online.phone, OFF by default: an EMPTY Web Push ping to the
  // owner's paired phone (Android Chrome only receives push through Google). No text goes out; the phone fetches it over Tailscale.
  'fcm.googleapis.com',
  // grocery prices (plan "Jarvis auto pricing plan", option A, owner-approved 2026-12-05), source 'prices', switch online.prices, OFF by default:
  // BLS monthly average retail prices for the South region, the fallback for items with no receipt price. Only fixed series ids go out.
  'api.bls.gov',
]);
const SOURCES = ['weather', 'news', 'sports', 'wiki', 'web', 'lyrics', 'finance', 'broker', 'email', 'alerts', 'maps', 'phone', 'prices'];
const { isIP } = require('node:net');

function feedUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || isIP(u.hostname.replace(/^\[|\]$/g, '')) || /(^|\.)(localhost|local|internal)$/.test(u.hostname) || !u.hostname.includes('.')) return null;
    u.hash = '';
    return u.href;
  } catch { return null; }
}

function feedHosts(config) {
  return (config?.news?.feeds || []).map(feedUrl).filter(Boolean).map(u => new URL(u).hostname);
}

function createPolicy(getConfig) {
  function hosts() { return [...new Set([...BASE_HOSTS, ...feedHosts(getConfig())])]; }

  function allowed(url, source) {
    const c = getConfig() || {};
    if (c.online && c.online.enabled === false) return { ok: false, reason: 'online lookups are off' };
    if (source && SOURCES.includes(source) && c.online && c.online[source] === false) return { ok: false, reason: `${source} lookups are off` };
    let u;
    try { u = new URL(String(url)); } catch { return { ok: false, reason: 'refused: not a valid URL' }; }
    if (u.protocol !== 'https:') return { ok: false, reason: 'refused: https only' };
    if (u.username || u.password) return { ok: false, reason: 'refused: credentials in URL' };
    if (u.port) return { ok: false, reason: 'refused: non-default port' };
    // the host must be written exactly as allowlisted (lower case), not normalised into it
    const raw = String(url).slice(u.protocol.length + 2).split(/[/?#]/)[0];
    if (raw !== u.hostname) return { ok: false, reason: `refused: host ${raw} not allowed` };
    if (!hosts().includes(u.hostname)) return { ok: false, reason: `refused: host ${u.hostname} not allowed` };
    return { ok: true, host: u.hostname };
  }

  return { allowed, hosts };
}

module.exports = { createPolicy, BASE_HOSTS, SOURCES, feedUrl };
