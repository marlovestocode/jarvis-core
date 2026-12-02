// The airline table of the voice tools: an airline's name to the three letters its flights use as a callsign prefix (ICAO operator designator).
// The prefix is the operator, not the brand: "Delta" is DAL only; Delta Connection flights fly as other operators (EDV Endeavor), American Eagle as ENY or RPA,
// United Express as SKW. Those regional operators are in the table under their own names. A name that is not in the table is refused, never matched loosely.
// 56 entries: the SAME codes and names as jarvis-desktop wallpaper/js/airlines.js (the flight filter's table). Each repo pins the list in a test
// (test/globe-airlines.test.js here, test/airlines.test.js there), and this one also compares the two files when the other repo is next to this one.
// Leaf module, pure. Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-military-filters-design.md §3 "airlines.js" and §4 "The tool".
const E = (code, name, ...aliases) => Object.freeze(aliases.length ? { code, name, aliases: Object.freeze(aliases) } : { code, name });
const TABLE = Object.freeze([
  E('DAL', 'Delta'), E('AAL', 'American'), E('UAL', 'United'), E('SWA', 'Southwest'), E('ASA', 'Alaska'), E('JBU', 'JetBlue', 'Jet Blue'), E('FFT', 'Frontier'), E('NKS', 'Spirit'),
  E('ACA', 'Air Canada'), E('WJA', 'WestJet', 'West Jet'), E('AMX', 'Aeromexico'), E('VOI', 'Volaris'), E('TAM', 'LATAM Brasil', 'LATAM'), E('AVA', 'Avianca'), E('GLO', 'Gol'),
  E('BAW', 'British Airways'), E('DLH', 'Lufthansa'), E('AFR', 'Air France'), E('KLM', 'KLM', 'KLM Royal Dutch'), E('RYR', 'Ryanair'), E('EZY', 'easyJet', 'Easy Jet'), E('WZZ', 'Wizz Air', 'Wizz'), E('IBE', 'Iberia'),
  E('SAS', 'Scandinavian'), E('FIN', 'Finnair'), E('SWR', 'Swiss', 'Swiss International'), E('TAP', 'TAP Portugal', 'TAP Air Portugal'), E('AUA', 'Austrian'), E('LOT', 'LOT', 'LOT Polish'), E('VIR', 'Virgin Atlantic', 'Virgin'),
  E('THY', 'Turkish'), E('UAE', 'Emirates'), E('QTR', 'Qatar'), E('ETD', 'Etihad'), E('ETH', 'Ethiopian'), E('ELY', 'El Al'),
  E('SIA', 'Singapore'), E('MAS', 'Malaysia'), E('THA', 'Thai', 'Thai International'), E('CPA', 'Cathay Pacific', 'Cathay'), E('ANA', 'All Nippon'), E('JAL', 'Japan Airlines'), E('KAL', 'Korean Air', 'Korean'), E('AAR', 'Asiana'),
  E('CCA', 'Air China'), E('CES', 'China Eastern'), E('CSN', 'China Southern'), E('QFA', 'Qantas'), E('ANZ', 'Air New Zealand', 'Air NZ'), E('AIC', 'Air India'),
  E('FDX', 'FedEx', 'Federal Express', 'FedEx Express'), E('UPS', 'UPS', 'United Parcel Service'), E('SKW', 'SkyWest', 'Sky West'), E('RPA', 'Republic'), E('ENY', 'Envoy'), E('EDV', 'Endeavor', 'Endeavour'),
]);

// lower case, no accents or punctuation, "airlines", "airline", "airways" and "air lines" left out ("Air Canada" and "Air India" keep their "air")
const normalize = text => (typeof text === 'string' ? text : '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  .replace(/\bair ?lines?\b/g, ' ').replace(/\bairways?\b/g, ' ').replace(/\s+/g, ' ').trim();

const byCode = new Map(TABLE.map(e => [e.code, e]));        // Maps, never plain objects: a text named `constructor` or `__proto__` must not be found
const byName = new Map();
for (const e of TABLE) for (const n of [e.name, ...(e.aliases || [])]) byName.set(normalize(n), e.code);

// a name or a three-letter code -> the code, or null. A three-letter text that is a code of the table, or a name of it ("Gol"), gives that airline; any other
// three letters are taken as a code as typed (an operator the table does not list still filters); any other text is a name the table must know.
function airlineCode(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (/^[A-Za-z]{3}$/.test(t)) {
    const up = t.toUpperCase();
    if (byCode.has(up)) return up;
    const k3 = normalize(t);
    return k3 && byName.has(k3) ? byName.get(k3) : up;
  }
  const k = normalize(t);
  return k && byName.has(k) ? byName.get(k) : null;
}
const airlineName = code => (typeof code === 'string' && byCode.has(code) ? byCode.get(code).name : null);

// every spoken form of every airline (names and aliases, normalised), longest first: the router builds its "only Delta" match from it
const SPOKEN = Object.freeze([...byName.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)));

module.exports = { TABLE, airlineCode, airlineName, normalize, SPOKEN };
