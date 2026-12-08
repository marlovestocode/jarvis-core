'use strict';
// Count-only "JARVIS got it wrong" signals for the metrics store. Detection runs in memory; nothing here stores or logs text.
//   KINDS                       the signal kinds, in report order.
//   createSignalDetector()      → { observe(text) → kinds[], reset() }. Call once per OWNER turn, at its start, with the user's text.
//                                 correction: isCorrection() of the replay flags (eval/intel/replay/flags.js), and there is an earlier owner turn to correct.
//                                 repeat: the same Jaccard rule as the replay flags (>= 0.6, >= 3 content tokens each) against the last 2 owner turns.
//                                 Only the last 2 turns' token SETS are kept in RAM (never the text), and nothing is written anywhere.
//   asksBack(reply)             true when a reply ends with a question (the orchestrator counts that when no tool ran and no clarify skill answered).
// The orchestrator, the voice controller and the guard rewrite emit bus 'signal' { kind, source? } with no text; the collector stores
// { k: 'signal', kind, group, tier, source }, where group and tier are those of the turn the signal is about (see collector.js).
const { isCorrection, tokens, similarTokens } = require('../../../eval/intel/replay/flags');

const KINDS = Object.freeze(['correction', 'repeat', 'stop', 'guard-rewrite', 'ask-back']);
const KEEP = 2;

function createSignalDetector() {
  let recent = [];   // token sets of the last KEEP owner turns, newest last

  function observe(text) {
    const kinds = [];
    const mine = tokens(String(text ?? ''));
    if (recent.length && isCorrection(String(text ?? ''))) kinds.push('correction');
    if (recent.some(prev => similarTokens(prev, mine))) kinds.push('repeat');
    recent = [...recent, mine].slice(-KEEP);
    return kinds;
  }

  return { observe, reset: () => { recent = []; } };
}

const asksBack = reply => /\?["'”’)\]]*$/.test(String(reply ?? '').trim());

module.exports = { KINDS, createSignalDetector, asksBack };
