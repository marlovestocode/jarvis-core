const { createMonitorTools } = require('../../tools/monitors');
const { own } = require('../util');

const ALIASES = {
  monitor_set: ['set_monitor', 'set_warning', 'set_alert', 'proactive_set', 'configure_monitor'],
};

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'let me know if the cpu gets too hot',
  'warn me when the drive is almost full',
  'alert me if ram gets low',
  'stop the heads ups about disk',
  'watch the temperature and tell me',
  'notify me if memory usage spikes',
  'turn off the warnings',
  'what are you watching for',
];

function createGroup({ getConfig, applySettings } = {}) {
  const tools = applySettings ? createMonitorTools({ getConfig, applySettings }) : [];
  return { id: 'monitors', phrasings: PHRASINGS, label: 'Proactive warnings (heads-ups about timers, RAM, CPU, disk)', triggers: [
    { re: /\b(?:warn|alert|notify|tell|let) me (?:when|if|before|ahead)\b/i, w: 3 },
    { re: /\bstop (?:warning|alerting|notifying) me\b/i, w: 3 },
    { words: ['proactive'], w: 3 },
  ], tools: tools.map(t => own(t, ALIASES[t.name] || [])) };
}

module.exports = { createGroup };
