'use strict';
// The history reader of the replay follow-up (F2): the owner's real chats, read-only, turned into turns. PRIVATE DATA: this module reads chat text and must never print it, and
// nothing here may be run against the real history by a test (tests use synthetic chats in temp dirs).
//   historyDir({ dir, env })   -> the history folder: dir, else env.JARVIS_DATA_DIR/history, else env.APPDATA/jarvis-core/history. Throws when none can be named.
//   readHistory(dir)           -> { chats: Chat[], skipped: { malformed, excludedSpeaker, empty }, excludedTurns }. Chat = { id, updated, messages }.
//   ownerTurns(chat)           -> Turn[]. Turn = { chatId, index, user, reply, tools: { name, args, text, ok }[], memoryDependent, error, stopped }.
//
// The format is the one src/core/session.js stores (one JSON file per chat, { id, updated, messages }) and the orchestrator writes into it: user messages (with `speaker` when the voice
// was not the owner's), assistant messages (content, toolCalls [{ id, name, args }], and the markers memo / memoIds / wm, error, stopped) and tool messages (content, toolCallId, name, error).
// This reader does NOT use the session store: its read() QUARANTINES a file it cannot parse (moves it to history/broken), and a reader of the owner's history must never move, write or
// delete anything. It lists the folder and reads each top-level *.json file with fs.readFileSync, nothing else.
//   malformed       a file that is not JSON, not an object, or has no `messages` array (an empty file is one). The parse error is dropped: its message can quote file text.
//   empty           a valid chat with no user message to replay.
//   excludedSpeaker a chat in which any user message has a `speaker` that is present and not 'owner' (a guest, 'unsure', 'remote'): excluded WHOLE, because the other speaker's words,
//                   and the owner's answers to them, are not the owner's to replay. excludedTurns counts the user messages of those chats.
// A turn is the owner's when its user message has no `speaker` or `speaker: 'owner'`.
const fs = require('node:fs');
const path = require('node:path');

function historyDir({ dir, env = process.env } = {}) {
  if (dir) return path.resolve(dir);
  if (env.JARVIS_DATA_DIR) return path.join(env.JARVIS_DATA_DIR, 'history');
  if (env.APPDATA) return path.join(env.APPDATA, 'jarvis-core', 'history');
  throw new Error('no history directory: pass --history DIR (neither JARVIS_DATA_DIR nor APPDATA is set)');
}

const isOwner = m => m.speaker === undefined || m.speaker === null || m.speaker === 'owner';
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => (typeof v === 'string' ? v : '');

function parseChat(file, stem) {
  let chat;
  try { chat = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }   // the error is dropped on purpose: a JSON.parse message can quote the file
  if (!isObject(chat) || !Array.isArray(chat.messages)) return null;
  return { id: typeof chat.id === 'string' && chat.id ? chat.id : stem, updated: Number.isFinite(chat.updated) ? chat.updated : 0, messages: chat.messages.filter(isObject) };
}

function readHistory(dir) {
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { throw new Error('cannot read the history directory'); }
  const out = { chats: [], skipped: { malformed: 0, excludedSpeaker: 0, empty: 0 }, excludedTurns: 0 };
  for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;   // the broken/ folder and *.tmp files are not chats
    const chat = parseChat(path.join(dir, e.name), e.name.slice(0, -5));
    if (!chat) { out.skipped.malformed++; continue; }
    const users = chat.messages.filter(m => m.role === 'user');
    if (users.some(m => !isOwner(m))) { out.skipped.excludedSpeaker++; out.excludedTurns += users.length; continue; }
    if (!users.length) { out.skipped.empty++; continue; }
    out.chats.push(chat);
  }
  return out;
}

const present = v => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' : Boolean(v));
const toolOk = (content, m) => !m.error && !/^\s*error\b/i.test(content);

// The turns of one chat: each user message starts one and it runs to the next user message. A user message with no text, or from another speaker, starts a turn that is dropped (its
// answers are not credited to the turn before it). index counts the chat's user messages, so a turn keeps its place when others are dropped.
function ownerTurns(chat) {
  const turns = [];
  const msgs = chat.messages;
  let pos = -1;
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role !== 'user') continue;
    pos++;
    let end = i + 1;
    while (end < msgs.length && msgs[end].role !== 'user') end++;
    const user = text(msgs[i].content);
    if (!isOwner(msgs[i]) || !user.trim()) { i = end - 1; continue; }
    const body = msgs.slice(i + 1, end);
    const assistants = body.filter(m => m.role === 'assistant');
    const calls = new Map(assistants.flatMap(m => (Array.isArray(m.toolCalls) ? m.toolCalls : [])).filter(isObject).map(c => [String(c.id), c]));
    const tools = body.filter(m => m.role === 'tool' && calls.has(String(m.toolCallId))).map(m => {
      const call = calls.get(String(m.toolCallId)), content = text(m.content);
      return { name: text(m.name) || text(call.name), args: isObject(call.args) ? call.args : {}, text: content, ok: toolOk(content, m) };
    });
    const answers = assistants.filter(m => !(Array.isArray(m.toolCalls) && m.toolCalls.length) && text(m.content).trim());
    turns.push({
      chatId: chat.id, index: pos, user,
      reply: answers.length ? text(answers[answers.length - 1].content) : '',
      tools,
      memoryDependent: assistants.some(m => present(m.memo) || present(m.memoIds) || present(m.wm)),
      error: assistants.some(m => m.error === true), stopped: assistants.some(m => m.stopped === true),
    });
    i = end - 1;
  }
  return turns;
}

module.exports = { historyDir, readHistory, ownerTurns };
