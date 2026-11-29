const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createBus } = require('../src/core/bus');
const { createPresence } = require('../src/core/presence');
const { startBridge } = require('../src/core/bridge');

const freePort = () => new Promise(res => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function stream(port, until) {
  return new Promise((res, rej) => {
    const events = [];
    const r = http.get({ host: '127.0.0.1', port, path: '/ai/stream' }, resp => {
      let buf = '';
      resp.on('data', d => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block), data = /^data: (.+)$/m.exec(block);
          if (ev && data) events.push({ event: ev[1], data: JSON.parse(data[1]) });
        }
        if (until(events)) { r.destroy(); res(events); }
      });
    });
    r.on('error', e => (e.code === 'ECONNRESET' ? null : rej(e)));
  });
}

test('bridge: the wallpaper stream carries the legacy state from presence, not the per-producer channels', async () => {
  const p = await freePort();
  const bus = createBus();
  createPresence({ bus });
  const br = await startBridge({ bus, version: '0', ports: [p, p + 1] });
  const got = stream(br.port, evs => evs.some(e => e.event === 'turn'));
  await new Promise(r => setTimeout(r, 50));
  bus.emit('turn.phase', { turnId: 's:1', source: 'text', phase: 'thinking' });
  bus.emit('turn.phase', { turnId: 's:2', source: 'remote', phase: 'thinking', detail: 'a remote secret' });   // no desktop state
  bus.emit('turn.phase', { turnId: 's:1', source: 'text', phase: 'idle' });
  bus.emit('turn', { turnId: 's:1', trace: [{ state: 'DONE', ms: 1 }], ms: 5, corr: 's:1' });
  const events = await got;
  assert.deepEqual(events.filter(e => e.event === 'state').map(e => e.data.state), ['idle', 'thinking', 'idle']);
  assert.ok(!events.some(e => ['turn.phase', 'voice.mode', 'mic.status'].includes(e.event)));
  const turn = events.find(e => e.event === 'turn');
  assert.ok(!('trace' in turn.data) && !('corr' in turn.data) && !('turnId' in turn.data), 'the allowlist drops the new fields');
  await br.close();
});
