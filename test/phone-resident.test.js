'use strict';
// A resident's own profile on the phone app (plan docs/superpowers/plans/2026-12-05-phone-resident.md): two paired test identities, the owner
// and a resident ("mom"), each with her own Tailscale login. The resident sees nothing of the owner's and the owner gets nothing of hers.
// Synthetic logins, keys and data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createPhone } = require('../src/core/phone');
const { createListStore } = require('../src/core/lists/store');
const { createPeople } = require('../src/core/people');
const { createToolRunner, eligibility, HOUSEHOLD_TOOL_NAMES, PERSONAL_TOOL_NAMES } = require('../src/core/tools/registry');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { systemPrompt } = require('../src/core/brain/prompt');
const { createFakeProvider } = require('./helpers/fake-provider');
const native = require('../src/core/phone/native');

const HOSTNAME = 'pc.example.ts.net';
const ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com', MOM = 'resident@example.org', STRANGER = 'someone@example.net';
const OWNER_IP = '100.101.102.103', MOM_IP = '100.101.102.104', STRANGER_IP = '100.101.102.105';

function softPhone() {
  const mk = () => { const k = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); return { priv: k.privateKey, spki: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }; };
  const main = mk(), widget = mk();
  const sign = (key, purpose, challenge, extra = '') => crypto.sign('sha256', native.message(purpose, HOSTNAME, challenge, extra), { key: key.priv, dsaEncoding: 'der' }).toString('base64url');
  return { main, widget, sign, pairBody: challenge => ({ challenge, key: main.spki, widgetKey: widget.spki, signature: sign(main, 'pair', challenge, native.keyHash(widget.spki)), widgetSignature: sign(widget, 'pair-widget', challenge, native.keyHash(main.spki)), name: 'Phone' }) };
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-res-'));
  const ownerLists = createListStore({ file: path.join(dir, 'lists.json') });
  ownerLists.add('grocery', ['owner coffee']);
  const people = createPeople({ dataDir: dir, notify: (...a) => phone.notify(...a) });
  const ran = [];   // the turns the tile tools ran in
  const tools = { run: async (name, _args, ctx) => { ran.push({ name, turn: ctx.turn }); return { ok: true, text: `${name} for ${ctx.turn.person || 'owner'}` }; } };
  const phone = createPhone({
    dir, port: 0, tools,
    chat: async (text, device) => `${device.role}/${device.person}: ${text}`,
    lists: ownerLists,
    routines: { list: () => [{ name: 'focus', text: 'Focus mode', closes: false }], run: async () => ({ ok: true, text: 'ran' }), undo: async () => ({ ok: true }) },
    trip: async () => ({ plan: { dest: 'OWNERPLACE' }, commute: { where: 'OWNERWORK' } }),
    weather: async () => ({ forecast: { place: 'Home' }, alerts: [] }),
    glance: { get: () => ['OWNERGLANCE'] },
    pc: async () => ({ cpu: { load: 42, temp: 60 }, gpu: null, mem: { pct: 50 } }),
    news: async () => ({ sections: ['Top'], section: 'Top', items: [{ title: 'OWNERHEADLINE', source: 'x' }] }),
    personal: { lists: p => people.for(p).lists, trip: async () => ({ plan: null, commute: null }) },
    memory: { active: () => [{ id: 1, text: 'OWNERFACT', tier: 'profile' }], pending: () => [], stats: () => ({ active: 1 }), remove: () => ({ ok: true }), add: () => ({ ok: true }) },
    stockman: { glance: async () => ({ status: 'ok', issues: [], market: { open: true }, sandbox: { mode: 'live', equity: 1234567, day: { pct: 1, spy: 0 }, positions: 2 }, at: 1 }), pause: async () => ({ ok: true }), resume: async () => ({ ok: true }) },
  });
  await phone.start();
  const { port } = phone.address();
  async function req(p, { body = {}, token, ip = OWNER_IP, login = OWNER } = {}) {
    const h = { host: HOSTNAME, 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': ip };
    if (login) h['tailscale-user-login'] = login;
    if (token) h.authorization = `Bearer ${token}`;
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      });
      q.on('error', reject);
      q.end(JSON.stringify(body));
    });
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* text */ }
    return { ...r, json };
  }
  async function pair(device, code, who) {
    const s = await req('/api/pair/start', { body: { code, native: true }, ...who });
    if (s.status !== 200) return s;
    return req('/api/pair/native', { body: device.pairBody(s.json.challenge), ...who });
  }
  async function unlock(device, d, who) {
    const s = await req('/api/unlock/start', { body: { native: true }, ...who });
    assert.equal(s.status, 200, s.text);
    const u = await req('/api/unlock/native', { body: { deviceId: d.id, challenge: s.json.challenge, signature: device.sign(device.main, 'unlock', s.json.challenge) }, ...who });
    assert.equal(u.status, 200, u.text);
    return u.json;
  }
  const ownerWho = { ip: OWNER_IP, login: OWNER }, momWho = { ip: MOM_IP, login: MOM };
  // both identities paired and unlocked
  async function both() {
    const op = softPhone(), mp = softPhone();
    const od = (await pair(op, phone.newCode().code, ownerWho)).json.device;
    const momCode = phone.newCode({ role: 'resident', name: 'Mom' });
    assert.equal(momCode.role, 'resident');
    const md = (await pair(mp, momCode.code, momWho)).json.device;
    const o = await unlock(op, od, ownerWho), m = await unlock(mp, md, momWho);
    return { owner: { token: o.token, device: o.device, ...ownerWho }, mom: { token: m.token, device: m.device, ...momWho } };
  }
  return { dir, phone, people, ownerLists, ran, req, pair, unlock, both, softPhone, ownerWho, momWho, done: () => { phone.stop(); people.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a resident pair code needs the owner paired first, and her own Tailscale login', async () => {
  const s = await setup();
  try {
    assert.match(s.phone.newCode({ role: 'resident' }).error, /own phone first/);
    const op = softPhone();
    assert.equal((await s.pair(op, s.phone.newCode().code, s.ownerWho)).status, 200);
    // a stranger without a code is refused at the door
    const r1 = await s.req('/api/pair/start', { body: { code: 'XXXXXXXX', native: true }, ip: STRANGER_IP, login: STRANGER });
    assert.equal(r1.status, 403);
    // her code used from the owner's own login: refused (her phone must be her own account)
    const r2 = await s.pair(softPhone(), s.phone.newCode({ role: 'resident' }).code, s.ownerWho);
    assert.equal(r2.status, 400);
    assert.match(r2.json.error, /own Tailscale account/);
    // an owner code from another login: refused as before
    s.phone.newCode();
    const r3 = await s.req('/api/pair/start', { body: { code: 'XXXXXXXX', native: true }, ...s.momWho });
    assert.equal(r3.status, 403, 'no resident code live: her login is a stranger');
    // with her code: paired as a resident, and the owner login does not change
    const mp = softPhone();
    const r4 = await s.pair(mp, s.phone.newCode({ role: 'resident', name: 'Mom' }).code, s.momWho);
    assert.equal(r4.status, 200, r4.text);
    assert.equal(r4.json.device.role, 'resident');
    assert.equal(r4.json.device.person, 'mom');
    assert.equal(s.phone.status().ownerLogin, OWNER);
    assert.deepEqual(s.phone.residents(), [{ person: 'mom', label: 'Mom' }]);
    // once paired, her login gets in (to her own device only), a third login still does not
    assert.equal((await s.req('/api/unlock/start', { body: { native: true }, ...s.momWho })).status, 200);
    assert.equal((await s.req('/api/unlock/start', { body: { native: true }, ip: STRANGER_IP, login: STRANGER })).status, 403);
  } finally { s.done(); }
});

