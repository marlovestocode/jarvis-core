'use strict';
// Remote chat over Discord direct messages (CL-0104): the owner talks to jarvis from the phone. Outbound HTTPS only, to discord.com (already allowlisted under the source
// `alerts`, switch `online.alerts`): jarvis POLLS the direct-message channel between the bot and the owner every few seconds, and answers with a POST. No gateway socket, no
// inbound port, no privileged intent (direct messages carry their text without one).
//   JARVIS_DISCORD_BOT_TOKEN  the bot's token (a secret: never in config, the repo or the log; redacted from errors)
//   JARVIS_DISCORD_OWNER_ID   the owner's Discord user id (digits). ONLY messages whose author is exactly this id are read; every other message is ignored, never answered.
// Messages that arrive while jarvis is off are NOT replayed at start (the newest message is the baseline): an old command must not run later.
const TOKEN_ENV = 'JARVIS_DISCORD_BOT_TOKEN', OWNER_ENV = 'JARVIS_DISCORD_OWNER_ID';
const API = 'https://discord.com/api/v10';
const SOURCE = 'alerts';
const UA = 'DiscordBot (https://localhost/jarvis, 1.0)';
const TOKEN_RE = /^[A-Za-z0-9._-]{50,120}$/, OWNER_RE = /^\d{15,25}$/;
const MAX_IN = 2000, MAX_OUT = 1900;

const snow = id => { try { return BigInt(id); } catch { return null; } };
const chunks = (text, n = MAX_OUT) => {
  const out = []; let t = String(text ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim();
  while (t.length > n) { let cut = t.lastIndexOf('\n', n); if (cut < n / 2) cut = t.lastIndexOf(' ', n); if (cut < n / 2) cut = n; out.push(t.slice(0, cut).trim()); t = t.slice(cut).trim(); }
  if (t) out.push(t);
  return out;
};

// handler(text) → Promise<string | null>. policy.allowed(url, 'alerts') must pass for every request.
function createDiscordBot({ policy, handler, fetch: doFetch = (...a) => globalThis.fetch(...a), env = process.env, log = () => {}, enabled = () => true,
  setTimer = setTimeout, clearTimer = clearTimeout, pollMs = 4000, idlePollMs = 15000, activeMs = 120000, now = Date.now, errorMaxMs = 60000, timeoutMs = 10000 } = {}) {
  if (!policy || typeof policy.allowed !== 'function' || typeof handler !== 'function') throw new TypeError('discord bot needs the policy and a handler');
  const token = () => String(env[TOKEN_ENV] || '').trim(), owner = () => String(env[OWNER_ENV] || '').trim();
  const configured = () => TOKEN_RE.test(token()) && OWNER_RE.test(owner());
  const redact = s => { const t = token(); return t ? String(s).split(t).join('[token]') : String(s); };
  let handle = null, stopped = true, channel = null, lastId = null, errors = 0, warned = false, busy = false, activeAt = 0;

  async function call(method, path, body) {
    const url = `${API}${path}`;
    const v = policy.allowed(url, SOURCE);
    if (!v.ok) throw Object.assign(new Error(v.reason), { fatal: true });
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await doFetch(url, { method, redirect: 'manual', signal: ctl.signal, headers: { Authorization: `Bot ${token()}`, 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (res.status === 429) { let wait = 2; try { wait = Number((await res.json()).retry_after) || 2; } catch { /* default */ } throw Object.assign(new Error('rate limited'), { retryMs: Math.min(30000, Math.ceil(wait * 1000) + 200) }); }
      if (res.status === 401 || res.status === 403) throw Object.assign(new Error(`Discord refused the request (HTTP ${res.status}): check the bot token, and that the bot shares a server with you and your direct messages are open`), { fatal: res.status === 401 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (res.status === 204) return null;
      return await res.json();
    } finally { clearTimeout(timer); }
  }

  async function ensureChannel() {
    if (channel) return channel;
    const c = await call('POST', '/users/@me/channels', { recipient_id: owner() });
    if (!c || !/^\d+$/.test(String(c.id))) throw new Error('could not open the direct-message channel');
    channel = String(c.id);
    return channel;
  }

  async function reply(text) {
    for (const part of chunks(text)) await call('POST', `/channels/${channel}/messages`, { content: part, allowed_mentions: { parse: [] } });
  }

  async function tick() {
    if (busy || !enabled() || !configured()) return { skipped: true };
    busy = true;
    try {
      await ensureChannel();
      if (lastId === null) {                                          // baseline: the newest message that exists now; nothing older is read
        const newest = await call('GET', `/channels/${channel}/messages?limit=1`);
        lastId = Array.isArray(newest) && newest[0] ? String(newest[0].id) : '0';
        return { baseline: lastId };
      }
      const list = await call('GET', `/channels/${channel}/messages?limit=20&after=${lastId}`);
      const msgs = (Array.isArray(list) ? list : []).filter(m => m && snow(m.id) !== null).sort((a, b) => (snow(a.id) < snow(b.id) ? -1 : 1));
      let n = 0;
      for (const m of msgs) {
        lastId = String(m.id);
        if (!m.author || String(m.author.id) !== owner() || m.author.bot) continue;          // only the owner, never another account or a bot
        const text = String(m.content || '').slice(0, MAX_IN).trim();
        if (!text) continue;
        n++;
        call('POST', `/channels/${channel}/typing`).catch(() => {});
        let out;
        try { out = await handler(text); } catch (err) { log(`remote chat: handler failed: ${redact(err?.message || err).slice(0, 160)}`); out = 'Something went wrong on my side. Try again, or use the PC.'; }
        if (out) await reply(out);
      }
      errors = 0;
      if (n) activeAt = now();
      return { handled: n };
    } catch (err) {
      errors++;
      if (err.fatal && !warned) { warned = true; log(`remote chat: ${redact(err.message)}`); }
      else if (!err.fatal && errors === 1) log(`remote chat: ${redact(err.message).slice(0, 160)}`);
      return { error: redact(err.message), retryMs: err.retryMs, fatal: Boolean(err.fatal) };
    } finally { busy = false; }
  }

  // every pollMs while a conversation is going (a message in the last activeMs), every idlePollMs when quiet: ~5,800 polls a day instead
  // of 21,600 (perf audit #2, 2026-12-08). The first message after a quiet spell can wait up to idlePollMs longer.
  const quietWait = () => (now() - activeAt < activeMs ? pollMs : idlePollMs);
  const arm = delay => { handle = setTimer(async () => { const r = await tick(); if (stopped) return; arm(r.retryMs ?? (errors ? Math.min(errorMaxMs, pollMs * 2 ** Math.min(errors, 5)) : quietWait())); }, delay); handle?.unref?.(); };
  return {
    tick, configured, chunks,
    start() {
      if (!stopped) return false;
      if (!configured()) { if (!warned) { warned = true; log(`remote chat: off (${TOKEN_ENV} and ${OWNER_ENV} are not both set)`); } return false; }
      stopped = false; activeAt = now(); arm(pollMs); return true;
    },
    stop() { stopped = true; if (handle != null) clearTimer(handle); handle = null; },
  };
}

module.exports = { createDiscordBot, chunks, TOKEN_ENV, OWNER_ENV };
