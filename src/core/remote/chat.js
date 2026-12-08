'use strict';
// Remote chat handler (CL-0104): what jarvis does with a message the owner sent from the phone (src/core/net/discord-bot.js has already checked WHO sent it).
// A few commands are handled by plain code, never by the model, so they work when the model is down and cannot be talked into anything by text from the web:
//   help                 the list
//   status | report      the same report as the hourly one, now
//   research | picks     the research agent's latest candidates and forward test
//   pause                switches the sandbox's paper orders off (the kill switch), at once
//   resume               asks for a one-time code; "resume 1234" within 5 minutes switches them on again (so a stray word cannot re-enable orders)
// Everything else goes to jarvis's brain as a REMOTE turn: the owner's own words, but tainted like a guest's (no confirm tools, no memory writes), and only the read-only
// tools in registry.js REMOTE_TOOLS may run: no PC, apps, files, clipboard, settings or anything that acts.
const CODE_TTL_MS = 5 * 60000;

// What to say when a brain turn gave no reply. A turn that failed (Ollama down, timeout) says so, so the owner is not left with a line that looks like a personality.
function brainFallback(r) {
  const err = String(r?.error ?? '').trim();
  if (!err) return r?.stopped ? 'Stopped. Ask me again.' : 'I have nothing to say to that.';
  if (/ollama is not running/i.test(err)) return 'My language model is offline (Ollama is not running). Commands like `status`, `research`, `pause` and `help` still work.';
  return `I could not answer that: ${err.slice(0, 160)}`;
}

// What a finished brain turn says to the remote person: a stopped turn never sends its partial draft (it was not checked), only the stopped line.
function turnReply(r) {
  if (r?.stopped) return brainFallback({ stopped: true });
  return r?.reply || brainFallback(r);
}

function createRemoteChat({ brain, status, research, pause, resume, now = Date.now, code = () => String(1000 + Math.floor(Math.random() * 9000)) } = {}) {
  for (const [n, f] of Object.entries({ brain, status, research, pause, resume })) if (typeof f !== 'function') throw new TypeError(`remote chat needs ${n}`);
  let pending = null;       // { code, until }
  const HELP = ['**Jarvis by chat**', '`status` : the report, now', '`research` : the research agent\'s picks', '`pause` : stop paper orders now', '`resume` : start them again (asks for a code)', 'Anything else: ask me in plain words. I can look things up, news, weather, math, lyrics, your lists, your reminders (see, set and cancel them), drives (plan, check or cancel a trip, commute time), past chats, StockMan and my own status. I do not act on the PC from here (apps, files, music, setting timers, windows, settings).'].join('\n');

  async function handle(text) {
    const raw = String(text ?? '').trim();
    const t = raw.replace(/^[!\/]\s*/, '').replace(/[.!?]+$/, '').trim().toLowerCase();
    if (!t) return null;
    if (t === 'help' || t === '?' || t === 'commands') return HELP;
    if (t === 'status' || t === 'report' || t === 'status report') return status();
    if (t === 'research' || t === 'picks' || t === 'research picks') return research();
    if (t === 'pause' || t === 'pause orders' || t === 'pause trading') return pause();
    if (t === 'resume' || t === 'resume orders' || t === 'resume trading') {
      pending = { code: code(), until: now() + CODE_TTL_MS };
      return `To switch paper orders back on, reply \`resume ${pending.code}\` within 5 minutes. (Only you can see this code.)`;
    }
    const m = /^resume\s+(\d{4})$/.exec(t);
    if (m) {
      if (!pending || now() > pending.until) { pending = null; return 'That code is not valid or has expired. Send `resume` for a new one.'; }
      if (m[1] !== pending.code) { pending = null; return 'That is not the code. Send `resume` for a new one.'; }
      pending = null;
      return resume();
    }
    return brain(raw);
  }
  return { handle, HELP };
}

module.exports = { createRemoteChat, brainFallback, turnReply, CODE_TTL_MS };
