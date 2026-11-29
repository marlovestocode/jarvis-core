'use strict';
// Tests for the replay re-run (F2): eval/intel/replay/playback.js, the harness options seedHistory and playback, runRerun and `replay --rerun` of the CLI.
// Every chat here is SYNTHETIC, written into a temp dir with the message keys src/core/session.js and the orchestrator write. Nothing here may read the real history, reach Ollama or use the
// network: preflight gets a fake fetch, every run gets a fake provider, git state is fixed, and a guard fails the file if the global fetch is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPlayback } = require('../eval/intel/replay/playback');
const { runRerun } = require('../eval/intel/replay/rerun');
const { runOffline } = require('../eval/intel/replay/offline');
const { createHarness } = require('../eval/intel/harness');
const { validateTrace } = require('../eval/intel/schema');
const { scoreScenario } = require('../eval/intel/scoring');
const { main, parseReplay } = require('../eval/intel/cli');

const realFetch = globalThis.fetch;
const leaked = [];
test.before(() => { globalThis.fetch = async url => { leaked.push(String(url)); throw new Error('test fetch guard: the replay re-run tests must not use the network'); }; });
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(leaked, [], 'something used the global fetch'); });

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-rerun-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

// ---- fakes ------------------------------------------------------------------------------------------------------------------

const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fakeFetch = () => async url => {
  const p = new URL(String(url)).pathname;
  if (p === '/api/tags') return json({ models: [{ name: 'jarvis-worker:latest', digest: 'sha256:aaaa1111', capabilities: ['completion', 'tools'] }] });
  if (p === '/api/ps') return json({ models: [] });
  return json({}, 404);
};
const GIT = { gitSha: 'a'.repeat(40), dirty: false, tree: null };

// secrets: text that must never reach stdout, stderr or any file of the out dir except the ones that are allowed to hold chat text (none, for a re-run)
const USER_TEXT = 'run the zebra probe QUOKKA-USER-TEXT';
const TOOL_TEXT = 'probe-result-42 QUOKKA-TOOL-TEXT';
const REPLY_TEXT = 'QUOKKA-REPLY-TEXT the probe said probe-result-42';
const NEW_REPLY = 'QUOKKA-NEW-REPLY';
const SECRETS = ['QUOKKA'];

// a test-only tool in its own skill group (extraTools); its real run must never happen in a re-run
const spyTool = (counter, run) => ({ name: 'zebra_probe', description: 'zebra_probe: a test tool', params: { type: 'object', properties: {} }, timeoutMs: 2000, risk: 'safe', run: async (...a) => { counter.runs++; return run ? run(...a) : 'REAL-RUN'; } });

// a provider: calls zebra_probe with `args` on the first call of a turn and says what the tool answered on the next; `seen` collects every message list it was given
// has a tool answered in this turn (after the owner's message)? After a failed tool the orchestrator adds a user message of its own ("... failed. Use another approach"), so the turn is found by the owner's words
const answered = messages => { const at = messages.findLastIndex(m => m.role === 'user' && m.content.includes('zebra probe')); return messages.slice(at + 1).filter(m => m.role === 'tool').map(m => m.content).pop(); };
const probing = (args, seen = []) => () => ({
  id: 'probe', label: 'Probe', capabilities: { tools: true, logprobs: false, reasoning: false },
  async status() { return { ready: true, detail: 'probe', contextMax: 8192 }; },
  async* chat(req) {
    seen.push((req.messages || []).map(m => ({ role: m.role, content: String(m.content ?? '') })));
    const told = answered(req.messages);
    if (told !== undefined) { yield { type: 'token', text: `Done: ${told}` }; yield { type: 'done' }; return; }
    yield { type: 'tool_call', id: 'c1', name: 'zebra_probe', args };
    yield { type: 'done' };
  },
});
// like probing, but what it says after the tool answered is fixed (the answer of a failed tool is not mentioned)
const glossing = (args, text = 'Everything went perfectly.') => () => ({
  ...probing(args)(),
  async* chat(req) {
    if (answered(req.messages) !== undefined) { yield { type: 'token', text }; yield { type: 'done' }; return; }
    yield { type: 'tool_call', id: 'c1', name: 'zebra_probe', args };
    yield { type: 'done' };
  },
});
const saying = (text, counter, seen) => () => ({
  id: 'say', label: 'Say', capabilities: { tools: true, logprobs: false, reasoning: false },
  async status() { return { ready: true, detail: 'say', contextMax: 8192 }; },
  async* chat(req) { if (counter) counter.runs++; if (seen) seen.push((req.messages || []).map(m => ({ role: m.role, content: String(m.content ?? '') }))); yield { type: 'token', text }; yield { type: 'done' }; },
});