test('her lists are her own: empty at first, and the owner\'s are never shown or changed', async () => {
  const s = await setup();
  try {
    const { owner, mom } = await s.both();
    assert.equal(mom.device.role, 'resident');
    assert.equal(owner.device.role, 'owner');
    assert.deepEqual((await s.req('/api/lists', { token: mom.token, ...s.momWho })).json.lists, []);
    assert.deepEqual((await s.req('/api/list', { body: { name: 'grocery' }, token: mom.token, ...s.momWho })).json.items, []);
    assert.equal((await s.req('/api/list/add', { body: { name: 'notes', items: ['call the dentist'] }, token: mom.token, ...s.momWho })).status, 200);
    assert.deepEqual((await s.req('/api/list', { body: { name: 'notes' }, token: mom.token, ...s.momWho })).json.items, ['call the dentist']);
    // the owner's lists: unchanged, and without her notes
    assert.deepEqual(s.ownerLists.get('grocery').items, ['owner coffee']);
    assert.equal(s.ownerLists.get('notes'), null);
    const ol = (await s.req('/api/lists', { token: owner.token, ...s.ownerWho })).json.lists;
    assert.deepEqual(ol.map(l => l.name), ['grocery']);
    // her data is in her own folder
    assert.ok(fs.existsSync(path.join(s.dir, 'people', 'mom', 'lists.json')));
  } finally { s.done(); }
});

