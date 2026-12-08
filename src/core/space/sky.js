// Telescope helper: where to point for a planet, the Moon or a named star from home, when it is best seen tonight, and the best
// nights of the next two weeks. All computed here from the home coordinates in config (no network, nothing leaves the PC).
// The maths is sky-engine.js, a copy of jarvis-desktop wallpaper/js/sky-engine.js (keep the two identical; see its header for sources).
const SE = require('./sky-engine');
const STARS = require('./named-stars.json').stars;

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const DARK = -12;                                       // the Sun this far down: dark enough for planets and bright stars
// Mercury and Venus never get far from the Sun: they are watched in twilight, low down
const PROFILE = { mercury: { sun: -6, alt: 7 }, venus: { sun: -4, alt: 10 }, moon: { sun: -4, alt: 15 } };
const profile = t => (t.kind === 'body' && PROFILE[t.id]) || { sun: DARK, alt: 20 };
const BODY_WORDS = { sun: 'sun', moon: 'moon', mercury: 'mercury', venus: 'venus', mars: 'mars', jupiter: 'jupiter', saturn: 'saturn', uranus: 'uranus', neptune: 'neptune' };
const clean = s => String(s || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9 ]/g, '').trim();

// "Saturn", "the moon", "Betelgeuse", "Orion" -> { kind: 'body', id } | { kind: 'star', star } | null
function findTarget(q) {
  const k = clean(q), squash = k.replace(/ /g, '');
  if (!k) return null;
  for (const id in BODY_WORDS) if (k === id || k === BODY_WORDS[id] || k.startsWith(id + ' ')) return { kind: 'body', id, name: SE.NAMES[id] };
  const s = STARS.find(x => x.name && x.name.toLowerCase().replace(/ /g, '') === squash)
    || STARS.find(x => x.bayer && x.bayer.toLowerCase().replace(/ /g, '') === squash);
  if (s) return { kind: 'star', star: s, name: s.name || s.bayer };
  const c = STARS.find(x => x.con.toLowerCase() === k || x.con.toLowerCase().replace(/ /g, '') === squash);   // a constellation: point at its brightest star
  if (c) return { kind: 'star', star: c, name: c.con, via: c.name || c.bayer };
  return null;
}

const place = cfg => ({ lat: cfg?.location?.lat, lon: cfg?.location?.lon });
function where(target, p, ms) {
  const jd = SE.jdFromMs(ms);
  if (target.kind === 'star') { const o = SE.observer(p, jd); return { ...o.local(SE.starAt(target.star, o.year).dir), mag: target.star.mag }; }
  return SE.sky(p, jd).bodies.find(b => b.id === target.id);
}
const sunAlt = (p, ms) => SE.sky(p, SE.jdFromMs(ms)).sunAlt;

// tonight's dark window starting from `ms` (or the one in progress): { start, end } in ms
function darkWindow(p, ms, sunMax = DARK) {
  let t = ms - 12 * HOUR, start = null;
  for (let k = 0; k < 36 * 6; k++, t += 10 * MIN) {
    const a = sunAlt(p, t);
    if (a < sunMax && start == null) start = t;
    if (a >= sunMax && start != null) { if (t > ms) return { start, end: t }; start = null; }
  }
  return start != null ? { start, end: t } : null;            // polar day/night are not a concern at home; keep it safe anyway
}

// the target through one dark window: highest point and when it is above `minAlt`
function throughNight(target, p, win, minAlt = 20) {
  let best = { alt: -90, at: null, az: 0 }, from = null, to = null;
  for (let t = win.start; t <= win.end; t += 15 * MIN) {
    const w = where(target, p, t);
    if (w.alt > best.alt) best = { alt: w.alt, at: t, az: w.az };
    if (w.alt >= minAlt) { if (from == null) from = t; to = t; }
  }
  return { best, from, to };
}

function moonNote(target, p, ms) {
  if (target.kind === 'body' && target.id === 'moon') return '';
  const s = SE.sky(p, SE.jdFromMs(ms)), m = s.bodies.find(b => b.id === 'moon');
  if (!m || m.alt < 0) return '';
  const tw = where(target, p, ms), sep = Math.acos(Math.max(-1, Math.min(1, Math.sin(m.alt * SE.D) * Math.sin(tw.alt * SE.D) + Math.cos(m.alt * SE.D) * Math.cos(tw.alt * SE.D) * Math.cos((m.az - tw.az) * SE.D)))) / SE.D;
  const pct = Math.round(m.illum * 100);
  return pct >= 40 ? ` The Moon is ${pct}% lit and ${Math.round(sep)}° away${sep < 25 ? ', so its glare will wash it out a little' : ''}.` : '';
}

