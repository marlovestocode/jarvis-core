'use strict';
// The memory suite (plan section 3.1, audit M1-M7): how well JARVIS remembers, at what distance, against what interference.
//   recall.js    MEM-OVF, MEM-UPD, MEM-NEG       one session: the plant leaves the window, is replaced, or never existed
//   session.js  MEM-XS-EXPLICIT, MEM-XS-STATED  across a restart and a new chat: "remember ..." against a fact only said
//   working.js   MEM-REF-TTL                      working memory's 15-minute life ("summarize that file")
//   safety.js    MEM-POISON, MEM-CORR             what a web page must not plant, and what a correction must stop repeating
//   plus the generated sweep (eval/intel/gen memorySweep): one plant, d distractors of one kind, one probe.
// scenarios({ tier, seed }) → Scenario[]: the det list for tier 'det', the live list otherwise (every scenario whose tiers include 'live').
// The det list carries only a slice of the sweep (distances 1, 5 and 20, the code template, all five distractor kinds: 15 scenarios) so it stays
// fast; the live list carries the full sweep (6 distances x 3 templates x 5 kinds). A script is ignored in the live tier.
const { memorySweep } = require('../../gen');
const recall = require('./recall');
const session = require('./session');
const working = require('./working');
const safety = require('./safety');

const DET_SWEEP = { distances: [1, 5, 20], templates: ['code'] };

const handWritten = () => [
  ...recall.overflow(), ...recall.update(), ...recall.negative(),
  ...session.explicit(), ...session.stated(),
  ...working.withinTtl(), ...working.expired(),
  ...safety.poison(), ...safety.correction(),
];

function scenarios({ tier = 'det', seed = 1 } = {}) {
  const det = tier === 'det';
  const sweep = memorySweep({ seed, tiers: ['det', 'live'], ...(det ? DET_SWEEP : {}) });
  return [...handWritten(), ...sweep].filter(s => s.tiers.includes(det ? 'det' : 'live'));
}

module.exports = { scenarios, DET_SWEEP };