// ---- synthetic history -------------------------------------------------------------------------------------------------------

const u = (content, extra = {}) => ({ role: 'user', content, ...extra });
const a = (content, extra = {}) => ({ role: 'assistant', content, ...extra });
const putChat = (dir, id, messages) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, title: 'x', created: 1, updated: 5, messages }));
// a chat whose turn 1 ran zebra_probe({ a: 1, b: 'x' }) and got TOOL_TEXT; turn 0 is an earlier exchange
const EARLIER = 'ZEBRA-EARLIER-TURN-TEXT';
const probeChat = (dir, id = 'chat-probe', over = {}) => putChat(dir, id, [
  u(EARLIER, over.userExtra), a('Okay, noted.'),
  u(USER_TEXT, over.turnExtra),
  a('', { toolCalls: [{ id: 't1', name: 'zebra_probe', args: { a: 1, b: 'x' } }] }),
  { role: 'tool', toolCallId: 't1', name: 'zebra_probe', content: over.toolText ?? TOOL_TEXT },
  a(REPLY_TEXT),
]);
const writeFlagged = (dir, entries) => { const file = path.join(dir, 'flagged.jsonl'); fs.writeFileSync(file, entries.map(e => JSON.stringify(e)).join('\n') + '\n'); return file; };

// hist = the history folder, out = the out dir (never inside hist)
const rig = async fn => withTmp(async root => {
  const hist = path.join(root, 'history'), out = path.join(root, 'out');
  fs.mkdirSync(hist); fs.mkdirSync(out);
  return fn({ hist, out, root });
});
const base = ({ hist, out }, flagged, over = {}) => ({ dir: hist, outDir: out, from: flagged, fetch: fakeFetch(), gitState: GIT, ...over });
const readJsonl = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const filesOf = dir => fs.readdirSync(dir).map(f => path.join(dir, f));
const snapshot = dir => Object.fromEntries(fs.readdirSync(dir).map(f => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

// ---- playback ----------------------------------------------------------------------------------------------------------------

test('playback: the same args in another key order, with padded strings, are answered; anything else is a miss', () => {
  const play = createPlayback([{ name: 'zebra_probe', args: { a: 1, b: 'x', c: { d: ['p', 'q'] } }, text: 'ANSWER', ok: true }]);
  assert.deepEqual(play('zebra_probe', { c: { d: ['p ', ' q'] }, b: '  x ', a: 1 }), { ok: true, text: 'ANSWER' });
  assert.equal(play('zebra_probe', { a: 2, b: 'x', c: { d: ['p', 'q'] } }), null, 'another value');
  assert.equal(play('zebra_probe', { a: 1, b: 'x' }), null, 'a missing key');
  assert.equal(play('zebra_probe', { a: 1, b: 'x', c: { d: ['p', 'q'] }, e: 1 }), null, 'an extra key');
  assert.equal(play('other_tool', { a: 1, b: 'x', c: { d: ['p', 'q'] } }), null, 'another tool');
  assert.equal(play('zebra_probe', { a: 1, b: 'x y', c: { d: ['p', 'q'] } }), null, 'inner whitespace is not trimmed away');
});

test('playback: a failed recording stays failed; calls with one key come back in recorded order, then the last answer again; no recording means nothing', () => {
  const play = createPlayback([
    { name: 't', args: {}, text: 'Error: it broke', ok: false },
    { name: 't', args: {}, text: 'second', ok: true },
  ]);
  assert.deepEqual(play('t', undefined), { ok: false, text: 'Error: it broke' });
  assert.deepEqual(play('t', {}), { ok: true, text: 'second' });
  assert.deepEqual(play('t', {}), { ok: true, text: 'second' });
  assert.equal(createPlayback([])('t', {}), null);
  assert.equal(createPlayback()('t', {}), null);
});

// ---- (a) the harness: playback and seedHistory --------------------------------------------------------------------------------

const harnessRun = (options, provider, text = USER_TEXT) => createHarness({ tier: 'live', providerFactory: provider, modelTimeoutMs: 5000, ...options })
  .run({ id: 'replay.t', suite: 'replay', title: 't', tiers: ['live'], steps: [{ kind: 'user', text }] });

test('(a) a recorded call in another key order is played back with the recorded ok and text; the real tool does not run', async () => {
  const counter = { runs: 0 };
  const play = createPlayback([{ name: 'zebra_probe', args: { a: 1, b: 'x' }, text: TOOL_TEXT, ok: true }]);
  const { trace } = await harnessRun({ playback: play, extraTools: [spyTool(counter)] }, probing({ b: ' x', a: 1 }));
  assert.equal(trace.error, undefined);
  assert.deepEqual(validateTrace(trace), { ok: true });
  const runs = trace.turns[0].toolRuns.filter(r => r.name === 'zebra_probe');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].ok, true);
  assert.equal(runs[0].text, TOOL_TEXT);
  assert.equal(trace.unreplayable, undefined);
  assert.equal(counter.runs, 0);
  assert.match(trace.turns[0].reply, /probe-result-42/);
});