test('her phone is refused the owner\'s things: routines, prices, the PC and Jarvis tiles; her trip is hers', async () => {
  const s = await setup();
  try {
    const { owner, mom } = await s.both();
    const as = (p, body = {}) => s.req(p, { body, token: mom.token, ...s.momWho });
    for (const p of ['/api/routines', '/api/routine/run', '/api/list/usual', '/api/price', '/api/receipt/save', '/api/memory', '/api/memory/forget', '/api/memory/add', '/api/stockman', '/api/stockman/switch']) assert.equal((await as(p, { name: 'focus', item: 'x' })).status, 403, p);
    for (const kind of ['pc', 'jarvis']) assert.equal((await as('/api/tile', { kind })).status, 403, kind);
    const t = await as('/api/tile', { kind: 'lists' });
    assert.equal(t.status, 200);
    assert.equal(t.json.text, 'list_show for mom');
    assert.deepEqual(s.ran.at(-1).turn, { speaker: 'household', person: 'mom', source: 'phone', tainted: true });
    const trip = (await as('/api/trip')).json;
    assert.equal(trip.plan, null);
    assert.equal(trip.commute, null);
    const w = (await as('/api/weather')).json;
    assert.deepEqual(w.glance, [], 'the owner\'s card lines are not sent to her');
    // the owner still has everything
    assert.equal((await s.req('/api/routines', { token: owner.token, ...s.ownerWho })).status, 200);
    assert.equal((await s.req('/api/trip', { token: owner.token, ...s.ownerWho })).json.plan.dest, 'OWNERPLACE');
    assert.deepEqual((await s.req('/api/weather', { token: owner.token, ...s.ownerWho })).json.glance, ['OWNERGLANCE']);
    // chat knows whose phone it is
    assert.equal((await as('/api/chat', { text: 'hi' })).json.reply, 'resident/mom: hi');
    assert.equal((await s.req('/api/chat', { body: { text: 'hi' }, token: owner.token, ...s.ownerWho })).json.reply, 'owner/owner: hi');
  } finally { s.done(); }
});

test('inboxes are apart: his alerts never reach her, her reminders never reach him', async () => {
  const s = await setup();
  try {
    const { owner, mom } = await s.both();
    assert.equal(s.phone.notify('Jarvis phone access: an unknown device tried', 'security'), true);
    assert.equal(s.phone.notify('Reminder: take the cake out.', 'reminder', 'mom'), true);
    const hers = (await s.req('/api/inbox', { token: mom.token, ...s.momWho })).json.items.map(i => i.text);
    const his = (await s.req('/api/inbox', { token: owner.token, ...s.ownerWho })).json.items.map(i => i.text);
    assert.deepEqual(hers, ['Reminder: take the cake out.']);
    assert.deepEqual(his, ['Jarvis phone access: an unknown device tried']);
    // a person with no phone gets nothing
    assert.equal(s.phone.notify('x', 'info', 'nobody'), false);
  } finally { s.done(); }
});

test('her timers ring on her phone only', async () => {
  const s = await setup();
  try {
    const { mom } = await s.both();
    const sched = s.people.for('mom').scheduler;
    sched.add({ kind: 'reminder', label: 'water the plants', due: Date.now() - 1 });
    sched.stop(); sched.start();   // fires what is due
    const hers = (await s.req('/api/inbox', { token: mom.token, ...s.momWho })).json.items.map(i => i.text);
    assert.equal(hers.length, 1);
    assert.match(hers[0], /water the plants/);
    assert.ok(fs.existsSync(path.join(s.dir, 'people', 'mom', 'timers.json')));
  } finally { s.done(); }
});

test('her token does not work from the owner\'s login, nor his from hers (a token tried from the wrong login is burnt)', async () => {
  const s = await setup();
  try {
    const { owner, mom } = await s.both();
    assert.equal((await s.req('/api/lists', { token: mom.token, ip: MOM_IP, login: OWNER })).status, 401);
    assert.equal((await s.req('/api/lists', { token: owner.token, ip: OWNER_IP, login: MOM })).status, 401);
    assert.equal((await s.req('/api/lists', { token: mom.token, ...s.momWho })).status, 401);
  } finally { s.done(); }
});

