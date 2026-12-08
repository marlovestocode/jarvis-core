#!/usr/bin/env node
// Prove a cortex backup restores (cortex plan phase 4, CL-0115). Copies the backup into a scratch folder and opens the copy there;
// the backup itself is only read. Run it before any step that writes the cortex, on the backup that step would fall back to.
//   node scripts/cortex-restore-check.js <backup.db> [scratch folder]
// With no backup given it checks the newest cortex.backup-*.db in %APPDATA%\jarvis-core. Exit code 0 = restorable.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { restoreCheck } = require('../src/core/cortex/restore-check');

function newestBackup() {
  const dir = path.join(process.env.APPDATA || os.homedir(), 'jarvis-core');
  const list = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(n => /^cortex\.backup-\d+\.db$/.test(n)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
  return list.length ? path.join(dir, list[0]) : null;
}

const backup = process.argv[2] || newestBackup();
const scratch = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'cortex-restore-'));
let r;
try { r = restoreCheck({ backup, scratchDir: scratch }); } finally {
  // a scratch folder we made ourselves is removed; one the caller named is theirs to keep
  if (!process.argv[3]) try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* best effort */ }
}
console.log(JSON.stringify({ backup, ...r }, null, 1));
process.exit(r.ok ? 0 : 1);
