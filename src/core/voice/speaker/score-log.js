// Append-only JSONL of speaker match scores (numbers only: no audio, prints, names or text). Sync fs, never throws.
const fs = require('node:fs');
const path = require('node:path');

const TRIM_EVERY = 500;   // rewrite the file at most once per this many appends

function createScoreLog({ file, maxLines = 5000 }) {
  let since = TRIM_EVERY;   // first append checks the size, in case an old file is already long
  const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  function record(obj) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify(obj) + '\n');
      if (++since >= TRIM_EVERY) {
        since = 0;
        const l = lines();
        if (l.length > maxLines) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, l.slice(-maxLines).join('\n') + '\n'); fs.renameSync(tmp, file); }
      }
    } catch { /* a score log must never break voice */ }
  }
  function read() {
    try { return lines().map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean); } catch { return []; }
  }
  return { record, read };
}

module.exports = { createScoreLog };
