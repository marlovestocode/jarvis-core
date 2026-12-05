// What a ship's AIS destination text means, so "ships heading to Houston" can match "HOUSTON TX", "USHOU" or "SINGAPORE>HOUSTON".
// The crew types it in (20 characters by protocol), so it is outside text: this file only normalises and compares, it never trusts. Pure.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §2 "Destination normaliser".

const MAX_LEN = 80;                                       // the protocol gives 20; the bridge does not cap, so bound the work here

const PLACEHOLDERS = new Set(['NONE', 'N/A', 'NA', 'NIL', 'TBA', 'TBD', 'TBC', 'UNKNOWN', 'FOR ORDERS', 'ORDERS', 'F/O', 'AT SEA']);
const US_STATES = new Set(('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY').split(' '));
const US_STATE_NAMES = new Set(['ALABAMA', 'ALASKA', 'ARIZONA', 'ARKANSAS', 'CALIFORNIA', 'COLORADO', 'CONNECTICUT', 'DELAWARE', 'FLORIDA', 'GEORGIA', 'HAWAII', 'IDAHO', 'ILLINOIS', 'INDIANA', 'IOWA', 'KANSAS',
  'KENTUCKY', 'LOUISIANA', 'MAINE', 'MARYLAND', 'MASSACHUSETTS', 'MICHIGAN', 'MINNESOTA', 'MISSISSIPPI', 'MISSOURI', 'MONTANA', 'NEBRASKA', 'NEVADA', 'NEW HAMPSHIRE', 'NEW JERSEY', 'NEW MEXICO', 'NORTH CAROLINA',
  'NORTH DAKOTA', 'OHIO', 'OKLAHOMA', 'OREGON', 'PENNSYLVANIA', 'RHODE ISLAND', 'SOUTH CAROLINA', 'SOUTH DAKOTA', 'TENNESSEE', 'TEXAS', 'UTAH', 'VERMONT', 'VIRGINIA', 'WASHINGTON', 'WEST VIRGINIA', 'WISCONSIN', 'WYOMING']);
const TAILS = new Set(['UNITED STATES OF AMERICA', 'UNITED STATES', 'U S A', 'U S', 'USA', 'US', ...US_STATE_NAMES, ...US_STATES]);      // a trailing state or country is stripped

// Major ports: name -> UN/LOCODE. Written from the UN/LOCODE list; a port that is not here matches by name only (never guessed).
const PORTS = Object.freeze({
  HOUSTON: 'USHOU', 'NEW ORLEANS': 'USMSY', 'NEW YORK': 'USNYC', 'LOS ANGELES': 'USLAX', 'LONG BEACH': 'USLGB', SAVANNAH: 'USSAV', CHARLESTON: 'USCHS', NORFOLK: 'USORF', BALTIMORE: 'USBAL',
  OAKLAND: 'USOAK', SEATTLE: 'USSEA', TACOMA: 'USTIW', MIAMI: 'USMIA', 'CORPUS CHRISTI': 'USCRP', GALVESTON: 'USGLS', 'PORT EVERGLADES': 'USPEF',
  ROTTERDAM: 'NLRTM', ANTWERP: 'BEANR', HAMBURG: 'DEHAM', BREMERHAVEN: 'DEBRV', FELIXSTOWE: 'GBFXT', SOUTHAMPTON: 'GBSOU', 'LE HAVRE': 'FRLEH', VALENCIA: 'ESVLC', ALGECIRAS: 'ESALG', BARCELONA: 'ESBCN',
  GENOA: 'ITGOA', PIRAEUS: 'GRPIR', ISTANBUL: 'TRIST', 'PORT SAID': 'EGPSD', 'JEBEL ALI': 'AEJEA', JEDDAH: 'SAJED', SINGAPORE: 'SGSIN', 'PORT KLANG': 'MYPKG', SHANGHAI: 'CNSHA', NINGBO: 'CNNGB',
  SHENZHEN: 'CNSZX', QINGDAO: 'CNTAO', 'HONG KONG': 'HKHKG', BUSAN: 'KRPUS', TOKYO: 'JPTYO', YOKOHAMA: 'JPYOK', KAOHSIUNG: 'TWKHH', COLOMBO: 'LKCMB', DURBAN: 'ZADUR', SANTOS: 'BRSSZ',
  VANCOUVER: 'CAVAN', SYDNEY: 'AUSYD',
});
const PORT_BY_LOCODE = Object.freeze(Object.fromEntries(Object.entries(PORTS).map(([k, v]) => [v, k])));
const portLocode = name => (typeof name === 'string' && Object.hasOwn(PORTS, name) ? PORTS[name] : null);

