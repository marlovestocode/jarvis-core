'use strict';
// A plugin manifest: the one description of how a part (StockMan, a skill group with its own store) joins jarvis, so the composition root
// in main.js lists plugins instead of hand-wiring each one. Declarative where it can be (names), functions where it must run (ctx in).
//   id          'stockman'                     lowercase, unique
//   tools       ['stockman_status', ...]       the tool names its skill group offers (checked against the real catalog in a test)
//   groups      ['stockman']                   the skill group ids it supplies
//   events      ['stockman']                   the bus event types it publishes
//   remotePolicy ['stockman_status', ...]      the subset of `tools` the hand-kept REMOTE_TOOLS (tools/registry.js) already allows over remote
//                                              chat. DESCRIBES, never grants or derives: the allowlist stays hand-kept, and a test pins that
//                                              this list equals what the allowlist holds for these tools.
//   create(ctx)                                 build the instance(s) and put them on ctx; runs where the old hand wiring ran
//   catalog(ctx) -> object                      the dependencies the skill groups take (merged into defaultCatalog's options)
//   bootStage   { stage, run(ctx) }            one boot stage (the same shape the boot list uses)
//   routes      { bridge, build(ctx) }         what the bridge gets under the option name `bridge` (null = no route)
//   health(ctx) -> any                          a status snapshot, never throws
//   start(ctx)                                  second phase, after the services it needs exist (alerts, proactive)
//   stop(ctx)                                   shutdown hook
const KEYS = ['id', 'tools', 'groups', 'events', 'remotePolicy', 'create', 'catalog', 'bootStage', 'routes', 'health', 'start', 'stop'];
const ID = /^[a-z][a-z0-9-]*$/;
const NAME = /^[a-z][a-z0-9_]*$/;
const isFn = f => typeof f === 'function';
const strings = (v, re) => Array.isArray(v) && v.every(x => typeof x === 'string' && re.test(x)) && new Set(v).size === v.length;

// -> a list of plain-words problems; empty means valid
function validateManifest(m) {
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return ['a plugin manifest must be an object'];
  const out = [];
  for (const k of Object.keys(m)) if (!KEYS.includes(k)) out.push(`unknown field ${k}`);
  if (typeof m.id !== 'string' || !ID.test(m.id)) out.push('id must be lowercase letters, digits and dashes');
  for (const k of ['tools', 'remotePolicy']) if (m[k] !== undefined && !strings(m[k], NAME)) out.push(`${k} must be a list of unique tool names`);
  for (const k of ['groups', 'events']) if (m[k] !== undefined && !strings(m[k], ID)) out.push(`${k} must be a list of unique ids`);
  if (m.remotePolicy && m.tools && !m.remotePolicy.every(n => m.tools.includes(n))) out.push('remotePolicy may only name tools of this plugin');
  if (m.remotePolicy?.length && !m.tools) out.push('remotePolicy needs tools');
  for (const k of ['create', 'catalog', 'health', 'start', 'stop']) if (m[k] !== undefined && !isFn(m[k])) out.push(`${k} must be a function`);
  if (m.bootStage !== undefined && m.bootStage !== null && !(typeof m.bootStage.stage === 'string' && m.bootStage.stage && isFn(m.bootStage.run))) out.push('bootStage must be { stage, run }');
  if (m.routes !== undefined && m.routes !== null && !(typeof m.routes.bridge === 'string' && m.routes.bridge && isFn(m.routes.build))) out.push('routes must be { bridge, build }');
  return out;
}

module.exports = { validateManifest, KEYS };
