'use strict';
// Discord alerts: posts one short line of text to the user's own private Discord channel through a webhook, so failures and the daily summary
// reach the phone while the user is away. Outbound only. Needs BOTH switches: `online.alerts` in config (off by default) and the webhook URL in the
// environment variable JARVIS_DISCORD_WEBHOOK (a secret: never written to config, the repo or the log; errors are redacted). The text is built by
// jarvis from fixed words and numbers; nothing a model or a web page wrote is ever sent. Mentions are disabled so a message cannot ping anyone.
const WEBHOOK_ENV = 'JARVIS_DISCORD_WEBHOOK';
const SOURCE = 'alerts';
const URL_RE = /^https:\/\/discord\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,120}$/;
const MAX_TEXT = 1900;   // Discord's limit is 2000

function createDiscordAlerts({ policy, fetch: doFetch = (...a) => globalThis.fetch(...a), env = process.env, log = () => {}, timeoutMs = 8000, now = Date.now, minGapMs = 1500 } = {}) {
  if (!policy || typeof policy.allowed !== 'function') throw new TypeError('discord alerts need the net policy');
  const hook = () => String(env[WEBHOOK_ENV] || '').trim();
  const configured = () => URL_RE.test(hook());
  const redact = s => { const h = hook(); return h ? String(s).split(h).join('[webhook]').split(h.split('/').pop()).join('[token]') : String(s); };
  let lastAt = 0, warned = false;

  // → { ok: true } | { ok: false, reason }. Never throws: an alert must not break the thing that raised it.
  async function send(text) {
    try {
      if (!configured()) { if (!warned) { warned = true; log(`alerts: ${hook() ? 'the webhook URL is not a discord.com webhook' : `${WEBHOOK_ENV} is not set`}`); } return { ok: false, reason: 'not configured' }; }
      const url = hook();
      const verdict = policy.allowed(url, SOURCE);
      if (!verdict.ok) return { ok: false, reason: verdict.reason };
      const wait = lastAt + minGapMs - now();
      if (wait > 0) await new Promise(r => setTimeout(r, Math.min(wait, minGapMs)));
      lastAt = now();
      const body = String(text ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
      if (!body) return { ok: false, reason: 'empty' };
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await doFetch(url, { method: 'POST', redirect: 'manual', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: body, allowed_mentions: { parse: [] }, username: 'JARVIS' }) });
        if (res.status >= 200 && res.status < 300) return { ok: true };
        return { ok: false, reason: `HTTP ${res.status}` };
      } finally { clearTimeout(timer); }
    } catch (err) {
      const reason = redact(err?.message || err).slice(0, 160);
      log(`alerts: could not send: ${reason}`);
      return { ok: false, reason };
    }
  }
  return { send, configured, WEBHOOK_ENV };
}

module.exports = { createDiscordAlerts, WEBHOOK_ENV, SOURCE, URL_RE };
