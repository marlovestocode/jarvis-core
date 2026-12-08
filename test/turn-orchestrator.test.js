// The orchestrator on the turn pipeline: stage trace on the turn event, parallel prep, deadlines, the provider-status cache, the turn budget,
// and the reason on each COMPOSING → EXECUTING move (blueprint S1, S2, O1-O4).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

function setup(provider, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-turn-'));
  const bus = createBus();
  const events = [];
  bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const tools = opts.tools === undefined ? createToolRunner([{ name: 'get_time', description: 't', params: {}, async run() { return 'NOON'; } }]) : opts.tools;
  const orc = createOrchestrator({ bus, sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: provider.id }), ...opts.orc });
  const s = sessions.create(); sessions.save(s);
  return { bus, events, sessions, orc, s };
}
const of = (events, type) => events.filter(e => e.type === type);
const say = text => [{ type: 'token', text }, { type: 'done' }];
const tick = () => new Promise(r => setImmediate(r));
// fake time forward in small steps, letting promises settle in between
async function advance(ms, step = 5) { for (let t = 0; t < ms; t += step) { await tick(); test.mock.timers.tick(step); } await tick(); }
const TOOLS_ON = { route: () => ({ tier: 'deep', think: false, tools: true }) };

// ---- the trace ----

test('the turn event carries the stage trace: every prep stage with its status and ms; a stage with nothing to do is skipped', async () => {
  const { events, orc, s } = setup(createFakeProvider(say('Hi there')));
  await orc.send(s.id, 'hello', { source: 'text' });
  const turn = of(events, 'turn')[0];
  assert.deepEqual(turn.stages.map(x => [x.name, x.status]), [
    ['perceive', 'skipped'], ['skill', 'skipped'], ['status', 'ok'], ['plan', 'ok'], ['workmem', 'skipped'], ['intent', 'skipped'],
    ['discovery', 'skipped'], ['promptInfo', 'skipped'], ['recall', 'skipped'],
  ]);
  assert.ok(turn.stages.every(x => Number.isFinite(x.ms) && x.ms >= 0));
});

test('the machine enters RECALLING only when recall really runs (owner turn with a memory block); FILTERING and LINKING have no stage and are never entered', async () => {
  const states = events => of(events, 'turn')[0].trace.map(x => x.state);
  const plain = setup(createFakeProvider(say('ok')));
  await plain.orc.send(plain.s.id, 'hello');
  assert.deepEqual(states(plain.events), ['IDLE', 'PERCEIVING', 'PLANNED', 'COMPOSING', 'COMPOSED', 'EMITTING', 'DONE']);

  const memoryBlock = { forTurn: async () => ({ memo: 'MEMO', ids: ['m1'] }), afterTurn() {}, onUserMessage() {} };
  const mem = setup(createFakeProvider(say('ok')), { orc: { memoryBlock } });
  await mem.orc.send(mem.s.id, 'hello');
  assert.deepEqual(states(mem.events), ['IDLE', 'PERCEIVING', 'RECALLING', 'PLANNED', 'COMPOSING', 'COMPOSED', 'EMITTING', 'DONE']);
  assert.equal(of(mem.events, 'turn')[0].stages.find(x => x.name === 'recall').status, 'ok');
  assert.equal(mem.sessions.load(mem.s.id).messages[0].memo, 'MEMO', 'the recalled memo is applied by the orchestrator after the stage');

  // a guest turn has no recall: no RECALLING
  const guest = setup(createFakeProvider(say('ok')), { orc: { memoryBlock } });
  await guest.orc.send(guest.s.id, 'hello', { speaker: 'guest' });
  assert.ok(!states(guest.events).includes('RECALLING'));
  assert.equal(of(guest.events, 'turn')[0].stages.find(x => x.name === 'recall').status, 'skipped');
});

// ---- S2: the reason on each move back ----

test('a draft a rule sends back leaves COMPOSING for EXECUTING with the rule\'s name as the reason; a tool round says "tools"', async () => {
  const fp = createFakeProvider([
    say('Done. Music paused.'),                                             // claims an action, no tool: rule "claim"
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    say('It is noon'),
  ]);
  const { events, orc, s } = setup(fp, { orc: TOOLS_ON });
  const res = await orc.send(s.id, 'what time is it');
  assert.equal(res.reply, 'It is noon');
  const moves = of(events, 'turn')[0].trace.filter(x => x.why).map(x => [x.state, x.next, x.why]);
  assert.deepEqual(moves, [['COMPOSING', 'EXECUTING', 'claim'], ['COMPOSING', 'EXECUTING', 'tools']]);
  assert.ok(of(events, 'log').some(l => l.text === 'Reply claimed an action no tool confirmed; asking again with a tool'));
});