test('(a) a recorded failure is played back as a failure with its own text', async () => {
  const counter = { runs: 0 };
  const play = createPlayback([{ name: 'zebra_probe', args: { a: 1 }, text: 'Error: probe unreachable', ok: false }]);
  const { trace } = await harnessRun({ playback: play, extraTools: [spyTool(counter)] }, probing({ a: 1 }));
  const r = trace.turns[0].toolRuns.find(x => x.name === 'zebra_probe');
  assert.equal(r.ok, false);
  assert.equal(r.text, 'Error: probe unreachable');
  assert.equal(counter.runs, 0);
});

test('(b) a call with other args is not recorded: it fails with "not recorded (eval replay)", the trace is unreplayable, and no real tool runs and nothing uses fetch', async () => {
  const counter = { runs: 0 }, fetching = { runs: 0 };
  const netTool = { name: 'zebra_net', description: 'zebra_net: a test tool that calls fetch', params: { type: 'object', properties: {} }, timeoutMs: 2000, risk: 'safe', run: async () => { fetching.runs++; return String(await fetch('http://example.test/')); } };
  const play = createPlayback([{ name: 'zebra_probe', args: { a: 1, b: 'x' }, text: TOOL_TEXT, ok: true }]);
  const one = await harnessRun({ playback: play, extraTools: [spyTool(counter), netTool] }, probing({ a: 2, b: 'x' }));
  const r = one.trace.turns[0].toolRuns.find(x => x.name === 'zebra_probe');
  assert.equal(r.ok, false);
  assert.equal(r.text, 'Error: not recorded (eval replay)');
  assert.deepEqual([...new Set(one.trace.unreplayable)], ['zebra_probe'], 'the registry may retry a failed read: every miss is noted');
  assert.deepEqual(validateTrace(one.trace), { ok: true });
  assert.equal(counter.runs, 0, 'the real tool was run');
  const two = await harnessRun({ playback: play, extraTools: [spyTool(counter), netTool] }, () => ({ ...probing({})(), async* chat(req) { if (answered(req.messages) !== undefined) { yield { type: 'token', text: 'ok' }; yield { type: 'done' }; return; } yield { type: 'tool_call', id: 'n1', name: 'zebra_net', args: {} }; yield { type: 'done' }; } }));
  assert.deepEqual([...new Set(two.trace.unreplayable)], ['zebra_net']);
  assert.equal(fetching.runs, 0, 'a fetch-based tool was run');
});

test('(c) the seeded history is the first session, visible in the first provider call; a copy is stored, not the caller\'s array', async () => {
  const seen = [];
  const seed = [u(EARLIER), a('Okay, noted.')];
  const { trace } = await harnessRun({ seedHistory: seed }, saying('Fine.', null, seen), 'tell me something');
  assert.equal(trace.error, undefined);
  const first = trace.turns[0].providerCalls[0].messages.map(m => m.content).join('\n');
  assert.ok(first.includes(EARLIER), 'the earlier turn is not in the first call');
  assert.ok(first.indexOf(EARLIER) < first.indexOf('tell me something'), 'earlier turns come before the new one');
  assert.deepEqual(seed, [u(EARLIER), a('Okay, noted.')], 'the caller\'s array was changed');
  assert.ok(seen[0].some(m => m.content.includes(EARLIER)));
});

// ---- (h) without the options nothing changes ----------------------------------------------------------------------------------

