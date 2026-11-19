'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPolicy, BASE_HOSTS, SOURCES } = require('../src/core/net/policy');
const { createDiscordAlerts } = require('../src/core/net/discord');
const { DEFAULTS } = require('../src/core/config');

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcDEF_ghi-JKLmnopqrstuvwxyz0123456789';
const policyFor = alerts => createPolicy(() => ({ online: { enabled: true, alerts } }));
const rig = ({ alerts = true, env = { JARVIS_DISCORD_WEBHOOK: HOOK }, fetch } = {}) => {
  const calls = [], logs = [];
  const f = fetch || (async (url, init) => { calls.push({ url, init }); return { status: 204 }; });
  const wrapped = fetch ? async (u, i) => { calls.push({ url: u, init: i }); return fetch(u, i); } : f;
  return { d: createDiscordAlerts({ policy: policyFor(alerts), fetch: wrapped, env, log: m => logs.push(m), minGapMs: 0 }), calls, logs };
};

test('alerts: discord.com is allowed only for the alerts source, which is off by default', () => {
  assert.ok(BASE_HOSTS.includes('discord.com')); assert.ok(SOURCES.includes('alerts'));
  assert.equal(DEFAULTS.online.alerts, false);
  assert.equal(policyFor(true).allowed(HOOK, 'alerts').ok, true);
  assert.equal(policyFor(false).allowed(HOOK, 'alerts').ok, false, 'online.alerts false refuses');
  assert.equal(policyFor(true).allowed('https://discordapp.com/api/webhooks/1/x', 'alerts').ok, false, 'a sibling host is refused');
  assert.equal(policyFor(true).allowed('https://cdn.discord.com/x', 'alerts').ok, false, 'a subdomain is refused');
  assert.equal(policyFor(true).allowed('http://discord.com/api/webhooks/1/x', 'alerts').ok, false, 'https only');
});

test('alerts: posts fixed text once with mentions disabled; control characters and length are cleaned', async () => {
  const { d, calls } = rig();
  assert.equal(d.configured(), true);
  const r = await d.send('StockMan: all fine\n@everyone\u0007 ' + 'x'.repeat(3000));
  assert.deepEqual(r, { ok: true });
  assert.equal(calls.length, 1); assert.equal(calls[0].url, HOOK); assert.equal(calls[0].init.method, 'POST'); assert.equal(calls[0].init.redirect, 'manual');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.allowed_mentions, { parse: [] }); assert.ok(body.content.length <= 1900); assert.ok(body.content.includes('\n'), 'line breaks are kept for readable reports'); assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(body.content));
});

test('alerts: not configured, wrong URL, switch off, empty text: nothing is sent, nothing throws', async () => {
  let r = rig({ env: {} }); assert.equal((await r.d.send('x')).reason, 'not configured'); assert.equal(r.calls.length, 0); assert.match(r.logs[0], /JARVIS_DISCORD_WEBHOOK is not set/);
  r = rig({ env: { JARVIS_DISCORD_WEBHOOK: 'https://evil.example/api/webhooks/123456789012/aaaaaaaaaaaaaaaaaaaaaaaa' } }); assert.equal((await r.d.send('x')).ok, false); assert.equal(r.calls.length, 0);
  r = rig({ alerts: false }); assert.match((await r.d.send('x')).reason, /alerts lookups are off/); assert.equal(r.calls.length, 0);
  r = rig(); assert.equal((await r.d.send('  \n ')).reason, 'empty'); assert.equal(r.calls.length, 0);
});

test('alerts: a failed post reports a reason, never throws, and never leaks the webhook into the log', async () => {
  let r = rig({ fetch: async () => ({ status: 404 }) });
  assert.deepEqual(await r.d.send('x'), { ok: false, reason: 'HTTP 404' });
  r = rig({ fetch: async () => { throw new Error(`connect failed for ${HOOK}`); } });
  const out = await r.d.send('x');
  assert.equal(out.ok, false); assert.ok(!out.reason.includes('abcDEF')); assert.ok(r.logs.every(l => !l.includes('abcDEF')));
});
