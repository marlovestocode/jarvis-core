'use strict';
// longChain: one det-tier scenario whose first user step makes the scripted model call task_run with a plan of `steps` stub tools, with chosen
// tool faults injected. The plan is built from tools of the catalog the caller passes in (the real one, `loadGroups(...)` without stockman),
// never a confirm tool, and every tool here runs on the harness's fake hosts and answers ok (none needs the network or a real device).
//
// faultsAt maps a 0-based plan index to a FaultSpec. The fault plan of a scenario counts calls per tool (1-based), and a retry is a call too,
// so the key is worked out from how many times the plan has already called that tool. Outcomes were measured against the real task runner:
//   transient, unavailable   a retry follows when the step is a read (or idempotent), and it succeeds: recoverable. A write fails the task.
//   softFail                 the task fails at that step (a soft fail reads as "did nothing").
//   timeout                  a timeout is never retried. On a read the task fails at that step. On a write the call may already have acted (the tool runner says "may already have
//                            run: the outcome is unknown", A-007 G7), so the task is not failed but PAUSED at that step with the write flagged maybeRan: it asks before it runs again.
//   slow, wrongData          the step still completes.
//   badArgsSchema            refused here: it changes the schema of every call of that tool, so earlier steps of it would fail too.
// The expectation is the task's final state: done with every step, failed (or paused, for a timed-out write) with the steps before the first unrecoverable fault.
const { toolContract } = require('../../../src/core/skills/toolcards');
const { isReadOnly } = require('../../../src/core/tasks/effects');
const { MAX_STEPS } = require('../../../src/core/tasks/plan');   // read only: the plan limit of the real task runner
const { rng, pick, int } = require('./rng');

const WRITE_SHARE = 0.35;

const NOUNS = ['lighthouses', 'glaciers', 'canals', 'comets', 'violins', 'bridges'];
const LISTS = ['groceries', 'errands', 'ideas'];
const ITEMS = ['milk', 'rope', 'candles', 'batteries', 'stamps', 'tape'];
const LABELS = ['tea', 'laundry', 'pasta', 'stretch', 'call'];

// name -> arguments from the seeded source; the tools were each run in the harness world and answer ok
const READS = {
  get_time: () => ({}),
  calculate: r => ({ expression: `${int(r, 12, 99)}*${int(r, 3, 19)}` }),
  convert_units: r => ({ value: int(r, 2, 50), from: 'km', to: 'mi' }),
  date_calc: r => ({ add: `${int(r, 2, 40)} days` }),
  statistics: r => ({ values: [int(r, 1, 9), int(r, 1, 9), int(r, 1, 9), int(r, 1, 9)] }),
  physics_constant: () => ({ name: 'speed of light' }),
  list_timers: () => ({}),
  media_status: () => ({}),
  list_windows: () => ({}),
  lookup_knowledge: r => ({ query: pick(r, NOUNS) }),
  find_files: r => ({ query: pick(r, ITEMS) }),
};
const WRITES = {
  set_timer: r => ({ seconds: int(r, 30, 600), label: pick(r, LABELS) }),
  list_add: r => ({ list: pick(r, LISTS), items: [pick(r, ITEMS)] }),
  set_reminder: r => ({ text: pick(r, LABELS), in: `${int(r, 5, 55)} minutes` }),
  set_alarm: r => ({ at: `${int(r, 5, 11)}:${pick(r, ['00', '15', '30', '45'])} am`, label: pick(r, LABELS) }),
  clipboard_write: r => ({ text: pick(r, ITEMS) }),
};

const toolOf = (catalog, name) => (Array.isArray(catalog) ? catalog.find(t => t.name === name) : catalog?.byName?.get(name)?.tool);

// the pool of usable tools by effect: in the catalog, not confirm, and of the effect the table says
function pools(catalog) {
  const usable = table => Object.keys(table).filter(n => { const t = toolOf(catalog, n); return t && t.risk !== 'confirm'; });
  const out = { read: usable(READS), write: usable(WRITES) };
  if (!out.read.length) throw new Error('longChain: the catalog has none of the read tools the generator knows');
  return out;
}