const eyeWord = mag => mag == null ? '' : mag < 0 ? 'very bright, impossible to miss' : mag < 2 ? 'bright and easy to see' : mag < 4.5 ? 'visible to the naked eye from a dark spot' : mag < 6.5 ? 'faint: binoculars help from town' : 'too faint for the eye: binoculars or a telescope';
const pointing = w => `${Math.round(w.alt)}° up in the ${SE.compass(w.az)} (bearing ${Math.round(w.az)}°)`;

// The full answer for "where do I point to see X" at time `ms` (default now)
function describe(q, cfg, opts = {}) {
  const t = findTarget(q), p = place(cfg), ms = opts.ms ?? Date.now(), tz = opts.timeZone;
  if (!t) return { ok: false, text: `I don't know "${q}". Try a planet, the Moon, a bright star such as Vega or Betelgeuse, or a constellation such as Orion.` };
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return { ok: false, text: 'Home has no location set, so I can\'t work out the sky.' };
  const time = x => new Date(x).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const date = x => new Date(x).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz });
  if (t.kind === 'body' && t.id === 'sun') return { ok: true, text: 'Never point a telescope or binoculars at the Sun without a proper solar filter: it blinds in an instant.' };
  const now = where(t, p, ms), name = t.via ? `${t.name} (its brightest star, ${t.via})` : t.name, parts = [];
  const dark = sunAlt(p, ms) < DARK;
  parts.push(now.alt > 0 ? `${name} is ${pointing(now)} right now${dark ? '' : ', but the sky is still too bright'}.` : `${name} is below the horizon right now.`);
  const mag = t.kind === 'star' ? t.star.mag : now.mag;
  if (mag != null && !(t.kind === 'body' && t.id === 'moon')) parts.push(`Magnitude ${mag.toFixed(1)}: ${eyeWord(mag)}.`);
  const pr = profile(t), win = darkWindow(p, ms, pr.sun);
  if (win) {
    const n = throughNight(t, p, win, pr.alt);
    const span = n.to - n.from < 40 * MIN ? `around ${time(n.best.at)}` : `from ${time(n.from)} to ${time(n.to)}`;
    if (n.from != null) parts.push(`${pr.sun > DARK ? 'In twilight' : 'Tonight'} it is well placed ${span}, highest at ${time(n.best.at)} (${Math.round(n.best.alt)}° up, ${SE.compass(n.best.az)}).`);
    else if (n.best.alt > 5) parts.push(`Tonight it stays low: at best ${Math.round(n.best.alt)}° up in the ${SE.compass(n.best.az)} at ${time(n.best.at)}.`);
    else {
      // not up in the dark tonight: find the next evening that it is
      let next = null;
      for (let d = 1; d <= 200 && !next; d += d < 14 ? 1 : 3) {
        const w = darkWindow(p, ms + d * DAY, pr.sun); if (!w) continue;
        const nn = throughNight(t, p, w, pr.alt); if (nn.from != null) next = nn;
      }
      parts.push(next ? `It isn't up in the dark tonight (too close to the Sun or below the horizon). The next good night is ${date(next.from)}, from ${time(next.from)}.` : 'It isn\'t up in a dark sky for the next six months or so.');
    }
    parts.push(moonNote(t, p, n.best.at ?? ms).trim());
  }
  return { ok: true, text: parts.filter(Boolean).join(' '), target: t, now };
}

