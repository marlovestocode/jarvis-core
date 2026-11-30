'use strict';
// Reporter entry point for the intelligence eval: scored results become a versioned JSON report and a markdown summary, and a
// report can be diffed and gated against a stored baseline.
//   buildReport({ tier, env, results, seedSet, startedAt, finishedAt }) -> Report (shape in ./build.js)
//   toMarkdown(report, baseline?) -> string        diff(report, baseline) -> rows        gate(report, baseline, { tol, relTol }) -> { ok, failures }
//   writeReport(report, dir, baseline?) -> { json, md }: <dir>/<finishedAt, with : and . as ->-<tier>.json and .md (safe on Windows)
const fs = require('node:fs');
const path = require('node:path');
const { wilson } = require('./stats');
const { buildReport } = require('./build');
const { toMarkdown } = require('./markdown');
const { diff, gate } = require('./gate');

function writeReport(report, dir, baseline) {
  if (typeof report.finishedAt !== 'string' || !report.finishedAt) throw new TypeError('writeReport: the report needs a finishedAt timestamp to name its files');
  fs.mkdirSync(dir, { recursive: true });
  const stem = `${report.finishedAt.replace(/[:.]/g, '-')}-${report.tier}`;
  const json = path.join(dir, `${stem}.json`), md = path.join(dir, `${stem}.md`);
  fs.writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(md, toMarkdown(report, baseline));
  return { json, md };
}

module.exports = { wilson, buildReport, toMarkdown, diff, gate, writeReport };
