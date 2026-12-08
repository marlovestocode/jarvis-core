// 002: sources.find (kind + ref, newest first) scanned the whole source table on every write that names a ref (perf audit #2, 2026-12-08;
// owner OK 2026-12-08). Index only: no table or row changes.
module.exports = {
  version: 2,
  name: 'source-index',
  up(raw) {
    raw.exec('CREATE INDEX IF NOT EXISTS source_kind_ref ON source(kind, ref)');
  },
};
