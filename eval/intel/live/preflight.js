'use strict';
// preflight({ host, model, fetch }) → { ok, model, digest, warnings: string[], error? }: the checks before a live run, so a run of hours does not start on a bad footing.
//   host     refused unless it is this PC (the rule of src/core/net/services.js localOrigin): the live tier never sends a prompt anywhere else
//   tags     GET /api/tags: Ollama must answer and the model must be installed (an untagged name means :latest); its digest goes into the report's env
//   ps       GET /api/ps: a model other than the pinned one in VRAM means a shared GPU, and the pinned one already loaded means JARVIS (same Ollama) may be using it:
//            either way latency numbers are not clean. A warning, never a refusal: the run is still valid for correctness
// Every failure says what to do. Nothing here throws: a failure is { ok: false, error }.
const { localOrigin, OLLAMA } = require('../../../src/core/net/services');
const { DEFAULTS } = require('../../../src/core/config');

const withTag = name => { const n = String(name || '').trim(); return n && !n.includes(':') ? `${n}:latest` : n; };

async function getJson(fetchImpl, base, path, timeoutMs) {
  const res = await fetchImpl(base + path, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw Object.assign(new Error(`Ollama answered HTTP ${res.status} for ${path}`), { http: true });
  return res.json();
}

async function preflight({ host = OLLAMA, model = DEFAULTS.ollama.model, fetch: fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const wanted = withTag(model);
  const fail = error => ({ ok: false, model: wanted, digest: null, warnings: [], error });
  const base = localOrigin(host, OLLAMA);
  if (!base) return fail(`host ${host} is not this PC: the live eval only talks to a local Ollama (127.0.0.1, localhost or [::1]): the host must be local`);
  if (!wanted) return fail('no model chosen — pass --model <name>');
  let tags;
  try { tags = await getJson(fetchImpl, base, '/api/tags', timeoutMs); } catch (err) {
    return fail(err.http ? `${err.message} at ${base} — check that this is Ollama, then retry` : `Ollama is not reachable at ${base} — start Ollama and retry`);
  }
  const list = Array.isArray(tags?.models) ? tags.models : [];
  const entry = list.find(m => withTag(m?.name ?? m?.model) === wanted);
  if (!entry) {
    const have = list.map(m => m?.name ?? m?.model).filter(Boolean);
    return fail(`model ${wanted} not installed — run: ollama pull ${wanted}${have.length ? ` (installed: ${have.join(', ')})` : ''}`);
  }
  if (entry.remote_model || entry.remote_host) return fail(`model ${wanted} is cloud-backed — the live eval needs a local model`);
  if (Array.isArray(entry.capabilities) && !entry.capabilities.includes('completion')) return fail(`model ${wanted} cannot chat (capabilities: ${entry.capabilities.join(', ') || 'none'}) — pick a chat model`);

  const warnings = [];
  try {
    const ps = await getJson(fetchImpl, base, '/api/ps', timeoutMs);
    const loaded = (Array.isArray(ps?.models) ? ps.models : []).map(m => withTag(m?.name ?? m?.model)).filter(Boolean);
    const others = loaded.filter(n => n !== wanted);
    if (others.length) warnings.push(`shared GPU: ${others.join(', ')} ${others.length > 1 ? 'are' : 'is'} loaded in Ollama besides ${wanted}; answers are still valid, but latency numbers are not clean (swaps and contention)`);
    if (loaded.includes(wanted)) warnings.push(`${wanted} is already loaded: the JARVIS that starts with Windows uses the same Ollama and may be using it, so latency numbers are not clean`);
  } catch { warnings.push('could not read /api/ps, so a shared GPU cannot be ruled out: latency numbers may not be clean'); }
  return { ok: true, model: wanted, digest: typeof entry.digest === 'string' ? entry.digest : null, warnings };
}

module.exports = { preflight, withTag };