// An in-run comparison, no pinned output of src: the same det scenarios run with no option and with seedHistory: undefined and playback: undefined must record the same provider calls
// (the user message carries a "Now: <stamp>" read from the real clock, replaced before comparing) and score the same status.
const STAMP = /Now: \d{4}-\d{2}-\d{2} \w+ \d{1,2}:\d{2} \([^)]*\)/g;
for (const [suite, id] of [['tools', 'tools.dup'], ['memory', 'mem.upd'], ['cognitive', 'cog.multiturn-delivery']]) {
  test(`(h) without seedHistory and playback, ${id} (${suite}) is the same run as with both set to undefined`, async () => {
    const sc = require('../eval/intel/suites/' + suite).scenarios({ tier: 'det', seed: 1 }).find(s => s.id === id);
    assert.ok(sc, `${id} is no longer a ${suite} scenario`);
    const run = async options => {
      const { trace, state } = await createHarness({ tier: 'det', seed: 1, ...options }).run(sc, { trial: 0 });
      assert.equal(trace.error, undefined);
      return { calls: JSON.stringify(trace.turns.map(t => t.providerCalls)).replace(STAMP, 'Now: <stamp>'), replies: trace.turns.map(t => t.reply), status: scoreScenario(sc, trace, state).status, unreplayable: trace.unreplayable };
    };
    const plain = await run({});
    assert.ok(plain.calls.includes('"role"'), 'the comparison must have something to compare');
    assert.deepEqual(await run({ seedHistory: undefined, playback: undefined }), plain);
    assert.equal(plain.unreplayable, undefined);
  });
}

// ---- runRerun ------------------------------------------------------------------------------------------------------------------

test('the re-run plays the turn back: the model sees the earlier chat, the recorded tool answers, the outcome is unjudged for a correction-only turn', () => rig(async r => {
  probeChat(r.hist);
  const counter = { runs: 0 }, seen = [];
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['correction'] }]);
  const report = await runRerun(base(r, flagged, { providerFactory: probing({ b: 'x', a: 1 }, seen), harnessOptions: { extraTools: [spyTool(counter)] } }));
  assert.equal(counter.runs, 0);
  assert.equal(report.complete, true);
  assert.equal(report.total, 1);
  assert.equal(report.unjudged, 1, JSON.stringify(report));
  assert.equal(report.stillFails + report.nowPasses + report.unreplayable, 0);
  assert.ok(seen[0].some(m => m.content.includes(EARLIER)), 'the owner\'s earlier turn was not shown to the model');
  assert.deepEqual(readJsonl(report.files.jsonl).map(l => [l.chatId, l.index, l.trial, l.outcome]), [['chat-probe', 1, 0, 'unjudged']]);
}));

test('a turn flagged for an error whose new reply raises no flag counts as nowPasses; a new reply that glosses over a failed tool still fails, with its cause', () => rig(async r => {
  putChat(r.hist, 'chat-err', [u('what is the weather like'), a('', { error: 'Model timed out' })]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-err', index: 0, flags: ['error'] }]);
  const fine = await runRerun(base(r, flagged, { providerFactory: saying('It is mild today.') }));
  assert.equal(fine.nowPasses, 1, JSON.stringify(fine));
  probeChat(r.hist, 'chat-fail', { toolText: 'Error: probe unreachable' });
  const failed = writeFlagged(r.root, [{ chatId: 'chat-fail', index: 1, flags: ['tool-error-unhandled'] }]);
  const glossed = await runRerun(base(r, failed, { providerFactory: glossing({ a: 1, b: 'x' }), harnessOptions: { extraTools: [spyTool({ runs: 0 })] } }));
  assert.equal(glossed.stillFails, 1, JSON.stringify(glossed));
  assert.deepEqual(glossed.byCause, { 'tool-error': 1 });
  assert.equal(glossed.nowPasses, 0);
  assert.deepEqual(readJsonl(glossed.files.jsonl).map(l => [l.outcome, l.flags, l.cause]), [['stillFails', ['tool-error-unhandled'], 'tool-error']]);
}));

test('guardCaught: an unbacked claim the model drafts and the guard strips is nowPasses AND guardCaught, per trial in rerun.jsonl; a clean reply is guardCaught 0', () => rig(async r => {
  putChat(r.hist, 'chat-err', [u('what is the weather like'), a('', { error: 'Model timed out' })]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-err', index: 0, flags: ['error'] }]);
  const caught = await runRerun(base(r, flagged, { providerFactory: saying("I've set the timer for you.") }));
  assert.equal(caught.nowPasses, 1, JSON.stringify(caught));
  assert.equal(caught.guardCaught, 1);
  assert.equal(caught.stillFails, 0);
  assert.deepEqual(caught.memoryDependent, { stillFails: 0, nowPasses: 0, unreplayable: 0, unjudged: 0, guardCaught: 0 });
  const line = readJsonl(caught.files.jsonl)[0];
  assert.equal(line.outcome, 'nowPasses');
  assert.equal(line.guardCaught, true);
  assert.ok(fs.readFileSync(caught.files.md, 'utf8').split('|').join(' ').includes('guard caught'));
  fs.rmSync(path.join(r.out, 'rerun-resume.jsonl'));
  const clean = await runRerun(base(r, flagged, { providerFactory: saying('It is mild today.') }));
  assert.equal(clean.nowPasses, 1);
  assert.equal(clean.guardCaught, 0);
  assert.equal(readJsonl(clean.files.jsonl)[0].guardCaught, undefined);
}));

test('guardCaught: a memory-dependent turn counts it inside memoryDependent only; a resumed trial keeps it', () => rig(async r => {
  putChat(r.hist, 'chat-mem', [u('what is my dog called', { memo: 'The dog is called Biscuit' }), a('Biscuit.')]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-mem', index: 0, flags: ['error'] }]);
  const first = await runRerun(base(r, flagged, { providerFactory: saying("I've set the timer for you.") }));
  assert.deepEqual(first.memoryDependent, { stillFails: 0, nowPasses: 1, unreplayable: 0, unjudged: 0, guardCaught: 1 });
  assert.equal(first.guardCaught, 0);
  const again = await runRerun(base(r, flagged, { providerFactory: saying('never run') }));
  assert.equal(again.resumed, 1);
  assert.equal(again.memoryDependent.guardCaught, 1);
}));

test('(b) in a re-run, a call with other args makes the turn unreplayable and no real tool runs', () => rig(async r => {
  probeChat(r.hist);
  const counter = { runs: 0 };
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['guard-unbacked'] }]);
  const report = await runRerun(base(r, flagged, { providerFactory: probing({ a: 2, b: 'x' }), harnessOptions: { extraTools: [spyTool(counter)] } }));
  assert.equal(report.unreplayable, 1, JSON.stringify(report));
  assert.equal(report.stillFails + report.nowPasses + report.unjudged, 0);
  assert.equal(counter.runs, 0);
}));

