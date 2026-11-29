'use strict';
// Pinning the model of a live run: one model answers every call, so a report says what ONE model does and routing cannot swap it mid-run.
// This DIFFERS from production on purpose: the app's Ollama provider routes (auto on, a fast model, a retry on another installed model after a failure), and the live eval
// must measure one model, so all of that is switched off here. A pinned run says what the model does, not what the app's routing would add.
// Three layers, because src/core/providers/ollama.js resolveModel() can still pick another installed model on a retry (hints.avoid) even with auto off:
//   config    ollama.model = the pinned model, auto: false, fastModel: '' (no quick-chat model, no thinking routing); host = the preflighted local host
//   provider  pinProvider drops the hints that steer the choice (avoid, prefer) before the Ollama provider sees them, and reports resolveModel() as the pin
//   fetch     pinFetch refuses any /api/chat whose body names another model: a violation is a loud error of the trial, never a quiet swap
// The fetch handed to the Ollama provider is the REAL one, captured before the harness replaces globalThis.fetch with the denied one for the run: the model is the only thing
// in a live run with a network, and the provider only talks to a local origin (localOrigin in services.js).
const { createOllamaProvider } = require('../../../src/core/providers/ollama');

const pinConfig = ({ host, model }) => ({ ollama: { host, model, fastModel: '', auto: false, think: false, keepAlive: '30m' } });

function pinFetch(fetchImpl, model) {
  return async (url, init) => {
    if (/\/api\/chat$/.test(String(url)) && typeof init?.body === 'string') {
      let asked = null;
      try { asked = JSON.parse(init.body).model; } catch { /* not JSON: the host will refuse it */ }
      if (asked !== null && asked !== model) throw new Error(`live eval: model pin violated (a call asked for ${asked}, the run is pinned to ${model})`);
    }
    return fetchImpl(url, init);
  };
}

const unsteered = hints => { const { avoid, prefer, ...rest } = hints || {}; return rest; };  

// → a provider the harness can use: the same interface, model and modelDigest for envInfo, and no way to choose another model
function pinProvider(inner, { model, digest = null }) {
  return {
    id: inner.id, label: inner.label, capabilities: inner.capabilities, model, modelDigest: digest,
    status: (...a) => inner.status(...a),
    resolveModel: () => model,
    chat: req => inner.chat({ ...req, hints: unsteered(req?.hints) }),
    ...(inner.constrain ? { constrain: req => inner.constrain({ ...req, hints: unsteered(req?.hints) }) } : {}),
  };
}

// the default providerFactory of a live run (a fresh provider per trial, like every harness run)
function ollamaFactory({ host, model, digest, fetch }) {
  const config = pinConfig({ host, model });
  return () => pinProvider(createOllamaProvider({ getConfig: () => config, fetch: pinFetch(fetch, model) }), { model, digest });
}

module.exports = { pinConfig, pinFetch, pinProvider, ollamaFactory };
