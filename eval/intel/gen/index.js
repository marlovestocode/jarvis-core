'use strict';
// The scenario generator of the intelligence eval: seeded, deterministic, every scenario valid under ../schema.
//   rng, pick                          the seeded random source (rng.js)
//   memorySweep                        recall probes at several distances with distractors and interference (memory.js)
//   nearDuplicateSets, HAND_SETS       near-duplicate tool sets from the catalog and the audit T3 list (tools.js)
//   malformedInputs                    provider faults and unusable user inputs (tools.js)
//   longChain                          a task_run chain with injected tool faults (longrun.js)
//   GENERATED_ID                       matches the id of every generated scenario (mem.sweep.*, tools.malformed.*, longrun.chain.*) and of no hand-written one: the live smoke subset reads it
const { rng, pick } = require('./rng');
const { memorySweep } = require('./memory');
const { nearDuplicateSets, HAND_SETS, malformedInputs } = require('./tools');
const { longChain } = require('./longrun');

const GENERATED_ID = /\.(sweep|malformed|chain)\./;

module.exports = { rng, pick, memorySweep, nearDuplicateSets, HAND_SETS, malformedInputs, longChain, GENERATED_ID };