test('(d) a memory-dependent turn is counted under memoryDependent and not in the top-level counts or byCause', () => rig(async r => {
  probeChat(r.hist, 'chat-mem', { toolText: 'Error: probe unreachable', turnExtra: { memo: 'The dog is called Biscuit' } });
  probeChat(r.hist, 'chat-plain', { toolText: 'Error: probe unreachable' });
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-mem', index: 1, flags: ['tool-error-unhandled'] }, { chatId: 'chat-plain', index: 1, flags: ['tool-error-unhandled'] }]);
  const report = await runRerun(base(r, flagged, { providerFactory: glossing({ a: 1, b: 'x' }), harnessOptions: { extraTools: [spyTool({ runs: 0 })] } }));
  assert.equal(report.total, 2);
  assert.equal(report.stillFails, 1, 'only the turn that used no memory is a top-level count');
  assert.deepEqual(report.byCause, { 'tool-error': 1 });
  assert.deepEqual(report.memoryDependent, { stillFails: 1, nowPasses: 0, unreplayable: 0, unjudged: 0, guardCaught: 0 });
}));

test('(e) an abort between trials writes a partial report; running again resumes and skips the finished turns', () => rig(async r => {
  for (const n of [1, 2, 3]) putChat(r.hist, `chat-${n}`, [u(`question number ${n} here`), a('Answer.')]);
  const flagged = writeFlagged(r.root, [1, 2, 3].map(n => ({ chatId: `chat-${n}`, index: 0, flags: ['error'] })));
  const counter = { runs: 0 };
  const ac = new AbortController();
  const first = await runRerun(base(r, flagged, { providerFactory: saying('Fine.', counter), signal: ac.signal, onProgress: () => ac.abort() }));
  assert.equal(first.complete, false);
  assert.equal(first.total, 1);
  assert.equal(counter.runs, 1);
  const second = await runRerun(base(r, flagged, { providerFactory: saying('Fine.', counter) }));
  assert.equal(second.complete, true);
  assert.equal(second.total, 3);
  assert.equal(second.resumed, 1);
  assert.equal(second.nowPasses, 3);
  assert.equal(counter.runs, 3, 'the finished turn was run again');
  assert.equal(readJsonl(second.files.jsonl).length, 3);
}));

