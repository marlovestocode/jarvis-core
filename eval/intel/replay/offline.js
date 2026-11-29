'use strict';
// The offline half of the replay follow-up (F2): read the owner's history, flag the turns that look like failures (./flags.js), and write what was found. No model, no network.
//   runOffline({ dir, outDir }) -> OfflineReport = { chats, turns, flagged, skipped, excludedTurns, byFlag, byCause, memoryDependent, files }
// All numbers are COUNTS. chats = the chats kept after the owner filter, turns = their owner turns, flagged = turns with at least one flag, skipped / excludedTurns as ./history.js reads them,
// byFlag and byCause count the flagged turns (one turn can raise several flags, so byFlag can sum to more than flagged), memoryDependent = the flagged turns whose reply used memory (a replay
// without the memory cannot judge them fairly). files = { flagged, json, md }, the paths written under outDir:
//   flagged.jsonl   one line per flagged turn: { chatId, index, flags, cause, memoryDependent, user, reply, tools: [{ name, ok, text }] } with excerpts of EXCERPT chars. This is chat text,
//                   owner turns only, and it stays in the out dir: it is never printed. Tool arguments are not copied (the re-run reads them from the history itself).
//   offline.json    the counts.   offline.md   the counts as tables.
// outDir may not lie inside the history folder: the reader never writes there.
const fs = require('node:fs');
const path = require('node:path');
const { CAUSES } = require('../diagnose/causes');
const { FLAGS, flagTurn } = require('./flags');
const { readHistory, ownerTurns } = require('./history');

const EXCERPT = 300;
const OFFLINE_CAUSES = CAUSES.map(c => c.id).filter(id => ['invented', 'tool-error', 'infra', 'other'].includes(id));   // the causes flagTurn can name
const cut = s => (s.length > EXCERPT ? `${s.slice(0, EXCERPT)}…` : s);
const tally = (names, keys) => Object.fromEntries(keys.map(k => [k, names.filter(n => n === k).length]));

const inside = (dir, parent) => { const rel = path.relative(path.resolve(parent), path.resolve(dir)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

function toMarkdown(r) {
  const rows = obj => Object.entries(obj).map(([k, n]) => `| ${k} | ${n} |`).join('\n');
  return `# Replay, offline pass (F2)

Counts only. The flagged turns' text is in flagged.jsonl, next to this file.

| | count |
|---|---|
| chats kept | ${r.chats} |
| owner turns | ${r.turns} |
| flagged turns | ${r.flagged} |
| flagged and memory-dependent | ${r.memoryDependent} |
| files skipped as malformed | ${r.skipped.malformed} |
| chats skipped as empty | ${r.skipped.empty} |
| chats excluded for another speaker | ${r.skipped.excludedSpeaker} |
| turns in the excluded chats | ${r.excludedTurns} |

## By flag

| flag | turns |
|---|---|
${rows(r.byFlag)}

## By cause

| cause | turns |
|---|---|
${rows(r.byCause)}
`;
}

async function runOffline({ dir, outDir }) {
  if (inside(outDir, dir)) throw new Error('the out dir is inside the history directory: pick another --out');
  const { chats, skipped, excludedTurns } = readHistory(dir);
  const flaggedTurns = [];
  let turnCount = 0;
  for (const chat of chats) {
    const turns = ownerTurns(chat);
    turnCount += turns.length;
    turns.forEach((turn, i) => {
      const { flags, cause } = flagTurn(turn, turns[i + 1], turns[i + 2]);
      if (flags.length) flaggedTurns.push({ turn, flags, cause });
    });
  }
  const counts = {
    chats: chats.length, turns: turnCount, flagged: flaggedTurns.length, skipped, excludedTurns,
    byFlag: tally(flaggedTurns.flatMap(f => f.flags), FLAGS),
    byCause: tally(flaggedTurns.map(f => f.cause), OFFLINE_CAUSES),
    memoryDependent: flaggedTurns.filter(f => f.turn.memoryDependent).length,
  };
  fs.mkdirSync(outDir, { recursive: true });
  const files = { flagged: path.join(outDir, 'flagged.jsonl'), json: path.join(outDir, 'offline.json'), md: path.join(outDir, 'offline.md') };
  const lines = flaggedTurns.map(({ turn, flags, cause }) => JSON.stringify({
    chatId: turn.chatId, index: turn.index, flags, cause, memoryDependent: turn.memoryDependent,
    user: cut(turn.user), reply: cut(turn.reply), tools: turn.tools.map(t => ({ name: t.name, ok: t.ok, text: cut(t.text) })),
  }));
  fs.writeFileSync(files.flagged, lines.length ? `${lines.join('\n')}\n` : '');
  fs.writeFileSync(files.json, `${JSON.stringify(counts, null, 2)}\n`);
  fs.writeFileSync(files.md, toMarkdown(counts));
  return { ...counts, files };
}

module.exports = { runOffline, inside };
