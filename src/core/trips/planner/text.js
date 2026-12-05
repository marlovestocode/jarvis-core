'use strict';
// The written plan and the short fact lines for the model, from a Plan. Pure. Times show in the zone they belong to (the start zone for
// departure and stops, the destination zone for arrival); when the two zones differ every time carries its zone's short name.
const { num, fmtTime, fmtDur, fmtDist } = require('./format');

const SOURCE_LABEL = { pump: 'pump price', regional: 'regional average' };
const money = v => `$${v.toFixed(2)}`;

function kit(plan, { miles = false, clock24 = false } = {}) {
  const sameZone = !plan.origin?.tz || !plan.dest?.tz || plan.origin.tz === plan.dest.tz;
  const t = (ms, tz) => fmtTime(ms, { tz, clock24, zone: !sameZone });
  return { dist: km => fmtDist(km, miles), start: ms => t(ms, plan.origin?.tz), end: ms => t(ms, plan.dest?.tz) };
}

const priceText = f => (num(f.priceUsd) === null ? 'no price known' : `${money(f.priceUsd)}/gal (${SOURCE_LABEL[f.priceSource] || 'unlabelled'})`);

function stopLine(s, i, k) {
  const head = `${i + 1}. ${s.kinds.join(' + ')}: ${s.name}, ${k.dist(s.km)} in, about ${k.start(s.at)}${s.rating !== null ? `, rated ${s.rating}` : ''}`;
  const fuel = s.fuel ? `; buy ${s.fuel.buyGal} gal at ${priceText(s.fuel)}${s.fuel.costUsd !== null ? `, about ${money(s.fuel.costUsd)}` : ''}` : '';
  return `${head}. ${s.reason}${fuel}.`;
}

function fuelLine(plan) {
  const f = plan.fuel;
  if (f.gallons === null) return null;
  const cost = f.costUsd === null ? '' : `, about ${money(f.costUsd)} (${SOURCE_LABEL[f.priceSource] || 'price source unknown'})`;
  return `Fuel: about ${f.gallons} gal${cost}, estimated at ${plan.vehicle.mpg} mpg.`;
}

/** The written plan, several lines. */
function planText(plan, opts = {}) {
  const k = kit(plan, opts);
  const s = plan.summary;
  const lines = [`Trip to ${plan.dest.name}: ${k.dist(s.km)}, about ${fmtDur(s.travelMin)} with traffic${s.delayMin >= 5 ? ` (${fmtDur(s.delayMin)} of it from traffic)` : ''}.`];
  lines.push(`Leave ${k.start(plan.depart.at)}, arrive about ${k.end(plan.arrive.at)}${plan.dest.tz ? ' (destination time)' : ''}.`);
  if (plan.depart.advice) lines.push(plan.depart.advice.text);
  if (plan.stops.length) { lines.push('Stops:'); plan.stops.forEach((st, i) => lines.push(stopLine(st, i, k))); } else lines.push('No stops needed.');
  const fuel = fuelLine(plan);
  if (fuel) lines.push(fuel);
  if (plan.fuel.infeasible.length) lines.push('Warning: the fuel reserve cannot be kept on part of this route.');
  if (plan.warnings.length) { lines.push('Watch for:'); plan.warnings.forEach(w => lines.push(`- ${w.text}`)); }
  if (plan.alternatives.length) lines.push(`Alternatives: ${plan.alternatives.map(a => `${fmtDur(a.travelMin)} (${a.deltaMin >= 0 ? '+' : ''}${a.deltaMin} min, ${k.dist(a.km)})`).join('; ')}.`);
  if (plan.missing.length) lines.push(`Not known: ${plan.missing.join('; ')}.`);
  return lines.join('\n');
}

/** Short fact lines for the model to speak from. */
function planFacts(plan, opts = {}) {
  const k = kit(plan, opts);
  const s = plan.summary, v = plan.vehicle, f = plan.fuel;
  const facts = [`Destination ${plan.dest.name}: ${k.dist(s.km)}, ${fmtDur(s.travelMin)} with traffic (${fmtDur(s.noTrafficMin)} without).`];
  facts.push(`Leave ${k.start(plan.depart.at)}, arrive about ${k.end(plan.arrive.at)} destination time.`);
  if (plan.depart.advice) facts.push(plan.depart.advice.text);
  const start = v.startFuel === 'full' ? 'assuming you leave with a full tank' : `assuming you leave with ${Math.round(v.startFuel * 100)}% of a tank`;
  if (f.gallons !== null) {
    facts.push(`Fuel: about ${f.gallons} gal${f.costUsd !== null ? `, roughly ${money(f.costUsd)} (${SOURCE_LABEL[f.priceSource] || 'price source unknown'})` : ''}, an estimate at ${v.mpg} mpg, ${start}.`);
  } else facts.push(`Fuel use is not known; ${start}.`);
  for (const st of plan.stops) facts.push(`Stop (${st.kinds.join(' + ')}): ${st.name}, about ${k.start(st.at)}. ${st.reason}.`);
  if (!plan.stops.length) facts.push('No stops needed.');
  for (const w of plan.warnings) facts.push(`Warning: ${w.text}.`);
  if (plan.missing.length) facts.push(`Not known: ${plan.missing.join('; ')}.`);
  return facts;
}

module.exports = { planText, planFacts };
