'use strict';
// Tests for the history reader of the replay follow-up (F2, offline part): eval/intel/replay/history.js.
// Every chat here is SYNTHETIC, written into a temp dir with the message keys src/core/session.js and the orchestrator write
// (role, content, toolCalls, toolCallId, name, speaker, memo, memoIds, wm, error, stopped, at). Nothing here may read the real history.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { historyDir, readHistory, ownerTurns } = require('../eval/intel/replay/history');

const withTmp = async fn => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-replayhist-')); try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };
const ID = n => `0000000${n}-0000-4000-8000-000000000000`;
const put = (dir, id, chat) => fs.writeFileSync(path.join(dir, `${id}.json`), typeof chat === 'string' ? chat : JSON.stringify({ id, title: 'x', created: 1, updated: 5, ...chat }));
const u = (content, extra = {}) => ({ role: 'user', content, ...extra });
const a = (content, extra = {}) => ({ role: 'assistant', content, ...extra });

test('historyDir: --dir, else JARVIS_DATA_DIR/history, else APPDATA/jarvis-core/history', () => {
  assert.equal(historyDir({ dir: 'X:/h', env: { JARVIS_DATA_DIR: 'Y:/d', APPDATA: 'Z:/a' } }), path.resolve('X:/h'));
  assert.equal(historyDir({ env: { JARVIS_DATA_DIR: 'Y:/d', APPDATA: 'Z:/a' } }), path.join('Y:/d', 'history'));
  assert.equal(historyDir({ env: { APPDATA: 'Z:/a' } }), path.join('Z:/a', 'jarvis-core', 'history'));
  assert.throws(() => historyDir({ env: {} }), /--history/);
});

test('(a) a malformed file, a file without messages and an empty file are counted under malformed and left untouched', async () => {
  await withTmp(dir => {
    put(dir, ID(1), '{ this is not json ZEBRA-SECRET');
    put(dir, ID(2), JSON.stringify({ id: ID(2), title: 'no messages' }));
    put(dir, ID(3), '');
    put(dir, ID(4), { messages: [u('hello'), a('hi')] });
    const files = fs.readdirSync(dir).sort();
    const before = files.map(f => ({ f, bytes: fs.readFileSync(path.join(dir, f)), mtime: fs.statSync(path.join(dir, f)).mtimeMs }));
    const r = readHistory(dir);
    assert.equal(r.skipped.malformed, 3);
    assert.equal(r.chats.length, 1);
    assert.equal(r.chats[0].id, ID(4));
    assert.deepEqual(fs.readdirSync(dir).sort(), files, 'no file moved, no quarantine folder created');
    for (const b of before) {
      assert.ok(fs.readFileSync(path.join(dir, b.f)).equals(b.bytes), `${b.f} bytes changed`);
      assert.equal(fs.statSync(path.join(dir, b.f)).mtimeMs, b.mtime, `${b.f} mtime changed`);
    }
  });
});

test('a chat without a user turn is counted under empty, not malformed; the broken folder and non-json files are ignored', async () => {
  await withTmp(dir => {
    put(dir, ID(1), { messages: [] });
    put(dir, ID(2), { messages: [a('hello?')] });
    fs.mkdirSync(path.join(dir, 'broken'));
    put(path.join(dir, 'broken'), ID(3), { messages: [u('quarantined')] });
    fs.writeFileSync(path.join(dir, 'note.txt'), 'x');
    fs.writeFileSync(path.join(dir, `${ID(4)}.json.tmp`), '{');
    const r = readHistory(dir);
    assert.deepEqual(r.skipped, { malformed: 0, excludedSpeaker: 0, empty: 2 });
    assert.deepEqual(r.chats, []);
  });
});

test('a missing history directory is an error that names no content', () => {
  assert.throws(() => readHistory(path.join(os.tmpdir(), 'jc-no-such-dir-replay')), /cannot read the history directory/);
});