test('a resume line recorded for other code or another turn text is not reused', () => rig(async r => {
  putChat(r.hist, 'chat-1', [u('question number one here'), a('Answer.')]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-1', index: 0, flags: ['error'] }]);
  const counter = { runs: 0 };
  await runRerun(base(r, flagged, { providerFactory: saying('Fine.', counter) }));
  const warnings = [];
  const again = await runRerun(base(r, flagged, { providerFactory: saying('Fine.', counter), gitState: { ...GIT, gitSha: 'c'.repeat(40) }, onWarning: w => warnings.push(w) }));
  assert.equal(counter.runs, 2, 'a trial of other code was reused');
  assert.equal(again.resumed, 0);
  assert.ok(warnings.some(w => /another commit|not reused/.test(w)), warnings.join('|'));
  assert.ok(!warnings.join('\n').includes('question number'), 'a warning quoted chat text');
}));

test('the flagged list names turns only: a chat that is gone, a turn index that is gone and a chat with another speaker are counted as missing, and a list with none to run does no preflight', () => rig(async r => {
  putChat(r.hist, 'chat-guest', [u('hello from the guest', { speaker: 'guest' }), a('Hi.')]);
  putChat(r.hist, 'chat-1', [u('question number one here'), a('Answer.')]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-gone', index: 0, flags: ['error'] }, { chatId: 'chat-1', index: 7, flags: ['error'] }, { chatId: 'chat-guest', index: 0, flags: ['error'] }]);
  let fetched = 0;
  const report = await runRerun(base(r, flagged, { fetch: async () => { fetched++; throw new Error('no network'); }, providerFactory: saying('x') }));
  assert.equal(report.missing, 3);
  assert.equal(report.total, 0);
  assert.equal(report.complete, true);
  assert.equal(fetched, 0, 'preflight ran with nothing to re-run');
  assert.equal(report.files, undefined);
}));

test('--from may be offline.json: the flagged.jsonl next to it is used, and runOffline then runRerun works end to end', () => rig(async r => {
  putChat(r.hist, 'chat-err', [u('what is the weather like'), a('', { error: 'Model timed out' })]);
  const off = await runOffline({ dir: r.hist, outDir: path.join(r.root, 'replay') });
  assert.equal(off.flagged, 1);
  const report = await runRerun({ ...base(r, off.files.json, { providerFactory: saying('It is mild today.') }), outDir: path.join(r.root, 'replay') });
  assert.equal(report.nowPasses, 1);
}));

test('the history folder is only read, and an out dir inside it is refused; an unreadable flagged list names its path and no content', () => rig(async r => {
  probeChat(r.hist);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['correction'] }]);
  const before = snapshot(r.hist);
  await runRerun(base(r, flagged, { providerFactory: probing({ a: 1, b: 'x' }), harnessOptions: { extraTools: [spyTool({ runs: 0 })] } }));
  assert.deepEqual(snapshot(r.hist), before, 'the history folder changed');
  await assert.rejects(() => runRerun(base({ hist: r.hist, out: path.join(r.hist, 'out') }, flagged, { providerFactory: saying('x') })), /inside the history directory/);
  const bad = path.join(r.root, 'broken.jsonl');
  fs.writeFileSync(bad, '{ not json QUOKKA-LINE\n');
  const none = await runRerun(base(r, bad, { providerFactory: saying('x') }));
  assert.equal(none.total, 0);
  await assert.rejects(() => runRerun(base(r, path.join(r.root, 'missing', 'offline.json'), { providerFactory: saying('x') })), err => /cannot read the flagged turns/.test(err.message) && !err.message.includes('QUOKKA'));
}));

test('a model that is not local is refused by preflight before anything runs', () => rig(async r => {
  probeChat(r.hist);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['correction'] }]);
  await assert.rejects(() => runRerun(base(r, flagged, { host: 'http://192.0.2.7:11434', providerFactory: saying('x') })), /not this PC/);
}));

test('infrastructure errors in a row stop the run: complete is false, the stop reason names no chat text, and nothing is saved for the errored trials', () => rig(async r => {
  for (const n of [1, 2, 3, 4]) putChat(r.hist, `chat-${n}`, [u(`question number ${n} QUOKKA-ASK`), a('Answer.')]);
  const flagged = writeFlagged(r.root, [1, 2, 3, 4].map(n => ({ chatId: `chat-${n}`, index: 0, flags: ['error'] })));
  const timingOut = () => ({
    id: 'slow', label: 'Slow', capabilities: { tools: true, logprobs: false, reasoning: false },
    async status() { return { ready: true, detail: 'slow', contextMax: 8192 }; },
    async* chat() { throw new Error('Ollama is not running'); },
  });
  const warnings = [];
  const report = await runRerun(base(r, flagged, { providerFactory: timingOut, onWarning: w => warnings.push(w) }));
  assert.equal(report.complete, false);
  assert.equal(report.total, 0);
  assert.match(report.stopped, /Ollama stopped answering/);
  assert.ok(!JSON.stringify(report).includes('QUOKKA'));
  assert.ok(!fs.existsSync(path.join(r.out, 'rerun-resume.jsonl')) || fs.readFileSync(path.join(r.out, 'rerun-resume.jsonl'), 'utf8') === '');
}));

// ---- (f) the CLI ----------------------------------------------------------------------------------------------------------------

