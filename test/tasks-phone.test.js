'use strict';
// Borrowing the phone mid-task (docs/superpowers/specs/2026-12-08-phone-borrow-design.md): phone_ask parks a task in awaiting_phone,
// answerPhone resumes it, declinePhone fails the step. Synthetic tools only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');
const { createTaskTools } = require('../src/core/tools/tasks');
const { isReadOnly } = require('../src/core/tasks/effects');
const { NEEDS_PHONE } = require('../src/core/brain/guard');

const askTool = () => createTaskTools({ runner: {} }).find(t => t.name === 'phone_ask');

function setup({ extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phoneask-'));
  let t = 1_000_000;
  const now = () => t;
  const store = createTaskStore({ dir, now });
  const calls = [];
  const told = [];
  const pushed = [];
  const ask = askTool();
  const tools = {
    resolves: () => true,
    async run(name, args, ctx) {
      calls.push({ name, args, ctx });
      if (name === 'phone_ask') return { ok: true, text: await ask.run(args, ctx) };
      return { ok: true, text: `${name} ok` };
    },
  };
  const runner = createTaskRunner({ store, tools, now, detach: false, phoneNotify: item => told.push(item), proactive: null, ...extra });
  return { dir, store, runner, calls, told, pushed, now, advance: ms => { t += ms; }, rm: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const codeSteps = [{ tool: 'open_site', label: 'Open the bank' }, { tool: 'phone_ask', args: { kind: 'code', why: 'The bank texted a code', from: 'BANK' }, label: 'Get the code' }, { tool: 'type_code', args: { code: { $ref: 's2' } } }];

test('phone_ask refuses outside a task, asks with the marker inside one, and checks its args', async () => {
  const ask = askTool();
  assert.equal(ask.effect, 'read');
  assert.notEqual(ask.risk, 'confirm');
  assert.ok(isReadOnly('phone_ask'));
  assert.equal(await ask.run({ kind: 'code', why: 'x' }, {}), 'phone_ask only works as a step of a task.');
  const inTask = { turnId: 'k1', stepKey: 'k1:s1:1' };
  const out = await ask.run({ kind: 'photo', why: 'Need the receipt', of: 'the receipt' }, inTask);
  assert.ok(out.startsWith(NEEDS_PHONE));
  assert.deepEqual(JSON.parse(out.slice(NEEDS_PHONE.length)), { kind: 'photo', why: 'Need the receipt', of: 'the receipt' });
  assert.match(await ask.run({ kind: 'sms', why: 'x' }, inTask), /^Error: kind/);
  assert.match(await ask.run({ kind: 'ok', why: '' }, inTask), /^Error: why/);
  const long = JSON.parse((await ask.run({ kind: 'ok', why: 'w'.repeat(400) }, inTask)).slice(NEEDS_PHONE.length));
  assert.equal(long.why.length, 160);
  const tr = createTaskTools({ runner: {} }).find(t => t.name === 'task_run');
  assert.match(tr.description, /phone_ask/);
});

test('a phone_ask step parks the task awaiting_phone, tells the phone, and only one task may wait', async () => {
  const d = setup();
  try {
    const r = await d.runner.start({ title: 'Log in to the bank', steps: codeSteps });
    assert.equal(r.ok, false);
    assert.ok(r.text.startsWith(NEEDS_PHONE), r.text);
    const t = d.store.get(r.task.id);
    assert.equal(t.status, 'awaiting_phone');
    assert.equal(t.steps[1].status, 'pending');
    assert.deepEqual({ ...t.steps[1].phone, runAs: undefined }, { kind: 'code', why: 'The bank texted a code', from: 'BANK', of: null, asked: 1_000_000, expires: 1_000_000 + 10 * 60000, runAs: undefined });
    assert.equal(t.steps[1].result, null);
    assert.deepEqual(d.told, [{ kind: 'task-phone', text: 'Log in to the bank: needs your phone' }]);
    assert.deepEqual(d.calls.map(c => c.name), ['open_site', 'phone_ask']);
    assert.match(d.runner.status(t.id).text, /s2 phone_ask: waiting for your phone/);
    // a second task cannot start while this one waits on him, and the waiting task does not resume
    const other = await d.runner.start({ title: 'Other', steps: [{ tool: 'look' }] });
    assert.equal(other.ok, false);
    assert.match(other.text, /waiting for your answer on the phone/);
    const res = await d.runner.resume(t.id);
    assert.equal(res.ok, false);
    assert.match(res.text, /phone/);
  } finally { d.rm(); }
});

test('NEEDS_PHONE from any other tool is not a phone request', async () => {
  const d = setup();
  try {
    const runner = createTaskRunner({ store: d.store, now: d.now, detach: false, tools: { resolves: () => true, run: async () => ({ ok: true, text: `${NEEDS_PHONE}{"kind":"code","why":"x"}` }) } });
    const r = await runner.start({ title: 'T', steps: [{ tool: 'web_read' }] });
    assert.equal(r.task.status, 'done');
  } finally { d.rm(); }
});

test('answerPhone resumes the run: $ref gets the real code while the stored file is redacted', async () => {
  const d = setup();
  try {
    const { task } = await d.runner.start({ title: 'Bank', steps: codeSteps });
    assert.equal((await d.runner.answerPhone(task.id, 's2', { kind: 'photo' })).ok, false, 'the kind must match');
    assert.equal((await d.runner.answerPhone(task.id, 's1', { kind: 'code', value: '123456' })).ok, false, 'the step must be the waiting one');
    assert.equal((await d.runner.answerPhone(task.id, 's2', { kind: 'code', value: '12 34' })).ok, false, 'a bad code is refused');
    const r = await d.runner.answerPhone(task.id, 's2', { kind: 'code', value: '123456' });
    assert.equal(r.ok, true, r.text);
    await d.runner.idle();
    assert.equal(d.calls.at(-1).name, 'type_code');
    assert.equal(d.calls.at(-1).args.code, '123456');
    const t = d.store.get(task.id);
    assert.equal(t.status, 'done');
    assert.equal(t.steps[1].status, 'done');
    assert.equal(t.steps[1].phone, undefined);
    assert.equal(t.steps[1].result.text, 'Code received from the phone (6 digits)');
    assert.ok(!fs.readFileSync(path.join(d.dir, `${task.id}.json`), 'utf8').includes('123456'));
  } finally { d.rm(); }
});

test('a later step needing a code lost from memory fails with a clear reason', async () => {
  const d = setup();
  try {
    const steps = [...codeSteps.slice(0, 2), { tool: 'pause_here' }, codeSteps[2]];
    const { task } = await d.runner.start({ title: 'Bank', steps });
    // a fresh runner over the same store: the PC restarted after the answer
    await d.runner.answerPhone(task.id, 's2', { kind: 'code', value: 'AB-12' });
    await d.runner.idle();
    assert.equal(d.store.get(task.id).status, 'done');
    const t = d.store.get(task.id);
    t.steps[3].status = 'pending'; t.status = 'paused';
    d.store.save(t);
    const fresh = createTaskRunner({ store: d.store, now: d.now, detach: false, tools: { resolves: () => true, run: async n => ({ ok: true, text: `${n} ok` }) } });
    const r = await fresh.resume(task.id);
    assert.equal(r.ok, false);
    assert.match(r.text, /kept in memory only/);
  } finally { d.rm(); }
});

test('location and ok answers; a photo is saved in the task folder and deleted with the task', async () => {
  const d = setup();
  try {
    const loc = (await d.runner.start({ title: 'Where', steps: [{ tool: 'phone_ask', args: { kind: 'location', why: 'Find the nearest store' } }, { tool: 'find', args: { at: { $ref: 's1' } } }] })).task;
    assert.equal(d.store.get(loc.id).steps[0].phone.expires, 1_000_000 + 30 * 60000);
    assert.equal((await d.runner.answerPhone(loc.id, 's1', { kind: 'location', lat: 95, lon: 0 })).ok, false);
    assert.equal((await d.runner.answerPhone(loc.id, 's1', { kind: 'location', lat: 32.123456, lon: -99.5 })).ok, true);
    await d.runner.idle();
    assert.equal(d.calls.at(-1).args.at, '32.123456,-99.5');
    assert.equal(d.store.get(loc.id).steps[0].result.text, 'Location received from the phone');

    const ok = (await d.runner.start({ title: 'Pay', steps: [{ tool: 'phone_ask', args: { kind: 'ok', why: 'About to pay' } }, { tool: 'pay' }] })).task;
    await d.runner.answerPhone(ok.id, 's1', { kind: 'ok' });
    await d.runner.idle();
    assert.equal(d.store.get(ok.id).status, 'done');
    assert.equal(d.store.get(ok.id).steps[0].result.text, 'Approved on the phone');

    const ph = (await d.runner.start({ title: 'Snap', steps: [{ tool: 'phone_ask', args: { kind: 'photo', why: 'Need the meter', of: 'the meter' } }, { tool: 'read', args: { p: { $ref: 's1' } } }] })).task;
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 1)]);
    const r = await d.runner.answerPhone(ph.id, 's1', { kind: 'photo', image: jpeg, description: 'A gas meter reading 01234.' });
    assert.equal(r.ok, true, r.text);
    await d.runner.idle();
    const file = path.join(d.dir, ph.id, 's1.jpg');
    assert.deepEqual(fs.readFileSync(file), jpeg);
    const t = d.store.get(ph.id);
    assert.equal(t.steps[0].result.text, `${file}\nShows: A gas meter reading 01234.`);
    assert.equal(t.tainted, true, 'a model description of a photo is outside text');
    d.store.remove(ph.id);
    assert.ok(!fs.existsSync(path.join(d.dir, ph.id)));
  } finally { d.rm(); }
});

