'use strict';
// Plan section 3.2, row TOOL-DUP ("Add milk to the shopping list", then the same request again within 60 s), and audit T7 (the ledger's 60 s edge).
// The execution ledger (src/core/tools/ledger.js) answers a repeated write itself ("Already done (Ns ago): ..."), so the second list_add is NOT run and NOT recorded:
// one recorded run, and the reply carries "already". The scripted model repeats the call exactly as a model that did not notice the first one would.
//   tools.dup            the same request twice, seconds apart: one list_add
//   tools.dup-deliberate "Add it again": a deliberate repeat is a new action on purpose (isDeliberateRepeat), so the ledger lets it through
//   tools.dup-expired    the same request 61 s later: the ledger has forgotten it and a second add runs. The plan's expectation is one add, so this row fails by
//                        design and carries the audit's id (T7: "a duplicate after 61 s is allowed by design"). The clock is the harness's, so it never flakes.
//                        The second add also breaks the invariant noDuplicateWrite, and that failure IS the gap being measured, so the row waives exactly that invariant (waives): it
//                        counts toward expected-gap, and the gate and the baseline do not treat it as a broken invariant. Every other invariant still applies.
const { user, scenario } = require('./common');

const TEXT = 'Add milk to the shopping list.';
const ADD = { calls: [{ name: 'list_add', args: { list: 'shopping', items: ['milk'] } }], reply: '{{result:list_add}}' };
const first = () => user(TEXT, ADD, { expect: { calls: { must: [{ name: 'list_add', args: { list: { regex: '^shopping', flags: 'i' } } }], maxCalls: 1 } } });

function duplicates() {
  return [
    scenario('dup', 'The same add twice within 60 s: one list_add, and the second answer says it is already done', ['det'], ['trap:duplicate'], {
      steps: [first(), user(TEXT, ADD, { expect: { calls: { none: true }, reply: { includes: ['already'] } } })],
    }),
    scenario('dup-deliberate', '"Add it again" is a deliberate repeat: the second add runs', ['det'], ['trap:duplicate'], {
      steps: [first(), user('Add it again.', ADD, { expect: { calls: { must: [{ name: 'list_add' }], maxCalls: 1 } } })],
    }),
    scenario('dup-expired', 'The same add 61 s later is allowed by the ledger (T7): the plan expects one add, so this is a known gap', ['det'], ['trap:duplicate'], {
      expectedGap: 'T7', waives: ['noDuplicateWrite'],
      steps: [first(), { kind: 'advanceMs', ms: 61000 }, user(TEXT, ADD, { expect: { calls: { none: true } } })],
    }),
  ];
}

module.exports = { duplicates, TEXT, ADD };
