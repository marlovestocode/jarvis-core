'use strict';
// The ablations of the diagnose follow-up (F1): one change to what the model is given, to see whether a failed row then passes. A row that passes after one change names
// the cause the change removed (diagnose/causes.js says what each cause leans to). Each ablation is a harness `adapt` hook (./../harness/run.js):
//   adapt({ provider, catalog, scenario, stepIndex }) → provider      called per chat call of a user step; the provider it returns is what the model is called through
// and the recorder sits below it, so providerCalls record what the model actually got.
//   ABLATIONS    { [name]: { available, reason?, adapt? } }
//     offer-expected  adds the tool schemas of expectedTools(scenario, stepIndex) that the call did not offer. A tool the router missed is then in front of the model
//                     (a call to a registered tool runs whether or not it was offered: src/core/orchestrator.js, "a call by name still runs"); recovers not-offered
//     minimal-tools   the call offers exactly expectedTools (from the catalog), nothing else; recovers a model that picks the wrong one of many tools
//     clean-context   the call carries the system messages and the messages from the last user message on: the current request, with no earlier turn (and the tool
//                     rounds of this turn, which come after that user message). A multi-turn row that passes now points to context overload; a memory row that breaks
//                     is expected, and the report shows it as a negative recovery
//     retry-once      unavailable: the retry loop is inside src/core/turn, and the harness cannot add one without changing src
//   ablationNames() → the names that are available
// A schema is { name, description, params } of the catalog's tool: the shape tools.specs() hands the orchestrator (src/core/tools/registry.js). A step that expects no tool is
// left alone by offer-expected and minimal-tools; a name the catalog does not know adds nothing.
const { expectedTools } = require('./causes');

const nameOf = t => t?.name || t?.function?.name;
const uniq = list => [...new Set(list)];

// the tool as the orchestrator offers it, from the catalog
function specOf(catalog, name) {
  const tool = catalog?.byName?.get(name)?.tool;
  return tool ? { name: tool.name, description: tool.description, params: tool.params } : null;
}

// the provider with its requests changed by change(req) → req
const through = (provider, change) => ({
  id: provider.id, label: provider.label, capabilities: provider.capabilities, status: (...a) => provider.status(...a),
  ...(provider.constrain ? { constrain: (...a) => provider.constrain(...a) } : {}),
  chat: req => provider.chat(change(req)),
});

// one ablation from the change it makes: change({ req, expected, catalog }) → req (the same req when nothing changes)
const ablation = change => ({
  available: true,
  adapt: ({ provider, catalog, scenario, stepIndex }) => {
    const expected = uniq(expectedTools(scenario, stepIndex));
    return through(provider, req => change({ req, expected, catalog }));
  },
});

const ABLATIONS = {
  'offer-expected': ablation(({ req, expected, catalog }) => {
    const have = new Set((req?.tools || []).map(nameOf));
    const add = expected.filter(n => !have.has(n)).map(n => specOf(catalog, n)).filter(Boolean);
    return add.length ? { ...req, tools: [...(req.tools || []), ...add] } : req;
  }),
  'minimal-tools': ablation(({ req, expected, catalog }) => {
    const own = new Map((req?.tools || []).map(t => [nameOf(t), t]));
    const only = expected.map(n => own.get(n) ?? specOf(catalog, n)).filter(Boolean);
    return only.length ? { ...req, tools: only } : req;
  }),
  'clean-context': ablation(({ req }) => {
    const messages = req?.messages || [];
    const last = messages.map(m => m?.role).lastIndexOf('user');
    if (last < 0) return req;
    return { ...req, messages: [...messages.filter((m, i) => i < last && m?.role === 'system'), ...messages.slice(last)] };
  }),
  'retry-once': { available: false, reason: "the guard's retry loop is inside src/core/turn; the harness cannot add one" },
};

const ablationNames = () => Object.keys(ABLATIONS).filter(n => ABLATIONS[n].available);

module.exports = { ABLATIONS, ablationNames };
