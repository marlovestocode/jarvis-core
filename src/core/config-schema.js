'use strict';
// The config as a JSON Schema, built from DEFAULTS (so a new setting is typed the moment it has a default) plus the constraints
// below for the security-relevant and range-limited ones. It does not replace merge() in config.js, which still decides what is
// kept; it names every value merge() will refuse or adjust, so the load can log one line for it instead of changing it silently.
// Checking reuses the validator behind tools/args.js checkArgs (tools/constrain.js validateArgs: type and enum), then a small pass
// for minimum, maximum and pattern, which it does not read. checkArgs itself is not called because it first coerces "5" to 5, which
// merge() does not do for a config file. One level at a time: the top level, then each nested section (online, proactive, ...).
const { validateArgs } = require('./tools/constrain');

// Constraints by "key" or "section.key". enum/min/max/pattern: what merge() enforces today (nothing here is new behaviour).
// Security-relevant: online.* (which hosts may be asked), speakerMode and the speaker thresholds (who counts as the owner).
function constraints({ HHMM, MODEL_NAME }) {
  return {
    vad: { enum: ['silero', 'energy'] },
    wakeInterrupt: { enum: ['now', 'sentence'] },
    speakerMode: { enum: ['guest', 'block'] },
    sttPrompt: { enum: ['v0', 'v1', 'v2', 'none'] },
    sttModel: { pattern: /^[\w-][\w.-]*\.bin$/ },
    speakerGuestBelow: { minimum: 0.1, maximum: 0.5 },
    speakerLearnAbove: { minimum: 0.5, maximum: 0.95 },
    speakerMargin: { minimum: 0.02, maximum: 0.4 },
    speakerThreshold: { minimum: 0.2, maximum: 0.9 },
    endSilenceMs: { minimum: 300, maximum: 1500 },
    'proactive.quietStart': { pattern: HHMM },
    'proactive.quietEnd': { pattern: HHMM },
    'proactive.minGapSec': { minimum: 3, maximum: 120 },
    'proactive.cooldownMin': { minimum: 1, maximum: 240 },
    'proactive.maxPerHour': { minimum: 1, maximum: 60 },
    'brief.newsCount': { minimum: 1, maximum: 5 },
    'brief.lastDate': { pattern: /^(?:|\d{4}-\d{2}-\d{2})$/ },
    'trips.reserveFraction': { minimum: 0.1, maximum: 0.5 },
    'trips.breakEveryMin': { minimum: 60, maximum: 240 },
    'trips.leaveBufferMin': { minimum: 0, maximum: 30 },
    'trips.mergeWithinMin': { minimum: 0, maximum: 120 },
    'ollama.numCtx': { minimum: 0, maximum: 131072, minimumUnlessZero: 2048, integer: true },   // 0 = automatic; merge() resets anything else to 0
    'cortex.embedModel': { pattern: MODEL_NAME },
  };
}

const typeOf = def => (Array.isArray(def) ? 'array' : typeof def);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// DEFAULTS is the shape; micDeviceId defaults to null but holds a string, so it takes both
function createConfigSchema(DEFAULTS, nested, rx) {
  const extra = constraints(rx);
  const prop = (path, def) => (path === 'micDeviceId' ? { type: 'string', nullable: true } : { type: typeOf(def), ...(extra[path] || {}) });
  const section = key => ({ type: 'object', properties: Object.fromEntries(Object.entries(DEFAULTS[key]).map(([k, d]) => [k, prop(`${key}.${k}`, d)])) });
  const top = { type: 'object', properties: Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, nested.includes(k) ? { type: 'object' } : prop(k, d)])) };
  /** the whole schema, for tests and docs: top level plus a `sections` map */
  const schema = { ...top, sections: Object.fromEntries(nested.map(k => [k, section(k)])) };

  // checkArgs drops properties the schema does not list and ignores min/max/pattern; this adds what it does not read
  function rangeProblems(props, obj, prefix) {
    const out = [];
    for (const [k, p] of Object.entries(props)) {
      const v = obj[k];
      if (v === undefined || v === null) continue;
      const name = prefix + k;
      if (typeof p.minimum === 'number' && typeof v === 'number' && v < p.minimum) out.push({ path: name, problem: `is below ${p.minimum}` });
      else if (typeof p.maximum === 'number' && typeof v === 'number' && v > p.maximum) out.push({ path: name, problem: `is above ${p.maximum}` });
      else if (p.integer && typeof v === 'number' && !Number.isInteger(v)) out.push({ path: name, problem: 'should be a whole number' });
      else if (p.minimumUnlessZero && typeof v === 'number' && v !== 0 && v < p.minimumUnlessZero) out.push({ path: name, problem: `is below ${p.minimumUnlessZero}` });
      else if (p.pattern && typeof v === 'string' && !p.pattern.test(v)) out.push({ path: name, problem: 'has the wrong form' });
    }
    return out;
  }
  function check(params, obj, prefix) {
    const given = {};
    for (const [k, p] of Object.entries(params.properties)) if (obj[k] !== undefined && !(p.nullable && obj[k] === null)) given[k] = obj[k];
    const out = validateArgs(params, given).problems.map(t => { const key = t.split(' ')[0]; return { path: prefix + key, problem: t.slice(key.length + 1) }; });
    return out.concat(rangeProblems(params.properties, given, prefix));
  }

  // every value in the raw file that is of the wrong type, outside its enum or range, or of the wrong form -> [{ path, problem }]
  function validate(raw) {
    if (!isObj(raw)) return [];
    const problems = check(top, raw, '');
    for (const key of nested) {
      if (raw[key] === undefined) continue;
      if (!isObj(raw[key])) { if (!problems.some(p => p.path === key)) problems.push({ path: key, problem: 'should be object' }); continue; }
      problems.push(...check(schema.sections[key], raw[key], `${key}.`));
    }
    // a section that is not an object is already reported by the top-level type check
    const seen = new Set();
    return problems.filter(p => (seen.has(p.path + p.problem) ? false : seen.add(p.path + p.problem)));
  }

  return { schema, validate };
}

module.exports = { createConfigSchema };
