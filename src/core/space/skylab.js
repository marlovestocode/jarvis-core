// Sky Lab by voice: which wallpaper Sky Lab view a request means and with what settings ("the sky in 10,000 BC", "Betelgeuse on
// day 300", "drop a 1 km rock on Dallas"), how to steer the open view ("pause", "faster", "next stop", "go closer", "now show it
// from Earth"), and what to say about what is on screen. Pure: no network, no timers, no state.
// Everything it builds for the wallpaper is ids and numbers (bridge.js GLOBE_OPS 'skylab'); the words it returns are fixed text
// written here, filled only with numbers the wallpaper reported. The views live in jarvis-desktop wallpaper/skylab.

const NOW_YEAR = () => new Date().getFullYear();

// ---------- numbers and times in speech ----------
const SMALL = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100, half: 0.5 };
const MULT = { k: 1e3, thousand: 1e3, million: 1e6, billion: 1e9 };
const NUM = String.raw`(-?\d[\d,]*(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|a hundred|hundred|half an?|half)`;
const SCALE = String.raw`(?:\s*(k|thousand|million|billion)\b)?`;
function toNum(n, scale) {
  const w = String(n).toLowerCase().replace(/^a hundred$/, 'hundred').replace(/^half an?$/, 'half');
  const v = Object.hasOwn(SMALL, w) ? SMALL[w] : Number(w.replace(/,/g, ''));
  return Number.isFinite(v) ? v * (scale ? MULT[scale.toLowerCase()] : 1) : NaN;
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// moments people name instead of a year (sky time machine); astronomical years (1 BC = 0)
const EPOCHS = [[/\bpyramids?\b/, -2559], [/\bstonehenge\b/, -2499], [/\bmoon landing\b|\bapollo 11\b/, 1969, 7, 20], [/\bjulius caesar\b|\bides of march\b/, -43, 3, 15], [/\bcolumbus\b/, 1492, 10, 12]];

// a time in the text: { year } (calendar, astronomical numbering), { ago } or { ahead } (years); {} when none
function timeOf(text, nowYear = NOW_YEAR()) {
  const t = text.toLowerCase();
  let m;
  if ((m = t.match(new RegExp(NUM + SCALE + String.raw`\s*(?:years?\s*)?(?:bc|bce|b\.c\.?)(?![a-z])`)))) return { year: 1 - Math.round(toNum(m[1], m[2])) };
  if ((m = t.match(new RegExp(NUM + SCALE + String.raw`\s*(?:years?|yrs?)\s*(?:ago|back|in the past|before now)\b`)))) return { ago: toNum(m[1], m[2]) };
  if ((m = t.match(new RegExp(String.raw`\b(?:in|after)\s+(?:another\s+)?` + NUM + SCALE + String.raw`\s*(?:more\s+)?years?\b`)))) return { ahead: toNum(m[1], m[2]) };
  if ((m = t.match(new RegExp(NUM + SCALE + String.raw`\s*years?\s*(?:from now|in the future|ahead)\b`)))) return { ahead: toNum(m[1], m[2]) };
  if ((m = t.match(/\b(?:ad|a\.d\.)\s*(\d{1,4})\b|\b(\d{1,4})\s*(?:ad|a\.d\.|ce)(?![a-z])/))) return { year: Number(m[1] || m[2]) };
  if ((m = t.match(new RegExp(String.raw`\b(?:${MONTHS.join('|')})\s+\d{1,2}(?:st|nd|rd|th)?,?\s+(\d{3,4})\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:${MONTHS.join('|')}),?\s+(\d{3,4})\b`)))) return { year: Number(m[1] || m[2]) };   // "July 4 1776"
  if ((m = t.match(/\b(?:in|year|of|around|circa|from|to)\s+(-?\d{1,2},?\d{3}|-?\d{3,4})(?!\s*(?:years?|km|kilomet|metre|meter|miles?|light|days?|%|degrees?))\b/))) return { year: Number(m[1].replace(/,/g, '')) };
  for (const [re, year] of EPOCHS) if (re.test(t)) return { year };
  if (/\btonight\b|\bright now\b|\btoday\b/.test(t)) return { year: nowYear, now: true };
  return {};
}
function dateOf(text) {
  const t = text.toLowerCase(), out = {};
  const m = t.match(new RegExp(String.raw`\b(${MONTHS.join('|')})\s+(\d{1,2})(?:st|nd|rd|th)?\b|\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTHS.join('|')})\b`));
  if (m) { out.month = MONTHS.indexOf(m[1] || m[4]) + 1; out.day = Number(m[2] || m[3]); }
  else { const mm = t.match(new RegExp(String.raw`\bin\s+(${MONTHS.join('|')})\b`)); if (mm) { out.month = MONTHS.indexOf(mm[1]) + 1; out.day = 15; } }
  for (const [re, , mo, d] of EPOCHS) if (mo && re.test(t)) { out.month = mo; out.day = d; }
  const h = t.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/);
  if (h) out.hour = (Number(h[1]) % 12) + (/p/.test(h[3]) ? 12 : 0) + (h[2] ? Number(h[2]) / 60 : 0);
  else if (/\bmidnight\b/.test(t)) out.hour = 0;
  else if (/\bnoon|midday\b/.test(t)) out.hour = 12;
  else if (/\bdawn|sunrise\b/.test(t)) out.hour = 6;
  else if (/\bsunset|dusk\b/.test(t)) out.hour = 19;
  return out;
}
const DIRS = { north: 'north', south: 'south', east: 'east', west: 'west', up: 'up', overhead: 'up' };
function dirOf(text) { const m = text.toLowerCase().match(/\b(?:look(?:ing)?|fac(?:e|ing)|toward|towards|point(?:ing)?)\s+(?:to\s+the\s+|the\s+)?(north|south|east|west|up|overhead)\b/); return m ? DIRS[m[1]] : undefined; }
// a length in metres: "1 km rock", "500 metre asteroid", "a mile wide"
function sizeOf(text) {
  const t = text.toLowerCase();
  const m = t.match(new RegExp(NUM + String.raw`\s*(km|kilomet(?:er|re)s?|m|met(?:er|re)s?|miles?|mi|feet|foot|ft|yards?)(?![a-z])`));
  if (!m) { if (/\bsize of (?:a|an) (?:house|bus)\b/.test(t)) return 15; if (/\bsize of (?:a|an) (?:stadium|football field)\b/.test(t)) return 120; if (/\bsize of (?:a|an) (?:city|mountain)\b/.test(t)) return 10000; return undefined; }
  const n = toNum(m[1]), u = m[2];
  const k = /^k/.test(u) ? 1000 : /^mi/.test(u) ? 1609 : /^(?:feet|foot|ft)$/.test(u) ? 0.3048 : /^yard/.test(u) ? 0.9144 : 1;
  return Number.isFinite(n) && n > 0 ? Math.round(Math.max(1, Math.min(20000, n * k))) : undefined;
}

