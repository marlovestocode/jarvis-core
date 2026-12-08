// Sun and Moon from home: sunrise, sunset, solar noon, day length, twilight, moonrise/moonset, phase, distance, the next eclipses and
// the next meteor shower peaks. Computed on the PC with astronomy-engine (MIT, no dependencies; checked against NOVAS and JPL Horizons
// to about 1 arcminute), from the home coordinates in config. No network, nothing leaves the PC.
const A = require('astronomy-engine');

const DAY = 86400000;
// Major showers from the IMO Meteor Shower Calendar 2027, Table 5 (working list of visual meteor showers, as of June 2026):
// peak solar longitude (degrees), radiant RA/Dec (degrees), ZHR at peak. The peak date is found from the solar longitude each year.
const SHOWERS = Object.freeze([
  { name: 'Quadrantids', lambda: 283.15, ra: 230, dec: 49, zhr: 80 },
  { name: 'Lyrids', lambda: 32.32, ra: 271, dec: 34, zhr: 18 },
  { name: 'Eta Aquariids', lambda: 45.5, ra: 338, dec: -1, zhr: 50 },
  { name: 'Southern Delta Aquariids', lambda: 128, ra: 340, dec: -16, zhr: 25 },
  { name: 'Perseids', lambda: 140.0, ra: 48, dec: 58, zhr: 110 },
  { name: 'Orionids', lambda: 208, ra: 95, dec: 16, zhr: 20 },
  { name: 'Leonids', lambda: 235.27, ra: 152, dec: 22, zhr: 15 },
  { name: 'Geminids', lambda: 262.2, ra: 112, dec: 33, zhr: 150 },
  { name: 'Ursids', lambda: 270.7, ra: 217, dec: 76, zhr: 10 },
]);

const observer = cfg => {
  const l = cfg?.location || {};
  return Number.isFinite(l.lat) && Number.isFinite(l.lon) ? new A.Observer(l.lat, l.lon, Number.isFinite(l.elevM) ? l.elevM : 0) : null;
};
const ms = t => (t ? t.date.getTime() : null);

// UTC ms of local midnight for the day that contains `at`, in the time zone (default: the PC's own)
function localMidnight(at, timeZone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offset = asUtc - Math.floor(at / 1000) * 1000;                  // local - UTC
  return Date.UTC(+p.year, +p.month - 1, +p.day) - offset;
}

const PHASES = ['new moon', 'waxing crescent', 'first quarter', 'waxing gibbous', 'full moon', 'waning gibbous', 'last quarter', 'waning crescent'];
function phaseName(angle) { return PHASES[Math.round(((angle % 360) + 360) % 360 / 45) % 8]; }

// One day of Sun and Moon (the local day that contains `at`), times as UTC ms (null when it does not happen that day)
function day(cfg, { at = Date.now(), timeZone } = {}) {
  const o = observer(cfg);
  if (!o) return null;
  const t0 = new Date(localMidnight(at, timeZone));
  const rise = A.SearchRiseSet(A.Body.Sun, o, +1, t0, 1), set = A.SearchRiseSet(A.Body.Sun, o, -1, t0, 1);
  const noon = A.SearchHourAngle(A.Body.Sun, o, 0, t0, +1);
  const after = noon.time;   // both searched from noon: tonight's dusk and tomorrow morning's dawn
  const tw = alt => ({ dusk: ms(A.SearchAltitude(A.Body.Sun, o, -1, after, 1, alt)), dawn: ms(A.SearchAltitude(A.Body.Sun, o, +1, after, 1, alt)) });
  const moonRise = A.SearchRiseSet(A.Body.Moon, o, +1, t0, 1), moonSet = A.SearchRiseSet(A.Body.Moon, o, -1, t0, 1);
  const now = new Date(at), angle = A.MoonPhase(now), ill = A.Illumination(A.Body.Moon, now);
  const meq = A.Equator(A.Body.Moon, now, o, true, true);
  const mh = A.Horizon(now, o, meq.ra, meq.dec, 'normal');
  return {
    sunrise: ms(rise), sunset: ms(set), noon: ms(noon.time), dayMs: rise && set ? ms(set) - ms(rise) : null,
    civil: tw(-6), nautical: tw(-12), astronomical: tw(-18),
    moon: { rise: ms(moonRise), set: ms(moonSet), phase: phaseName(angle), angle, lit: ill.phase_fraction, distanceKm: A.GeoMoon(now).Length() * A.KM_PER_AU, alt: mh.altitude, az: mh.azimuth },
  };
}

// the next new, first quarter, full and last quarter after `at`
function nextQuarters(at) {
  const out = [];
  let q = A.SearchMoonQuarter(new Date(at));
  for (let i = 0; i < 4; i++) { out.push({ name: PHASES[q.quarter * 2], at: ms(q.time) }); q = A.NextMoonQuarter(q); }
  return out;
}

// next lunar eclipse (and whether the Moon is up at home at its peak) and next solar eclipse seen from home
function eclipses(cfg, at = Date.now()) {
  const o = observer(cfg);
  if (!o) return null;
  const lunar = A.SearchLunarEclipse(new Date(at));
  const eq = A.Equator(A.Body.Moon, lunar.peak, o, true, true);
  const moonAlt = A.Horizon(lunar.peak, o, eq.ra, eq.dec, 'normal').altitude;
  const solar = A.SearchLocalSolarEclipse(new Date(at), o);
  return {
    lunar: { kind: lunar.kind, at: ms(lunar.peak), visible: moonAlt > 0, moonAlt },
    solar: { kind: solar.kind, at: ms(solar.peak.time), sunAlt: solar.peak.altitude, obscuration: solar.obscuration },
  };
}