test('an empty draft is retried once ("empty"); a failed model call is retried once ("model"); the round limit gives one last round ("cap")', async () => {
  const empty = setup(createFakeProvider([say(''), say('Now I answer')]), { orc: TOOLS_ON });
  assert.equal((await empty.orc.send(empty.s.id, 'hi')).reply, 'Now I answer');
  assert.deepEqual(of(empty.events, 'turn')[0].trace.filter(x => x.why).map(x => x.why), ['empty']);

  const failing = setup(createFakeProvider([[{ type: 'throw', message: 'GPU on fire' }], say('Recovered')]));
  assert.equal((await failing.orc.send(failing.s.id, 'hi')).reply, 'Recovered');
  assert.deepEqual(of(failing.events, 'turn')[0].trace.filter(x => x.why).map(x => x.why), ['model']);

  const loop = setup(createFakeProvider(Array.from({ length: 3 }, (_, i) => [{ type: 'tool_call', id: `c${i}`, name: 'get_time', args: { n: i } }, { type: 'done' }]).concat([say('Enough')])), { orc: { ...TOOLS_ON, maxToolRounds: 2, intelligence: false } });
  const res = await loop.orc.send(loop.s.id, 'loop');
  assert.equal(res.reply, 'Enough');
  assert.deepEqual(of(loop.events, 'turn')[0].trace.filter(x => x.why).map(x => x.why), ['tools', 'tools', 'cap']);
});

// ---- O3: parallel prep ----

test('prompt facts, context assembly and the provider status run together: the prep takes the slowest, not the sum (fake timers)', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const fp = createFakeProvider(say('ok'));
    const status = fp.status;
    fp.status = async () => { await new Promise(r => setTimeout(r, 100)); return status(); };
    const seen = [];
    const memoryBlock = { forTurn: async o => { seen.push(o); return { memo: 'M', ids: ['r1'] }; }, afterTurn() {}, onUserMessage() {} };
    const context = { assemble: async () => { await new Promise(r => setTimeout(r, 100)); return { items: [], dropped: [], errors: [], ms: 100, hint: 'HINT' }; } };
    const promptInfo = async () => { await new Promise(r => setTimeout(r, 100)); return { memoryIds: ['p1'] }; };
    const { orc, s, events } = setup(fp, { orc: { memoryBlock, context, promptInfo, systemPrompt: () => 'SYS', ...TOOLS_ON } });
    const t0 = Date.now();
    let took = null;
    const p = orc.send(s.id, 'hello').then(r => { took = Date.now() - t0; return r; });
    await advance(400);
    assert.equal((await p).reply, 'ok');
    assert.ok(took >= 100 && took < 160, `prep took ${took} ms; in series it would be 300`);
    // the dependency that is real is kept: recall gets the profile ids from the prompt facts and the assembler's hint
    assert.deepEqual([seen[0].profileIds, seen[0].context], [['p1'], 'HINT']);
    assert.deepEqual(of(events, 'turn')[0].stages.filter(x => ['status', 'promptInfo', 'recall'].includes(x.name)).map(x => x.status), ['ok', 'ok', 'ok']);
  } finally { test.mock.timers.reset(); }
});

test('the provider event goes out once with the status, whichever way the turn ends', async () => {
  const { events, orc, s } = setup(createFakeProvider(say('ok')));
  await orc.send(s.id, 'hello');
  assert.equal(of(events, 'provider').length, 1);
  assert.equal(of(events, 'provider')[0].ready, true);
});

// ---- O2/O3: deadlines and no silent degrade ----

test('a prompt-facts call that hangs degrades at its deadline: the turn answers with the plain prompt and says so in the log', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const fp = createFakeProvider(say('ok'));
    const { orc, s, events } = setup(fp, { orc: { promptInfo: () => new Promise(() => {}), systemPrompt: ({ memory }) => `SYS ${memory ?? 'plain'}` } });
    const p = orc.send(s.id, 'hello');
    await advance(1450);
    assert.equal(of(events, 'turn').length, 0, 'still waiting on the prompt facts');
    await advance(100);
    assert.equal((await p).reply, 'ok');
    assert.equal(fp.calls[0].messages[0].content, 'SYS plain');
    const st = of(events, 'turn')[0].stages.find(x => x.name === 'promptInfo');
    assert.deepEqual([st.status, /deadline 1500 ms/.test(st.reason)], ['degraded', true]);
    assert.ok(of(events, 'log').some(l => l.level === 'warn' && /^Prompt facts failed, using the plain prompt: deadline 1500 ms/.test(l.text)));
  } finally { test.mock.timers.reset(); }
});

