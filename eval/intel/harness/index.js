'use strict';
// The harness entry point: createHarness({ tier, providerFactory, seed }) → { run(scenario, { trial }) → Promise<{ trace, state }> }.
// providerFactory({ seed, groupOf, scenario, trial }) builds the provider of one run (a fresh one per run, so no script or call count leaks between
// scenarios); groupOf(toolName) answers from the run's catalog. For the det tier it defaults to the scripted model (T4); the live tier must pass one.
// Provider objects may have setStep(step, { scenario }); it is optional.
// Other options go to runScenario as they are (./run.js lists them). `adapt({ provider, catalog, scenario, stepIndex }) → provider` wraps the model of every user step, inside
// the call recording, so providerCalls show what the model was really given (the diagnose ablations, ../diagnose/ablations.js). Without it a run is exactly what it always was.
const { createScriptedModel } = require('../models/scripted');
const { runScenario } = require('./run');
const { buildCore } = require('./core');
const { envInfo } = require('./env');

function createHarness({ tier = 'det', providerFactory, seed = 1, ...options } = {}) {
  const factory = providerFactory || (tier === 'det' ? ({ seed: s, groupOf }) => createScriptedModel({ seed: s, groupOf }) : null);
  if (!factory) throw new Error(`the ${tier} tier needs a providerFactory`);
  return { tier, seed, run: (scenario, { trial = 0 } = {}) => runScenario({ scenario, provider: factory, tier, trial, seed, ...options }) };
}

module.exports = { createHarness, runScenario, buildCore, envInfo };
