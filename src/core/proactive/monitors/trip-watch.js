// tripWatch monitor: says when a planned trip changes enough to matter (arrival 10 minutes or more later or earlier, a faster route, a new
// warning). The trips service re-plans on its own schedule and queues what changed (keys "trip:<id>:<kind>:<rev>"); this only hands over one
// per check. take() -> { key, text } | null. Place names in the text came from outside, so the text is cleaned.
const { clip } = require('./clip');

const dash = s => String(s ?? '').replace(/\u2014/g, '-');

function createTripWatchMonitor({ take }) {
  if (typeof take !== 'function') throw new TypeError('tripWatch needs take');
  return {
    id: 'tripWatch',
    enabled: cfg => !!cfg?.tripWatch?.enabled,
    async check() {
      const item = await take();
      if (!item || !item.key) return null;
      return { kind: 'info', key: String(item.key).slice(0, 80), text: clip(dash(item.text), 240) };
    },
  };
}

module.exports = { createTripWatchMonitor };