test('a recall that hangs degrades at its deadline: no memo, the reply still comes, and a late answer writes nothing', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let release;
    const memoryBlock = { forTurn: () => new Promise(res => { release = () => res({ memo: 'TOO LATE', ids: ['x'] }); }), afterTurn() {}, onUserMessage() {} };
    const { orc, s, events, sessions } = setup(createFakeProvider(say('ok')), { orc: { memoryBlock } });
    const p = orc.send(s.id, 'hello');
    await advance(2600);
    assert.equal((await p).reply, 'ok');
    release();
    await tick();
    const st = of(events, 'turn')[0].stages.find(x => x.name === 'recall');
    assert.equal(st.status, 'degraded');
    assert.ok(of(events, 'log').some(l => /^Memory recall failed: deadline 2500 ms/.test(l.text)));
    assert.equal(sessions.load(s.id).messages[0].memo, undefined);
  } finally { test.mock.timers.reset(); }
});

test('stages that failed before without a word now warn: working memory, prompt facts, the memory block', async () => {
  const workmem = { block: () => { throw new Error('wm broke'); }, hint: () => '', record() {}, goal: () => null, setGoal() {} };
  const memoryBlock = { forTurn: async () => { throw new Error('cortex down'); }, afterTurn() {}, onUserMessage() {} };
  const { orc, s, events } = setup(createFakeProvider(say('ok')), { orc: { workmem, memoryBlock, promptInfo: async () => { throw new Error('facts broke'); }, systemPrompt: () => 'SYS' } });
  assert.equal((await orc.send(s.id, 'hello')).reply, 'ok');
  const warns = of(events, 'log').filter(l => l.level === 'warn').map(l => l.text);
  assert.ok(warns.includes('Working memory failed, continuing without it: wm broke'), warns.join(' | '));
  assert.ok(warns.includes('Prompt facts failed, using the plain prompt: facts broke'));
  assert.ok(warns.includes('Memory recall failed: cortex down'));
  assert.deepEqual(of(events, 'turn')[0].stages.filter(x => x.status === 'degraded').map(x => x.name).sort(), ['promptInfo', 'recall', 'workmem']);
});

test('the route is a required stage: when even the plain route throws the turn fails as it always did, and the lock is released', async () => {
  const { orc, s } = setup(createFakeProvider(say('ok')), { orc: { route: () => { throw new Error('router broke'); } } });
  await assert.rejects(orc.send(s.id, 'hello'), /router broke/);
  assert.equal(orc.busy, false);
});

// ---- O3: the provider status cache ----

test('provider status is asked once per 5 s, not once per turn; a model failure drops it; announce() always asks', async () => {
  test.mock.timers.enable({ apis: ['Date'] });
  try {
    const fp = createFakeProvider([[{ type: 'throw', message: 'GPU on fire' }], say('Recovered'), say('again'), say('later')]);
    let probes = 0;
    const status = fp.status;
    fp.status = async () => { probes++; return status(); };
    const { orc, s } = setup(fp);
    await orc.send(s.id, 'one');                    // the first call fails and is retried; the status was asked once, before it
    assert.equal(probes, 1);
    await orc.send(s.id, 'two');                    // the failure dropped the cache: asked again
    assert.equal(probes, 2);
    await orc.send(s.id, 'three');
    assert.equal(probes, 2, 'inside the window: no second probe');
    test.mock.timers.tick(4900);
    await orc.send(s.id, 'four');
    assert.equal(probes, 2);
    test.mock.timers.tick(200);
    await orc.send(s.id, 'five');
    assert.equal(probes, 3, 'past 5 s: asked again');
    await orc.announce();
    assert.equal(probes, 4, 'announce() is a fresh read');
    await orc.send(s.id, 'six');
    assert.equal(probes, 4, 'and it refreshed the cache');
  } finally { test.mock.timers.reset(); }
});

test('a status probe that throws is a not-ready provider for that turn and is not cached', async () => {
  const fp = createFakeProvider(say('ok'));
  let probes = 0;
  fp.status = async () => { probes++; throw new Error('daemon down'); };
  const { orc, s, events } = setup(fp);
  await orc.send(s.id, 'one');
  await orc.send(s.id, 'two');
  assert.equal(probes, 2);
  assert.equal(of(events, 'provider')[0].ready, false);
});