test('(b) a chat with one guest user turn is excluded whole and counted; an owner chat is kept', async () => {
  await withTmp(dir => {
    put(dir, ID(1), { messages: [u('one', { speaker: 'owner' }), a('r1'), u('two', { speaker: 'guest' }), a('r2'), u('three')] });
    put(dir, ID(2), { messages: [u('mine', { speaker: 'owner' }), a('ok'), u('also mine'), a('ok')] });
    put(dir, ID(3), { messages: [u('who?', { speaker: 'unsure' }), a('hm')] });
    const r = readHistory(dir);
    assert.deepEqual(r.chats.map(c => c.id), [ID(2)]);
    assert.equal(r.skipped.excludedSpeaker, 2);
    assert.equal(r.excludedTurns, 4, 'every user message of an excluded chat');
    assert.deepEqual(r.chats[0].messages.map(m => m.content), ['mine', 'ok', 'also mine', 'ok']);
  });
});

test('a chat carries id, updated and messages; non-object messages are dropped', async () => {
  await withTmp(dir => {
    put(dir, ID(1), { messages: [u('hi'), null, 7, a('yo')] });
    const [chat] = readHistory(dir).chats;
    assert.deepEqual(Object.keys(chat).sort(), ['id', 'messages', 'updated']);
    assert.equal(chat.updated, 5);
    assert.equal(chat.messages.length, 2);
  });
});

test('ownerTurns: a turn is the user message up to the next one; tools are the tool messages that answer its calls', () => {
  const chat = { id: ID(1), updated: 1, messages: [
    u('what time is it'),
    a('', { toolCalls: [{ id: 'c1', name: 'get_time', args: { tz: 'UTC' } }, { id: 'c2', name: 'get_date', args: {} }] }),
    { role: 'tool', content: '12:00', toolCallId: 'c1', name: 'get_time' },
    { role: 'tool', content: 'Error: no date', toolCallId: 'c2', name: 'get_date' },
    a('It is noon.'),
    u('thanks'),
    a('You are welcome.'),
  ] };
  const turns = ownerTurns(chat);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns[0], {
    chatId: ID(1), index: 0, user: 'what time is it', reply: 'It is noon.',
    tools: [{ name: 'get_time', args: { tz: 'UTC' }, text: '12:00', ok: true }, { name: 'get_date', args: {}, text: 'Error: no date', ok: false }],
    memoryDependent: false, error: false, stopped: false, skill: false,
  });
  assert.equal(turns[1].user, 'thanks');
  assert.equal(turns[1].index, 1);
  assert.deepEqual(turns[1].tools, []);
});

test('ownerTurns: ok is false for "error ..." text in any case and for the message error field; "no error" and a mid-text error stay ok', () => {
  const tool = (id, content, extra = {}) => ({ role: 'tool', content, toolCallId: id, name: 't', ...extra });
  const chat = { id: ID(1), updated: 1, messages: [
    u('go'),
    a('', { toolCalls: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: 't', args: {} })) }),
    tool('a', '  ERROR: boom'), tool('b', 'fine', { error: true }), tool('c', 'no error here'), tool('d', 'the error count is 0'), tool('e', 'errors: none'),
    a('done'),
  ] };
  assert.deepEqual(ownerTurns(chat)[0].tools.map(t => t.ok), [false, false, true, true, true]);
});

test('(d) a turn with memo, memoIds or wm is memoryDependent; one without is not (the orchestrator writes them onto the USER message)', () => {
  const chat = extra => ({ id: ID(1), updated: 1, messages: [u('q', extra), a('r')] });
  assert.equal(ownerTurns(chat({ memo: 'the owner likes tea', memoIds: ['n1', 'n2'] }))[0].memoryDependent, true);
  assert.equal(ownerTurns(chat({ memoIds: ['n1'] }))[0].memoryDependent, true);
  assert.equal(ownerTurns(chat({ wm: 'file path' }))[0].memoryDependent, true);
  assert.equal(ownerTurns(chat({}))[0].memoryDependent, false);
  assert.equal(ownerTurns(chat({ memoIds: [], memo: '' }))[0].memoryDependent, false);
  const other = { id: ID(1), updated: 1, messages: [u('first', { memo: 'm', memoIds: ['n1'] }), a('r'), u('second'), a('r2')] };
  assert.deepEqual(ownerTurns(other).map(t => t.memoryDependent), [true, false], 'a marker on one user message does not leak into the next turn');
});

