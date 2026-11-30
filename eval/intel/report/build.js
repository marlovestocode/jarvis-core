'use strict';
// buildReport: scored ScenarioResults in, one versioned Report out. The Report is plain JSON, so it can be stored, diffed against a
// baseline later and re-read without the traces.
//
/**
 * @typedef {{value:number, n:number, k?:number, ci?:[number, number]}} MetricValue   k (successes) is present for rate metrics only;
 *   ci is a Wilson interval, added to rate metrics on the live tier only (a det run is deterministic, so it has no sampling error)
 * @typedef {{schemaVersion:number, tier:'det'|'live', env:Object, startedAt:string, finishedAt:string, seedSet:Array<number>,
 *   statusCounts:{pass:number, fail:number, 'expected-gap':number, 'gap-closed':number, error:number},
 *   metrics:Object<string, MetricValue>,
 *   perScenario?:Array<{id:string, suite:string, n:number, passes:number, passAll:boolean}>, flaky?:Array<{id:string, suite:string, passes:number, n:number}>,   live only (./stats.js trialStats)
 *   byTag:Object<string, Object<string, Object<string, MetricValue>>>,
 *   results:Array<Object>}} Report   byTag[prefix][value][metric]; a bare tag (no colon) goes under the prefix "_" and its own name
 */
const { SCHEMA_VERSION } = require('../schema');
const { aggregate } = require('../scoring/metrics');
const { wilson, trialStats } = require('./stats');

const STATUSES = ['pass', 'fail', 'expected-gap', 'gap-closed', 'error'];

const withCi = (metrics, tier) => Object.fromEntries(Object.entries(metrics).map(([name, m]) => [name, tier === 'live' && m.k !== undefined ? { ...m, ci: wilson(m.k, m.n) } : m]));

// "probe:update" is prefix probe, value update. Only the first colon splits, so a value may hold others.
const splitTag = tag => { const i = tag.indexOf(':'); return i < 0 ? ['_', tag] : [tag.slice(0, i), tag.slice(i + 1)]; };

function byTag(results, tier) {
  const groups = Object.create(null);      // no prototype, so a tag called "constructor" is just a tag
  for (const r of results) {
    for (const tag of new Set(r.tags || [])) {
      const [prefix, value] = splitTag(tag);
      ((groups[prefix] ||= Object.create(null))[value] ||= []).push(r);
    }
  }
  const out = {};
  for (const prefix of Object.keys(groups).sort()) {
    out[prefix] = {};
    for (const value of Object.keys(groups[prefix]).sort()) out[prefix][value] = withCi(aggregate(groups[prefix][value]), tier);
  }
  return out;
}

function buildReport({ tier, env, results, seedSet, startedAt, finishedAt }) {
  const statusCounts = Object.fromEntries(STATUSES.map(s => [s, 0]));
  for (const r of results) if (r.status in statusCounts) statusCounts[r.status]++;
  return {
    schemaVersion: SCHEMA_VERSION, tier, env, startedAt, finishedAt, seedSet, statusCounts,
    metrics: withCi(aggregate(results), tier), byTag: byTag(results, tier), ...(tier === 'live' ? trialStats(results) : {}), results,
  };
}

module.exports = { buildReport, STATUSES };