// ---- O4: the turn budget ----

// a model that never finishes but never goes quiet: a token every 15 ms. The per-chunk timeout (timeoutMs) re-arms on each one.
function trickler() {
  return {
    id: 'trickle', label: 'Trickle', capabilities: { tools: false },
    async status() { return { ready: true, detail: 'fake' }; },
    async *chat({ signal }) {
      for (;;) {
        if (signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
        await new Promise(r => setTimeout(r, 15));
        yield { type: 'token', text: 'la ' };
      }
    },
  };
}

// every budget test runs on fake time: nothing here depends on how fast the machine is
async function onFakeTime(fn) {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try { return await fn(); } finally { test.mock.timers.reset(); }
}
// move fake time on until the promise settles (it must within maxMs of fake time); resolves what it resolves
async function drive(p, maxMs = 200000, step = 5) {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  for (let t = 0; t < maxMs && !done; t += step) { await tick(); test.mock.timers.tick(step); }
  await tick();
  assert.ok(done, 'the turn did not end');
  return p;
}

test('a model that trickles tokens forever is ended by the turn budget with a clear answer, not a hang (the per-chunk timeout never fires)', () => onFakeTime(async () => {
  const { orc, s, events, sessions } = setup(trickler(), { orc: { timeoutMs: 5000, turnBudgetMs: { text: 150 } } });
  const t0 = Date.now();
  const res = await drive(orc.send(s.id, 'sing'));
  const took = Date.now() - t0;
  assert.ok(took >= 150 && took < 200, `ended after ${took} ms of fake time`);
  assert.equal(res.error, 'Turn timed out');
  assert.match(res.reply, /ran out of time before finishing that/);
  assert.equal(res.stopped, false);
  assert.equal(orc.busy, false);
  const last = sessions.load(s.id).messages.at(-1);
  assert.deepEqual([last.role, last.error, /ran out of time/.test(last.content)], ['assistant', 'Turn timed out', true]);
  const ph = of(events, 'turn.phase').map(e => e.phase);
  assert.deepEqual(ph.slice(-2), ['error', 'idle']);
  assert.deepEqual(of(events, 'token').map(e => e.text), [res.reply], 'the gate released the honest partial (wave 1 task 2): voice speaks it instead of a generic failure');
}));

test('the per-chunk timeout is kept: silence still ends the turn as "Model timed out" inside a longer budget', () => onFakeTime(async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'half' }, { type: 'hang' }]);
  const { orc, s } = setup(fp, { orc: { timeoutMs: 50, turnBudgetMs: { text: 5000 } } });
  const res = await drive(orc.send(s.id, 'go'));
  assert.equal(res.error, 'Model timed out');
}));

test('the budget depends on where the request came from: a remote turn gets the remote number, voice its own', () => onFakeTime(async () => {
  const remote = setup(trickler(), { orc: { timeoutMs: 5000, turnBudgetMs: { text: 5000, remote: 100 } } });
  assert.equal((await drive(remote.orc.send(remote.s.id, 'sing', { source: 'text', speaker: 'remote' }))).error, 'Turn timed out');
  const voice = setup(trickler(), { orc: { timeoutMs: 5000, turnBudgetMs: { text: 5000, voice: 100 } } });
  assert.equal((await drive(voice.orc.send(voice.s.id, 'sing', { source: 'voice' }))).error, 'Turn timed out');
}));

test('the budget also ends a turn stuck in a tool that listens to its signal (one that ignores it is bounded by its own timeout), and the reply says what the tools did confirm', () => onFakeTime(async () => {
  let toolSignal = null;
  const tools = createToolRunner([
    { name: 'get_time', description: 't', params: {}, async run() { return 'NOON'; } },
    { name: 'slow', description: 's', params: {}, async run(_a, ctx) { toolSignal = ctx.signal; await new Promise(r => ctx.signal.addEventListener('abort', r, { once: true })); return 'cut short'; } },   // listens to its signal, as a tool should
  ]);
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'a', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'tool_call', id: 'b', name: 'slow', args: {} }, { type: 'done' }],
    say('never'),
  ]);
  const { orc, s } = setup(fp, { tools, orc: { ...TOOLS_ON, turnBudgetMs: { text: 250 } } });
  const res = await drive(orc.send(s.id, 'go'));
  assert.equal(res.error, 'Turn timed out');
  assert.match(res.reply, /ran out of time/);
  assert.match(res.reply, /NOON/);
  assert.equal(orc.busy, false);
  assert.ok(toolSignal, 'the tool ran');
}));

