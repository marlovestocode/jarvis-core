'use strict';
// Error door shared by the keyed trip providers (Google Places, EIA): the caller gets a code and a plain message, never the fetcher's
// own error object and never a key. TomTom keeps its own copy of this because its messages and routing codes differ.

function statusOf(err) {
  if (err?.status) return err.status;
  const m = /^HTTP (\d{3})\b/.exec(String(err?.message || ''));
  return m ? Number(m[1]) : undefined;
}

/** Replaces every occurrence of each secret (raw and URL-encoded) with ***. */
function redact(text, secrets) {
  let t = String(text);
  for (const k of new Set(secrets.flatMap(s => (s ? [s, encodeURIComponent(s)] : [])))) t = t.split(k).join('***');
  return t;
}

/**
 * Builds the mapper for one provider. 429 is QUOTA, 401 and 403 are KEY; anything else keeps its (redacted) message, status and code.
 * messages: { QUOTA, KEY } plain phrases for that provider. A caller that owns a daily limit throws its own QUOTA with fail().
 */
function makeErrors({ label, messages, secrets }) {
  const fail = (code, extra = {}) => Object.assign(new Error(messages[code]), { code, ...extra });
  function mapError(err) {
    const status = statusOf(err);
    if (status === 429) return fail('QUOTA', { status });
    if (status === 401 || status === 403) return fail('KEY', { status });
    const e = new Error(redact(err?.message || `${label} request failed`, secrets));
    if (err?.code) e.code = err.code;
    if (status) e.status = status;
    return e;
  }
  return { fail, mapError };
}

module.exports = { makeErrors, redact, statusOf };