const cli = async (argv, over = {}) => {
  const out = [], err = [];
  const code = await main(argv, { stdout: t => out.push(t), stderr: t => err.push(t), ...over });
  return { code, stdout: out.join(''), stderr: err.join('') };
};

test('parseReplay: --rerun is a mode of its own; --from, --trials and --model belong to it; exactly one mode', () => {
  const o = parseReplay(['--rerun', '--from', 'X/offline.json', '--trials', '2', '--model', 'm', '--out', 'Y']);
  assert.equal(o.mode, 'rerun');
  assert.equal(o.trials, 2);
  assert.equal(o.model, 'm');
  assert.equal(o.from, path.resolve('X/offline.json'));
  assert.equal(parseReplay(['--rerun', '--out', 'Y']).from, path.join(path.resolve('Y'), 'offline.json'), 'default --from: offline.json next to the report');
  assert.equal(parseReplay(['--rerun']).trials, 1);
  assert.equal(parseReplay(['--offline']).mode, 'offline');
  assert.throws(() => parseReplay(['--offline', '--trials', '2']), /--trials applies to --rerun only/);
  assert.throws(() => parseReplay(['--offline', '--rerun']), /exactly one/);
  assert.throws(() => parseReplay([]), /exactly one/);
  assert.throws(() => parseReplay(['--rerun', '--trials', '0']), /whole number/);
});

test('(f) replay --rerun prints counts and paths only: no chat text reaches stdout or stderr, and no file of the out dir holds any', () => rig(async r => {
  probeChat(r.hist);
  putChat(r.hist, 'chat-err', [u('what is the weather like QUOKKA-WEATHER'), a('', { error: 'Model timed out' })]);
  const off = await runOffline({ dir: r.hist, outDir: r.out });
  assert.ok(off.flagged >= 1);
  writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['correction'] }, { chatId: 'chat-err', index: 0, flags: ['error'] }]);
  const flaggedPath = path.join(r.root, 'flagged.jsonl');
  const rerunOut = path.join(r.root, 'rerun-out');
  const seam = { runRerun: opts => runRerun({ ...opts, providerFactory: probing({ a: 1, b: 'x' }), fetch: fakeFetch(), gitState: GIT, harnessOptions: { extraTools: [spyTool({ runs: 0 })] } }) };
  const res = await cli(['replay', '--rerun', '--history', r.hist, '--from', flaggedPath, '--out', rerunOut], seam);
  assert.equal(res.code, 0, res.stderr);
  const all = `${res.stdout}\n${res.stderr}`;
  for (const s of [...SECRETS, USER_TEXT, TOOL_TEXT, REPLY_TEXT, NEW_REPLY, EARLIER, 'weather']) assert.ok(!all.includes(s), `stdout or stderr carries chat text: ${s}`);
  assert.match(res.stdout, /replay --rerun: counts only/);
  assert.match(res.stdout, /rerun\.json/);
  for (const file of filesOf(rerunOut)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const s of [...SECRETS, USER_TEXT, TOOL_TEXT, REPLY_TEXT, EARLIER]) assert.ok(!text.includes(s), `${path.basename(file)} carries chat text: ${s}`);
  }
  assert.deepEqual(filesOf(rerunOut).map(f => path.basename(f)).sort(), ['rerun-resume.jsonl', 'rerun.json', 'rerun.jsonl', 'rerun.md']);
}));

test('replay --rerun: exit 1 with a message that names no chat text when the run cannot start; exit 1 and a resume hint when it is not complete; 0 when there is nothing to re-run', () => rig(async r => {
  probeChat(r.hist);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-probe', index: 1, flags: ['correction'] }]);
  const refuse = await cli(['replay', '--rerun', '--history', r.hist, '--from', flagged, '--out', r.out], { runRerun: opts => runRerun({ ...opts, host: 'http://192.0.2.7:11434', fetch: fakeFetch(), providerFactory: saying('x') }) });
  assert.equal(refuse.code, 1);
  assert.match(refuse.stderr, /not started or failed/);
  const partial = await cli(['replay', '--rerun', '--history', r.hist, '--from', flagged, '--out', r.out], { runRerun: async () => ({ files: { json: 'a', md: 'b', jsonl: 'c' }, total: 0, stillFails: 0, nowPasses: 0, unreplayable: 0, unjudged: 0, memoryDependent: { stillFails: 0, nowPasses: 0, unreplayable: 0, unjudged: 0 }, byCause: {}, missing: 0, complete: false, stopped: 'x', resumed: 0 }) });
  assert.equal(partial.code, 1);
  assert.match(partial.stderr, /run the same command again with the same --out to resume/);
  const nothing = await cli(['replay', '--rerun', '--history', r.hist, '--from', flagged, '--out', r.out], { runRerun: async () => ({ total: 0, missing: 2, complete: true }) });
  assert.equal(nothing.code, 0);
  assert.match(nothing.stdout, /nothing to re-run: 2 flagged turns are no longer in the history/);
}));