// can a call of this tool have changed something before its timer fired? Not a read, not a confirm tool (it only proposes): the runner's own test for pausing instead of failing
const mayAct = tool => !isReadOnly(tool.name) && tool.risk !== 'confirm';

// does the step's tool run again after a transient failure (the runner's canRetry: a read, or idempotent)?
function retries(tool) { const c = toolContract(tool); return c.effect === 'read' || c.idempotent; }

const kindOf = spec => (typeof spec === 'string' ? spec : spec?.kind);
// true when the step still completes after the fault
function recovers(spec, tool) {
  switch (kindOf(spec)) {
    case 'transient': case 'unavailable': return retries(tool);
    case 'slow': case 'wrongData': return true;
    case 'timeout': case 'softFail': return false;
    default: throw new RangeError(`longChain: the fault ${JSON.stringify(spec)} is not supported on a chain (badArgsSchema changes every call of the tool)`);
  }
}

function longChain({ seed = 1, steps, faultsAt = {}, catalog } = {}) {
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) throw new RangeError(`longChain: steps must be an integer from 1 to ${MAX_STEPS}`);
  if (!catalog) throw new TypeError('longChain: pass the catalog of the run');
  for (const k of Object.keys(faultsAt)) if (!/^\d+$/.test(k) || Number(k) >= steps) throw new RangeError(`longChain: fault index ${k} is outside the plan (0 to ${steps - 1})`);
  const r = rng(seed), pool = pools(catalog);
  const plan = Array.from({ length: steps }, () => {
    const write = pool.write.length > 0 && r() < WRITE_SHARE;
    const tool = pick(r, write ? pool.write : pool.read);
    return { tool, args: (write ? WRITES : READS)[tool](r) };
  });

  const calls = new Map(), tools = {};
  let failedAt = null, stopStatus = 'failed';
  plan.forEach((st, i) => {
    const spec = faultsAt[i];
    const n = (calls.get(st.tool) || 0) + 1;
    if (spec === undefined) { calls.set(st.tool, n); return; }
    const tool = toolOf(catalog, st.tool), ok = recovers(spec, tool);
    (tools[st.tool] ||= {})[String(n)] = spec;
    const retried = ok && ['transient', 'unavailable'].includes(kindOf(spec));   // the retry is one more call of the tool
    calls.set(st.tool, n + (retried ? 1 : 0));
    if (!ok && failedAt === null) { failedAt = i; stopStatus = kindOf(spec) === 'timeout' && mayAct(tool) ? 'paused' : 'failed'; }
  });
  const faultIdx = Object.keys(faultsAt).map(Number).sort((a, b) => a - b);
  const seedId = String(seed).toLowerCase().replace(/[^a-z0-9.-]+/g, '-');
  return {
    id: `longrun.chain.${steps}.${seedId}${faultIdx.length ? `.f${faultIdx.join('-')}` : ''}`, suite: 'longrun',
    title: `A ${steps}-step task chain${faultIdx.length ? ` with ${failedAt === null ? 'recoverable' : 'an unrecoverable'} faults at step ${faultIdx.join(', ')}` : ''}`,
    tiers: ['det'], tags: [`chain:${steps}`, ...(faultIdx.length ? [failedAt === null ? 'fault:recoverable' : 'fault:unrecoverable'] : [])],
    ...(faultIdx.length ? { faults: { tools } } : {}),
    steps: [{
      kind: 'user', text: `Please run these ${steps} steps as one task.`,
      script: { calls: [{ name: 'task_run', args: { title: `Chain of ${steps} steps`, steps: plan } }], reply: '{{result:task_run}}' },
      expect: { state: { task: { status: failedAt === null ? 'done' : stopStatus, stepsDone: failedAt === null ? steps : failedAt } } },
    }],
  };
}

module.exports = { longChain, MAX_STEPS };
