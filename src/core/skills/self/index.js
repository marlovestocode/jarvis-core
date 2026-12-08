// JARVIS's own introspection tools (tools/self.js). The group exists when the app gives it its checks.
const { createSelfTools } = require('../../tools/self');
const { createAnalyticsTools } = require('../../tools/analytics');
const { SELF } = require('../../brain/router');
const { own } = require('../util');

const ALIASES = {
  self_diagnostics: ['diagnostics', 'run_diagnostics', 'self_check', 'health_check'],
  skills_list: ['list_skills', 'list_tools'],
  self_config: ['get_config', 'get_version'],
  self_log: ['error_log', 'recent_errors'],
};

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'run a self check',
  'what can you do',
  'are you ok',
  'what\'s your version',
  'show me your settings',
  'list your skills',
  'any problems with you',
  'diagnose yourself',
  'is ollama running',
  'what skill groups do you have',
  'why don\'t you know your own tools',
  'what would you add to yourself to be more helpful',
  'is the extension connected',
  'check your model and voice engines',
];

function createGroup({ self, analytics } = {}) {
  const tools = self ? [...createSelfTools(self), ...createAnalyticsTools(analytics)] : [];
  return { id: 'self', phrasings: PHRASINGS, label: 'JARVIS self-check: diagnostics, list of skills, version and settings, error log', triggers: [
    { re: SELF, w: 3 },
    { re: /\b(?:what|which) (?:model|llm|ai) (?:are you|do you (?:run|use)|is this)\b|\bwhat(?:'s| is) your (?:model|latency|response time|speed)\b|\bhow (?:fast|quick|slow) are you\b|\bwhich (?:model|embedder) (?:are|is) (?:you|jarvis) (?:running|using)\b/i, w: 3 },
    { re: /(?:dashboard|analytics|your (?:stats|statistics|metrics|performance|uptime|reliability)|how (?:have|are) you (?:been )?(?:doing|performing)|how reliable are you|usage stats)/i, w: 3 },
  // the log is text from outside (error messages can quote pages and files), so self_log is untrusted
  ], tools: tools.map(t => own(t, ALIASES[t.name] || [], t.name === 'self_log' ? { untrusted: true } : {})) };
}

module.exports = { createGroup };