const LOCODE_RE = /^([A-Z]{2})[ -]?([A-Z0-9]{3})$/;
const ROUTE_RE = /\s*(?:=+>|-+>|>+|\bTO\b)\s*/;
const isPlaceholder = s => PLACEHOLDERS.has(s) || !(/[A-Z1-9]/.test(s) || /[\p{L}1-9]/u.test(s));       // no letter or non-zero digit: punctuation and zeros

// raw text -> { name, locode } (exactly one of them set) | null (no destination)
function normaliseDestination(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.slice(0, MAX_LEN * 2).replace(/[\u0000-\u001f\u007f]/g, ' ').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (isPlaceholder(s)) return null;
  if (s.includes('>') || s.includes(' TO ') || s.startsWith('TO ') || s.endsWith(' TO')) {                                // a route keeps its last leg
    const legs = s.split(ROUTE_RE).map(x => x.trim()).filter(Boolean);
    if (!legs.length) return null;
    s = legs[legs.length - 1];
  }
  if (isPlaceholder(s)) return null;
  if (Object.hasOwn(PORTS, s)) return { name: s, locode: null };                          // a known port name wins over the code shape (TOKYO is not "TO KYO")
  const lc = LOCODE_RE.exec(s);
  if (lc) return { name: null, locode: lc[1] + lc[2] };
  const comma = s.indexOf(',');
  if (comma > 0) s = s.slice(0, comma).trim();                             // "HOUSTON, TEXAS"
  for (let guard = 0; guard < 3; guard++) {                                // "HOUSTON TX USA": peel up to three trailing state or country words
    const gaps = [];                                                       // the last four spaces, nearest the end first
    for (let at = s.length; gaps.length < 4;) { at = s.lastIndexOf(' ', at - 1); if (at <= 0) break; gaps.push(at); }
    let cut = -1;
    for (let k = gaps.length - 1; k >= 0 && cut < 0; k--) if (TAILS.has(s.slice(gaps[k] + 1))) cut = gaps[k];        // the longest tail first (WEST VIRGINIA before VIRGINIA)
    if (cut < 0) break;
    s = s.slice(0, cut).trim();
  }
  if (s.startsWith('PORT OF ') && s.length > 8) s = s.slice(8).trim();
  if (!s || isPlaceholder(s)) return null;
  return { name: s.slice(0, MAX_LEN), locode: null };
}

// the names and codes one side may be known by (the port table links a name to its code and back)
function forms(d) {
  const names = [], codes = [];
  if (d.name) {
    names.push(d.name);
    if (Object.hasOwn(PORTS, d.name)) codes.push(PORTS[d.name]);
    const joined = d.name.replace(/ /g, '');
    if (/^[A-Z]{2}[A-Z0-9]{3}$/.test(joined)) codes.push(joined);          // a name that looks like a code (DAKAR) can also be one
  }
  if (d.locode) { codes.push(d.locode); if (Object.hasOwn(PORT_BY_LOCODE, d.locode)) names.push(PORT_BY_LOCODE[d.locode]); }
  return { names, codes };
}

// query: what the user asked for (normalised); ship: what the crew typed (normalised, or null for none)
function matchDestination(query, ship) {
  if (!query || !ship) return false;
  const q = forms(query), d = forms(ship);
  for (const c of q.codes) if (d.codes.includes(c)) return true;
  for (const qn of q.names) for (const dn of d.names) if (dn === qn || dn.startsWith(qn + ' ')) return true;
  return false;
}

module.exports = { normaliseDestination, matchDestination, portLocode, PORTS };