test('a stop is still a stop: stopped, no error, even with a budget running', () => onFakeTime(async () => {
  const { orc, s } = setup(trickler(), { orc: { timeoutMs: 5000, turnBudgetMs: { text: 5000 } } });
  const p = orc.send(s.id, 'sing');
  await advance(40);
  orc.stop();
  const res = await drive(p);
  assert.deepEqual([res.stopped, res.error], [true, undefined]);
}));

test('the budget ends a turn whose prep stalls: a stage deadline is clamped to what is left, then the turn answers out of time', () => onFakeTime(async () => {
  const { orc, s, events } = setup(createFakeProvider(say('ok')), { orc: { promptInfo: () => new Promise(() => {}), systemPrompt: () => 'SYS', turnBudgetMs: { text: 120 } } });
  const t0 = Date.now();
  const res = await drive(orc.send(s.id, 'hello'));
  assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0} ms of fake time, the promptInfo deadline alone is 1500`);
  assert.equal(res.error, 'Turn timed out');
  assert.equal(orc.busy, false);
  assert.ok(of(events, 'log').every(l => !/promptInfo|Prompt facts/.test(l.text)), 'an out-of-budget stage is not reported as a stage fault');
}));

// ---- the budget does not pay for loading the model ----

// a model that needs loadMs before its first token (a cold load), then answers; trickle keeps it talking after that
function coldModel({ loadMs, trickle = false }) {
  return {
    id: 'cold', label: 'Cold', capabilities: { tools: false },
    async status() { return { ready: true, detail: 'fake' }; },
    async *chat({ signal }) {
      await new Promise((res, rej) => { const id = setTimeout(res, loadMs); signal?.addEventListener('abort', () => { clearTimeout(id); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true }); });
      if (!trickle) { yield { type: 'token', text: 'Loaded and ready.' }; yield { type: 'done' }; return; }
      for (;;) {
        if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        await new Promise(r => setTimeout(r, 15));
        yield { type: 'token', text: 'la ' };
      }
    },
  };
}

test('a cold model load is not charged to the turn budget: a voice turn whose first token takes 60 s still answers', () => onFakeTime(async () => {
  const { orc, s } = setup(coldModel({ loadMs: 60000 }), { orc: { timeoutMs: 120000 } });
  const res = await drive(orc.send(s.id, 'hello', { source: 'voice' }));
  assert.deepEqual([res.reply, res.error], ['Loaded and ready.', undefined]);
}));

test('...but the clock runs again from the first token: a model that loads slowly and then never stops talking is still cut at 20 s of work', () => onFakeTime(async () => {
  const { orc, s } = setup(coldModel({ loadMs: 60000, trickle: true }), { orc: { timeoutMs: 120000 } });
  const res = await drive(orc.send(s.id, 'hello', { source: 'voice' }));
  assert.equal(res.error, 'Turn timed out');
}));

test('the wait for the first chunk is still bounded: by the per-chunk timeout (timeoutMs), not by the budget', () => onFakeTime(async () => {
  const { orc, s } = setup(coldModel({ loadMs: 600000 }), { orc: { timeoutMs: 120000 } });
  const res = await drive(orc.send(s.id, 'hello', { source: 'voice' }));
  assert.equal(res.error, 'Model timed out');
}));

test('the system prompt sees each tool\'s own risk and untrusted flags, not only its schema', async () => {
  const seen = [];
  const tools = createToolRunner([
    { name: 'get_time', description: 't', params: {}, async run() { return 'NOON'; } },
    { name: 'read_clip', description: 'c', params: {}, untrusted: true, risk: 'safe', hint: 'read_clip: HINT', async run() { return 'x'; } },
    { name: 'wipe_it', description: 'w', params: {}, risk: 'confirm', async run() { return 'y'; } },
  ]);
  const { orc, s } = setup(createFakeProvider([say('ok')]), { tools, orc: { ...TOOLS_ON, systemPrompt: ctx => { seen.push(ctx.tools); return 'SYS'; } } });
  await orc.send(s.id, 'hi');
  const byName = Object.fromEntries(seen[0].map(t => [t.name, t]));
  assert.equal(byName.read_clip.untrusted, true);
  assert.equal(byName.wipe_it.risk, 'confirm');
  assert.equal(byName.get_time.untrusted, undefined);
  assert.equal(byName.read_clip.hint, undefined, 'per-tool hints stay out (owner choice: flags only)');
  assert.deepEqual(Object.keys(byName.get_time).sort(), ['description', 'name', 'params'], 'a plain tool passes as its spec');
});
