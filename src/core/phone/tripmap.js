'use strict';
// The planned trip as drawing data for the phone's trip globe: the two ends, the route line (cut to at most `max` points),
// traffic spans, stops and weather points. Same facts the wallpaper reads from /ai/trip; only for the owner's own paired phone.
// No address text: places go by name only.
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const end = p => (p && num(p.lat) !== null && num(p.lon) !== null ? { name: String(p.name || ''), lat: p.lat, lon: p.lon } : null);

function tripMap(plan, { max = 600 } = {}) {
  if (!plan) return null;
  const pts = Array.isArray(plan.route?.points) ? plan.route.points.filter(p => Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null) : [];
  const step = pts.length > max ? (pts.length - 1) / (max - 1) : 1;
  const keep = pts.length > max ? Array.from({ length: max }, (_, i) => Math.round(i * step)) : pts.map((_, i) => i);
  const at = i => { let k = 0; while (k < keep.length - 1 && keep[k] < i) k++; return k; };   // an old point index → the kept one
  const origin = end(plan.origin);
  return {
    origin: origin ? { ...origin, name: plan.origin?.exact === false || plan.origin?.name === 'Your location' ? origin.name : 'Home' } : null,
    dest: end(plan.dest),
    points: keep.map(i => pts[i]),
    traffic: (plan.route?.traffic || []).filter(t => num(t.from) !== null && num(t.to) !== null).map(t => ({ from: at(t.from), to: at(t.to), kind: String(t.kind || ''), delayMin: num(t.delayMin) ?? 0 })),
    stops: (plan.stops || []).filter(s => num(s.lat) !== null && num(s.lon) !== null).map(s => ({ name: String(s.name || ''), kinds: Array.isArray(s.kinds) ? s.kinds.map(String) : [], lat: s.lat, lon: s.lon, km: num(s.km), at: num(s.at) })),
    weather: (plan.weather || []).filter(w => num(w.lat) !== null && num(w.lon) !== null).map(w => ({ lat: w.lat, lon: w.lon, at: num(w.at), words: w.words ? String(w.words) : null, severe: !!w.severe })),
    km: num(plan.summary?.km),
  };
}

module.exports = { tripMap };
