// leaveBy monitor: says when it is time to leave for the next calendar event that has a place. The trips service works the time out and
// queues the announcements (keys "leave:<start>:soon" and ":now"); this only hands over one per check. take() -> { key, text } | null.
// Text is the service's own wording; the event's title came from the calendar, so it is cleaned like any outside text.
const { clip } = require('./clip');

const dash = s => String(s ?? '').replace(/\u2014/g, '-');

function createLeaveByMonitor({ take }) {
  if (typeof take !== 'function') throw new TypeError('leaveBy needs take');
  return {
    id: 'leaveBy',
    enabled: cfg => !!cfg?.leaveBy?.enabled,
    async check() {
      const item = await take();
      if (!item || !item.key) return null;
      return { kind: 'info', key: String(item.key).slice(0, 80), text: clip(dash(item.text), 240) };
    },
  };
}

module.exports = { createLeaveByMonitor };