test('ownerTurns: an assistant error STRING and stopped: true set the turn flags; a guest turn inside a chat handed in directly is skipped', () => {
  const chat = { id: ID(1), updated: 1, messages: [
    u('a'), a('Sorry, that took too long.', { error: 'Model timed out' }),
    u('b', { speaker: 'guest' }), a('guest reply'),
    u('c'), a('', { stopped: true }),
    u('d'), a('fine'),
  ] };
  const turns = ownerTurns(chat);
  assert.deepEqual(turns.map(t => [t.user, t.error, t.stopped]), [['a', true, false], ['c', false, true], ['d', false, false]]);
  const empty = { id: ID(1), updated: 1, messages: [u('x'), a('fine', { error: '' })] };
  assert.equal(ownerTurns(empty)[0].error, false, 'an empty error string is no error');
});

test('ownerTurns: a proactive message belongs to no turn, a silent one is no reply, a skill fast-path answer sets skill', () => {
  const chat = { id: ID(1), updated: 1, messages: [
    u('one'), a('first answer'),
    a('Heads up, your timer is done.', { proactive: true }),
    u('two'), a('Volume 30.', { skill: 'set_volume' }),
    u('three'), a('quiet record text', { skill: 'set_volume', silent: true }),
  ] };
  const turns = ownerTurns(chat);
  assert.deepEqual(turns.map(t => [t.user, t.reply, t.skill]), [['one', 'first answer', false], ['two', 'Volume 30.', true], ['three', '', true]]);
});

test('ownerTurns: the reply is the last assistant text of the turn, a user message with no text starts no turn', () => {
  const chat = { id: ID(1), updated: 1, messages: [
    u('hello'), a('first'), a('second'),
    u('   '), a('orphan reply'),
    u('bye'),
  ] };
  const turns = ownerTurns(chat);
  assert.deepEqual(turns.map(t => [t.user, t.reply]), [['hello', 'second'], ['bye', '']]);
});

test('I2: ids restart at call0 in every tool round (the Ollama provider numbers per chat call): each tool message gets the args of ITS round, and the playback replays both', () => {
  const { createPlayback } = require('../eval/intel/replay/playback');
  const chat = { id: ID(3), updated: 1, messages: [
    u('look both up'),
    a('', { toolCalls: [{ id: 'call0', name: 'lookup', args: { q: 'first' } }] }),
    { role: 'tool', content: 'ANSWER-ONE', toolCallId: 'call0', name: 'lookup' },
    a('', { toolCalls: [{ id: 'call0', name: 'lookup', args: { q: 'second' } }, { id: 'call1', name: 'other', args: { z: 1 } }] }),
    { role: 'tool', content: 'ANSWER-TWO', toolCallId: 'call0', name: 'lookup' },
    { role: 'tool', content: 'ANSWER-THREE', toolCallId: 'call1', name: 'other' },
    a('Done.'),
  ] };
  const [turn] = ownerTurns(chat);
  assert.deepEqual(turn.tools.map(t => [t.name, t.args, t.text]), [
    ['lookup', { q: 'first' }, 'ANSWER-ONE'],
    ['lookup', { q: 'second' }, 'ANSWER-TWO'],
    ['other', { z: 1 }, 'ANSWER-THREE'],
  ]);
  const play = createPlayback(turn.tools);
  assert.deepEqual(play('lookup', { q: 'first' }), { ok: true, text: 'ANSWER-ONE' });
  assert.deepEqual(play('lookup', { q: 'second' }), { ok: true, text: 'ANSWER-TWO' });
  assert.equal(play('lookup', { q: 'third' }), null, 'no round made that call');
});

test('I2: a tool message with no call in the nearest assistant message before it is not credited to an earlier round, and a proactive message with calls starts no round', () => {
  const chat = { id: ID(4), updated: 1, messages: [
    u('go'),
    a('', { toolCalls: [{ id: 'call0', name: 'lookup', args: { q: 'first' } }] }),
    { role: 'tool', content: 'ONE', toolCallId: 'call0', name: 'lookup' },
    a('', { toolCalls: [{ id: 'call7', name: 'lookup', args: { q: 'second' } }] }),
    { role: 'tool', content: 'STRAY', toolCallId: 'call0', name: 'lookup' },   // answers nothing in its round
    a('', { proactive: true, toolCalls: [{ id: 'call0', name: 'lookup', args: { q: 'proactive' } }] }),
    { role: 'tool', content: 'ALSO-STRAY', toolCallId: 'call0', name: 'lookup' },
    a('Done.'),
  ] };
  assert.deepEqual(ownerTurns(chat)[0].tools.map(t => t.text), ['ONE']);
});
