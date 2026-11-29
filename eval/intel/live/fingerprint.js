'use strict';
// The fingerprint of a live trial: what a recorded result is a result OF, so a rerun never reports a trial of an older scenario or older code as this run's (the resume file, ./resume.js).
//   scenario   a hash of the scenario's JSON (key order does not matter), so an edited step, expectation or tag makes the old trial foreign
//   gitSha     HEAD of the working directory (null when git is missing)
//   dirty      whether `git status --porcelain` is non-empty; tree is a hash of that status and of `git diff HEAD`, so an edit made after the trial is told apart from the tree that
//              was already dirty then (null when clean). A dirty tree that is edited again is a different tree: its trials are redone
// gitState() reads git once; runLive and the CLI take it as a seam (tests pass a fixed one). foreignReason says why a recorded fingerprint does not match the current one.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { envInfo, stableJson } = require('../harness/env');

const hash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
const git = args => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });

function gitState() {
  const gitSha = envInfo().gitSha;
  if (!gitSha) return { gitSha: null, dirty: false, tree: null };
  try {
    const status = git(['status', '--porcelain']);
    return status.trim() ? { gitSha, dirty: true, tree: hash(`${status}\0${git(['diff', 'HEAD'])}`) } : { gitSha, dirty: false, tree: null };
  } catch {
    // git is there but would not say: the tree cannot be vouched for, so it matches nothing recorded before or after (a unique tree)
    return { gitSha, dirty: true, tree: `unreadable-${process.pid}-${Date.now()}` };
  }
}

const fingerprint = (scenario, state) => ({ scenario: hash(stableJson(scenario)), gitSha: state.gitSha ?? null, dirty: state.dirty === true, tree: state.tree ?? null });

// null when the recorded fingerprint is the current one; otherwise 'unrecorded' (a line from before fingerprints), 'scenario' or 'code'
function foreignReason(recorded, current) {
  if (!recorded || typeof recorded !== 'object') return 'unrecorded';
  if (recorded.scenario !== current.scenario) return 'scenario';
  return recorded.gitSha === current.gitSha && recorded.dirty === current.dirty && (recorded.tree ?? null) === current.tree ? null : 'code';
}

module.exports = { gitState, fingerprint, foreignReason };
