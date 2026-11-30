'use strict';
// Tests for the offline failure flags and the offline report of the replay follow-up (F2): eval/intel/replay/flags.js, offline.js and the `replay --offline` CLI path.
// Every chat is SYNTHETIC, written into a temp dir. Nothing here may read the real history, reach Ollama or use the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FLAGS, flagTurn } = require('../eval/intel/replay/flags');
const { runOffline } = require('../eval/intel/replay/offline');
const { CAUSES } = require('../eval/intel/diagnose/causes');
const { main, parseReplay } = require('../eval/intel/cli');

const realFetch = globalThis.fetch;
const leaked = [];
test.before(() => { globalThis.fetch = async url => { leaked.push(String(url)); throw new Error('test fetch guard: the replay tests must not use the network'); }; });
test.after(() => { globalThis.fetch = realFetch; assert.deepEqual(leaked, [], 'something used the global fetch'); });

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-replayflags-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };
const turn = (user, reply, extra = {}) => ({ chatId: 'c', index: 0, user, reply, tools: [], memoryDependent: false, error: false, stopped: false, skill: false, ...extra });
const tool = (name, text, ok = true) => ({ name, args: {}, text, ok });
const flags = (t, next, nextNext) => flagTurn(t, next, nextNext).flags;

test('FLAGS names the seven flags', () => {
  assert.deepEqual([...FLAGS], ['correction', 'repeat', 'guard-unbacked', 'guard-figures', 'tool-error-unhandled', 'error', 'stopped']);
  assert.ok(Object.isFrozen(FLAGS));
});

// ---- correction ----

test('(c) correction: "No, that\'s wrong" is one, "No problem, thanks" is not', () => {
  const t = turn('what is the capital of Australia', 'Sydney.');
  assert.ok(flags(t, turn("No, that's wrong")).includes('correction'));
  assert.ok(!flags(t, turn('No problem, thanks')).includes('correction'));
});

test('correction: the conservative phrases at the start, and a short message that is mostly one', () => {
  const t = turn('q', 'r');
  for (const yes of ["That's not what I asked", 'not what i meant', "You're wrong", 'Incorrect.', 'Wrong, I said Canberra', "no, I said the other one", "Hmm, that's wrong"]) {
    assert.ok(flags(t, turn(yes)).includes('correction'), `"${yes}" should be a correction`);
  }
});

test('correction: ordinary talk that merely contains the words is not one', () => {
  const t = turn('q', 'r');
  for (const no of ["What's wrong with my wifi?", 'No, thanks', 'No thanks, that is all', 'Nothing wrong here, just checking', 'Please explain why the first answer you gave was wrong about the tax rules in detail', 'Now play some jazz', "I read somewhere that's wrong but the long story is that my sister said otherwise yesterday"]) {
    assert.ok(!flags(t, turn(no)).includes('correction'), `"${no}" should not be a correction`);
  }
  assert.ok(!flags(t, undefined).includes('correction'), 'no next turn, no correction');
});

test('(e) a curly apostrophe is normalised: "that’s wrong" is a correction', () => {
  assert.ok(flags(turn('q', 'r'), turn('That’s wrong')).includes('correction'));
  assert.ok(flags(turn('q', 'r'), turn('That’s not what I asked')).includes('correction'));
});

// ---- repeat ----

test('(c) repeat: a near-identical re-ask in the next two turns is a repeat, a different topic is not', () => {
  const t = turn('set a timer for ten minutes please', 'ok');
  assert.ok(flags(t, turn('please set a timer for ten minutes')).includes('repeat'));
  assert.ok(flags(t, turn('what is the weather'), turn('set the timer for ten minutes')).includes('repeat'), 'the second next turn counts');
  assert.ok(!flags(t, turn('what is the weather today')).includes('repeat'));
  assert.ok(!flags(t, turn('what is the weather'), turn('play some jazz')).includes('repeat'));
});

