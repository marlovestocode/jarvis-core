'use strict';
// What a person would notice about a trip: traffic, closures, tolls, sun in the eyes, arriving after dark, a time-zone change, severe
// weather and weather alerts. Pure; each warning is { kind, text, km } with km along the route. Text carries no distances, so it needs
// no unit setting; times are in the local zone of the point they refer to.
const { sunPosition, isDark } = require('../sun');
const { routeAxis } = require('./project');
const { num, round, tzOffsetMs, fmtTime, compass } = require('./format');

const GLARE_STEP_MIN = 10;
const GLARE_MAX_ELEVATION = 15;
const GLARE_MAX_ANGLE = 30;
const SLOW_MIN_DELAY = 5;       // a slow stretch is only worth a line from this many minutes of delay
const MAX_TRAFFIC = 4;
const MAX_ALERT_TEXT = 160;

const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

function warnings({ route, clock, axis = routeAxis(route), weather = [], alerts = [], dest = {}, origin = {}, stops = [], clock24 = false }) {
  const out = [];
  const total = axis.totalKm;
  const named = [...stops.filter(s => s.name && num(s.km) !== null).map(s => ({ name: s.name, km: s.km })),
    ...(dest.name ? [{ name: dest.name, km: total }] : [])];
  const near = km => {
    const n = named.reduce((b, s) => (!b || Math.abs(s.km - km) < Math.abs(b.km - km) ? s : b), null);
    return n ? ` near ${n.name}` : '';
  };
  const tzAt = ms => {
    const w = weather.filter(x => x.tz && num(x.at) !== null).reduce((b, x) => (!b || Math.abs(x.at - ms) < Math.abs(b.at - ms) ? x : b), null);
    return w?.tz || origin.tz || dest.tz || undefined;
  };
  const timeAt = ms => fmtTime(ms, { tz: tzAt(ms), clock24 });

  // Traffic, closures and road works come from the routing provider's sections.
  const jams = [];
  for (const t of route.traffic || []) {
    const km = axis.kmAtIdx(t.fromIdx), delay = round(t.delayMin) || 0;
    const late = delay >= 1 ? `, about ${delay} min of delay` : '';
    if (t.kind === 'closed') out.push({ kind: 'closure', text: `Road closed on the route${near(km)}`, km });
    else if (t.kind === 'jam') jams.push({ kind: 'traffic', text: `Heavy traffic${near(km)}${late}`, km, delay });
    else if (t.kind === 'roadwork') jams.push({ kind: 'traffic', text: `Road work${near(km)}${late}`, km, delay });
    else if (t.kind === 'slow' && delay >= SLOW_MIN_DELAY) jams.push({ kind: 'traffic', text: `Slow traffic${near(km)}${late}`, km, delay });
  }
  for (const j of jams.sort((a, b) => b.delay - a.delay).slice(0, MAX_TRAFFIC)) out.push({ kind: j.kind, text: j.text, km: j.km });

  if ((route.tolls || []).length) out.push({ kind: 'toll', text: 'Toll road on this route', km: axis.kmAtIdx(route.tolls[0].fromIdx) });

  // Glare: every 10 min of driving, the sun low (0 to 15 degrees) and within 30 degrees of the way the car points; runs of samples merge.
  let run = null;
  const closeRun = () => {
    if (!run) return;
    const t1 = timeAt(run.first), t2 = timeAt(run.last);
    const span = t1 === t2 ? `around ${t1}` : `from about ${t1} to ${t2}`;
    out.push({ kind: 'glare', text: `Sun glare heading ${compass(run.heading)} ${span}${near(run.km)}`, km: run.km });
    run = null;
  };
  for (let m = 0; m <= clock.totalMin + 1e-9; m += GLARE_STEP_MIN) {
    const km = clock.kmAt(m), ms = clock(km), p = axis.pointAtKm(km), heading = axis.headingAt(km);
    const sun = p && heading !== null ? sunPosition(ms, p.lat, p.lon) : null;
    if (sun && sun.elevation > 0 && sun.elevation < GLARE_MAX_ELEVATION && angleDiff(heading, sun.azimuth) < GLARE_MAX_ANGLE) {
      if (run) { run.last = ms; run.km = (run.km + km) / 2; } else run = { first: ms, last: ms, km, heading };
    } else closeRun();
  }
  closeRun();

  const arriveMs = clock(total);
  if (num(dest.lat) !== null && num(dest.lon) !== null && isDark(arriveMs, dest.lat, dest.lon)) {
    out.push({ kind: 'dark', text: `Arriving after dark, about ${fmtTime(arriveMs, { tz: dest.tz || tzAt(arriveMs), clock24 })}`, km: total });
  }
  if (dest.tz && origin.tz && dest.tz !== origin.tz) {
    const hours = (tzOffsetMs(arriveMs, dest.tz) - tzOffsetMs(arriveMs, origin.tz)) / 3600000;
    if (hours) {
      const h = Math.abs(hours);
      out.push({ kind: 'tz', text: `Time zone change: the destination is ${h} hour${h === 1 ? '' : 's'} ${hours > 0 ? 'ahead of' : 'behind'} where you start. Arrival is in destination time`, km: total });
    }
  }

  // Severe weather: consecutive samples with the same words are one warning.
  let lastWords = null;
  for (const w of weather) {
    if (!w.severe || !w.words) { lastWords = null; continue; }
    if (w.words === lastWords) continue;
    lastWords = w.words;
    const km = axis.project(w).km;
    out.push({ kind: 'weather', text: `${w.words}${near(km)} around ${fmtTime(w.at, { tz: w.tz || tzAt(w.at), clock24 })}`, km });
  }
  const seen = new Set();
  for (const a of alerts) {
    const key = `${a.event}|${a.headline}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = a.headline && a.headline !== a.event ? `${a.event}: ${a.headline}` : (a.event || a.headline || 'Weather alert');
    out.push({ kind: 'alert', text: text.length > MAX_ALERT_TEXT ? `${text.slice(0, MAX_ALERT_TEXT - 3)}...` : text, km: num(a.km) });
  }
  return out.sort((a, b) => (a.km ?? Infinity) - (b.km ?? Infinity));
}

module.exports = { warnings };
