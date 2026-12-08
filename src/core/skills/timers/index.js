const { createTimerTools } = require('../../tools/timers');
const { own } = require('../util');

const ALIASES = {
  set_timer: ['timer', 'start_timer', 'create_timer'],
  set_alarm: ['alarm', 'create_alarm'],
  set_reminder: ['remind_me', 'reminder', 'create_reminder'],
  list_timers: ['get_timers'],
  cancel_timer: ['delete_timer', 'stop_timer', 'cancel_alarm', 'cancel_reminder'],
};

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'set an alarm for 7 am',
  'remind me tomorrow to pay rent',
  'cancel the timer',
  'how long is left on my timer',
  'start a 5 minute timer',
  'what reminders do I have',
  'set a reminder for the laundry in an hour',
  'snooze the alarm',
];

function createGroup({ scheduler } = {}) {
  const tools = scheduler ? createTimerTools({ scheduler }) : [];
  return { id: 'timers', phrasings: PHRASINGS, label: 'Timers, alarms and reminders', triggers: [
    { words: ['timer', 'timers', 'alarm', 'alarms', 'remind', 'reminder', 'reminders', 'wake me'], w: 3 },
  ], tools: tools.map(t => own(t, ALIASES[t.name] || [])) };
}

module.exports = { createGroup };
