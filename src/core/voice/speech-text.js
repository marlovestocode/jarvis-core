// Text for the voice: turn a chat reply into plain speakable sentences, and cut a
// token stream into sentences as they complete (so speech starts before the reply ends).
const { delatex } = require('../../ui/markdown');
const { resolve: resolveDialect } = require('./dialect');
const DEFAULT_DIALECT = resolveDialect({});

const UNITS = [
  [/\bkm\/s\b/g, 'kilometers per second'], [/\bm\/s²|\bm\/s\^2\b/g, 'meters per second squared'], [/\bm\/s\b/g, 'meters per second'],
  [/\bkm\/h\b/g, 'kilometers per hour'], [/\bmph\b/g, 'miles per hour'], [/\bkWh\b/g, 'kilowatt hours'], [/\bMHz\b/g, 'megahertz'],
  [/\bGHz\b/g, 'gigahertz'], [/\bHz\b/g, 'hertz'], [/\bkeV\b/g, 'kilo electron volts'], [/\bMeV\b/g, 'mega electron volts'], [/\beV\b/g, 'electron volts'],
  [/\bGB\b/g, 'gigabytes'], [/\bMB\b/g, 'megabytes'], [/\bnm\b/g, 'nanometers'], [/\bkg\b/g, 'kilograms'], [/\bkm\b/g, 'kilometers'],
  [/°C\b/g, ' degrees Celsius'], [/°F\b/g, ' degrees Fahrenheit'], [/°/g, ' degrees'], [/(\d)\s*%/g, '$1 percent'],
];
const SUPER = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': 'minus ' };
const SYMBOLS = [[/√\s*\(?/g, 'square root of '], [/≈/g, ' approximately '], [/×/g, ' times '], [/÷/g, ' divided by '], [/±/g, ' plus or minus '],
  [/≤/g, ' less than or equal to '], [/≥/g, ' greater than or equal to '], [/≠/g, ' not equal to '], [/π/g, 'pi'], [/∞/g, 'infinity'],
  [/→/g, ' to '], [/λ/g, 'lambda'], [/Δ/g, 'delta '], [/μ/g, 'micro'], [/·/g, ' times '], [/\s=\s/g, ' equals '], [/\s\+\s/g, ' plus '], [/\s−\s|\s-\s(?=\d)/g, ' minus ']];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ACRONYMS = { GPU: 'G P U', CPU: 'C P U', VRAM: 'V RAM', PC: 'P C', OS: 'O S', API: 'A P I', URL: 'U R L', USB: 'U S B', SSD: 'S S D', HDD: 'H D D',
  AI: 'A I', NWS: 'N W S', NOAA: 'Noah', ETA: 'E T A', UTC: 'U T C', UV: 'U V', AQI: 'A Q I', TTS: 'T T S', STT: 'S T T', FPS: 'F P S', NFL: 'N F L', NBA: 'N B A', MLB: 'M L B', NHL: 'N H L', UK: 'U K', USA: 'U S A', EU: 'E U' };
const SPOKEN_UNITS = [[/(\d)\s*ms\b/g, '$1 milliseconds'], [/(\d)\s*Mbps\b/g, '$1 megabits per second'], [/(\d)\s*Gbps\b/g, '$1 gigabits per second'],
  [/(\d)\s*TB\b/g, '$1 terabytes'], [/(\d)\s*KB\b/g, '$1 kilobytes'], [/(\d)\s*kW\b/g, '$1 kilowatts'], [/(\d)\s*W\b/g, '$1 watts'],
  [/(\d)\s*cm\b/g, '$1 centimeters'], [/(\d)\s*mm\b/g, '$1 millimeters'], [/(\d)\s*m\b(?![/²^])/g, '$1 meters'], [/(\d)\s*ft\b/g, '$1 feet'],
  [/(\d)\s*lbs?\b/g, '$1 pounds'], [/(\d)\s*oz\b/g, '$1 ounces'], [/(\d)\s*mi\b/g, '$1 miles'], [/(\d)\s*(?:hrs?|h)\b/g, '$1 hours'],
  [/(\d)\s*mins?\b/g, '$1 minutes'], [/(\d)\s*(?:secs?|s)\b/g, '$1 seconds'], [/(\d)\s*fps\b/gi, '$1 frames per second']];
// "2026" is "twenty twenty-six", not "two thousand twenty-six"; only where it is plainly a year (after a month or a
// date, or after in/since/from/until/by/during/of/before/after, or in "(1999)"), so "2026 files" and "1500 meters" are left alone.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const below100 = n => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : ''));
function yearWords(y) {
  const hi = Math.floor(y / 100), lo = y % 100;
  if (y >= 2000 && y <= 2009) return y === 2000 ? 'two thousand' : `two thousand and ${ONES[lo]}`;
  if (lo === 0) return `${below100(hi)} hundred`;
  return `${below100(hi)} ${lo < 10 ? 'oh ' + ONES[lo] : below100(lo)}`;
}
// Whole numbers as words, for the ones a voice reads badly with their commas ("1,234,567") and for ordinals ("3rd", "21st").
const SCALES = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
function intWords(n, and = false) {
  if (n < 20) return ONES[n];
  if (n < 100) return below100(n);
  if (n < 1000) { const h = Math.floor(n / 100), r = n % 100; return `${ONES[h]} hundred${r ? (and ? ' and ' : ' ') + below100(r) : ''}`; }
  for (const [size, name] of SCALES) {
    if (n >= size) { const head = Math.floor(n / size), r = n % size; return `${intWords(head, and)} ${name}${r ? (r < 100 && and ? ' and ' : ' ') + intWords(r, and) : ''}`; }
  }
  return String(n);
}
const ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
function ordinalWords(n) {
  const w = intWords(n);
  const cut = w.search(/[a-z]+$/);
  const last = w.slice(cut);
  const ord = ORD[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th');
  return w.slice(0, cut) + ord;
}
const MONTH_RE = MONTHS.join('|');
const YEAR_CTX = new RegExp(String.raw`(\b(?:${MONTH_RE})\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?|\b(?:in|since|from|until|till|by|during|of|before|after|circa|early|late|mid)\s+|\()(1[1-9]\d\d|20\d\d)(?![\d,.]*\d|\s*(?:%|(?:meters?|metres?|kilometers?|km|cm|mm|ms|seconds?|minutes?|hours?|days?|miles?|feet|ft|kg|grams?|pounds?|lbs?|dollars?|euros?|people|files?|items?|users?|points?|words?|bytes?|mb|gb|kb|hz|mhz|ghz|rpm|watts?|degrees?|m|g|w)\b))`, 'gi');
// human-jarvis ("spoken: natural"): times and dates the way a person says them
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PAST_TO = { 5: 'five past', 10: 'ten past', 15: 'quarter past', 20: 'twenty past', 25: 'twenty-five past', 30: 'half past', 35: 'twenty-five to', 40: 'twenty to', 45: 'quarter to', 50: 'ten to', 55: 'five to' };
function naturalTime(h24, m) {
  const hr = n => intWords(((n % 12) || 12));
  if (m === 0) return `${hr(h24)} o'clock`;
  if (PAST_TO[m]) return `${PAST_TO[m]} ${hr(m > 30 ? h24 + 1 : h24)}`;
  return `${hr(h24)} ${m < 10 ? 'oh ' + ONES[m] : intWords(m)}`;
}
function naturalDate(y, mo, dd, today) {
  const day = Date.UTC(y, mo - 1, dd), now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const diff = Math.round((day - now) / 86400000);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff === -1) return 'yesterday';
  if (diff > 1 && diff < 7) return WEEKDAYS[new Date(day).getUTCDay()];
  return `${MONTHS[mo - 1]} ${ordinalWords(dd)}${y === today.getFullYear() ? '' : ', ' + yearWords(y)}`;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---- written shorthand a voice reads wrongly ("Dec" said "Dek", "TX" as "tix", "NWS" as one word) ----
const MON_ABBR = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', Jun: 'June', Jul: 'July', Aug: 'August', Sept: 'September', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };
const DAY_ABBR = { Mon: 'Monday', Tues: 'Tuesday', Tue: 'Tuesday', Wed: 'Wednesday', Thurs: 'Thursday', Thur: 'Thursday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const ZONES = { C: 'Central', E: 'Eastern', M: 'Mountain', P: 'Pacific', AK: 'Alaska', H: 'Hawaii' };
const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts',
  MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
  NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'D C' };
const COMPASS = { N: 'north', NNE: 'north-northeast', NE: 'northeast', ENE: 'east-northeast', E: 'east', ESE: 'east-southeast', SE: 'southeast', SSE: 'south-southeast',
  S: 'south', SSW: 'south-southwest', SW: 'southwest', WSW: 'west-southwest', W: 'west', WNW: 'west-northwest', NW: 'northwest', NNW: 'north-northwest' };
const COMPASS_RE = Object.keys(COMPASS).sort((a, b) => b.length - a.length).join('|');
const ROADS = { St: 'Street', Ave: 'Avenue', Rd: 'Road', Blvd: 'Boulevard', Ln: 'Lane', Dr: 'Drive' };
const CURRENCY = { USD: 'dollars', EUR: 'euros', GBP: 'pounds', JPY: 'yen', CAD: 'Canadian dollars', AUD: 'Australian dollars', BTC: 'bitcoin' };
const TICKER_WORDS = new Set(['VIX']);
const digitWords = g => [...g].map(c => (c === '0' ? 'oh' : ONES[+c])).join(' ');
const MD_DATE = new RegExp(String.raw`\b(${MONTH_RE})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?![:.]\d|\s*(?:%|[AaPp]\.?[Mm]\b))(?:,?\s+(1[1-9]\d\d|20\d\d)\b(?![\d,.]\d))?`, 'g');
const DM_DATE = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_RE})\b(?:,?\s+(1[1-9]\d\d|20\d\d)\b(?![\d,.]\d))?`, 'g');

// Shorthand first, so the date, time and unit rules after it see whole words.
function expandShorthand(s) {
  // phone numbers digit by digit, grouped as said ("five one two, five five five, oh one nine nine"), before ranges read "512-555" as "512 to 555"
  s = s.replace(/(?<![\d-])(?:\((\d{3})\)\s?|(\d{3})[-.])(\d{3})[-.](\d{4})(?![\d-])/g, (m, a, b, c, e) => `${digitWords(a || b)}, ${digitWords(c)}, ${digitWords(e)}`);
  // "12/31/2026" → ISO, read by the date rule below (month first, unless the first part cannot be a month)
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, a, b, y) => {
    const [mo, dd] = +a > 12 ? [+b, +a] : [+a, +b];
    return mo >= 1 && mo <= 12 && dd >= 1 && dd <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(dd).padStart(2, '0')}` : m;
  });
  // months only before a day or year ("Dec 5", "Sept. 2026"), so "Mar" and "May" as words stay
  s = s.replace(new RegExp(String.raw`\b(${Object.keys(MON_ABBR).join('|')})\b\.?(?=\s+\d)`, 'g'), (m, a) => MON_ABBR[a]);
  // weekdays; a final dot stays when it ends the sentence. "Sun" is a weekday only beside another day or before a date.
  s = s.replace(new RegExp(String.raw`\b(${Object.keys(DAY_ABBR).join('|')})\b(?:\.(?=\s+[a-z\d]))?`, 'g'), (m, a) => DAY_ABBR[a]);
  s = s.replace(/(\b[A-Z][a-z]+day(?:,|\s+and|\s+or|\s+through|\s+to|\s*[-–])\s*)Sun\b(?:\.(?=\s+[a-z\d]))?/g, '$1Sunday')
    .replace(/\bSun\b(?:\.(?=\s+[a-z\d]))?(?=,?\s+(?:\d|(?:and\s+|through\s+|to\s+)?[A-Z][a-z]+day\b|(?:January|February|March|April|May|June|July|August|September|October|November|December)\b))/g, 'Sunday');
  // US time zones: "CST" / "EDT" always, "CT" / "PT" only right after a time
  s = s.replace(/\b(C|E|M|P|AK|H)[SD]T\b/g, (m, z) => `${ZONES[z]} time`)
    .replace(/(\d(?:\s*[AaPp]\.?[Mm]\.?)?\s+)(C|E|M|P)T\b/g, (m, pre, z) => `${pre}${ZONES[z]} time`);
  // compass points in wind talk: "Wind NW 10 mph", "from the SSE", "NW winds"
  s = s.replace(new RegExp(String.raw`(\b(?:[Ww]inds?|[Ff]rom the|[Oo]ut of the)\s+)(${COMPASS_RE})\b`, 'g'), (m, pre, c) => pre + COMPASS[c])
    .replace(new RegExp(String.raw`\b(${COMPASS_RE})\b(?=\s+(?:at\s+)?\d+(?:\s*[-–]\s*\d+)?\s*(?:mph|km\/h|kph|knots|kts?)\b|\s+winds?\b)`, 'g'), c => COMPASS[c]);
  // "Austin, TX" → "Austin, Texas"; "OK" only before a ZIP code, since "Fine, OK." is far more common
  s = s.replace(/\b([A-Z][a-z]+),\s+([A-Z]{2})\b(?![\w'])/g, (m, city, st, off, str) => {
    const zip = /^\s+\d{5}\b/.test(str.slice(off + m.length));
    return STATES[st] && (st !== 'OK' || zip) ? `${city}, ${STATES[st]}` : m;
  });
  // roads after a name ("Main St.", "Oak Ave"); "St. Louis" and "Dr. Smith" are names, not roads, unless a house number says otherwise
  s = s.replace(/\b((\d+\s+)?(?:[A-Z][a-z]+\s+)*[A-Z][a-z]+)\s+(St|Ave|Rd|Blvd|Ln|Dr)\b(\.?)/g, (m, name, num, abbr, dot, off, str) => {
    const after = str.slice(off + m.length), nameNext = /^\s+[A-Z][a-z]/.test(after);
    if (!num && nameNext) return m;
    return `${name} ${ROADS[abbr]}${dot && (nameNext || !after.trim()) ? '.' : ''}`;
  });
  s = s.replace(/\bDr\.?(?=\s+[A-Z])/g, 'Doctor').replace(/\bMrs\.?(?=\s+[A-Z])/g, 'Missus').replace(/\bMr\.?(?=\s+[A-Z])/g, 'Mister')
    .replace(/\bMt\.?(?=\s+[A-Z])/g, 'Mount').replace(/\bSt\.?(?=\s+[A-Z])/g, 'Saint')
    .replace(/\bYTD\b/g, 'year to date').replace(/\bYoY\b/g, 'year over year').replace(/\bMoM\b/g, 'month over month');
  // market numbers: "USD 100,599" / "20 GBP" → "… dollars" / "… pounds"; "3.5%-4%" → "3.5 to 4%"; "100.6k", "1.2M", "$3.4B" → thousand,
  // million, billion (lowercase k only: "4K" is a screen); "3 bps" → basis points; "P&L" → "P and L"
  const coin = (n, c) => `${n} ${n === '1' ? CURRENCY[c].replace(/s$/, '') : CURRENCY[c]}`;   // "1 dollar", "1 euro"
  s = s.replace(new RegExp(String.raw`\b(${Object.keys(CURRENCY).join('|')})\s?(\d[\d,]*(?:\.\d+)?)`, 'g'), (m, c, n) => coin(n, c))
    .replace(new RegExp(String.raw`(\d[\d,]*(?:\.\d+)?)\s?(${Object.keys(CURRENCY).join('|')})\b`, 'g'), (m, n, c) => coin(n, c));
  // after a direction word the sign only repeats the verb ("down -2%", "rose +0.5%"): it is dropped
  s = s.replace(/\b((?:down|fell|lost|dropped|declined|slid|slipped|sank|dipped|up|rose|gained|climbed|jumped|rallied|surged|added)(?:\s+by)?\s+)[-−+](?=\d)/gi, '$1');
  s = s.replace(/(\d+(?:\.\d+)?)\s?%\s?[-–]\s?(\d+(?:\.\d+)?)\s?%/g, '$1 to $2%')
    .replace(/\b(\d+(?:\.\d+)?)(k|M|B)\b/g, (m, n, x) => `${n} ${{ k: 'thousand', M: 'million', B: 'billion' }[x]}`)
    .replace(/(\d)\s*bps\b/g, '$1 basis points').replace(/\b([A-Z])&([A-Z])\b/g, '$1 and $2');
  // a ticker before its price or change ("SPY -0.95%", "AAPL rose 2.35%") is spelled, since a voice reads "SPY" as "spy";
  // the few said as words (VIX) stay
  s = s.replace(/\b([A-Z]{2,5})\b(?=:?\s+(?:(?:is|was|closed|opened|rose|fell|gained|lost|jumped|dropped|slipped|climbed|at|up|down)\s+)?[-+−]?\$?\d)/g,
    (m, t) => (TICKER_WORDS.has(t) || ACRONYMS[t] ? m : t.split('').join(' ')));
  // a minus sign glued to a number or an amount ("-5°F", "-$45") is said; spaced "5 - 3" is the subtraction rule's
  s = s.replace(/(^|[\s(=:,])[-−](?=\$?\d)/g, '$1minus ');
  return s;
}

// Words a voice says well: times, dates, money, ranges, abbreviations, acronyms, and pauses
// from punctuation (Piper has no SSML; both engines pause on commas and full stops).
function articulate(s, d = DEFAULT_DIALECT) {
  s = s.replace(/\bJ\.A\.R\.V\.I\.S\.?|\bJARVIS\b/g, 'Jarvis');
  // a number glued to its unit ("5km", "2.5GB", "30ms") is split so the unit rules below see it
  s = s.replace(/(\d)(?=(?:km\/h|km|kg|cm|mm|ms|mb|gb|tb|kb|mph|ghz|mhz|khz|hz|kw|ft|lbs?|oz|mi|mins?|secs?|hrs?|fps|mbps|gbps)\b)/gi, '$1 ');
  s = expandShorthand(s);
  // dates: "2026-11-12" → "12 November 2026" (British order) or "November 12, 2026"
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, dd) => (+mo >= 1 && +mo <= 12 && +dd >= 1 && +dd <= 31 ? (d.spoken === 'natural' ? naturalDate(+y, +mo, +dd, d.today ? d.today() : new Date()) : d.dateOrder === 'dmy' ? `${+dd} ${MONTHS[+mo - 1]} ${y}` : `${MONTHS[+mo - 1]} ${+dd}, ${y}`) : m));
  // "December 5, 2026" → "December fifth, twenty twenty-six"; "12 November 2026" → "the twelfth of November twenty twenty-six"
  const today = () => (d.today ? d.today() : new Date());
  s = s.replace(MD_DATE, (m, mon, dd, y) => {
    if (+dd < 1 || +dd > 31) return m;
    if (d.spoken === 'natural') return naturalDate(y ? +y : today().getFullYear(), MONTHS.indexOf(mon) + 1, +dd, today());
    return `${mon} ${ordinalWords(+dd)}${y ? ', ' + yearWords(+y) : ''}`;
  });
  s = s.replace(DM_DATE, (m, dd, mon, y, off, str) => {
    if (+dd < 1 || +dd > 31 || (!y && d.dateOrder !== 'dmy')) return m;   // "Top 10 June hits" is not a date
    if (d.spoken === 'natural') return naturalDate(y ? +y : today().getFullYear(), MONTHS.indexOf(mon) + 1, +dd, today());
    return `${/\bthe\s+$/i.test(str.slice(0, off)) ? '' : 'the '}${ordinalWords(+dd)} of ${mon}${y ? ' ' + yearWords(+y) : ''}`;
  });
  if (d.spoken === 'natural') s = s.replace(/\bon (today|tomorrow|yesterday)\b/gi, (m, w) => w);   // "on tomorrow" is not said
  // ordinals: "3rd" → "third", "21st" → "twenty-first"
  s = s.replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, (m, n) => ordinalWords(+n));
  s = s.replace(YEAR_CTX, (m, pre, y) => pre + yearWords(+y));
  // clock times: "3:05 PM" → "3 oh 5 P M", "3:00 pm" → "3 P M", "15:00" → "15 hundred", "9:00" → "9 o'clock"
  s = s.replace(/\b(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*([AaPp])\.?\s?[Mm](?![a-z])(?:\.(?=\s+[a-z]))?)?/g, (m, h, mm, ap) => {
    if (d.spoken === 'natural' && +h <= 24 && +mm < 60) return naturalTime(+h, +mm);
    const ampm = ap ? ` ${ap.toUpperCase()} M` : '';
    if (!ap && +h > 12) return mm === '00' ? `${intWords(+h)} hundred` : `${intWords(+h)} ${mm[0] === '0' ? 'oh ' + ONES[+mm[1]] : intWords(+mm)}`;   // 24-hour: "fourteen thirty", "fifteen hundred"
    if (mm === '00') return ap ? `${+h}${ampm}` : `${+h} o'clock`;
    return `${+h} ${mm[0] === '0' ? 'oh ' + mm[1] : mm}${ampm}`;
  });
  s = s.replace(/\b(\d{1,2})\s*([AaPp])\.?[Mm](?![a-z])(?:\.(?=\s+[a-z]))?/g, (m, h, ap) => (d.spoken === 'natural' && +h >= 1 && +h <= 12 ? naturalTime(+h, 0) : `${h} ${ap.toUpperCase()} M`));
  // money: "$5.99" → "5 dollars and 99 cents", "$1.5 million" → "1.5 million dollars"; € and £ the same way ("£3.20" → "3 pounds and 20 pence")
  const COIN = { $: ['dollar', 'dollars', 'cent', 'cents'], '€': ['euro', 'euros', 'cent', 'cents'], '£': ['pound', 'pounds', 'penny', 'pence'] };
  s = s.replace(/([$€£])(\d[\d,]*)(?:\.(\d+))?(\s*(?:thousand|million|billion|trillion))?\b/g, (m, sym, d, c, big) => {
    const [one, many, sub, subs] = COIN[sym];
    if (big || (c && c.length !== 2)) return `${d}${c ? '.' + c : ''}${big || ''} ${many}`;
    const n = Number(d.replace(/,/g, ''));
    return `${d} ${n === 1 ? one : many}` + (c && +c ? ` and ${+c} ${+c === 1 ? sub : subs}` : '');
  });
  for (const [re, w] of SPOKEN_UNITS) s = s.replace(re, w);   // before big numbers, so "14,410 ft" still has its digit
  // "1,234,567" → words (a voice reads the commas as pauses). Decimals ("1,234.5") and codes like "12,34" are left alone.
  s = s.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,]|\.\d)/g, m => { const n = Number(m.replace(/,/g, '')); return n < 1e12 ? intWords(n, d.numberAnd) : m; });
  // ranges "10-20" / "10–20" (spaced "5 - 3" stays subtraction)
  s = s.replace(/\b(\d+(?:\.\d+)?)\s?[-–]\s?(\d+(?:\.\d+)?)\b/g, (m, a, b) => (/\s-\s/.test(m) ? m : `${a} to ${b}`));
  s = s.replace(/#(\d)/g, 'number $1').replace(/\bNo\.\s?(\d)/g, 'number $1');
  s = s.replace(/\be\.g\.,?/gi, 'for example').replace(/\bi\.e\.,?/gi, 'that is').replace(/\betc\./gi, 'et cetera').replace(/\bvs\.?(?=\s)/gi, 'versus')
    .replace(/\bapprox\.\s?/gi, 'about ').replace(/\b(?:feat|ft)\.\s?(?=[A-Z])/g, 'featuring ').replace(/\bw\/\s?/g, 'with ').replace(/\s&\s/g, ' and ')
    .replace(/\band\/or\b/g, 'and or').replace(/~\s?(?=\d)/g, 'about ').replace(/\s@\s/g, ' at ').replace(/(^|\s)\+(\d)/g, '$1plus $2');
  // initialisms: known ones from the table; any other with no vowel is spelled ("SPC", "HTML"), since a voice cannot say it as a word
  s = s.replace(/\b[A-Z]{2,5}\b/g, (w, off, str) => ACRONYMS[w] || (/[AEIOUY]/.test(w) || /\d\s?$/.test(str.slice(0, off)) ? w : w.split('').join(' ')));   // "4 GB" is a unit, read later
  // pauses: dashes and semicolons split phrases; short asides in parentheses become commas
  s = s.replace(/\s*—\s*|\s–\s|\s-\s(?!\d)/g, ', ').replace(/;\s*/g, '. ').replace(/…/g, '.')
    .replace(/\s*\(([^()]{1,80})\)/g, ', $1,').replace(/,\s*([.!?])/g, '$1').replace(/,\s*,/g, ',');
  return s;
}