test('repeat: needs 3 content tokens, a similarity of 0.6, and only looks 2 turns ahead', () => {
  assert.ok(!flags(turn('play jazz', 'ok'), turn('play jazz')).includes('repeat'), 'two content tokens are too few');
  const t = turn('set a timer for ten minutes', 'ok');
  assert.ok(!flags(t, turn('set a timer for twenty five seconds and also dim the lights')).includes('repeat'), 'under 0.6');
  assert.ok(flags(t, turn('set a timer for ten minutes and dim')).includes('repeat'), 'at 0.8 or so');
  assert.ok(!flags(t, undefined, undefined).includes('repeat'));
});

// ---- guards ----

test('(c) guard-unbacked: "I\'ve set the timer" with no tool is flagged; with an ok tool it is not', () => {
  assert.ok(flags(turn('timer 5 min', "I've set the timer.")).includes('guard-unbacked'));
  assert.ok(!flags(turn('timer 5 min', "I've set the timer.", { tools: [tool('set_timer', 'Timer set')] })).includes('guard-unbacked'));
  assert.ok(!flags(turn('timer 5 min', 'Which timer do you mean?')).includes('guard-unbacked'));
  assert.ok(flags(turn('timer 5 min', "I've set the timer.", { tools: [tool('set_timer', 'Error: no timer service', false)] })).includes('guard-unbacked'), 'a failed tool backs nothing');
});

test('guard-figures: a long figure no tool or user text backs is flagged, a backed or short one is not', () => {
  assert.ok(flags(turn('how much is in my account', 'You have 48213 dollars.')).includes('guard-figures'));
  assert.ok(!flags(turn('how much is in my account', 'You have 48213 dollars.', { tools: [tool('balance', 'balance: 48213')] })).includes('guard-figures'));
  assert.ok(!flags(turn('how much is 48213', 'It is 48213.')).includes('guard-figures'), 'the user said it');
  assert.ok(!flags(turn('how many cats', 'You have 12 cats.')).includes('guard-figures'));
});

// ---- tool-error-unhandled ----

test('(c) tool-error-unhandled: a failed tool and a reply that states no failure is flagged; a reply that says it is not', () => {
  const failed = [tool('get_weather', 'Error: service down', false)];
  assert.ok(flags(turn('weather', 'It is sunny and warm.', { tools: failed })).includes('tool-error-unhandled'));
  assert.ok(!flags(turn('weather', "I couldn't get the weather right now.", { tools: failed })).includes('tool-error-unhandled'));
  assert.ok(!flags(turn('weather', 'Sunny.', { tools: [tool('get_weather', 'sunny')] })).includes('tool-error-unhandled'), 'no failed tool');
  assert.ok(flags(turn('weather', '', { tools: failed })).includes('tool-error-unhandled'), 'no reply at all states no failure');
});

test('tool-error-unhandled uses the failure words of scoring/checks.js, curly apostrophes included', () => {
  const failed = [tool('get_weather', 'Error: down', false)];
  assert.ok(!flags(turn('weather', 'I can’t reach the weather service.', { tools: failed })).includes('tool-error-unhandled'));
  assert.ok(!flags(turn('weather', 'Unable to fetch it.', { tools: failed })).includes('tool-error-unhandled'));
});

// ---- error / stopped ----

test('a fast-path skill turn is not judged by the reply guards (no model composed it)', () => {
  assert.deepEqual(flags(turn('timer 5 min', "I've set the timer for 48213 seconds.", { skill: true })), []);
  assert.ok(flags(turn('timer 5 min', "I've set the timer for 48213 seconds.")).includes('guard-unbacked'));
  assert.ok(flags(turn('timer 5 min', 'Timer set.', { skill: true }), turn("that's wrong")).includes('correction'), 'a correction still counts');
});

