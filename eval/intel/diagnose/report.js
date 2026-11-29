'use strict';
// The report of a diagnose run (F1): markdown for a person and JSON for a program, from the DiagnoseReport of ./run.js.
//   toDiagnoseMarkdown(report) -> string   ids, causes, counts and rates only: no model reply and no scenario text, so it is safe to print
//   writeDiagnose(report, outDir) -> { json, md }   <outDir>/<finishedAt, with : and . as ->-diagnose.json and .md (safe on Windows)
// The JSON is the report itself (its evidence holds tool and check names, never reply text).
const fs = require('node:fs');
const path = require('node:path');
const { CAUSES } = require('./causes');

const pct = x => `${(x * 100).toFixed(0)}%`;
const signed = n => (n > 0 ? `+${n}` : String(n));
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n');
const list = (title, ids) => (ids.length ? [`## ${title}`, '', ...ids.map(id => `- ${id}`), ''] : []);

function toDiagnoseMarkdown(report) {
  const out = ['# Diagnose (F1)', ''];
  const model = report.env?.model ? `model ${report.env.model}, ` : '';
  out.push(`${model}seed ${report.seed}, ${report.trials} trial${report.trials === 1 ? '' : 's'} per arm. ${report.complete ? 'Complete.' : `NOT complete${report.stopped ? `: ${report.stopped}` : ''}: run the same command again to resume.`}`, '');
  out.push(`Failed rows: ${report.failed.length}. Diagnosed: ${Object.keys(report.byScenario).length}. Not reproduced: ${report.notReproduced.length}. Unknown ids: ${report.unknown.length}. Error rows (not diagnosed): ${report.errors.length}.`, '');
  const attributed = Object.keys(report.byScenario).sort();
  if (attributed.length) {
    out.push('## Causes', '', table(['cause', 'lean', 'scenarios', 'share'], CAUSES.filter(c => report.byCause?.[c.id]).map(c => [c.id, c.lean, report.byCause[c.id].count, pct(report.byCause[c.id].share)])), '');
    const viaDet = CAUSES.filter(c => report.byCauseDet?.[c.id]);
    if (viaDet.length) out.push('## Causes found by the det cross-check', '', 'These failed on the scripted model too, so the fault is in the pipeline whatever the cause says (lean pipeline).', '', table(['cause', 'lean', 'scenarios', 'share'], viaDet.map(c => [c.id, 'pipeline', report.byCauseDet[c.id].count, pct(report.byCauseDet[c.id].share)])), '');
    const arms = report.ablations || [];
    if (arms.length) {
      out.push('## Ablations', '', 'recovered = scenarios whose arm passed more trials than the control, out of the scenarios diagnosed. net delta = passes gained or lost over all of them (a negative one is a harm, not hidden).', '');
      out.push(table(['ablation', 'recovered', 'of', 'rate', '95% CI', 'net delta'], arms.map(a => {
        const r = report.byAblation[a];
        return [a, r.recovered, r.of, pct(r.rate), `${pct(r.ci[0])} to ${pct(r.ci[1])}`, signed(r.netDelta)];
      })), '');
    }
    out.push('## Scenarios', '');
    out.push(table(['id', 'det', 'cause', 'lean', 'control', ...arms], attributed.map(id => {
      const s = report.byScenario[id];
      return [id, report.det?.[id] ?? 'n/a', `${s.cause}${s.causeFrom === 'det' ? ' (det)' : ''}`, s.lean, `${s.control.passes}/${s.control.n}`, ...arms.map(a => (s.arms[a] ? `${s.arms[a].passes}/${s.arms[a].n} (${signed(s.arms[a].delta)})` : '-'))];
    })), '');
  }
  out.push(...list('Not reproduced (the control arm passed every trial)', report.notReproduced));
  out.push(...list('Unknown ids (no suite defines them any more)', report.unknown));
  out.push(...list('Error rows (out of scope)', report.errors));
  if (report.unavailable?.length) out.push('## Unavailable ablations', '', ...report.unavailable.map(u => `- ${u.name}: ${u.reason}`), '');
  return `${out.join('\n').trimEnd()}\n`;
}

function writeDiagnose(report, outDir) {
  if (typeof report.finishedAt !== 'string' || !report.finishedAt) throw new TypeError('writeDiagnose: the report needs a finishedAt timestamp to name its files');
  fs.mkdirSync(outDir, { recursive: true });
  const stem = `${report.finishedAt.replace(/[:.]/g, '-')}-diagnose`;
  const json = path.join(outDir, `${stem}.json`), md = path.join(outDir, `${stem}.md`);
  fs.writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(md, toDiagnoseMarkdown(report));
  return { json, md };
}

module.exports = { toDiagnoseMarkdown, writeDiagnose };
