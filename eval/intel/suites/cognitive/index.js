'use strict';
// The cognitive suite (plan section 3.4, audit C1, C2 and C6): how well JARVIS reasons and reads, graded strictly.
//   core.js        COG-CTX-SCHED, COG-MULTITURN, COG-TOOLREAD, COG-PREMISE   scheduling from context, numbers from earlier turns, a tool result read and not guessed, a false premise
//   arithmetic.js  units.js  dates.js  physics.js  logic.js  reading.js       COG-DOMAIN: 5 dedicated rows in each of six domains (30), tag domain:<d>, each with `excludes`
//   paraphrase.js  COG-PARA-k                                                 five groups of three phrasings of one question, tags para:<group> and domain:<d>
//   imported.js    the 21 brain + fact rows (not gpu) of eval/questions.json            read at load time, regraded strictly, tag domain:imported-brain / domain:imported-fact
// Most rows are live-only. The det rows measure the pipeline and carry no domain tag: the grounding guard (cog.toolread-grounding) and the delivery of earlier turns
// (cog.multiturn-delivery). scenarios({ tier }) -> Scenario[]: the det list for tier 'det', the live list otherwise (every scenario whose tiers include 'live').
// The suite takes no seed: nothing in it is generated.
const core = require('./core');
const { arithmetic } = require('./arithmetic');
const { units } = require('./units');
const { dates } = require('./dates');
const { physics } = require('./physics');
const { logic } = require('./logic');
const { reading } = require('./reading');
const { paraphrases } = require('./paraphrase');
const { imported } = require('./imported');

function all() {
  return [
    ...core.schedule(), ...core.multiturn(), ...core.toolreadGrounding(), ...core.toolread(), ...core.premise(),
    ...arithmetic(), ...units(), ...dates(), ...physics(), ...logic(), ...reading(),
    ...paraphrases(),
    ...imported(),
  ];
}

function scenarios({ tier = 'det' } = {}) {
  return all().filter(s => s.tiers.includes(tier === 'det' ? 'det' : 'live'));
}

module.exports = { scenarios };
