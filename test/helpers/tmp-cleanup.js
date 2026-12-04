// Preloaded by `npm test` (node --test --require, which every test process inherits): every folder a test makes with
// fs.mkdtempSync under the system temp folder is removed when that test process exits. Most tests never removed theirs, so one
// full run left about 1,300 folders (3,800 entries) in %TEMP%, and runs across agent worktrees piled up ~743,000 items
// (2026-12-04 audit). Folders made elsewhere (a path the test chose) are left alone.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const made = new Set();
const mkdtempSync = fs.mkdtempSync;
fs.mkdtempSync = function (prefix, options) {
  const dir = mkdtempSync.call(this, prefix, options);
  try {
    const tmp = path.resolve(os.tmpdir()) + path.sep;
    if (typeof dir === 'string' && path.resolve(dir).startsWith(tmp)) made.add(path.resolve(dir));
  } catch { /* tracking is best effort */ }
  return dir;
};

process.on('exit', () => {
  for (const dir of made) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 }); } catch { /* a locked file stays */ }
  }
});

module.exports = { made };