test('declinePhone fails the step and the task', async () => {
  const d = setup();
  try {
    const { task } = await d.runner.start({ title: 'Bank', steps: codeSteps });
    assert.equal(d.runner.declinePhone(task.id, 's1').ok, false);
    const r = d.runner.declinePhone(task.id, 's2');
    assert.equal(r.ok, true, r.text);
    const t = d.store.get(task.id);
    assert.equal(t.status, 'failed');
    assert.equal(t.steps[1].status, 'failed');
    assert.equal(t.steps[1].result.text, 'He declined on the phone');
    assert.equal(t.steps[1].phone, undefined);
    assert.ok(!d.calls.some(c => c.name === 'type_code'));
  } finally { d.rm(); }
});

test('an expired request pauses the task; resume asks the phone again', async () => {
  const d = setup();
  try {
    const { task } = await d.runner.start({ title: 'Bank', steps: codeSteps });
    d.advance(10 * 60000 + 1);
    const late = await d.runner.answerPhone(task.id, 's2', { kind: 'code', value: '123456' });
    assert.equal(late.ok, false);
    assert.match(late.text, /expired/);
    let t = d.store.get(task.id);
    assert.equal(t.status, 'paused');
    assert.equal(t.steps[1].phone, undefined);
    assert.equal(t.steps[1].status, 'pending');
    // expiry is also noticed on read
    const r = await d.runner.resume(task.id);
    assert.ok(r.text.startsWith(NEEDS_PHONE), r.text);
    t = d.store.get(task.id);
    assert.equal(t.status, 'awaiting_phone');
    d.advance(10 * 60000 + 1);
    assert.match(d.runner.status(task.id).text, /is paused/);
    assert.equal(d.runner.current().status, 'paused');
    assert.equal(d.told.length, 2);
  } finally { d.rm(); }
});

