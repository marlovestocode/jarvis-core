'use strict';
// The diagnose follow-up (F1): why did the live model fail, and which change recovers it? runDiagnose (./run.js) re-runs failed live scenarios in a control arm and in ablation arms,
// ./causes.js names each failure's cause, ./ablations.js holds the arms, ./report.js writes the result. The CLI is `node eval/intel/cli.js diagnose` (README, "Diagnose (F1)").
const { runDiagnose } = require('./run');
const { toDiagnoseMarkdown, writeDiagnose } = require('./report');
const { CAUSES, attribute, expectedTools } = require('./causes');
const { ABLATIONS, ablationNames } = require('./ablations');

module.exports = { runDiagnose, toDiagnoseMarkdown, writeDiagnose, CAUSES, attribute, expectedTools, ABLATIONS, ablationNames };
