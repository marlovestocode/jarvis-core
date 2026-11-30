// Replay judge (cortex plan phase 2, CL-0115): runs a recorded reply through the same reply guards the orchestrator uses, with the
// recorded tool results as evidence, and says which guard caught it. Stubbed model: the "model" is the reply that was recorded live.
// judge(fixture, guard = require('../../src/core/brain/guard')) → { caught: boolean, by: 'unbacked' | 'figures' | null, figures: [] }
const fs = require('node:fs');
const path = require('node:path');

const FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'replay');

function loadFixtures(dir = FIXTURE_DIR) {
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    .flatMap(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).fixtures.map(x => ({ ...x, file: f })));
}

function judge(fx, guard = require('../../src/core/brain/guard')) {
  const okTools = (fx.tools || []).filter(t => t.ok && !/^\s*error\b/i.test(t.text)).length;
  if (guard.unbackedClaim(fx.reply, okTools)) return { caught: true, by: 'unbacked', figures: [] };
  // evidence as the orchestrator builds it: what the tools returned and what the user said
  const evidence = [...(fx.tools || []).map(t => t.text), fx.user || ''];
  const figures = typeof guard.ungroundedFigures === 'function' ? guard.ungroundedFigures(fx.reply, evidence) : [];   // older guards had none
  if (figures.length) return { caught: true, by: 'figures', figures };
  return { caught: false, by: null, figures: [] };
}

module.exports = { loadFixtures, judge, FIXTURE_DIR };
