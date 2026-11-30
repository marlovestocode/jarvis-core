// Restore check (cortex plan phase 4, CL-0115): before any step that writes the cortex (a wave merge, a cleanup), prove that the
// backup it would fall back to actually opens. The backup is COPIED into a scratch folder (with its -wal and -shm when present) and
// opened there; the source file is only read, never opened by SQLite, so the live cortex and its backups cannot be changed by this.
//   restoreCheck({ backup, scratchDir }) → { ok, problem?, quickCheck, restoredFrom, counts: { nodes, edges, events }, census, file }
const fs = require('node:fs');
const path = require('node:path');

function restoreCheck({ backup, scratchDir, openCortex = opts => require('./index').open(opts) } = {}) {
  if (!backup || !fs.existsSync(backup)) return { ok: false, problem: `no backup at ${backup}` };
  if (!scratchDir) throw new Error('restoreCheck needs a scratch folder');
  const src = path.resolve(backup), dir = path.resolve(scratchDir);
  if (path.dirname(src) === dir) throw new Error('the scratch folder must not be the folder that holds the backup');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'cortex.db');
  for (const ext of ['-wal', '-shm']) fs.rmSync(file + ext, { force: true });
  fs.copyFileSync(src, file);
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, file + ext);
  // a full integrity scan of the copy first: the cortex skips it after a clean close, and a restore test must not
  let qc;
  try { const d = require('./db').openDb({ file }); try { qc = d.raw.prepare('PRAGMA quick_check').get().quick_check; } finally { d.close(); } } catch (err) { qc = err.message; }
  if (qc !== 'ok') return { ok: false, problem: `the copy fails the integrity check: ${qc}`, quickCheck: qc, file };
  const logs = [];
  const c = openCortex({ file, log: m => logs.push(m), backups: 0 });
  try {
    const h = c.health(), s = c.stats();
    const out = { ok: !!h.ok && !h.restoredFrom && !h.recoveredEmpty, quickCheck: qc, restoredFrom: h.restoredFrom || null,
      counts: { nodes: s?.nodes ?? 0, edges: s?.edges ?? 0, events: s?.events ?? 0 }, census: c.census(), file };
    if (!out.ok) out.problem = h.recoveredEmpty ? 'the copy did not open and nothing could be restored' : h.restoredFrom ? `the copy was broken; it opened only from ${h.restoredFrom}` : `the copy is not usable (${h.quickCheck || 'read-only'})`;
    if (logs.length) out.log = logs;
    return out;
  } finally { c.close(); }
}

module.exports = { restoreCheck };
