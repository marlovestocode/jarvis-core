// The model arbiter (turn/arbiter.js, blueprint O6): one slot for the model, lanes voice > text > remote > background, background yields.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createArbiter, LANES, YIELD_REASON } = require('../src/core/turn/arbiter');
const { createRegistry } = require('../src/core/providers/provider');

const tick = () => new Promise(r => setImmediate(r));
const abortErr = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// a provider whose chat() stays open until released or aborted; every call is recorded with the signal it got
function gated(id = 'g') {
  const calls = [];
  return {
    id, label: id, capabilities: { tools: true },
    calls,
    resolveModel: function () { return `model-of-${this.id}`; },
    async status() { return { ready: true }; },
    async *chat({ signal, tag }) {
      const c = { tag, signal, finished: false, release: null };
      calls.push(c);
      await new Promise((res, rej) => {
        c.release = res;
        signal?.addEventListener('abort', () => rej(abortErr()), { once: true });
      });
      c.finished = true;
      yield { type: 'token', text: `done ${tag}` };
      yield { type: 'done' };
    },
    async constrain({ signal, tag }) { calls.push({ tag, signal, constrain: true }); return { tag }; },
  };
}
const drain = async it => { const out = []; for await (const c of it) out.push(c); return out; };

test('lanes, highest first: voice, text, remote, background', () => {
  assert.deepEqual([...LANES], ['voice', 'text', 'remote', 'background']);
});

test('one holder at a time; the next in line is the highest lane, first come first served inside a lane', async () => {
  const arb = createArbiter();
  const first = await arb.acquire('text');
  const order = [];
  const leases = [];
  const want = (lane, tag) => arb.acquire(lane).then(l => { order.push(tag); leases.push(l); });
  want('background', 'bg'); want('remote', 'remote'); want('text', 'text1'); want('voice', 'voice1'); want('text', 'text2'); want('voice', 'voice2');
  await tick();
  assert.equal(arb.stats().waiting.length, 6);
  first.release();
  for (let i = 0; i < 6; i++) { await tick(); assert.equal(order.length, i + 1, 'one at a time'); leases[i].release(); }
  assert.deepEqual(order, ['voice1', 'voice2', 'text1', 'text2', 'remote', 'bg']);
});

test('a turn lane never takes the slot from another turn lane: a voice request waits for a running text call', async () => {
  const arb = createArbiter();
  const text = await arb.acquire('text');
  let got = false;
  const v = arb.acquire('voice').then(l => { got = true; return l; });
  await tick();
  assert.equal(got, false);
  assert.equal(text.signal.aborted, false, 'the text call is not cut');
  text.release();
  (await v).release();
});

test('a background holder yields when a turn lane needs the slot: its signal aborts with reason "yield", then the turn gets the slot', async () => {
  const arb = createArbiter();
  const bg = await arb.acquire('background');
  let got = false;
  const v = arb.acquire('voice').then(l => { got = true; return l; });
  await tick();
  assert.equal(bg.signal.aborted, true);
  assert.equal(bg.signal.reason, YIELD_REASON);
  assert.equal(got, false, 'the slot is the background caller\'s until it lets go');
  bg.release();
  await tick();
  assert.equal(got, true);
  (await v).release();
});

test('a background request waits behind every turn lane and never makes another background holder yield', async () => {
  const arb = createArbiter();
  const bg1 = await arb.acquire('background');
  const bg2 = arb.acquire('background');
  await tick();
  assert.equal(bg1.signal.aborted, false);
  bg1.release();
  (await bg2).release();
});

test('an unknown lane is background', async () => {
  const arb = createArbiter();
  const l = await arb.acquire('whoever');
  assert.equal(arb.stats().holder, 'background');
  l.release();
  assert.equal(arb.stats().holder, null);
});

test('a caller that aborts while waiting leaves the line and gets an AbortError; release() twice is harmless', async () => {
  const arb = createArbiter();
  const held = await arb.acquire('voice');
  const ac = new AbortController();
  const w = arb.acquire('text', ac.signal);
  const caught = w.catch(e => e);
  await tick();
  ac.abort();
  assert.equal((await caught).name, 'AbortError');
  assert.deepEqual(arb.stats().waiting, []);
  held.release(); held.release();
  await (await arb.acquire('text')).release();
  assert.equal(arb.stats().holder, null);
});

test('wrap(): chat() and constrain() take the slot in the view\'s lane; everything else on the provider is left as it was', async () => {
  const arb = createArbiter();
  const base = gated('m');
  const p = arb.wrap(base);
  assert.deepEqual([p.id, p.label, p.capabilities.tools], ['m', 'm', true]);
  assert.equal(p.resolveModel(), 'model-of-m', 'methods keep their this');
  assert.deepEqual(await p.status(), { ready: true });
  assert.equal(p.lane, 'background', 'a caller that does not say who it is is background');
  assert.equal(p.inLane('voice').lane, 'voice');
  // constrain in the voice lane holds the slot while it runs
  const v = p.inLane('voice');
  assert.deepEqual(await v.constrain({ tag: 'c' }), { tag: 'c' });
  assert.equal(arb.stats().holder, null, 'and lets go of it');
  // chat holds the slot from its first chunk to its end
  const it = v.chat({ tag: 'one' });
  const drained = drain(it);
  await tick();
  assert.equal(arb.stats().holder, 'voice');
  base.calls.find(c => c.tag === 'one').release();
  assert.deepEqual((await drained).map(c => c.type), ['token', 'done']);
  assert.equal(arb.stats().holder, null);
});

test('a provider without constrain() still has none after wrapping (callers check for it)', () => {
  const arb = createArbiter();
  const p = arb.wrap({ id: 'x', async *chat() {} });
  assert.equal(p.constrain, undefined);
  assert.equal(typeof p.chat, 'function');
});

test('a consumer that stops reading releases the slot (the generator is closed)', async () => {
  const arb = createArbiter();
  const base = { id: 'x', async *chat() { yield { type: 'token', text: 'a' }; yield { type: 'token', text: 'b' }; } };
  const v = arb.wrap(base).inLane('text');
  for await (const c of v.chat({})) { assert.equal(c.text, 'a'); break; }
  assert.equal(arb.stats().holder, null);
});

test('a background chat is aborted when a voice call arrives, and the voice call then runs (end to end through wrapped providers)', async () => {
  const arb = createArbiter();
  const base = gated('m');
  const p = arb.wrap(base);
  const summariser = drain(p.chat({ tag: 'summary' }));   // default lane: background
  const lost = summariser.catch(e => e);
  await tick();
  assert.equal(arb.stats().holder, 'background');
  const turn = drain(p.inLane('voice').chat({ tag: 'turn' }));
  await tick();
  assert.equal((await lost).name, 'AbortError', 'the summariser yielded');
  assert.equal(base.calls[0].signal.reason, YIELD_REASON);
  await tick();
  assert.equal(arb.stats().holder, 'voice');
  base.calls.find(c => c.tag === 'turn').release();
  assert.equal((await turn)[0].text, 'done turn');
});

test('wrapRegistry(): get() hands out arbitrated providers (background by default), add() and list() go to the registry', () => {
  const arb = createArbiter();
  const reg = createRegistry();
  const wrapped = arb.wrapRegistry(reg);
  wrapped.add(gated('m'));
  assert.deepEqual(wrapped.list(), [{ id: 'm', label: 'm' }]);
  assert.equal(wrapped.get('m').lane, 'background');
  assert.equal(wrapped.get('nope'), undefined);
  assert.equal(reg.get('m').lane, undefined, 'the registry itself is untouched');
});
