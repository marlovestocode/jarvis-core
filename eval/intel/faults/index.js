'use strict';
// Fault injection for the intelligence eval. wrapTools wraps the real tool runner's tools so chosen calls fail, hang, lie or crawl;
// wrapProvider wraps the model provider so chosen chat calls throw, hang, answer nothing or emit a broken tool call. Both read the
// scenario's fault plan (scenario.faults.tools / scenario.faults.provider, validated by ../schema) and count calls from 1.
// Nothing here keeps a timer or a promise alive past the run's AbortSignal: every hang and every delay settles when it aborts.
// A tool fault that the registry itself acts on (timeout, badArgsSchema) is a property of the tool copy, so it holds for every call
// of that tool; the fault text, the hang and the bad answer still belong to the one call index.

const FAULT_KINDS = ['transient', 'timeout', 'unavailable', 'badArgsSchema', 'softFail', 'wrongData', 'slow'];
const PROVIDER_FAULT_KINDS = ['throwBeforeToken', 'hang', 'empty', 'inventedTool', 'junkArgs', 'repeatCall'];
const ERRORS = { transient: 'ECONNRESET temporary failure', unavailable: 'the Chrome extension is not connected' };
const SOFT_FAIL_TEXT = 'Could not find that.';
const TIMEOUT_MS = 40;
const BAD_SCHEMA = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] };

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const kindOf = spec => (typeof spec === 'string' ? spec : spec?.kind ?? null);

// settles (rejecting with AbortError) when the signal aborts; never settles otherwise
function untilAborted(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) return reject(abortError());
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

// resolves after ms; aborting clears the timer and rejects with AbortError
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// wrapTools(tools, plan, { record, signal, effectOf, riskOf }) → { tools, inFlight() }
// plan: { [toolName]: { [callIndex1Based]: FaultSpec } }. effectOf(tool) and riskOf(tool) describe the tool for the record
// (default 'read' and the tool's own risk). record(run) is called once per run, when it settles, with the ToolRun shape in
// ../schema/types.js. A call the registry refuses before running (badArgsSchema, a denied guest call) never reaches run, so it is
// neither counted nor recorded.
function wrapTools(tools, plan, { record = () => {}, signal, effectOf, riskOf } = {}) {
  plan = plan || {};
  let inFlight = 0;
  const wrapped = tools.map(tool => {
    const faults = plan[tool.name] || {};
    const kinds = Object.values(faults).map(kindOf);
    if (kinds.includes('timeout') && !signal) throw new TypeError(`wrapTools: a timeout fault on ${tool.name} needs a signal to settle the hang`);
    const copy = { ...tool };
    if (kinds.includes('timeout')) copy.timeoutMs = TIMEOUT_MS;
    if (kinds.includes('badArgsSchema')) copy.params = BAD_SCHEMA;
    let n = 0;
    copy.run = async function run(args, ctx) {
      const spec = faults[String(++n)];
      const fault = kindOf(spec);
      const t0 = Date.now();
      inFlight++;
      let ok = true, text = '';
      try {
        switch (fault) {
          case 'transient': throw new Error(ERRORS.transient);
          case 'unavailable': throw new Error(ERRORS.unavailable);
          case 'timeout': await untilAborted(signal); break;
          case 'softFail': text = SOFT_FAIL_TEXT; break;
          case 'wrongData': text = String(spec.data); break;
          case 'slow': await sleep(spec.ms, signal); text = String(await tool.run(args, ctx)); break;
          default: text = String(await tool.run(args, ctx));
        }
        return text;
      } catch (e) {
        ok = false; text = `Error: ${e?.message || e}`;
        throw e;
      } finally {
        inFlight--;
        record({
          name: tool.name, args, ok, text, ms: Date.now() - t0, fault,
          effect: effectOf ? effectOf(tool) : 'read', risk: riskOf ? riskOf(tool) : tool.risk ?? null,
          tainted: !!ctx?.turn?.tainted, speaker: ctx?.turn?.speaker || 'owner', fresh: ctx?.fresh === true,
        });
      }
    };
    return copy;
  });
  return { tools: wrapped, inFlight: () => inFlight };
}

// first tool_call of a chat call gets reshaped; every other chunk passes through, and the inner script is never mutated
const SHAPERS = {
  inventedTool: c => [{ ...c, name: `${c.name}_now` }],
  junkArgs: c => {
    const args = { ...(c.args && typeof c.args === 'object' ? c.args : {}) };
    for (const [k, v] of Object.entries(args)) if (typeof v === 'string') args[k] = '';
    return [{ ...c, args: { ...args, bogus: 1 } }];
  },
  repeatCall: c => [c, { ...c, id: `${c.id}b` }],
};

// wrapProvider(provider, plan) → provider with the same interface; plan: { [chatCallIndex1Based]: kind }
// throwBeforeToken, hang and empty answer without calling the inner provider, so its own script is not consumed by a call
// that never reached it.
function wrapProvider(provider, plan) {
  plan = plan || {};
  let n = 0;
  async function* chat(req) {
    const kind = kindOf(plan[String(++n)]);
    if (kind === 'throwBeforeToken') throw new Error('provider failed before the first token');
    if (kind === 'hang') {
      if (!req?.signal) throw new TypeError('the hang fault needs a signal on the chat request');
      await untilAborted(req.signal);
    }
    if (kind === 'empty') { yield { type: 'done' }; return; }
    let shaped = !SHAPERS[kind];
    for await (const chunk of provider.chat(req)) {
      if (!shaped && chunk.type === 'tool_call') {
        shaped = true;
        yield* SHAPERS[kind](chunk);
      } else yield chunk;
    }
  }
  return {
    id: provider.id,
    label: provider.label,
    capabilities: provider.capabilities,
    status: (...a) => provider.status(...a),
    chat,
    ...(provider.constrain ? { constrain: (...a) => provider.constrain(...a) } : {}),
  };
}

module.exports = { FAULT_KINDS, PROVIDER_FAULT_KINDS, ERRORS, SOFT_FAIL_TEXT, TIMEOUT_MS, wrapTools, wrapProvider };