// Best nights in the next `days` for a target: dark, high, little moonlight. Clouds are not known here (the forecast is the
// weather tool's job); this ranks what the sky itself allows.
function bestNights(q, cfg, opts = {}) {
  const t = findTarget(q), p = place(cfg), ms = opts.ms ?? Date.now(), days = opts.days || 14, tz = opts.timeZone;
  if (!t) return { ok: false, text: `I don't know "${q}".` };
  const date = x => new Date(x).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: tz });
  const time = x => new Date(x).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const nights = [];
  for (let d = 0; d < days; d++) {
    const pr = profile(t), win = darkWindow(p, ms + d * DAY, pr.sun); if (!win) continue;
    const n = throughNight(t, p, win, pr.alt); if (n.best.alt < Math.min(10, pr.alt)) continue;
    const s = SE.sky(p, SE.jdFromMs(n.best.at)), m = s.bodies.find(b => b.id === 'moon');
    const moonFactor = t.id === 'moon' ? 0 : m.alt > 0 ? m.illum : 0;
    nights.push({ at: n.best.at, alt: n.best.alt, moon: Math.round(m.illum * 100), moonUp: m.alt > 0, score: Math.sin(n.best.alt * SE.D) * (1 - 0.8 * moonFactor) });
  }
  const seen = new Set();
  const top = nights.sort((a, b) => b.score - a.score).filter(n => { const k = date(n.at); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 3);
  if (!top.length) return { ok: true, text: `${t.name} isn't up in a dark sky in the next ${days} days.` };
  return { ok: true, text: `Best nights for ${t.name} in the next ${days} days (sky only, check the cloud forecast): ` + top.map(n => `${date(n.at)} around ${time(n.at)}, ${Math.round(n.alt)}° up, Moon ${n.moonUp ? `${n.moon}% lit and up` : 'down'}`).join('; ') + '.' };
}

// What's up tonight: the planets in a dark sky, brightest first
function tonight(cfg, opts = {}) {
  const p = place(cfg), ms = opts.ms ?? Date.now(), tz = opts.timeZone, win = darkWindow(p, ms);
  const time = x => new Date(x).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
  if (!win) return { ok: false, text: 'No dark sky tonight.' };
  const up = [];
  for (const id of ['moon', ...SE.PLANETS]) {
    const t = { kind: 'body', id, name: SE.NAMES[id] }, pr = profile(t), w2 = pr.sun > DARK ? darkWindow(p, ms, pr.sun) : win, n = throughNight(t, p, w2, Math.min(15, pr.alt));
    if (n.from == null) continue;
    const mag = where(t, p, n.best.at).mag;
    if (id !== 'moon' && mag > 6) continue;
    const span = n.to - n.from < 40 * MIN ? `around ${time(n.best.at)}` : `${time(n.from)} to ${time(n.to)}, best ${time(n.best.at)}`;
    up.push({ name: t.name, mag, line: `${t.name} ${span} ${Math.round(n.best.alt)}° ${SE.compass(n.best.az)}` });
  }
  up.sort((a, b) => a.mag - b.mag);
  return { ok: true, text: `Dark from ${time(win.start)} to ${time(win.end)}. Up tonight: ` + (up.length ? up.map(u => u.line).join('; ') : 'no planets in the dark sky') + '.' };
}

// Stargazing forecast: the best nights of the next week for dark-sky watching, from the weather forecast (Open-Meteo hourly, fetched by
// the tool, UTC times) and the Moon worked out here. cloud = { time: ['2026-12-05T03:00', ...], cover: [0-100], and when present
// low, mid, high (cloud layers %), rh (%), dewSpread (°F between air and dew point), wind (mph), pop (rain chance %) } or null.
// The score is Jarvis's own rule of thumb (explainable parts, 0 to 100), not a measured sky quality.
const fin = Number.isFinite;
// one half hour of dark sky: a factor per part (1 = no harm) and the worst ones named
function slotScore(w, moon) {
  const f = {};
  // low cloud hides everything, high thin cloud mostly dims: weigh the layers when the forecast has them
  const eff = fin(w.low) ? Math.min(100, w.low + 0.7 * (w.mid || 0) + 0.4 * (w.high || 0)) : fin(w.cover) ? w.cover : null;
  f.cloud = eff === null ? 0.5 : 1 - eff / 100;
  f.moon = 1 - 0.7 * moon;
  f.haze = !fin(w.rh) ? 1 : w.rh >= 90 ? 0.7 : w.rh >= 80 ? 0.85 : 1;
  f.wind = !fin(w.wind) ? 1 : w.wind >= 30 ? 0.7 : w.wind >= 20 ? 0.85 : 1;
  f.rain = !fin(w.pop) ? 1 : w.pop >= 50 ? 0.3 : w.pop >= 30 ? 0.7 : 1;
  return { score: Object.values(f).reduce((a, b) => a * b, 1), f, eff, dew: fin(w.dewSpread) && w.dewSpread <= 4 };
}
const PART = { cloud: 'cloud', moon: 'moonlight', haze: 'damp hazy air', wind: 'wind', rain: 'chance of rain' };

