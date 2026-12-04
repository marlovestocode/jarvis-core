// test/helpers/tmp-cleanup.js: temp folders a test process makes are gone when it exits; other folders are not touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HELPER = path.join(__dirname, 'helpers', 'tmp-cleanup.js');

test('tmp-cleanup: a temp folder made in the process is removed at exit; a folder outside temp stays', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-tmpclean-'));
  const keep = path.join(base, 'keep');
  try {
    const child = `
      const fs = require('node:fs'), path = require('node:path');
      const made = fs.mkdtempSync(path.join(process.env.TEMP, 'jc-made-'));
      fs.writeFileSync(path.join(made, 'f.txt'), 'x');
      fs.mkdirSync(${JSON.stringify(keep)});
      process.stdout.write(made);`;
    const env = { ...process.env, TEMP: path.join(base, 'tmp'), TMP: path.join(base, 'tmp'), TMPDIR: path.join(base, 'tmp') };
    fs.mkdirSync(env.TEMP);
    const r = spawnSync(process.execPath, ['--require', HELPER, '-e', child], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.startsWith(env.TEMP), r.stdout);
    assert.equal(fs.existsSync(r.stdout), false, 'the temp folder is gone');
    assert.equal(fs.existsSync(keep), true, 'a folder outside temp stays');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
