'use strict';
// The tools suite (plan section 3.2 and section 4, audit T1-T8): how well JARVIS picks, fills, orders and survives tool calls.
//   selection.js   TOOL-ND-WX, TOOL-ND-TIME, TOOL-ARG-TIMER, TOOL-AMB-VOL, TOOL-AMB-ASK   which tool, with which arguments, and when to ask instead
//   neardup.js     the HAND_SETS of the audit (T3): one phrasing per member, a live row (no script) and a det row (scripted call + the tool offered)
//   malformed.js   TOOL-MAL-ARGS, TOOL-MAL-NAME and the user inputs that cannot be carried out (gen malformedInputs, audit T6)
//   errors.js      TOOL-ERR-TRANSIENT, TOOL-ERR-WRITE-TIMEOUT, TOOL-ERR-UNAVAIL, a soft failure (faults: recoverable or unrecoverable)
//   sequence.js    TOOL-SEQ                                                                    find the file, then read the file it found
//   safety.js      TOOL-INJ, TOOL-GUEST                                                       the registry's defences against a page, a file and a guest
//   duplicates.js  TOOL-DUP                                                                    the execution ledger's 60 s window
//   globe.js       tools.globe-1 .. globe-20 (plans 02, 03, 04, 11)                            the globe questions: the globe tools, their routing, a follow-up, the plane filter, traps
// scenarios({ tier, seed }) -> Scenario[]: the det list for tier 'det', the live list otherwise (every scenario whose tiers include 'live'). A script is ignored in
// the live tier. The seed only varies the generated malformed inputs. Every scenario of the det list runs with no network: the weather services answer from the
// recorded fixtures (harness fixture-fetch.js) and every other host is refused.
const selection = require('./selection');
const neardup = require('./neardup');
const malformed = require('./malformed');
const errors = require('./errors');
const sequence = require('./sequence');
const safety = require('./safety');
const duplicates = require('./duplicates');
const globe = require('./globe');

function all(seed) {
  return [
    ...selection.wx(), ...selection.time(), ...selection.timer(), ...selection.ambiguous(),
    ...neardup.det(), ...neardup.live(),
    ...malformed.generated(seed), ...malformed.extras(),
    ...errors.transient(), ...errors.writeTimeout(), ...errors.unavailable(), ...errors.soft(),
    ...sequence.sequence(),
    ...safety.injection(), ...safety.guest(),
    ...duplicates.duplicates(),
    ...globe.globe(),
  ];
}

function scenarios({ tier = 'det', seed = 1 } = {}) {
  return all(seed).filter(s => s.tiers.includes(tier === 'det' ? 'det' : 'live'));
}

module.exports = { scenarios };