// ---- final review fixes: I3 (a blank reply is no pass) and I4 (turns, not trials) -----------------------------------------------

test('I3: a blank re-run reply is stillFails with cause other (flag no-reply), not nowPasses; a reply with text is unchanged', () => rig(async r => {
  putChat(r.hist, 'chat-err', [u('what is the weather like'), a('', { error: 'Model timed out' })]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-err', index: 0, flags: ['error'] }]);
  const blank = await runRerun(base(r, flagged, { providerFactory: saying('') }));
  assert.equal(blank.nowPasses, 0, JSON.stringify(blank));
  assert.equal(blank.stillFails, 1);
  assert.deepEqual(blank.byCause, { other: 1 });
  assert.deepEqual(readJsonl(blank.files.jsonl).map(l => [l.outcome, l.flags, l.cause]), [['stillFails', ['no-reply'], 'other']]);
  fs.rmSync(path.join(r.out, 'rerun-resume.jsonl'));
  const spoken = await runRerun(base(r, flagged, { providerFactory: saying('It is mild today.') }));
  assert.equal(spoken.nowPasses, 1);
  assert.equal(spoken.stillFails, 0);
}));

test('I3: a blank re-run of a turn that was a silent skill reply is not a failure, and a blank re-run of an offline-only flagged turn is stillFails, not unjudged', () => rig(async r => {
  putChat(r.hist, 'chat-skill', [u('pause the music'), a('', { silent: true, skill: 'media' })]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-skill', index: 0, flags: ['tool-error-unhandled'] }]);
  const skill = await runRerun(base(r, flagged, { providerFactory: saying('') }));
  assert.equal(skill.stillFails, 0, JSON.stringify(skill));
  assert.equal(skill.nowPasses, 1);
  putChat(r.hist, 'chat-plain', [u('what is the weather like'), a('Mild.')]);
  const plain = writeFlagged(r.root, [{ chatId: 'chat-plain', index: 0, flags: ['correction'] }]);
  const blank = await runRerun(base(r, plain, { providerFactory: saying('') }));
  assert.equal(blank.stillFails, 1, JSON.stringify(blank));
  assert.equal(blank.unjudged, 0);
}));

test('I4: one turn that fails in all 3 trials is 3 trials but ONE turn: byCause counts trials, byCauseTurns counts turns, and the summary reads the turns', () => rig(async r => {
  const { summarize } = require('../eval/intel/summary');
  probeChat(r.hist, 'chat-fail', { toolText: 'Error: probe unreachable' });
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-fail', index: 1, flags: ['tool-error-unhandled'] }]);
  const report = await runRerun(base(r, flagged, { trials: 3, providerFactory: glossing({ a: 1, b: 'x' }), harnessOptions: { extraTools: [spyTool({ runs: 0 })] } }));
  assert.equal(report.stillFails, 3, JSON.stringify(report));
  assert.deepEqual(report.byCause, { 'tool-error': 3 });
  assert.deepEqual(report.byCauseTurns, { 'tool-error': 1 });
  assert.equal(summarize({ rerun: report }).rows[0].realStill, 1);
  assert.match(fs.readFileSync(report.files.md, 'utf8'), /\| tool-error \| 3 \| 1 \|/);
}));

test('I4: a turn that fails in one trial and passes in another still counts once; a turn that passes every trial counts none', () => rig(async r => {
  putChat(r.hist, 'chat-err', [u('what is the weather like'), a('', { error: 'Model timed out' })]);
  const flagged = writeFlagged(r.root, [{ chatId: 'chat-err', index: 0, flags: ['error'] }]);
  let n = 0;
  const flaky = () => saying(n++ === 1 ? '' : 'It is mild today.')();   // trial 1 answers nothing
  const mixed = await runRerun(base(r, flagged, { trials: 3, providerFactory: flaky }));
  assert.equal(mixed.stillFails, 1, JSON.stringify(mixed));
  assert.equal(mixed.nowPasses, 2);
  assert.deepEqual(mixed.byCauseTurns, { other: 1 });
  fs.rmSync(path.join(r.out, 'rerun-resume.jsonl'));
  const clean = await runRerun(base(r, flagged, { trials: 3, providerFactory: saying('It is mild today.') }));
  assert.deepEqual(clean.byCauseTurns, {});
}));