// ---------- the views ----------
// title: what it is called aloud; label: what to say about its honesty when the wallpaper's badge does not say more;
// words: the request names it; params(text, t): its settings from the request (ids and numbers only)
const EXO = [['proxima', 'Proxima Cen'], ['trappist', 'TRAPPIST-1'], ['51 peg', '51 Peg'], ['kepler[- ]?90|koi[- ]?351', 'KOI-351'], ['hd ?209458|osiris', 'HD 209458'], ['kepler[- ]?452', 'Kepler-452'], ['toi[- ]?700', 'TOI-700'],
  ['kepler[- ]?186', 'Kepler-186'], ['pulsar planets?|psr b1257', 'PSR B1257+12'], ['hr ?8799', 'HR 8799'], ['kepler[- ]?16\\b|tatooine', 'Kepler-16'], ['lhs ?1140', 'LHS 1140'], ['tau ceti', 'tau Cet'], ['epsilon eridani|eps eri', 'eps Eri']];
const STARS = [['alpha centauri|rigil', 'Rigil Kentaurus'], ['sirius', 'Sirius'], ['procyon', 'Procyon'], ['altair', 'Altair'], ['vega', 'Vega'], ['fomalhaut', 'Fomalhaut'], ['arcturus', 'Arcturus'], ['pollux', 'Pollux'],
  ['aldebaran', 'Aldebaran'], ['polaris|north star|pole star', 'Polaris'], ['betelgeuse', 'Betelgeuse'], ['rigel\\b', 'Rigel'], ['antares', 'Antares'], ['canopus', 'Canopus']];
const FROM = [['pale blue dot', 'pbd'], ['voyager 2', 'v2'], ['voyager', 'v1'], ['alpha centauri', 'acen'], ["barnard'?s", 'barnard'], ['epsilon eridani', 'eeri'], ['tau ceti', 'tauceti'], ['trappist', 'trappist']];
const first = (t, table) => { for (const [re, id] of table) if (new RegExp('\\b(?:' + re + ')', 'i').test(t)) return id; return undefined; };
const IMPACT_PRESETS = [['chelyabinsk', 'chelyabinsk'], ['tunguska', 'tunguska'], ['meteor crater|barringer', 'meteorcrater'], ['apophis', 'apophis'], ['chicxulub|dinosaur', 'chicxulub']];
const REWIND_CH = [['first light|big bang|beginning', 'cosmos'], ['milky way|galax', 'galaxy'], ['sun and (?:the )?planets|solar system form|sun (?:is )?born|birth of the sun', 'sun'], ['moon (?:is )?born|birth of the moon|giant impact|theia', 'moon'], ['young earth', 'young']];
const ECLIPSES = [['2017', '2017-08-21'], ['2023|ring of fire', '2023-10-14'], ['2024', '2024-04-08']];

