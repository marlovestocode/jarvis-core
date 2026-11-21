// Restore check (cortex plan phase 4, CL-0115): a good backup opens from a scratch copy with its rows; a broken one is reported, not
// repaired; the source file is never changed; the scratch folder cannot be the backup's own folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('../src/core/cortex');
const { restoreCheck } = require('../src/core/cortex/restore-check');

const hash = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function makeBackup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jrestore-src-'));
  const file = path.join(dir, 'cortex.db');
  const c = open({ file });
  const src = c.source.add({ kind: 'user', ref: 'remember' });
  c.node.upsert({ kind: 'fact', text: 'I prefer Fahrenheit', source: src });
  c.event.add({ kind: 'lookup', payload: { q: 'x' } });
  const backup = c.backup();
  c.close();
  return { dir, backup };
}

test('restore-check: a good backup opens from a scratch copy with its rows', () => {
  const { backup } = makeBackup();
  assert.ok(fs.existsSync(backup));
  const before = hash(backup);
  const r = restoreCheck({ backup, scratchDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jrestore-dst-')) });
  assert.equal(r.ok, true, r.problem);
  assert.equal(r.quickCheck, 'ok');
  assert.equal(r.counts.nodes, 1);
  assert.equal(r.counts.events, 1);
  assert.deepEqual(r.census.nodes.fact, { active: 1 });
  assert.equal(hash(backup), before, 'the backup itself is not changed');
});

test('restore-check: a broken backup is reported as not restorable', () => {
  const { dir } = makeBackup();
  const bad = path.join(dir, 'broken.db');
  fs.writeFileSync(bad, Buffer.alloc(8192, 7));
  const r = restoreCheck({ backup: bad, scratchDir: fs.mkdtempSync(path.join(os.tmpdir(), 'jrestore-dst-')) });
  assert.equal(r.ok, false);
  assert.ok(r.problem);
});

test('restore-check: a missing backup and the backup\'s own folder as scratch are refused', () => {
  const { dir, backup } = makeBackup();
  assert.equal(restoreCheck({ backup: path.join(dir, 'nope.db'), scratchDir: os.tmpdir() }).ok, false);
  assert.throws(() => restoreCheck({ backup, scratchDir: dir }), /must not be the folder/);
});
