'use strict';
// Scoring entry point for the intelligence eval: one recorded Trace plus its Scenario become one ScenarioResult.
//   scoreScenario(scenario, trace, state) → ScenarioResult (shape in ../schema/types.js)
// state is { tasks, facts } read from the data dir after the scenario; it is what the state expectations are checked against.
// Status: error when the harness failed; fail when a check or an invariant failed and the scenario carries no expectedGap; expected-gap when one failed and it carries an
// expectedGap (a known audit finding); gap-closed when everything passed although it carries one; pass otherwise.
// waives: an invariant the scenario names as the gap it measures (schema: only with expectedGap). Its failure is kept on the result as `waived: true`, counts toward expected-gap like a
// failed check, and never makes the row fail. A waiver whose invariant passed on a gap-closed row is reported as `unusedWaiver: true` (the waiver can go). Any other invariant
// failure makes a row without an expectedGap `fail`, as before; on a gap row it is not the gap, and the gate fails it (a waived failure is the only one the gate lets through).
const { checkTurn } = require('./checks');
const { checkInvariants } = require('./invariants');
const { scenarioCounts } = require('./metrics');

function scoreScenario(scenario, trace, state) {
  const checks = [];
  if (!trace.error) {
    scenario.steps.forEach((step, i) => {
      if (step.kind !== 'user' || !step.expect) return;
      const turn = trace.turns.find(t => t.stepIndex === i);
      if (turn) checks.push(...checkTurn(step.expect, turn, { scenario, stepIndex: i, state }));
      else checks.push({ step: i, check: 'turn', ok: false, detail: 'no turn recorded' });
    });
  }
  const waives = new Set(scenario.expectedGap ? scenario.waives || [] : []);
  const invariants = checkInvariants(trace, scenario).map(i => (!i.ok && waives.has(i.name) ? { ...i, waived: true } : i));
  const failed = checks.some(c => !c.ok) || invariants.some(i => !i.ok);
  const status = trace.error ? 'error' : failed ? (scenario.expectedGap ? 'expected-gap' : 'fail') : scenario.expectedGap ? 'gap-closed' : 'pass';
  return {
    id: scenario.id, suite: scenario.suite, tier: trace.tier, trial: trace.trial, tags: scenario.tags || [], expectedGap: scenario.expectedGap || null,
    status, checks, invariants, ...(status === 'gap-closed' && waives.size ? { unusedWaiver: true } : {}), counts: trace.error ? {} : scenarioCounts(scenario, trace, checks, state),
  };
}

module.exports = { scoreScenario };