const VIEWS = {
  sky: { title: 'the sky time machine', words: /\b(?:(?:night )?sky|stars?|constellations?|heavens)\b.*\b(?:in|on|at|from|around|of|bc|ad|ago|years?|look(?:ed)? like|tonight)\b|\b(?:sky )?time machine\b|\bwhat (?:did|will) the (?:night )?sky look like\b/,
    params(t) {
      const w = timeOf(t), d = dateOf(t), p = {}, now = NOW_YEAR();
      const year = w.year ?? (w.ago != null ? Math.round(now - w.ago) : w.ahead != null ? Math.round(now + w.ahead) : undefined);
      if (year != null && !w.now) p.year = Math.max(-13000, Math.min(17000, year));
      if (d.month) { p.month = d.month; p.day = d.day; }
      if (d.hour != null) p.hour = +d.hour.toFixed(2);
      const dir = dirOf(t); if (dir) p.dir = dir;
      return p;
    } },
  supernova: { title: 'Betelgeuse going supernova', words: /\bsupernova\b|\bbetelgeuse\b(?!.*\bfrom\b)/,
    params(t) {
      let m = t.match(/\bday\s*(-?\d{1,4})\b|\b(\d{1,4})\s*days?\s*(?:after|later|in)\b/);
      if (m) return { sd: Math.max(-2, Math.min(1600, Number(m[1] ?? m[2]))) };
      if ((m = t.match(new RegExp(NUM + String.raw`\s*(weeks?|months?|years?)\s*(?:after|later|in)\b`)))) { const n = toNum(m[1]); return { sd: Math.max(-2, Math.min(1600, Math.round(n * (/week/.test(m[2]) ? 7 : /month/.test(m[2]) ? 30.4 : 365.25)))) }; }
      if (/\bpeak|brightest\b/.test(t)) return { sd: 10 };
      if (/\b(?:the )?(?:moment|instant) (?:it )?explodes|\bwhen it (?:blows|explodes)\b/.test(t)) return { sd: 0 };
      return {};
    } },
  comet: { title: 'a comet ride', words: /\bcomets?\b|\bhall?ey'?s?\b|\bhale[- ]?bopp\b/,
    params(t) { const p = { comet: /hale[- ]?bopp/.test(t) ? 'halebopp' : 'halley' }; const w = timeOf(t); if (w.year != null && w.year > 1000 && w.year < 2400) p.year = w.year; if (/\bfrom above\b|\bwatch\b/.test(t)) p.mode = 'watch'; return p; } },
  orion: { title: 'the flight through the Orion Nebula', words: /\borion nebula\b|\bnebula\b|\btrapezium\b|\bm ?42\b/,
    params(t) { return /\blook (?:around )?freely\b|\bfree look\b/.test(t) ? { mode: 'free' } : {}; } },
  impact: { title: 'the impact simulator', words: /\basteroids?\b|\bmeteor(?:ite)?s?\b(?! showers?)|\bimpact(?:or)?s?\b|\b(?:rock|boulder|space rock)s? (?:on|into|at|hit)|\bdrop (?:a|an)\b|\bhit (?:the earth|us|earth)\b|\bchicxulub|tunguska|chelyabinsk|apophis\b|\bdinosaur killer\b/,
    params(t) {
      const p = {}, pre = first(t, IMPACT_PRESETS); if (pre) p.p = pre;
      const d = sizeOf(t); if (d) { p.d = d; if (!pre) p.p = 'custom'; }
      if (/\b(?:ocean|sea|water|atlantic|pacific)\b/.test(t)) p.t = 'water';
      if (/\biron\b|\bmetal\b/.test(t)) p.rho = 7800; else if (/\b(?:comet|icy|ice)\b/.test(t)) p.rho = 1000;
      const v = t.match(/(\d{2})\s*(?:km\/s|kilomet(?:er|re)s? (?:a|per) second)/); if (v) p.v = Math.max(11, Math.min(72, Number(v[1])));
      return p;
    },
    // where it hits: a place name the tool geocodes into km and brg from home; home itself is 1 km
    place(t) {
      const m = t.match(/\b(?:on|onto|into|at|hit(?:s|ting)?|over)\s+(?!the earth\b|earth\b|us\b|the ocean\b|the sea\b|water\b|land\b)((?:the\s+)?[a-z][a-z .'-]{1,40}?)(?=\s+(?:and|from|at|with|that|going|moving|travel+ing)\b|[?.!,]|$)/i);
      if (!m) return undefined;
      const name = m[1].replace(/^the\s+/i, '').trim();
      if (/^(?:my house|my home|home|here|me|my city|my town|us)$/i.test(name)) return { home: true };
      return name.length >= 2 ? { name } : undefined;
    } },
  rewind: { title: 'the rewind to the first light', words: /\brewind\b|\bbig bang\b|\bback to the (?:beginning|start)\b|\bfirst light\b(?!.*\bout\b)|\bhistory of (?:the universe|everything)\b/,
    params(t) { const ch = first(t, REWIND_CH); return ch && /\b(?:start|begin|jump|skip|go) (?:at|from|to)\b|\bfrom the\b/.test(t) ? { ch } : {}; } },
  galaxies: { title: 'the Milky Way meeting Andromeda', words: /\bandromeda\b|\bgalax(?:y|ies) (?:collid|collision|merg|crash|meet)|\bmilky way (?:meets|and andromeda|collid|merg|crash)/,
    params(t) { return /\bgaia\b|\bsideswipe\b|\bnew(?:er)? (?:data|measurements?|forecast)\b/.test(t) ? { s: 'gaia' } : {}; } },
  exoplanets: { title: 'the planets of other stars', words: /\bexoplanets?\b|\bplanets? (?:of|around|orbiting) other stars\b|\balien planets?\b|\btrappist\b|\bproxima b\b|\bkepler[- ]?\d+\b|\b51 peg|\bhr ?8799\b|\btatooine\b/,
    params(t) { const sys = first(t, EXO); return sys ? { sys } : {}; } },
  neighbours: { title: 'the flight between the stars', words: /\bfly (?:to|between|among) (?:the )?stars\b|\b(?:our sun|the sun|earth) (?:from|seen from)\b|\bfly (?:me )?to (?:sirius|vega|procyon|altair|fomalhaut|arcturus|pollux|aldebaran|polaris|rigel|antares|canopus|alpha centauri|betelgeuse)\b|\bnearby stars\b/,
    params(t) { const at = first(t, STARS); return at ? { at } : {}; } },
  home: { title: 'Earth seen from far away', words: /\bpale blue dot\b|\blooking back at (?:us|earth|home)\b|\bearth (?:from|seen from) (?:voyager|alpha centauri|tau ceti|epsilon eridani|trappist|barnard)/,
    params(t) { const from = first(t, FROM); return from ? { from } : {}; } },
  worlds: { title: 'standing on another world', words: /\b(?:stand(?:ing)?|be|walk(?:ing)?|land(?:ing)?) on (?:mars|the moon|phobos|europa|titan)\b|\b(?:surface|sky) (?:of|on|from) (?:mars|phobos|europa|titan)\b|\bsky from the moon\b/,
    params(t) { const w = (t.match(/\b(mars|moon|phobos|europa|titan)\b/) || [])[1]; return w ? { w } : {}; } },
  craft: { title: 'where our spacecraft are', words: /\bspacecraft\b|\bspace ?probes?\b|\bwhere (?:is|are) (?:the )?voyagers?\b|\bwhere (?:are )?our probes\b/, params: () => ({}) },
  journeys: { title: 'a spacecraft journey replay', words: /\bjourneys?\b.*\b(?:voyager|new horizons)\b|\b(?:voyager|new horizons)(?: \d)?'?s? (?:journey|trip|path|route)\b|\breplay (?:the )?(?:voyager|new horizons)\b/,
    params(t) { return { m: /new horizons/.test(t) ? 'nh' : /voyager 1|voyager one/.test(t) ? 'v1' : 'v2' }; } },
  hear: { title: 'the sounds of space', words: /\bpulsars?\b|\bhear (?:space|a pulsar|the stars|what space sounds)\b|\bsounds? of space\b/,
    params(t) { const psr = first(t, [['vela', 'vela'], ['crab', 'crab'], ['geminga', 'geminga'], ['fastest|millisecond|b1937', 'b1937'], ['terzan', 'terzan'], ['first pulsar|b0329', 'b0329']]); return psr ? { psr } : {}; } },
  pictures: { title: 'space pictures', words: /\bspace (?:pictures|photos|images)\b|\bpicture of the day\b|\bapod\b|\b(?:webb|hubble|jwst) (?:pictures|photos|images)\b/,
    params(t) { const topic = first(t, [['webb|jwst', 'webb'], ['hubble', 'hubble'], ['mars', 'mars'], ['earth', 'earth']]); return topic ? { topic } : {}; } },
  eclipse: { title: 'the eclipse replay', words: /\beclipses?\b/, params(t) { const id = first(t, ECLIPSES); return id ? { id, ...(/\bcent(?:er|re)|totality|path\b/.test(t) ? { at: 'center' } : {}) } : {}; } },
  sun: { title: "the Sun's life", words: /\bsun\b.*\b(?:in|after) [\d.]+ (?:billion|million) years\b|\bsun'?s life\b|\blife of the sun\b|\bsun (?:dies|die|dying|grows|becomes a red giant|burns out)\b|\bred giant\b|\bwhite dwarf\b/,
    params(t) { const w = timeOf(t); if (w.ahead != null) return { age: +(4.57 + w.ahead / 1e9).toFixed(2) }; if (/\bred giant|dies|dying|burns out\b/.test(t)) return { age: 12.2 }; return {}; } },
  sandbox: { title: 'the orbit sandbox', words: /\borbit sandbox\b|\bthree[- ]body\b|\bfigure[- ]eight orbit\b|\btwo suns\b|\bjupiter (?:into|became|becomes|as) a star\b|\b(?:a )?star (?:passes|passing|flies) (?:by|through)\b/,
    params(t) { const p = first(t, [['jupiter', 'jupiterstar'], ['star (?:passes|passing|flies)', 'flyby'], ['three[- ]body|figure[- ]eight', 'eight'], ['two suns', 'binary']]); return p ? { p } : {}; } },
  forming: { title: 'how the planets formed', words: /\bhow (?:the )?planets? (?:formed|form|were made|are made)\b|\bplanets? forming\b|\bsolar system (?:formed|forming|was born)\b/, params: () => ({}) },
  deeptime: { title: 'deep-time Earth', words: /\bpangaea\b|\bcontinents? (?:drift|move|moving|moved)\b|\bdeep[- ]time\b|\bearth\b.*\b(?:million|billion) years (?:ago|from now)\b|\bdinosaurs?\b.*\bearth\b|\bearth\b.*\bdinosaurs?\b/,
    params(t) { const w = timeOf(t); if (w.ago != null) return { t: +Math.max(-4.567, -w.ago / 1e9).toFixed(3) }; if (w.ahead != null) return { t: +Math.min(1.5, w.ahead / 1e9).toFixed(3) }; if (/pangaea/.test(t)) return { t: -0.25 }; if (/dinosaur/.test(t)) return { t: -0.15 }; return {}; } },
  cosmos: { title: 'the trip out to the first light', words: /\bobservable universe\b|\bcosmic web\b|\bhow far (?:back )?can we see\b|\bout to the first light\b|\bedge of the universe\b/,
    params(t) { const w = timeOf(t); return w.ago != null ? { lb: +Math.min(13.79, w.ago / 1e9).toFixed(3) } : {}; } },
  darksky: { title: 'dark skies and light pollution', words: /\bdark ?sk(?:y|ies)\b|\blight pollution\b|\bbortle\b/, params(t) { return /\bworld|globe|map\b/.test(t) ? { view: 'globe' } : {}; } },
  close: { title: 'the stars that come close', words: /\bstars? (?:that )?(?:come|came|comes|coming|pass(?:ed)?) close\b|\bclose (?:stellar )?encounters?\b|\bscholz'?s star\b/,
    params(t) { const w = timeOf(t), y = w.year ?? (w.ago != null ? NOW_YEAR() - w.ago : w.ahead != null ? NOW_YEAR() + w.ahead : undefined); return y != null && !w.now ? { year: Math.round(y) } : {}; } },
  ghosts: { title: 'ghost stars', words: /\bghost stars?\b|\bstars? (?:that )?(?:are|may be|might be) (?:already )?(?:dead|gone)\b|\bdead stars? (?:still )?shining\b/, params: () => ({}) },
  blackhole: { title: 'the black hole', words: /\bblack ?holes?\b/, params(t) { return /\bno disk\b|\bwithout (?:the|a) disk\b/.test(t) ? { disk: '0' } : {}; } },
};
const VIEW_IDS = Object.keys(VIEWS);
// which view a request names (the more specific views are tested first)
const ORDER = ['supernova', 'comet', 'orion', 'impact', 'rewind', 'galaxies', 'exoplanets', 'home', 'neighbours', 'worlds', 'journeys', 'craft', 'hear', 'pictures', 'eclipse', 'sun', 'sandbox', 'forming', 'deeptime', 'cosmos', 'darksky', 'close', 'ghosts', 'blackhole', 'sky'];
const NAMES = { sky: /\bsky (?:time machine|lab sky)\b/, ghosts: /\bghosts?\b/ };

// → { view, params, place? } | null
function openOf(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ') + ' ';
  for (const id of ORDER) {
    const v = VIEWS[id];
    if (!v.words.test(t) && !(NAMES[id] && NAMES[id].test(t))) continue;
    const params = v.params(t) || {};
    const place = v.place ? v.place(t) : undefined;
    return { view: id, params, ...(place && { place }) };
  }
  return null;
}

// ---------- steering an open view ----------
// stops each view reports (its stop() hook), with the words that name them
const STOPS = {
  orion: [['from-earth', /\bfrom (?:the )?earth\b|\bas we see it\b|\bstart\b/], ['the-skin', /\bskin\b|\bsurface\b/], ['the-veil', /\bveil\b/], ['trapezium', /\btrapezium\b|\byoung stars\b|\bhottest star\b/], ['the-wall', /\bwall\b|\bdark cloud\b/], ['the-hollow', /\bhollow\b|\bcavity\b|\binside\b/], ['m43', /\bm ?43\b|\bde mairan\b/]],
  comet: [['closest-to-earth', /\bclosest (?:to (?:the )?earth|approach|pass)\b|\bnearest (?:to )?(?:the )?earth\b/], ['round-the-sun', /\bperihelion\b|\b(?:a)?round the sun\b|\bclosest to the sun\b/], ['the-turn', /\baphelion\b|\bturn(?:ing)?(?: point| around| back)?\b|\bfarthest\b|\bfurthest\b/], ['now', /\b(?:now|today|right now|where it is now)\b/]],
  supernova: [['before', /\bbefore\b/], ['first-light', /\bexplo(?:des|sion|de)\b|\bfirst light\b|\bboom\b|\bblows?\b/], ['peak', /\bpeak\b|\bbrightest\b/], ['plateau', /\bplateau\b/], ['the-drop', /\bdrop\b|\bfalls? off\b/], ['daylight-fading', /\bdaylight\b|\bin the day\b/], ['night-only', /\bnight only\b|\bonly at night\b/], ['gone', /\bgone\b|\bdisappears?\b|\bfades? (?:out|away)\b/]],
  rewind: [['earth', /\b(?:today|the earth|start)\b/], ['young', /\byoung earth\b/], ['moon', /\bmoon\b|\bgiant impact\b|\btheia\b/], ['sun', /\bsun\b|\bplanets form\b|\bsolar system\b/], ['galaxy', /\bmilky way\b|\bgalaxy\b/], ['cosmos', /\bfirst light\b|\bbig bang\b|\bbeginning\b|\bthe end\b/]],
};
const isOpenWord = /^(?:show|open|take|bring|fly|put|switch|change|go|let'?s see|can (?:you|i)|i want|let me see|now)\b/;
// short text → a command for the open view, from what is on screen (sk = the view state's skylab block); null when it is not one
function steerOf(text, sk) {
  if (!sk || !sk.view) return null;
  const t = String(text || '').toLowerCase().replace(/[’`]/g, "'").replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:jarvis|okay|ok|hey|please|now|and|alright|so|then)\s+/g, '').replace(/\s+(?:please|jarvis|now|for me)$/g, '');
  if (!t || t.split(' ').length > 12) return null;
  if (/\b(?:song|music|track|radio|playlist|youtube|spotify|volume)\b/.test(t)) return null;           // the music, not the sky
  if (/^(?:close|exit|quit|leave|shut|hide|end|stop)(?: the)? (?:sky ?lab|it|this|that|the view|the tour|space view)$|^(?:that'?s enough|i'?m done|back to the (?:desktop|wallpaper|globe))$/.test(t)) return { close: true };
  if (/\bwhat (?:am i|are we|is this|is that|'?s this|'?s that|'?s on (?:the )?screen|'?s happening|are we looking at)\b|\bwhere (?:are we|am i)\b|\btell me (?:about|more about) (?:this|that|it|what)\b|\bexplain (?:this|that|it)\b|^what'?s going on$|\bwhat (?:year|day) is it (?:there|here|now)?\b|\bhow (?:far|fast|bright|close|big|old|long ago)\b/.test(t)) return { describe: true };
  if (/^(?:pause|freeze|hold(?: it| on)?|wait|stop(?: it| there| here| the (?:tour|time|clock|animation|flight))?|hang on)$/.test(t)) return { cmd: { op: 'pause' } };
  if (/^(?:play|resume|continue|keep going|go on|carry on|unpause|let it (?:run|play|go)|start(?: it| the tour| again)?|go|run it|fly)$/.test(t)) return { cmd: { op: 'play' } };
  if (/\b(?:faster|speed (?:it |this )?up|quicker|hurry)\b/.test(t)) return { cmd: { op: 'faster' } };
  if (/\b(?:slower|slow (?:it |this )?down)\b/.test(t)) return { cmd: { op: 'slower' } };
  if (/^(?:next|skip|skip (?:it|this|ahead)|next (?:stop|chapter|one|part|bit)|go to the next (?:stop|chapter|one|part)|move on|what'?s next)$/.test(t)) return { cmd: { op: 'next' } };
  if (/^(?:back|go back|previous|last (?:stop|one|chapter)|the (?:previous|last) (?:stop|one|chapter)|go back (?:one|a stop|a chapter))$/.test(t)) return { cmd: { op: 'prev' } };
  if (/\b(?:much|way|a lot) closer\b|\bzoom (?:way |all the way )in\b/.test(t)) return { cmd: { op: 'zoom', factor: 3 } };
  if (/\b(?:closer|zoom in|get closer|move in|go in|nearer)\b/.test(t)) return { cmd: { op: 'zoom', factor: 1.6 } };
  if (/\b(?:much|way) (?:further|farther) (?:out|away|back)\b|\bzoom (?:way |all the way )out\b/.test(t)) return { cmd: { op: 'zoom', factor: 0.33 } };
  if (/\b(?:further|farther) (?:out|away|back)\b|\bzoom out\b|\bpull (?:back|out)\b|\bback up\b|\bwider\b/.test(t)) return { cmd: { op: 'zoom', factor: 0.62 } };
  const turn = t.match(/^(?:turn|look|pan|rotate|spin)(?: (?:a bit|a little|around))? (left|right|up|down)$/);
  if (turn) return { cmd: { op: 'turn', dx: turn[1] === 'left' ? -0.5 : turn[1] === 'right' ? 0.5 : 0, dy: turn[1] === 'up' ? 0.3 : turn[1] === 'down' ? -0.3 : 0 } };
  // a numbered moment in this view: "day 300", "go to 2061"
  let m;
  if (sk.view === 'supernova' && (m = t.match(/\bday\s*(-?\d{1,4})\b|\b(\d{1,4}) days?\b/))) return { cmd: { op: 'goto', to: 'day', value: Math.max(-2, Math.min(1600, Number(m[1] ?? m[2]))) } };
  if ((sk.view === 'comet' || sk.view === 'sky') && /^(?:go |jump |skip )?(?:to |in |back to |forward to )?(?:the year )?/.test(t)) {
    const w = timeOf(t);
    if (w.year != null && !w.now && (sk.view === 'sky' || (w.year > 1000 && w.year < 2400))) return { cmd: { op: 'goto', to: 'year', value: Math.max(-13000, Math.min(17000, w.year)) } };
  }
  // a named stop of this view: "show me the peak", "go to the Trapezium", "now show it from Earth"
  for (const [id, re] of STOPS[sk.view] || []) if (re.test(t)) return { cmd: { op: 'goto', to: id } };
  // a button or choice on screen: "look freely", "watch from above", "ride slowly"
  const words = t.replace(/^(?:press|click|hit|tap|choose|pick|select|switch to|turn on|use|show(?: me)?|go to|set it to|set|make it)\s+(?:the\s+)?/, '').replace(/\s+(?:button|mode|view|option)$/, '');
  const slug = words.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const fits = id => { const have = id.replace(/\*$/, '').split('-'), want = slug.split('-').filter(w => w.length > 1 && !['the', 'a', 'an', 'it', 'me', 'to', 'of'].includes(w)); return want.length > 0 && want.every(w => have.includes(w)); };
  const btn = (sk.buttons || []).find(b => b.replace(/\*$/, '') === slug) || (slug.length >= 4 ? (sk.buttons || []).find(fits) : null);
  if (btn) return { cmd: { op: 'press', control: btn.replace(/\*$/, '') } };
  for (const s of sk.selects || []) { const o = s.options.find(x => x === slug) || (slug.length >= 4 ? s.options.find(fits) : null); if (o) return { cmd: { op: 'pick', select: s.id, option: o } }; }
  // "from Earth" when the view has no such stop: a button that says earth
  if (/\bfrom (?:the )?earth\b/.test(t)) { const b = (sk.buttons || []).find(x => /(?:^|-)earth(?:-|\*?$)/.test(x)); if (b) return { cmd: { op: 'press', control: b.replace(/\*$/, '') } }; }
  if (isOpenWord.test(t)) return null;   // "show me X" that is not on screen: maybe another view (openOf)
  return null;
}

// ---------- what to say ----------
const fmtInt = n => Math.round(n).toLocaleString('en-US');
function fmtYear(y) { const r = Math.round(y); return r <= 0 ? `${fmtInt(1 - r)} BC` : r < 1000 ? `AD ${r}` : String(r); }
const fmtNum = (n, d = 1) => (Math.abs(n) >= 100 ? fmtInt(n) : (+n.toFixed(d)).toString());
// the readouts the wallpaper sends, as words (only numbers come from the wallpaper)
const READS = {
  year: v => `the year ${fmtYear(v)}`,
  day: v => (v < 0 ? `${fmtInt(-v)} days before the explosion` : `day ${fmtInt(v)} after the explosion`),
  magnitude: v => `magnitude ${fmtNum(v)}${v < -8 ? ', about as bright as a half Moon' : v < -4 ? ', brighter than Venus' : v < 0 ? ', one of the brightest stars' : v < 6 ? ', still visible to the eye' : ', too faint to see'}`,
  sun_au: v => `${fmtNum(v, 2)} times the Earth's distance from the Sun`,
  speed_kms: v => `moving ${fmtNum(v)} kilometres a second`,
  earth_million_km: v => `${fmtNum(v)} million kilometres from Earth`,
  ago_gyr: v => (v < 0.001 ? 'today' : v < 1 ? `${fmtInt(v * 1000)} million years ago` : `${fmtNum(v, 2)} billion years ago`),
  distance_ly: v => `${fmtNum(v)} light years from the nebula's heart`,
};
const BADGE = { accurate: 'accurate, from real measurements', estimate: 'an estimate', simulation: 'a simulation or illustration, not real footage' };
// what each stop shows: said when the tour reaches it and when asked what is on screen. {key} is filled with a readout.
const LINES = {
  orion: {
    'from-earth': 'This is the Orion Nebula as we see it from Earth, in the sword of Orion, 1,344 light years away.',
    'the-skin': 'The glow is a thin skin of hot gas on the face of a dark cloud, only a few light years deep.',
    'the-veil': 'In front hangs the Veil, a sheet of cooler gas between the nebula and us.',
    trapezium: 'These are the Trapezium stars. The brightest is about 33 times the mass of the Sun and lights the whole nebula.',
    'the-wall': 'Behind the glow is a wall of dark cloud, where new stars are still forming, hidden from our eyes.',
    'the-hollow': 'The young stars have blown a hollow into the cloud, and we are flying inside it.',
    m43: 'This smaller round glow is M43, lit by a single young star.',
  },
  comet: {
    'closest-to-earth': 'This is its closest pass by Earth, {earth_million_km}.',
    'round-the-sun': 'It is rounding the Sun now, {speed_kms}.',
    'the-turn': 'Far beyond the planets it slows almost to a stop and turns back toward the Sun.',
    'tails-grow': 'Nearing the Sun, its ice turns to gas and the tails grow: the blue gas tail points away from the Sun, the dust tail curves behind.',
    'heading-out': 'Heading back out; the tails fade as it cools.',
    'far-out': 'Far out now, a dark frozen nucleus, {sun_au}.',
    'falling-in': 'Falling back toward the Sun, faster every year.',
    leaving: 'Leaving the inner solar system.',
  },
  supernova: {
    before: 'This is Betelgeuse as it is now, the red shoulder of Orion.',
    'first-light': 'It has exploded, and within days it outshines every other star in the sky.',
    peak: 'At its peak it shines at {magnitude}, packed into a single point.',
    plateau: 'It stays near this brightness for about three months.',
    'the-drop': 'Now it drops quickly as its outer layers stop glowing.',
    'daylight-fading': 'It can still be seen in daylight, but it is fading.',
    'night-only': 'Now it can only be seen at night.',
    gone: 'After a few years it fades below what the eye can see.',
  },
  rewind: {
    earth: 'Going back through the Earth\'s history: the continents drift, the days get shorter and the Moon gets closer.',
    young: 'The young Earth: no reliable maps this far back, so an ocean world is shown.',
    moon: 'About 4.5 billion years ago a Mars-sized body hit the young Earth, and the debris formed the Moon. This part is an illustration.',
    sun: 'Before that, the Sun and the planets formed from a disk of gas and dust. Also an illustration.',
    galaxy: 'Further back, the Milky Way was smaller and clumpier, and grew by swallowing smaller galaxies.',
    cosmos: 'And back to the first light, 380,000 years after the Big Bang, when the universe turned see-through.',
  },
};
function lineFor(view, stop, read = {}) {
  const l = LINES[view] && LINES[view][stop];
  if (!l) return null;
  let missing = false;
  const out = l.replace(/\{([a-z_]+)\}/g, (_, k) => { if (!(k in read) || !READS[k]) { missing = true; return ''; } return READS[k](read[k]); });
  return missing ? null : out;
}
const titleOf = view => (VIEWS[view] ? VIEWS[view].title : 'a Sky Lab view');
// what is on screen, in a few sentences, from the view state's skylab block
function describe(sk) {
  if (!sk || !sk.view) return 'Sky Lab is not open.';
  const parts = [`On screen: ${titleOf(sk.view)}${sk.badge && BADGE[sk.badge] ? ` (${BADGE[sk.badge]})` : ''}.`];
  const l = sk.stop ? lineFor(sk.view, sk.stop, sk.read || {}) : null;
  if (l) parts.push(l);
  const used = new Set(sk.stop && LINES[sk.view] && LINES[sk.view][sk.stop] ? [...LINES[sk.view][sk.stop].matchAll(/\{([a-z_]+)\}/g)].map(x => x[1]) : []);   // said once, not twice
  if (sk.read && 'day' in sk.read) used.add('year');                                     // a supernova's day says more than its fractional year
  const reads = Object.entries(sk.read || {}).filter(([k]) => READS[k] && !used.has(k)).map(([k, v]) => READS[k](v));
  if (reads.length) parts.push(`Right now: ${reads.join(', ')}.`);
  if (sk.playing === false) parts.push('It is paused.');
  return parts.join(' ');
}
// a short confirmation of a command that the wallpaper acked
function didLine(cmd, sk) {
  const l = sk && sk.stop ? lineFor(sk.view, sk.stop, sk.read || {}) : null;
  switch (cmd.op) {
    case 'pause': return 'Paused.';
    case 'play': return 'Playing.';
    case 'faster': return 'Faster.';
    case 'slower': return 'Slower.';
    case 'zoom': return cmd.factor >= 1 ? 'Closer.' : 'Pulled back.';
    case 'turn': return 'Turned.';
    case 'next': case 'prev': case 'goto': {
      const reads = cmd.to === 'year' || cmd.to === 'day' ? Object.entries(sk?.read || {}).filter(([k]) => k === cmd.to).map(([k, v]) => READS[k](v)) : [];
      return l || (reads.length ? `Now at ${reads[0]}.` : 'Done.');
    }
    default: return 'Done.';
  }
}

module.exports = { VIEWS, VIEW_IDS, STOPS, LINES, READS, openOf, steerOf, describe, didLine, lineFor, titleOf, timeOf, dateOf, sizeOf, fmtYear };
