'use strict';
// Scoring entry point for the intelligence eval: one recorded Trace plus its Scenario become one ScenarioResult.
//   scoreScenario(scenario, trace, state) → ScenarioResult (shape in ../schema/types.js)
// state is { tasks, facts } read from the data dir after the scenario; it is what the state expectations are checked against.
// Status: error when the harness failed; fail when a check or an invariant failed; expected-gap when it failed but the scenario
// carries an expectedGap (a known audit finding); gap-closed when it passed although it carries one; pass otherwise.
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
  const invariants = checkInvariants(trace, scenario);
  const failed = checks.some(c => !c.ok) || invariants.some(i => !i.ok);
  const status = trace.error ? 'error' : failed ? (scenario.expectedGap ? 'expected-gap' : 'fail') : scenario.expectedGap ? 'gap-closed' : 'pass';
  return {
    id: scenario.id, suite: scenario.suite, tier: trace.tier, trial: trace.trial, tags: scenario.tags || [], expectedGap: scenario.expectedGap || null,
    status, checks, invariants, counts: trace.error ? {} : scenarioCounts(scenario, trace, checks, state),
  };
}

module.exports = { scoreScenario };