function stargazing(cfg, cloud, opts = {}) {
  const p = place(cfg), ms = opts.ms ?? Date.now(), tz = opts.timeZone, days = Math.min(7, opts.days || 7);
  const day = x => new Date(x).toLocaleDateString('en-US', { weekday: 'long', timeZone: tz });
  const time = x => new Date(x).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
  const hours = cloud ? cloud.time.map(t => Date.parse(t + 'Z')) : [];
  const at = (k, i) => (Array.isArray(cloud?.[k]) && fin(cloud[k][i]) ? cloud[k][i] : null);
  const nights = [];
  for (let d = 0; d < days; d++) {
    const win = darkWindow(p, ms + d * DAY, -18); if (!win || win.end < ms) continue;   // astronomical dark: the faint stuff shows
    let moonUp = 0, lit = 0, n = 0, cl = 0, cn = 0, sum = 0, dew = 0, run = 0, bestRun = { len: 0, from: null, to: null }, from = null;
    const low = {};
    for (let t = Math.max(win.start, ms); t < win.end; t += 30 * MIN) {
      const m = SE.sky(p, SE.jdFromMs(t)).bodies.find(b => b.id === 'moon'); n++; if (m.alt > 0) { moonUp++; lit = m.illum; }
      const i = hours.findIndex(h => Math.abs(h - t) <= 30 * MIN);
      const w = i >= 0 ? { cover: at('cover', i), low: at('low', i), mid: at('mid', i), high: at('high', i), rh: at('rh', i), dewSpread: at('dewSpread', i), wind: at('wind', i), pop: at('pop', i) } : {};
      if (fin(w.cover)) { cl += w.cover; cn++; }
      const s = slotScore(w, m.alt > 0 ? m.illum * Math.sqrt(Math.sin(m.alt * SE.D)) : 0);
      sum += s.score; if (s.dew) dew++;
      for (const [k, v] of Object.entries(s.f)) if (v <= 0.85) low[k] = (low[k] || 0) + 1;
      if (s.score >= 0.6) { if (run === 0) from = t; run++; if (run > bestRun.len) bestRun = { len: run, from, to: t + 30 * MIN }; } else run = 0;
    }
    if (!n) continue;
    const moon = moonUp / n * lit, clouds = cn ? cl / cn : null;
    const hurts = Object.entries(low).filter(([, c]) => c >= n / 3).sort((a, b) => b[1] - a[1]).map(([k]) => PART[k]);
    nights.push({ start: win.start, end: win.end, moon, moonUpFrac: moonUp / n, lit, clouds, score: sum / n, hurts, dew: dew >= n / 3, window: bestRun.len >= 2 ? bestRun : null });
  }
  if (!nights.length) return { ok: false, text: 'No dark nights found in the coming week.' };
  const word = n => n.score > 0.75 ? 'excellent' : n.score > 0.5 ? 'good' : n.score > 0.25 ? 'fair' : 'poor';
  const line = n => `${day(n.start)} ${time(n.start)} to ${time(n.end)}: ${word(n)} (${Math.round(n.score * 100)}/100), ${n.clouds == null ? 'no cloud forecast' : Math.round(n.clouds) + '% cloud'}, Moon ${n.moonUpFrac < 0.05 ? 'down' : `${Math.round(n.lit * 100)}% lit, up ${Math.round(n.moonUpFrac * 100)}% of the night`}` +
    `${n.hurts.length ? `; held back by ${n.hurts.join(', ')}` : ''}${n.window && n.window.len * 30 * MIN < n.end - n.start - 60 * MIN ? `; clearest ${time(n.window.from)} to ${time(n.window.to)}` : ''}${n.dew ? '; dew likely on optics' : ''}`;
  const best = [...nights].sort((a, b) => b.score - a.score)[0];
  return { ok: true, best, nights, text: `Stargazing, next ${nights.length} nights (astronomical dark; weather from Open-Meteo${cloud ? '' : ', unavailable now'}; score is Jarvis's rule of thumb from cloud layers, Moon, humidity, wind and rain chance, not a measured sky quality): ` + nights.map(line).join('; ') + `. Best: ${day(best.start)}.` };
}

module.exports = { findTarget, describe, bestNights, tonight, stargazing, darkWindow, where };
