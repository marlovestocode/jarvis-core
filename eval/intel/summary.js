'use strict';
// The cause summary (F2): one table that puts the two kinds of evidence side by side, per cause of the taxonomy (./diagnose/causes.js): how many of OUR failing scenarios have it (diagnose, F1),
// how many of the owner's REAL flagged turns have it (replay --offline), and how many of those real turns still fail on today's JARVIS (replay --rerun).
//   summarize({ diagnose, offline, rerun }) -> { rows: { cause, lean, synthetic, real, realStill }[], inputs: { diagnose, offline, rerun } }
//   toSummaryMarkdown(summary) -> string
// Each input is the report object of its run (DiagnoseReport, OfflineReport, RerunReport) or absent; an absent input counts 0 everywhere and is named in the markdown. Only counts are read:
// diagnose.byCause[cause].count + diagnose.byCauseDet[cause].count (a row with det-sourced scenarios also has syntheticDet: they are pipeline faults, whatever the lean of the cause), offline.byCause[cause],
// rerun.byCauseTurns[cause] (DISTINCT turns that used no memory and still fail in at least one trial: units match `real`, which counts turns). A cause with no count anywhere has no row. Rows are
// sorted by synthetic + real, largest first, a tie going to the earlier cause of CAUSES. Nothing in a summary is chat text, so it is safe to print.
const { CAUSES } = require('./diagnose/causes');

const num = v => (Number.isFinite(v) && v > 0 ? v : 0);

function summarize({ diagnose, offline, rerun } = {}) {
  const rows = CAUSES.map((c, order) => ({
    cause: c.id, lean: c.lean, order,
    synthetic: num(diagnose?.byCause?.[c.id]?.count) + num(diagnose?.byCauseDet?.[c.id]?.count), ...(num(diagnose?.byCauseDet?.[c.id]?.count) ? { syntheticDet: num(diagnose.byCauseDet[c.id].count) } : {}),
    real: num(offline?.byCause?.[c.id]), realStill: num(rerun?.byCauseTurns?.[c.id]),
  })).filter(r => r.synthetic || r.real || r.realStill)
    .sort((a, b) => (b.synthetic + b.real) - (a.synthetic + a.real) || a.order - b.order)
    .map(({ order, ...r }) => r);
  return { rows, inputs: { diagnose: !!diagnose, offline: !!offline, rerun: !!rerun } };
}

function toSummaryMarkdown(summary) {
  const absent = Object.entries(summary.inputs).filter(([, there]) => !there).map(([name]) => name);
  const lines = ['# Cause summary (F1 and F2)', '',
    'Per cause: **synthetic** = our failing scenarios with that cause (diagnose), **real** = the owner\'s flagged turns (replay --offline), **real, still failing (any trial)** = those turns that still fail in at least one trial on today\'s JARVIS (replay --rerun, turns that used no memory; a turn counts once, whatever the number of trials). **synthetic** includes the scenarios whose cause came from the det cross-check (a pipeline fault, shown as "via det"). Counts only.', ''];
  if (absent.length) lines.push(`Not given: ${absent.join(', ')} (counted as 0).`, '');
  if (!summary.rows.length) return `${lines.join('\n')}\nNo cause has a count.\n`;
  lines.push('| cause | lean | synthetic | real | real, still failing (any trial) |', '|---|---|---|---|---|', ...summary.rows.map(r => `| ${r.cause} | ${r.lean} | ${r.synthetic}${r.syntheticDet ? ` (${r.syntheticDet} via det: pipeline)` : ''} | ${r.real} | ${r.realStill} |`));
  return `${lines.join('\n')}\n`;
}

module.exports = { summarize, toSummaryMarkdown };