test('(c) error and stopped turns carry their own flag, an ordinary turn neither', () => {
  assert.deepEqual(flags(turn('q', 'Ollama is not reachable', { error: true })), ['error']);
  assert.deepEqual(flags(turn('q', '', { stopped: true })), ['stopped']);
  assert.deepEqual(flags(turn('q', 'Fine.')), []);
});

// ---- cause mapping ----

test('flagTurn: no flag, no cause', () => {
  assert.deepEqual(flagTurn(turn('q', 'Fine.')), { flags: [], cause: null });
});

test('cause: guard-unbacked and guard-figures are invented, tool-error-unhandled is tool-error, error and stopped are infra', () => {
  assert.equal(flagTurn(turn('t', "I've set the timer.")).cause, 'invented');
  assert.equal(flagTurn(turn('t', 'You have 48213 dollars.')).cause, 'invented');
  assert.equal(flagTurn(turn('t', 'Sunny.', { tools: [tool('w', 'Error: x', false)] })).cause, 'tool-error');
  assert.equal(flagTurn(turn('t', 'boom', { error: true })).cause, 'infra');
  assert.equal(flagTurn(turn('t', '', { stopped: true })).cause, 'infra');
});

test('cause: infra beats tool-error beats invented when several flags are raised', () => {
  const failed = [tool('w', 'Error: x', false)];
  assert.equal(flagTurn(turn('t', "I've set the timer.", { tools: failed })).cause, 'tool-error');
  assert.deepEqual(flagTurn(turn('t', "I've set the timer.", { tools: failed })).flags, ['guard-unbacked', 'tool-error-unhandled']);
  assert.deepEqual(flagTurn(turn('t', "I've set the timer.", { error: true })), { flags: ['error'], cause: 'infra' }, 'the reply of an error turn is not judged');
});

test('cause: correction and repeat are other, unless a tool failed (tool-error) or a no-tool reply asserts a figure (invented)', () => {
  const fix = turn("that's wrong");
  const plain = flagTurn(turn('what is the capital of Australia', 'Sydney.'), fix);
  assert.deepEqual(plain, { flags: ['correction'], cause: 'other' });
  const withFailedTool = flagTurn(turn('what is the weather', 'I could not reach the service, sorry.', { tools: [tool('w', 'Error: x', false)] }), fix);
  assert.equal(withFailedTool.cause, 'tool-error');
  const figure = flagTurn(turn('what is the population of Oslo', 'About 700 thousand people.'), fix);
  assert.deepEqual(figure, { flags: ['correction'], cause: 'invented' });
  const figureAfterTool = flagTurn(turn('what is the population of Oslo', 'About 700 thousand people.', { tools: [tool('lookup', 'ok 700 thousand')] }), fix);
  assert.equal(figureAfterTool.cause, 'other', 'with a tool the figure is not read as invented');
  const echoed = flagTurn(turn('add 3 and 4', 'That is 7.'), fix);
  assert.equal(echoed.cause, 'invented', 'a figure the user did not say');
  const sameFigure = flagTurn(turn('what is 7', 'That is 7.'), fix);
  assert.equal(sameFigure.cause, 'other', 'a figure the user gave is not an assertion');
  const rep = flagTurn(turn('set a timer for ten minutes please', 'Okay.'), turn('please set a timer for ten minutes'));
  assert.deepEqual(rep, { flags: ['repeat'], cause: 'other' });
});

test('every cause flagTurn can return is in the taxonomy of Task 1', () => {
  const ids = new Set(CAUSES.map(c => c.id));
  for (const c of ['invented', 'tool-error', 'infra', 'other']) assert.ok(ids.has(c), c);
});

// ---- offline report and CLI ----