// ---- how a person says it ----
// Models write "I am unable to" and "Please let me know if you need anything else"; people say "I can't" and stop.
// Only forms that are never stressed are contracted; "it is" and "that is" stay, since "It is 21 degrees" is fine spoken.
const NEG = { do: "don't", does: "doesn't", did: "didn't", is: "isn't", are: "aren't", was: "wasn't", were: "weren't", has: "hasn't", have: "haven't", had: "hadn't", would: "wouldn't", could: "couldn't", should: "shouldn't", must: "mustn't", cannot: "can't", will: "won't" };
const capFirst = (src, w) => (/^[A-Z]/.test(src) ? w[0].toUpperCase() + w.slice(1) : w);
// closers and throat-clearing that add nothing when spoken
const FILLER = /(?:^|(?<=[.!?]\s))(?:I hope (?:this|that|it) helps|(?:Please )?let me know[^.!?]*|Feel free to (?:ask|reach out)[^.!?]*|Is there anything else[^.!?]*|Do you (?:need|want) (?:anything|any) (?:else|more)[^.!?]*|As an AI(?: language model)?,?[^.!?]*|I(?:'d| would) be (?:happy|glad) to help[^.!?]*|Great question)[.!?]\s*/gi;

// Said aloud, the words follow the chosen dialect (config.speech, see dialect.js): its register words, and contractions when it uses them.
function humanize(text, d = DEFAULT_DIALECT) {
  let s = String(text || '');
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  s = s.replace(FILLER, '');
  for (const [re, w] of d.register) s = s.replace(re, typeof w === 'string' ? m => capFirst(m, w) : w);
  if (d.contractions) {
    s = s.replace(/\b(do|does|did|is|are|was|were|has|have|had|would|could|should|must|will) not\b/gi, (m, v) => capFirst(m, NEG[v.toLowerCase()]));
    s = s.replace(/\bcan(?:not| not)\b/gi, m => capFirst(m, "can't"));
    s = s.replace(/\bI am\b/g, "I'm").replace(/\bI will\b/g, "I'll").replace(/\bI have (?=been|got|had|not|never)/g, "I've ");
    s = s.replace(/\b(you|we|they) are\b/gi, "$1're").replace(/\b(you|we|they) will\b/gi, "$1'll").replace(/\b(you|we|they) have (?=been|got|had|never)/gi, "$1've ");
  }
  return s.replace(/\s{2,}/g, ' ').trim();
}

// "1 kilometers" → "1 kilometer": a unit rule turns "km" into the plural whatever the number was
const SINGULAR = /(?<![\d.,])1 (kilometer|meter|centimeter|millimeter|mile|kilogram|gram|pound|ounce|gigabyte|megabyte|terabyte|kilobyte|hour|minute|second|millisecond|watt|kilowatt|degree)s\b/gi;

// Piper and System.Speech pause only on punctuation. A long sentence with no comma is read in one breath, so a comma goes in
// before its first joining word ("and", "but", "which", "because"...) once it has run a while.
const NUMBER_WORD = new RegExp(`^(?:${[...ONES, ...TENS.filter(Boolean)].join('|')})\b`, 'i');
function pace(text) {
  return text.split(/(?<=[.!?])\s+/).map(sent => {
    const words = sent.split(/\s+/);
    if (words.length < 18 || (sent.match(/,/g) || []).length >= 2) return sent;
    return sent.replace(/\s+(and|but|which|because|while|although|so that)\s+/gi, (m, w, off) => {
      const before = sent.slice(0, off), after = sent.slice(off + m.length);
      const at = before.split(/\s+/).length;
      // one amount or name, not two clauses: "two hundred and five", "ten dollars and 50 cents", "P and L"
      const inNumber = /(?:hundred|thousand|million|billion)$/i.test(before) || (/^and$/i.test(w) && (NUMBER_WORD.test(after) || /^\d/.test(after) || /^\S+ (?:cents?|pence|penny)\b/.test(after) || (/\b[A-Z]$/.test(before) && /^[A-Z]\b/.test(after))));
      return at >= 7 && at <= words.length - 5 && !/,$/.test(before) && !inNumber ? `, ${w} ` : m;
    });
  }).join(' ');
}

// Blocks that only make sense whole, done before the text is cut into sentences: a code block becomes one line saying it is in the
// chat (cut first, its lines were read aloud), and a markdown table becomes one sentence per row with its column names
// ("Monday: High 72, Low 55."), never a run of pipes and dashes.
const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
function speechBlocks(text) {
  const lines = String(text || '').replace(/```[\s\S]*?(```|$)/g, '\nI put the code in the chat.\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!(lines[i].includes('|') && TABLE_RULE.test(lines[i + 1] || ''))) { out.push(lines[i]); continue; }
    const head = cells(lines[i]);
    i += 2;
    for (; i < lines.length && lines[i].includes('|'); i++) {
      const row = cells(lines[i]);
      const rest = row.slice(1).map((c, k) => (c ? `${head[k + 1] ? head[k + 1] + ' ' : ''}${c}` : '')).filter(Boolean);
      out.push(`${row[0]}${rest.length ? ': ' + rest.join(', ') : ''}.`);
    }
    i--;
  }
  return out.join('\n');
}

// opts.dialect: a resolved dialect (dialect.resolve(config.speech)); the default is the British formal one
function speakable(text, { dialect = DEFAULT_DIALECT } = {}) {
  let s = speechBlocks(text);
  s = s.split('\n').map(l => delatex(l)).join('\n');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`([^`]*)`/g, '$1').replace(/https?:\/\/\S+/g, 'the link');
  s = s.replace(/\(([^()]*)\)\s*\/\s*\(([^()]*)\)/g, '$1 over $2');            // (hc)/(λ) from LaTeX fractions
  s = s.replace(/^\s*#{1,6}\s*(.+)$/gm, '$1.').replace(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/gm, '$1.').replace(/^\s*>\s?/gm, '');
  s = s.replace(/\*\*|__|\*|_(?=\w)|(?<=\w)_/g, '');
  s = s.replace(/(\d)\s*×\s*10([⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+)/g, (m, d, e) => `${d} times 10 to the ${[...e].map(c => SUPER[c]).join('').replace('minus ', 'minus ')}`);
  s = s.replace(/([A-Za-z0-9)])²/g, '$1 squared').replace(/([A-Za-z0-9)])³/g, '$1 cubed');
  s = articulate(s, dialect);
  for (const [re, w] of UNITS) s = s.replace(re, w);
  for (const [re, w] of SYMBOLS) s = s.replace(re, w);
  s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]+/g, m => ' to the ' + [...m].map(c => SUPER[c]).join(''));
  s = s.replace(SINGULAR, '1 $1');
  s = s.replace(/\n{2,}/g, ' ').replace(/\n/g, ' ').replace(/\s+([.,!?;:])/g, '$1').replace(/\.{2,}/g, '.').replace(/\s{2,}/g, ' ').trim();
  s = humanize(s, dialect);
  return dialect.pauses ? pace(s) : s;
}

const ABBREV = /\b(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|Prof|Inc|approx|No|St|Mt|Ave|Rd|Blvd|Jr|Sr|Gov|Sen|Gen|Lt|Capt|Sgt|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat)\.$/i;
// a run with no full stop is cut at the best clause break before maxChars: a semicolon, colon or dash; then a comma before a joining word; then any comma
const JOINER = /^(?:and|but|so|or|yet|which|because|while|then|though|although|unless|until|when|where)\b/i;
function clauseCut(buf, maxChars) {
  const head = buf.slice(0, maxChars);
  const strong = Math.max(head.lastIndexOf('; '), head.lastIndexOf(': '), head.lastIndexOf(' — '));
  if (strong > 20) return strong + 1;
  for (let c = head.lastIndexOf(', '); c > 20; c = head.lastIndexOf(', ', c - 1)) if (JOINER.test(buf.slice(c + 2))) return c + 1;
  const c = head.lastIndexOf(', ');
  return c > 20 ? c + 1 : -1;
}

// minChars: a sentence shorter than this is read together with the next ("Done. It's 72 and clear."), so short sentences do not
// each get their own start and pause. It waits only when the next sentence is already written (the reply gate sends the whole
// reply at once), never for text still to come, so speech never starts later for it. A group never passes maxChars; its pieces
// are joined by a line break.
function createSentenceSplitter({ maxChars = 160, minChars = 0 } = {}) {
  let buf = '', group = '';
  function emit(sentence, out) {
    if (group && group.length + 1 + sentence.length > maxChars) { out.push(group); group = ''; }
    group = group ? group + '\n' + sentence : sentence;
    if (group.length >= minChars || !/[.!?](?:\s|$)/.test(buf.trim())) { out.push(group); group = ''; }
  }
  function take() {
    const out = [];
    for (;;) {
      const re = /([.!?]+)(?=\s)|\n+/g;
      let m, cut = -1;
      while ((m = re.exec(buf))) {
        const end = m.index + m[0].length;
        const head = buf.slice(0, m.index + (m[1] ? m[1].length : 0));
        if (m[1]) {
          const next = buf.slice(end).trimStart();
          if (!next) break;                            // the next word decides ("3 p.m. today" goes on); wait for it
          if (/^[a-z]/.test(next) || (/\d\.$/.test(head) && /^\d/.test(next)) || ABBREV.test(head)) continue;
        }
        cut = end; break;
      }
      if (cut < 0 && buf.length > maxChars) cut = clauseCut(buf, maxChars);
      if (cut < 0) return out;
      const sentence = buf.slice(0, cut).trim();
      buf = buf.slice(cut);
      if (sentence) emit(sentence, out);
    }
  }
  return {
    push(text) { buf = speechBlocks(buf + String(text || '')); return take(); },
    flush() {
      const out = [], rest = buf.trim();
      buf = '';
      if (rest) { if (group && group.length + 1 + rest.length > maxChars) { out.push(group); group = ''; } group = group ? group + '\n' + rest : rest; }
      if (group) out.push(group);
      group = '';
      return out;
    },
  };
}

// A whole reply as grouped, speakable pieces, for one-shot synthesis (the phone's read-aloud): the same splitting and grouping the
// PC voice uses, so a long reply is never cut mid-phrase by the model's length limit.
function speakChunks(text, { dialect = DEFAULT_DIALECT, maxChars = 160, minChars = 40 } = {}) {
  const sp = createSentenceSplitter({ maxChars, minChars });
  return [...sp.push(text), ...sp.flush()].map(c => speakable(c, { dialect })).filter(Boolean);
}

module.exports = { speakable, speakChunks, articulate, humanize, createSentenceSplitter };
