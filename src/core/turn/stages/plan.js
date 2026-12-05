'use strict';
// Plan: the route for this turn (hints) and the skill groups in scope (picked). With live state one plan() call routes the turn (follow-up,
// pending confirm, voice, cooldown); without it, or when it throws, the plain route (router + group rules) does. Same result shape either way.
// Required: if even the plain route throws there is nothing to answer with, and the turn fails as it always did.
const { degraded } = require('../pipeline');

const lastOf = ctx => (ctx.fu?.kind === 'continue' ? ctx.fu.groups : ctx.recentGroups());

// the plain route: no live state (or its plan failed)
function plainRoute(ctx) {
  const { route, selectGroups, tools } = ctx.deps;
  const { fu, routeText, source } = ctx;
  const sel = ctx.globe?.selection ? { selection: true } : {};   // the selection captured at the start of the turn (orchestrator send): only the globe triggers read it
  let hints = route ? route(routeText, { source, ...sel }) : undefined;
  let picked = selectGroups && tools?.turn ? selectGroups(routeText, { lastGroups: lastOf(ctx), source, ...sel }) : null;
  if (tools?.turn && fu?.kind === 'continue' && fu.groups?.length && !picked?.some(id => id !== 'core')) picked = fu.groups;
  if (fu?.kind === 'continue' && hints?.tools === false) hints = { ...hints, tier: 'deep', tools: true, think: false, reason: 'follow-up' };
  return { hints, picked, avoidTools: null, notes: [] };
}

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'plan',
  deadlineMs: 200,   // sync rules
  required: true,
  fallback: () => ({ hints: undefined, picked: null, avoidTools: null, notes: [] }),   // only when the turn was stopped first: nothing is routed
  warn: 'Routing plan failed, using the plain route',
  run(ctx) {
    const { live, catalog, route, selectGroups, tools } = ctx.deps;
    if (!live) return plainRoute(ctx);
    let planned;
    try {
      planned = ctx.deps.fn.plan(ctx.routeText, ctx.snap, { source: ctx.source, lastGroups: lastOf(ctx), fu: ctx.fu, catalog, route, selection: !!ctx.globe?.selection, selectGroups: selectGroups && tools?.turn ? selectGroups : undefined });
    } catch (err) { return degraded(err?.message || err, plainRoute(ctx)); }
    if (!planned) return plainRoute(ctx);
    return { hints: planned.hints, picked: planned.picked, avoidTools: planned?.avoid?.tools || null, notes: planned?.notes || [] };
  },
};