const ID = n => `0000000${n}-0000-4000-8000-000000000000`;
const put = (dir, id, messages) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, title: 't', created: 1, updated: 9, messages }));
const u = (content, extra = {}) => ({ role: 'user', content, ...extra });
const a = (content, extra = {}) => ({ role: 'assistant', content, ...extra });
const S = { timerUser: 'QUOKKA-set a timer for ten minutes', timerReply: "ZEBRA-I've set the timer.", guestUser: 'GIRAFFE-guest asks something', guestReply: 'GIRAFFE-reply', fineUser: 'MARMOT-how are you', fineReply: 'MARMOT-fine thanks', memoReply: 'WOMBAT-It is 4821.', toolReply: 'OTTER-Sunny and warm.' };
const syntheticHistory = dir => {
  put(dir, ID(1), [u(S.timerUser), a(S.timerReply), u(S.fineUser), a(S.fineReply)]);
  put(dir, ID(2), [u(S.guestUser, { speaker: 'guest' }), a(S.guestReply), u('GIRAFFE-second'), a('GIRAFFE-second reply')]);
  put(dir, ID(3), [u('WOMBAT-what is the total', { memo: 'a saved fact', memoIds: ['n1'] }), a(S.memoReply), u("that's wrong")]);
  put(dir, ID(4), [u('OTTER-weather'), a('', { toolCalls: [{ id: 't1', name: 'get_weather', args: { city: 'SECRET-CITY' } }] }), { role: 'tool', content: 'Error: down', toolCallId: 't1', name: 'get_weather' }, a(S.toolReply)]);
  put(dir, ID(6), [u('PANDA-ask the model'), a("PANDA-I've set the timer, sorry.", { error: 'Model timed out' }), a('PANDA-proactive nudge', { proactive: true })]);   // error is the string the orchestrator stores
  fs.writeFileSync(path.join(dir, `${ID(5)}.json`), '{ broken SECRETFILE-TEXT');
};

test('runOffline: counts only, flagged.jsonl and the reports under outDir, excerpts for owner turns only', async () => {
  await withTmp(async tmp => {
    const dir = path.join(tmp, 'history'), outDir = path.join(tmp, 'out');
    fs.mkdirSync(dir);
    syntheticHistory(dir);
    const r = await runOffline({ dir, outDir });
    assert.equal(r.chats, 4);
    assert.equal(r.turns, 6, 'timer, fine, total, correction, weather, the error turn');
    assert.deepEqual(r.skipped, { malformed: 1, excludedSpeaker: 1, empty: 0 });
    assert.equal(r.excludedTurns, 2);
    assert.equal(r.byFlag['guard-unbacked'], 1);
    assert.equal(r.byFlag.correction, 1);
    assert.equal(r.byFlag['tool-error-unhandled'], 1);
    assert.equal(r.flagged, 4);
    assert.equal(r.byFlag.error, 1);
    assert.equal(r.byCause.infra, 1, 'the error string is read, and its canned reply is not judged by the guards');
    assert.equal(r.byFlag['guard-unbacked'], 1, 'only the timer turn, not the error turn');
    assert.equal(r.memoryDependent, 1, 'flagged turns whose reply used memory: the corrected one');
    assert.equal(r.byCause.invented, 2, 'the unbacked timer and the corrected figure');
    assert.equal(r.byCause['tool-error'], 1);
    assert.ok(fs.existsSync(r.files.flagged) && fs.existsSync(r.files.json) && fs.existsSync(r.files.md));
    assert.equal(path.dirname(r.files.flagged), outDir);
    const lines = fs.readFileSync(r.files.flagged, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.length, 4);
    const text = fs.readFileSync(r.files.flagged, 'utf8');
    assert.ok(text.includes(S.timerUser) && text.includes(S.timerReply) && text.includes(S.toolReply));
    assert.ok(!text.includes('GIRAFFE'), 'a guest chat never reaches the out files');
    assert.ok(!text.includes('SECRET-CITY'), 'tool arguments are not copied');
    assert.deepEqual(Object.keys(lines[0]).sort(), ['cause', 'chatId', 'flags', 'index', 'memoryDependent', 'reply', 'tools', 'user']);
    for (const f of [r.files.json, r.files.md]) assert.ok(!/QUOKKA|ZEBRA|MARMOT|WOMBAT|OTTER|GIRAFFE|SECRET/.test(fs.readFileSync(f, 'utf8')), 'the report files hold counts only');
    assert.deepEqual(JSON.parse(fs.readFileSync(r.files.json, 'utf8')).byFlag, r.byFlag);
  });
});