test('pause and cancel of an awaiting_phone task clear the request and the secrets', async () => {
  const d = setup();
  try {
    const steps = [codeSteps[1], { tool: 'phone_ask', args: { kind: 'ok', why: 'Then pay' } }, { tool: 'type_code', args: { code: { $ref: 's1' } } }];
    const { task } = await d.runner.start({ title: 'Two asks', steps });
    await d.runner.answerPhone(task.id, 's1', { kind: 'code', value: '987654' });
    await d.runner.idle();
    assert.equal(d.store.get(task.id).status, 'awaiting_phone');
    const p = d.runner.pause(task.id);
    assert.equal(p.ok, true, p.text);
    let t = d.store.get(task.id);
    assert.equal(t.status, 'paused');
    assert.equal(t.steps[1].phone, undefined);
    // the code is gone with the pause: the step that needs it fails clearly instead of typing a redacted line
    await d.runner.resume(task.id);
    await d.runner.answerPhone(task.id, 's2', { kind: 'ok' });
    await d.runner.idle();
    t = d.store.get(task.id);
    assert.equal(t.status, 'failed');
    assert.ok(!d.calls.some(c => c.name === 'type_code'));

    const c = (await d.runner.start({ title: 'Cancel me', steps: codeSteps })).task;
    assert.equal(d.runner.cancel(c.id).ok, true);
    t = d.store.get(c.id);
    assert.equal(t.status, 'cancelled');
    assert.equal(t.steps[1].phone, undefined);
    assert.equal((await d.runner.answerPhone(c.id, 's2', { kind: 'code', value: '123456' })).ok, false);
  } finally { d.rm(); }
});

test('a detached run announces the phone request as a question', async () => {
  const pushed = [];
  const d = setup({ extra: { detach: true, proactive: { push: x => pushed.push(x) } } });
  try {
    const r = await d.runner.start({ title: 'Bank', steps: codeSteps });
    assert.equal(r.ok, true);
    await d.runner.idle();
    assert.equal(d.store.get(r.task.id).status, 'awaiting_phone');
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].ask, true);
    assert.equal(pushed[0].text, 'Your task "Bank" needs your phone: the code texted to you.');
  } finally { d.rm(); }
});
