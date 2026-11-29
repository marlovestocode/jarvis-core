'use strict';
// Provider status (readiness, context size) with a short cache: it was an HTTP call to the model server on every turn. Only a probe that
// answered is cached; a failed one is retried by the next turn. The cache holds one provider and is dropped when the model fails
// (invalidate()) or the provider changes. announce() asks for a fresh answer (fresh: true) and refreshes the cache.
//   createStatusStage({ ttlMs, now }) → { stage, probe(p, { fresh }), invalidate() }
const { degraded } = require('../pipeline');
const STATUS_TTL_MS = 5000;

/** @param {{ ttlMs?: number, now?: () => number }} [opts] */
function createStatusStage({ ttlMs = STATUS_TTL_MS, now = () => Date.now() } = {}) {
  /** @type {{ id: string, at: number, st: any } | null} */
  let cached = null;

  // → { st, error? }: never throws
  async function probe(p, { fresh = false } = {}) {
    if (!fresh && cached && cached.id === p.id && now() - cached.at < ttlMs) return { st: cached.st };
    try {
      const st = (await p.status()) || {};
      cached = { id: p.id, at: now(), st };
      return { st };
    } catch (err) {
      cached = null;
      return { st: { ready: false, detail: err?.message || 'status failed' }, error: err?.message || 'status failed' };
    }
  }

  /** @type {import('../../types/turn').Stage} */
  const stage = {
    name: 'status',
    deadlineMs: 5000,   // above the provider's own probe timeout (Ollama: 4 s)
    required: false,
    warn: 'Provider status check failed',
    fallback: () => ({ ready: false, detail: 'status timed out' }),
    async run(ctx) {
      const r = await probe(ctx.provider);
      return r.error ? degraded(r.error, r.st) : r.st;
    },
  };
  return { stage, probe, invalidate: () => { cached = null; } };
}

module.exports = { createStatusStage, STATUS_TTL_MS };