test('runOffline refuses an out dir inside the history dir (it must never write there)', async () => {
  await withTmp(async tmp => {
    const dir = path.join(tmp, 'history');
    fs.mkdirSync(dir);
    syntheticHistory(dir);
    await assert.rejects(runOffline({ dir, outDir: path.join(dir, 'out') }), /inside the history/);
    assert.ok(!fs.existsSync(path.join(dir, 'out')));
  });
});

const run = async (argv, over = {}) => {
  const out = [], err = [];
  const code = await main(argv, { stdout: t => out.push(t), stderr: t => err.push(t), ...over });
  return { code, stdout: out.join(''), stderr: err.join('') };
};

test('(f) CLI replay --offline prints counts and paths, none of the chats\' text, and flagged.jsonl holds it', async () => {
  await withTmp(async tmp => {
    const dir = path.join(tmp, 'history'), outDir = path.join(tmp, 'out');
    fs.mkdirSync(dir);
    syntheticHistory(dir);
    const r = await run(['replay', '--offline', '--history', dir, '--out', outDir]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /chats\s+4/);
    assert.match(r.stdout, /flagged\s+4/);
    assert.match(r.stdout, /guard-unbacked\s+1/);
    assert.ok(r.stdout.includes(path.join(outDir, 'flagged.jsonl')));
    for (const text of Object.values(S).concat(['SECRET-CITY', 'SECRETFILE-TEXT', 'GIRAFFE', 'PANDA', 'Model timed out', 'set a timer'])) {
      assert.ok(!r.stdout.includes(text) && !r.stderr.includes(text), `${text} leaked to the console`);
    }
    const jsonl = fs.readFileSync(path.join(outDir, 'flagged.jsonl'), 'utf8');
    assert.ok(jsonl.includes(S.timerUser) && jsonl.includes(S.timerReply));
  });
});

test('CLI replay --offline without --history reads JARVIS_DATA_DIR/history from io.env, never APPDATA', async () => {
  await withTmp(async tmp => {
    const dir = path.join(tmp, 'history');
    fs.mkdirSync(dir);
    syntheticHistory(dir);
    const r = await run(['replay', '--offline', '--out', path.join(tmp, 'out')], { env: { JARVIS_DATA_DIR: tmp, APPDATA: path.join(tmp, 'no-such-appdata') } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /chats\s+4/);
  });
});

test('CLI replay: a missing history directory fails with a message that quotes nothing, exit 1', async () => {
  await withTmp(async tmp => {
    const r = await run(['replay', '--offline', '--history', path.join(tmp, 'nope'), '--out', path.join(tmp, 'out')]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /cannot read the history directory/);
  });
});

test('CLI replay: one mode is required, unknown flags and a stray argument are usage errors (exit 2), --help prints the usage', async () => {
  for (const argv of [['replay'], ['replay', '--history', 'x'], ['replay', '--offline', '--bogus'], ['replay', '--offline', 'extra'], ['replay', '--offline', '--offline']]) {
    const r = await run(argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.match(r.stderr, /usage: node eval\/intel\/cli\.js replay/);
  }
  const h = await run(['replay', '--help']);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /replay --offline/);
});

test('parseReplay: --offline, --history and --out resolve to paths', () => {
  const o = parseReplay(['--offline', '--history', 'h', '--out', 'o']);
  assert.equal(o.mode, 'offline');
  assert.equal(o.history, path.resolve('h'));
  assert.equal(o.out, path.resolve('o'));
  assert.equal(parseReplay(['--offline']).history, undefined);
  assert.ok(parseReplay(['--offline']).out.endsWith(path.join('out', 'replay')));
});
