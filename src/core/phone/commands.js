'use strict';
// Phone safety commands for the owner's Discord chat (plan docs/superpowers/plans/2026-12-05-phone-app.md, round 2). Plain code, never the model,
// so they work when the model is down and cannot be talked into anything. main.js tries these before the remote chat handler (remote/chat.js).
//   lock phone | phone lockdown   panic lock: every phone session ends now and phone access pauses (the phone keeps its pairing)
//   resume phone                  phone access back on after a panic lock
//   unpair phone | lost phone     the lost-phone kill: every paired phone is deleted and every session ends; pairing again needs the PC
//   phone status                  paired phones, paused or not, open sessions
// Anything else → null (not a phone command).
function norm(text) {
  return String(text ?? '').trim().replace(/^[!/]\s*/, '').replace(/[.!?]+$/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function createPhoneCommands({ phone }) {
  if (!phone) throw new TypeError('phone commands need the phone');
  const when = t => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  function handle(text) {
    const t = norm(text);
    if (t === 'lock phone' || t === 'phone lockdown' || t === 'lockdown phone' || t === 'panic phone') {
      const r = phone.panic('Discord');
      return `Phone access is locked down: ${r.sessions} open session${r.sessions === 1 ? '' : 's'} ended, and the phone app is paused. Send \`resume phone\` to turn it back on, or \`unpair phone\` if the phone is lost.`;
    }
    if (t === 'resume phone' || t === 'unlock phone access' || t === 'phone resume') {
      const r = phone.resume();
      return r.wasPaused ? 'Phone access is back on. The phone still needs its fingerprint or PIN to open.' : 'Phone access was not paused.';
    }
    if (t === 'unpair phone' || t === 'unpair phones' || t === 'lost phone' || t === 'unpair my phone') {
      const n = phone.unpairAll();
      return n ? `Done. ${n} paired phone${n === 1 ? ' is' : 's are'} deleted and every session ended. To use the app again, pair from the PC (Settings → PHONE).` : 'No phone was paired.';
    }
    if (t === 'phone status' || t === 'phone access') {
      const s = phone.status();
      if (!s.running) return 'Phone access is off on the PC.';
      const d = s.devices.length ? s.devices.map(x => `${x.name} (last seen ${when(x.lastSeen)})`).join(', ') : 'none';
      return `Phone access is ${s.paused ? 'PAUSED' : 'on'}. Paired: ${d}. Open sessions: ${s.sessions}. Blocked devices: ${s.blocked.length}.`;
    }
    return null;
  }

  return { handle };
}

module.exports = { createPhoneCommands };
