// Cortex guard: what may be written and what may reach FTS MATCH (core spec §5, §8).

class CortexError extends Error {
  constructor(code, message) { super(message || code); this.name = 'CortexError'; this.code = code; }
}

// Never keep secrets: passwords, keys, card-like numbers. The one copy (the old memory store's was removed in wave 1).
// Word-level secrets, token shapes (sk-, ghp_, xox, AKIA), SSN and IBAN shapes, and account/routing numbers. "pin" only as a pin phrase,
// never inside "pinterest" or "spinning"; "token" stays a bare word as before.
const SECRET_RE = new RegExp([
  String.raw`\b(?:password|passwd|passcode|passphrase|api[\s_-]?key|secret|token|cvv|ssn|social security)\b`,
  String.raw`\bpwd\s*(?:is|:|=)`,
  String.raw`\bpin(?:\s*(?:code|number)|\s+(?:is|was)\b|\s*[:=])`,
  String.raw`\bwi-?fi\s+(?:key|password|pass)\b`,
  String.raw`\b(?:seed|recovery)\s+phrase|\brecovery\s+words\b`,
  String.raw`\brecovery\s+(?:code|key)s?\b`,
  String.raw`\bprivate\s+key\b`,
  String.raw`\b(?:2fa|two[\s-]factor|backup|authenticator)\s+codes?\b`,
  String.raw`\bsk-[A-Za-z0-9_-]{16,}`,
  String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`\bxox[bpas]-[A-Za-z0-9-]{8,}`,
  String.raw`\bAKIA[0-9A-Z]{16}\b`,
  String.raw`\b\d{3}-\d{2}-\d{4}\b`,
  String.raw`\b(?:account|routing)\s+(?:number\b|no\.(?=\s*\d))`,
  String.raw`\b(?:\d[ -]?){13,19}\b`,
].join('|'), 'i');
// IBAN: case-sensitive (country letters uppercase), glued form of 15-34 chars, so "UA12" or "BT21" in a sentence never matches
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/;
// exported as one thing with .test(), since the memory store and importer share it (a single RegExp cannot be half case-sensitive)
const SECRET = { test: t => SECRET_RE.test(t) || IBAN.test(t) };

// Per-kind text caps (plan D10). The keys are the closed set of node kinds (plan D9).
const CAPS = { fact: 300, entity: 120, chat: 1200, knowledge: 2000, reminder: 200, track: 300, artist: 300, playlist: 300, file: 600, folder: 600 };
const NODE_KINDS = new Set(Object.keys(CAPS));
// 'trade': a closed StockMan paper trade, written by the engine's own writer outside any turn (vault D30, CL-0050)
const EVENT_KINDS = new Set(['play', 'action', 'playlist_edit', 'tool', 'reminder_fired', 'lookup', 'trade']);
const SOURCE_KINDS = new Set(['user', 'tool', 'import', 'wiki', 'web', 'model']);
const MIN_TEXT = 3;
const MAX_DATA = 4096;
const MAX_QUOTE = 240;

function checkText(kind, text) {
  if (!NODE_KINDS.has(kind)) throw new CortexError('kind', 'unknown node kind: ' + kind);
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length < MIN_TEXT) throw new CortexError('too_short');
  if (t.length > CAPS[kind]) throw new CortexError('too_long');
  if (SECRET.test(t)) throw new CortexError('secret');
  return t;
}

// data → JSON string (or null); objects only, ≤ 4 KB, no secrets
function checkData(data) {
  if (data === undefined || data === null) return null;
  if (typeof data !== 'object' || Array.isArray(data)) throw new CortexError('data');
  const s = JSON.stringify(data);
  if (Buffer.byteLength(s) > MAX_DATA) throw new CortexError('data_too_big');
  if (SECRET.test(s)) throw new CortexError('secret');
  return s;
}

// English function words: they match most of the store and carry no topic, so they never reach MATCH.
const STOPWORDS = new Set(('the of and to in is it you that he was for on are with as his they at be this have from or one had by but not what all were we when ' +
  'your can said there an each which she do how their if will up about out many then them so some her would my me has him its our us i am been ' +
  'did does who whom whose why where these those than too very just also into over again any no nor only own same such both few more most other ' +
  'off once here should could may might must shall let get got please tell know').split(' '));

// User text → the search words: lowercased, letters/digits only, no stopwords, no one-letter tokens, at most 12, once each
function ftsTokens(text) {
  const seen = new Set();
  for (const w of String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 2 || STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    if (seen.size === 12) break;
  }
  return [...seen];
}

// Tokens → a MATCH expression of quoted words joined by OR; operators never pass through. null = nothing to search.
const ftsOr = tokens => (tokens.length ? tokens.map(w => `"${w}"`).join(' OR ') : null);
const ftsQuery = text => ftsOr(ftsTokens(text));

const CORRECTION = /^\s*(?:no\b|wrong\b|that[’']?s not\b|stop saying\b)/i;
const isCorrection = text => CORRECTION.test(String(text ?? ''));

module.exports = { CortexError, SECRET, CAPS, NODE_KINDS, EVENT_KINDS, SOURCE_KINDS, MIN_TEXT, MAX_DATA, MAX_QUOTE, checkText, checkData, ftsQuery, ftsTokens, ftsOr, STOPWORDS, isCorrection };