// the next `n` shower peaks after `at` (a peak up to a day ago still counts: showers last a few nights)
function meteorShowers(cfg, at = Date.now(), n = 3, timeZone) {
  const o = observer(cfg);
  const start = new Date(at - DAY);
  const list = SHOWERS.map(s => {
    const t = A.SearchSunLongitude(s.lambda, start, 370);
    if (!t) return null;
    const peak = ms(t), ill = A.Illumination(A.Body.Moon, t.date).phase_fraction;
    // the radiant climbs through the night: its height at about 4 AM local on the peak night says how many can be seen
    let radiantAlt = null;
    if (o) {
      const late = new Date(localMidnight(peak + DAY / 2, timeZone) + 4 * 3600000);
      radiantAlt = A.Horizon(late, o, s.ra / 15, s.dec, 'normal').altitude;
    }
    return { ...s, peak, moonLit: ill, radiantAlt };
  }).filter(Boolean).sort((a, b) => a.peak - b.peak);
  return list.slice(0, n);
}

// ---- words ----
const fmt = (timeZone, opts) => x => (x === null || x === undefined ? 'none' : new Date(x).toLocaleString('en-US', { timeZone, ...opts }));
const dur = d => `${Math.floor(d / 3600000)} h ${Math.round(d % 3600000 / 60000)} min`;

function describeDay(cfg, opts = {}) {
  const d = day(cfg, opts);
  if (!d) return { ok: false, text: 'Home has no location set, so I can\'t work out the Sun and Moon.' };
  const time = fmt(opts.timeZone, { hour: 'numeric', minute: '2-digit' });
  const m = d.moon;
  const moonUpNow = m.alt > 0 ? `up now, ${Math.round(m.alt)}° high` : 'below the horizon now';
  const text = [
    `Sun today: rises ${time(d.sunrise)}, highest at ${time(d.noon)}, sets ${time(d.sunset)}${d.dayMs ? ` (${dur(d.dayMs)} of daylight)` : ''}.`,
    `Twilight: civil ends ${time(d.civil.dusk)}, nautical ${time(d.nautical.dusk)}, fully dark (astronomical) from ${time(d.astronomical.dusk)}; dark until ${time(d.astronomical.dawn)} tomorrow morning.`,
    `Moon: ${m.phase}, ${Math.round(m.lit * 100)}% lit, ${moonUpNow}; rises ${time(m.rise)}, sets ${time(m.set)} today; ${Math.round(m.distanceKm).toLocaleString('en-US')} km away.`,
  ].join('\n');
  return { ok: true, text, day: d };
}

function describeMoon(cfg, opts = {}) {
  const d = day(cfg, opts);
  if (!d) return { ok: false, text: 'Home has no location set, so I can\'t work out the Moon.' };
  const date = fmt(opts.timeZone, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const q = nextQuarters(opts.at ?? Date.now());
  return { ok: true, text: `Moon now: ${d.moon.phase}, ${Math.round(d.moon.lit * 100)}% lit. Next phases: ${q.map(x => `${x.name} ${date(x.at)}`).join('; ')}.` };
}

function describeEclipses(cfg, opts = {}) {
  const e = eclipses(cfg, opts.at ?? Date.now());
  if (!e) return { ok: false, text: 'Home has no location set, so I can\'t work out eclipses.' };
  const date = fmt(opts.timeZone, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const lunar = `Next lunar eclipse: ${e.lunar.kind}, peak ${date(e.lunar.at)}; ${e.lunar.visible ? `the Moon is up from home then (${Math.round(e.lunar.moonAlt)}° high)` : 'the Moon is below the horizon from home then, so it can\'t be seen here'}.`;
  const solar = `Next solar eclipse seen from home: ${e.solar.kind}, peak ${date(e.solar.at)}, ${Math.round((e.solar.obscuration || 0) * 100)}% of the Sun covered${e.solar.sunAlt > 0 ? `, Sun ${Math.round(e.solar.sunAlt)}° up` : ' (Sun below the horizon at peak)'}. Never look at it without eclipse glasses.`;
  return { ok: true, text: `${lunar}\n${solar}` };
}

function describeMeteors(cfg, opts = {}) {
  const list = meteorShowers(cfg, opts.at ?? Date.now(), 3, opts.timeZone);
  const date = fmt(opts.timeZone, { weekday: 'short', month: 'short', day: 'numeric' });
  const moonWord = f => (f >= 0.6 ? 'bright Moon washes out the faint ones' : f >= 0.3 ? 'some moonlight' : 'little moonlight');
  return { ok: true, text: 'Next meteor shower peaks (IMO calendar; rates are for a perfectly dark sky, expect far fewer from town): ' + list.map(s =>
    `${s.name} around ${date(s.peak)}, up to about ${s.zhr} an hour, Moon ${Math.round(s.moonLit * 100)}% lit (${moonWord(s.moonLit)})${s.radiantAlt !== null && s.radiantAlt < 10 ? ', radiant low from here' : ''}`).join('; ') + '. Best after midnight, away from lights.' };
}

module.exports = { day, nextQuarters, eclipses, meteorShowers, describeDay, describeMoon, describeEclipses, describeMeteors, localMidnight, phaseName, SHOWERS };