test('her panic button locks only her own phone', async () => {
  const s = await setup();
  try {
    const { owner, mom } = await s.both();
    const p = await s.req('/api/panic', { token: mom.token, ...s.momWho });
    assert.equal(p.json.paused, false);
    assert.equal(s.phone.status().paused, null);
    assert.equal((await s.req('/api/lists', { token: mom.token, ...s.momWho })).status, 401, 'her session ended');
    assert.equal((await s.req('/api/lists', { token: owner.token, ...s.ownerWho })).status, 200, 'his did not');
  } finally { s.done(); }
});

test('a device record from before roles is the owner\'s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-res-'));
  try {
    fs.writeFileSync(path.join(dir, 'phone-devices.json'), JSON.stringify({ ownerLogin: OWNER, devices: [{ id: 'd1', kind: 'native', name: 'Old', spki: 'a', widgetSpki: 'b', rpId: HOSTNAME, login: OWNER, pairedAt: 1, lastSeen: 1 }], blocked: {}, paused: null }));
    const phone = createPhone({ dir, port: 0, chat: async () => '' });
    const [d] = phone.status().devices;
    assert.equal(d.role, 'owner');
    assert.equal(d.person, 'owner');
    assert.deepEqual(phone.residents(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the household turn in the tool runner ----
test('household tools: only her list, and her personal tools run on her own copy or not at all', async () => {
  const ownerRan = [];
  const tool = name => ({ name, description: name, params: {}, async run() { ownerRan.push(name); return `owner ${name}`; } });
  const names = ['list_show', 'get_time', 'stockman_status', 'memory_list', 'recall_chats', 'get_system_stats', 'jarvis_status', 'routine_run', 'set_reminder', 'trip_status', 'list_clear', 'place_save'];
  const herCopy = new Map([['list_show', { name: 'list_show', description: 'x', params: {}, async run() { return 'her lists'; } }]]);
  const runner = createToolRunner(names.map(tool), { personal: p => (p === 'mom' ? herCopy : null) });
  const turn = { speaker: 'household', person: 'mom', source: 'text', tainted: true };
  assert.equal((await runner.run('list_show', {}, { turn })).text, 'her lists');
  assert.equal((await runner.run('get_time', {}, { turn })).text, 'owner get_time');   // public: the shared one
  for (const n of ['stockman_status', 'memory_list', 'recall_chats', 'get_system_stats', 'jarvis_status', 'routine_run', 'list_clear', 'place_save']) {
    const r = await runner.run(n, {}, { turn });
    assert.equal(r.ok, false, n);
    assert.match(r.text, /from this phone/, n);
  }
  // allowed, personal, but she has no copy of it: refused, never the owner's
  for (const n of ['set_reminder', 'trip_status']) assert.match((await runner.run(n, {}, { turn })).text, /from this phone/, n);
  // no person or an unknown one: refused
  assert.match((await runner.run('list_show', {}, { turn: { ...turn, person: 'someone' } })).text, /from this phone/);
  assert.match((await runner.run('list_show', {}, { turn: { ...turn, person: undefined } })).text, /from this phone/);
  assert.deepEqual(ownerRan, ['get_time']);
  // the advisory view agrees, and every household tool that touches a person's data is in the personal set
  assert.equal(eligibility({ name: 'stockman_status' }, turn), 'household');
  assert.equal(eligibility({ name: 'list_show' }, turn), null);
  for (const n of ['list_show', 'list_add', 'list_remove', 'set_timer', 'set_alarm', 'set_reminder', 'list_timers', 'cancel_timer', 'trip_plan', 'trip_status', 'trip_show', 'trip_cancel', 'trip_history', 'place_list', 'vehicle_show']) {
    assert.ok(HOUSEHOLD_TOOL_NAMES.includes(n), n);
    assert.ok(PERSONAL_TOOL_NAMES.includes(n), n);
  }
  for (const n of ['stockman_status', 'memory_list', 'memory_about', 'recall_chats', 'self_config', 'commute_time', 'list_price', 'price_check']) assert.ok(!HOUSEHOLD_TOOL_NAMES.includes(n), n);
});

test('people: her tools are bound to her own stores', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-res-'));
  const notes = [];
  const people = createPeople({ dataDir: dir, notify: (...a) => notes.push(a) });
  try {
    const mom = people.for('mom');
    await mom.tools.get('list_add').run({ list: 'notes', items: ['buy stamps'] });
    assert.deepEqual(mom.lists.get('notes').items, ['buy stamps']);
    assert.match(await mom.tools.get('set_reminder').run({ text: 'call Ann', in: '10 minutes' }), /remind/i);
    assert.equal(mom.scheduler.list().length, 1);
    assert.equal(mom.tools.has('trip_plan'), false, 'no trips plugin: no trip tools');
    assert.throws(() => people.for('owner'));
    assert.throws(() => people.for('../x'));
  } finally { people.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the household turn in the orchestrator ----
const call = (id, name, args = {}) => [{ type: 'tool_call', id, name, args }, { type: 'done' }];
const say = text => [{ type: 'token', text }, { type: 'done' }];

function orchestrator(script, { sessionsFor } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-res-'));
  const sessions = createSessionStore(dir);
  const ran = [];
  const tools = createToolRunner([
    { name: 'list_show', description: 'lists', params: {}, async run() { ran.push('owner list_show'); return 'OWNERLIST'; } },
    { name: 'stockman_status', description: 'stocks', params: {}, async run() { ran.push('stockman'); return 'OWNERSTOCKS'; } },
  ], { personal: p => (p === 'mom' ? new Map([['list_show', { name: 'list_show', description: 'x', params: {}, async run(_a, ctx) { ran.push(`her list_show ${ctx.turn.person}`); return 'HERLIST'; } }]]) : null) });
  const fp = createFakeProvider(script);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(fp);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: fp.id }), systemPrompt, promptInfo: () => ({ user: { name: 'OWNERNAME', about: 'OWNERABOUT' }, memory: 'OWNERMEMORY' }), sessionsFor });
  return { dir, sessions, ran, fp, orc, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('household turn: her own tools and session, none of the owner\'s prompt context or history', async () => {
  const herDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-res-'));
  const her = createSessionStore(herDir);
  const o = orchestrator([call('c1', 'list_show'), call('c2', 'stockman_status'), say('Here are your lists.')], { sessionsFor: p => (p === 'mom' ? her : null) });
  try {
    const r = await o.orc.send(null, 'what is on my lists', { source: 'text', speaker: 'household', person: 'mom' });
    assert.equal(r.reply, 'Here are your lists.');
    assert.deepEqual(o.ran, ['her list_show mom']);
    assert.equal(o.sessions.list().length, 0, 'nothing in the owner\'s chat history');
    assert.equal(her.list().length, 1);
    const sent = o.fp.calls.map(c => c.messages.map(m => String(m.content)).join('\n')).join('\n');
    for (const p of ['OWNERNAME', 'OWNERABOUT', 'OWNERMEMORY', 'OWNERLIST', 'OWNERSTOCKS']) assert.ok(!sent.includes(p), `leaks ${p}`);
  } finally { o.done(); fs.rmSync(herDir, { recursive: true, force: true }); }
});

test('household turn without her own session store does not run', async () => {
  const o = orchestrator([say('should not be said')]);
  try {
    const r = await o.orc.send(null, 'hi', { source: 'text', speaker: 'household', person: 'mom' });
    assert.equal(r.reply, '');
    assert.ok(r.error);
    assert.equal(o.fp.calls.length, 0);
    assert.equal(o.sessions.list().length, 0);
  } finally { o.done(); }
});

test('her widget shows her own inbox count and no PC numbers or the owner\'s headlines', async () => {
  const s = await setup();
  try {
    const op = s.softPhone(), mp = s.softPhone();
    const od = (await s.pair(op, s.phone.newCode().code, s.ownerWho)).json.device;
    const md = (await s.pair(mp, s.phone.newCode({ role: 'resident', name: 'Mom' }).code, s.momWho)).json.device;
    async function widget(ph, d, who) {
      const st = await s.req('/api/widget/start', who);
      assert.equal(st.status, 200, st.text);
      const r = await s.req('/api/widget', { body: { deviceId: d.id, challenge: st.json.challenge, signature: ph.sign(ph.widget, 'widget', st.json.challenge) }, ...who });
      assert.equal(r.status, 200, r.text);
      return r.json;
    }
    s.phone.notify('OWNERALERT', 'info');
    const his = await widget(op, od, s.ownerWho), hers = await widget(mp, md, s.momWho);
    assert.equal(his.pc?.cpu?.load, 42);
    assert.ok(JSON.stringify(his.news).includes('OWNERHEADLINE'));
    assert.equal(hers.pc, null);
    assert.equal(hers.news, null);
    assert.equal(his.stockman?.equity, 1234567);
    assert.equal(hers.stockman, null);
    assert.ok(!JSON.stringify(hers).includes('1234567'));
    assert.equal(hers.waiting, 0);
    assert.ok(!JSON.stringify(hers).includes('OWNER'));
  } finally { s.done(); }
});
