'use strict';
// envInfo({ model, modelDigest, config }) → Env (shape in ../schema/types.js): what a result needs to be compared with another run.
// gitSha is `git rev-parse HEAD` of the working directory (null when git is missing or fails; read once per process), and
// configHash is the first 12 hex characters of the sha256 of the config as stable JSON (keys sorted, so order never matters).
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { SCHEMA_VERSION } = require('../schema');

let gitSha;   // undefined = not read yet
function readGitSha() {
  if (gitSha !== undefined) return gitSha;
  try {
    const out = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).trim();
    gitSha = /^[0-9a-f]{40}$/i.test(out) ? out.toLowerCase() : null;
  } catch { gitSha = null; }
  return gitSha;
}

function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

function envInfo({ model = null, modelDigest = null, config = null } = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    gitSha: readGitSha(),
    model: model ?? null,
    modelDigest: modelDigest ?? null,
    configHash: config === null || config === undefined ? null : crypto.createHash('sha256').update(stableJson(config)).digest('hex').slice(0, 12),
    node: process.version,
  };
}

module.exports = { envInfo, stableJson };
