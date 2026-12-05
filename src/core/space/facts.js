// Personal space facts: birthday stars, how fast you are moving, your weight elsewhere, the clock ledger, where your atoms came
// from, and Earth's radio bubble. Short answers for speech; every number says where it came from or that it is an estimate.
const P = require('./physics-core');

// Bright, well-measured stars and their distances in light years (Hipparcos new reduction, van Leeuwen 2007, and Gaia DR3 where
// Hipparcos is poor), rounded. Beyond ~100 ly a parallax is a few per cent off, so a "birthday star" there is within a year or two at best.
const STARS = [
  ['Alpha Centauri', 4.37, 'Centaurus'], ['Sirius', 8.6, 'Canis Major'], ['Epsilon Eridani', 10.5, 'Eridanus'], ['61 Cygni', 11.4, 'Cygnus'], ['Procyon', 11.5, 'Canis Minor'],
  ['Tau Ceti', 11.9, 'Cetus'], ['Epsilon Indi', 11.9, 'Indus'], ['Altair', 16.7, 'Aquila'], ['70 Ophiuchi', 16.6, 'Ophiuchus'], ['Eta Cassiopeiae', 19.4, 'Cassiopeia'],
  ['36 Ophiuchi', 19.5, 'Ophiuchus'], ['Delta Pavonis', 19.9, 'Pavo'], ['Xi Boötis', 22.0, 'Boötes'], ['Beta Hydri', 24.3, 'Hydrus'], ['Mu Cassiopeiae', 24.6, 'Cassiopeia'],
  ['Vega', 25.0, 'Lyra'], ['Fomalhaut', 25.1, 'Piscis Austrinus'], ['Chara', 27.6, 'Canes Venatici'], ['Zeta Tucanae', 28.0, 'Tucana'], ['Gamma Leporis', 29.0, 'Lepus'],
  ['Beta Comae Berenices', 29.9, 'Coma Berenices'], ['Alpha Mensae', 33.3, 'Mensa'], ['Pollux', 33.8, 'Gemini'], ['Zavijava', 35.6, 'Virgo'], ['Denebola', 35.9, 'Leo'],
  ['Arcturus', 36.7, 'Boötes'], ['Porrima', 38.1, 'Virgo'], ['Capella', 42.9, 'Auriga'], ['18 Scorpii', 45.1, 'Scorpius'], ['Rasalhague', 48.6, 'Ophiuchus'],
  ['Alderamin', 49.0, 'Cepheus'], ['51 Pegasi', 50.6, 'Pegasus'], ['Castor', 51.0, 'Gemini'], ['Caph', 54.7, 'Cassiopeia'], ['Menkent', 58.8, 'Centaurus'],
  ['Aldebaran', 65.3, 'Taurus'], ['Hamal', 66.0, 'Aries'], ['Unukalhai', 74.0, 'Serpens'], ['Alphecca', 75.0, 'Corona Borealis'], ['Zubenelgenubi', 75.0, 'Libra'],
  ['Regulus', 79.3, 'Leo'], ['Merak', 79.7, 'Ursa Major'], ['Alsephina', 80.0, 'Vela'], ['Menkalinan', 81.0, 'Auriga'], ['Alioth', 82.6, 'Ursa Major'],
  ['Mizar', 82.9, 'Ursa Major'], ['Phecda', 83.2, 'Ursa Major'], ['Ankaa', 85.0, 'Phoenix'], ['Gacrux', 88.6, 'Crux'], ['Sabik', 88.0, 'Ophiuchus'],
  ['Ascella', 88.0, 'Sagittarius'], ['Algol', 90.0, 'Perseus'], ['Diphda', 96.0, 'Cetus'], ['Alpheratz', 97.0, 'Andromeda'], ['Alnasl', 97.0, 'Sagittarius'],
  ['Ruchbah', 99.0, 'Cassiopeia'], ['Alnair', 101.0, 'Grus'], ['Alkaid', 104.0, 'Ursa Major'], ['Alhena', 109.0, 'Gemini'], ['Vindemiatrix', 110.0, 'Virgo'],
  ['Miaplacidus', 113.0, 'Carina'], ['Cor Caroli', 115.0, 'Canes Venatici'], ['Dubhe', 123.0, 'Ursa Major'], ['Algieba', 130.0, 'Leo'], ['Kochab', 131.0, 'Ursa Minor'],
  ['Markab', 133.0, 'Pegasus'], ['Elnath', 134.0, 'Taurus'], ['Achernar', 139.0, 'Eridanus'], ['Kaus Australis', 143.0, 'Sagittarius'],
].map(([name, ly, con]) => ({ name, ly, con }));

const LY_YR = 1;                                      // light covers one light year per year (by definition)
const ageYears = (birth, now) => (now - birth) / (365.25 * 86400e3);

// Stars whose light reaching you tonight left them around when you were born
function birthdayStars(birthMs, nowMs = Date.now()) {
  if (!Number.isFinite(birthMs) || birthMs > nowMs) return { ok: false, text: 'I need a birth date in the past, like 1990-05-14.' };
  const age = ageYears(birthMs, nowMs), tol = Math.max(1, age * 0.03);
  const hits = STARS.filter(s => Math.abs(s.ly / LY_YR - age) <= tol).sort((a, b) => Math.abs(a.ly - age) - Math.abs(b.ly - age)).slice(0, 4);
  const closest = hits.length ? hits : [...STARS].sort((a, b) => Math.abs(a.ly - age) - Math.abs(b.ly - age)).slice(0, 2);
  const list = closest.map(s => `${s.name} in ${s.con} (${s.ly} light years)`).join(', ');
  return { ok: true, text: `You are ${age.toFixed(1)} years old, so the light from ${hits.length ? '' : 'the nearest matches, '}${list} left ${closest.length > 1 ? 'those stars' : 'that star'} around the time you were born. Distances are Hipparcos/Gaia measurements, good to a few per cent.` };
}

// How fast you are moving, from slowest to fastest frame (sources in each line)
function speeds(latDeg) {
  const lat = Number.isFinite(latDeg) ? latDeg : 0, spin = 465.1 * Math.cos(lat * Math.PI / 180);
  const mph = ms => Math.round(ms * 2.236936).toLocaleString('en-US');
  return { ok: true, text: [
    `Earth's spin carries you ${mph(spin)} mph at your latitude.`,
    `Earth orbits the Sun at ${mph(29780)} mph (29.8 km/s).`,
    `The Sun orbits the Milky Way at about ${mph(230000)} mph (about 230 km/s, from Gaia).`,
    `Against the afterglow of the Big Bang, the solar system moves at ${mph(369820)} mph (369.8 km/s, Planck), toward the constellation Crater.`,
  ].join(' ') };
}

// Weight on other worlds for a weight given in pounds (or kg: the ratio is the same)
const WORLDS = ['mercury', 'venus', 'moon', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'titan', 'europa', 'ceres'];
function gravity(weight, unit = 'lb') {
  const w = Number(weight), gE = P.BODY.earth.g;
  const ratio = id => P.BODY[id].g / gE, name = id => id[0].toUpperCase() + id.slice(1);
  if (!(w > 0)) return { ok: true, text: 'Surface gravity compared with Earth: ' + WORLDS.map(id => `${name(id)} ${ratio(id).toFixed(2)}×`).join(', ') + '. (Jupiter, Saturn, Uranus and Neptune at the cloud tops; there is no ground.)' };
  return { ok: true, text: `${w} ${unit} on Earth would be: ` + WORLDS.map(id => `${name(id)} ${Math.round(w * ratio(id))}`).join(', ') + ` ${unit}. Giant planets at their cloud tops, not counting their spin.` };
}

// The clock ledger: how much extra time a clock at home has gained since a date, against sea level, plus the comparisons
function relativity(elevM, sinceMs, nowMs = Date.now()) {
  const h = Number.isFinite(elevM) ? elevM : 520, perDayNs = P.perDay(P.surfaceOffsetVsGeoid(h)) * 1e9;
  const gps = P.perDay(P.orbitOffsetVsGeoid(26561.75e3)) * 1e6, iss = P.perDay(P.orbitOffsetVsGeoid(6378.137e3 + 420e3)) * 1e6;
  const days = Number.isFinite(sinceMs) ? (nowMs - sinceMs) / 86400e3 : null;
  const life = days ? ` Since then a clock here has run ${(perDayNs * days / 1000).toFixed(0)} microseconds ahead of one at sea level.` : '';
  return { ok: true, text: `At ${Math.round(h)} m up, home clocks run ${perDayNs.toFixed(1)} nanoseconds a day faster than at sea level (weaker gravity).${life} GPS satellite clocks gain ${gps.toFixed(1)} microseconds a day, so they are built to tick slower before launch. ISS crew clocks lose about ${Math.abs(iss).toFixed(0)} microseconds a day, because their speed outweighs the weaker gravity.` };
}

// Where the atoms in a human body came from (Johnson 2019, "Populating the periodic table", Science 363:474)
function atoms() {
  return { ok: true, text: 'By number of atoms you are 62% hydrogen, made in the Big Bang 13.8 billion years ago. Most of your oxygen (24% of your atoms), calcium, phosphorus, potassium and sulfur were forged in massive stars and blown out when they exploded. Most of your carbon and nitrogen came from dying Sun-like stars puffing off their outer layers. About two thirds of your iron came from exploding white dwarfs, and some of your iodine from colliding neutron stars. By mass, that is about 10% Big Bang hydrogen and 90% star-made.' };
}

// Earth's radio bubble: how far our broadcasts have reached (first strong TV signal: the 1936 Berlin Olympics; first voice broadcast 1906)
function radioBubble(nowMs = Date.now()) {
  const yr = new Date(nowMs).getUTCFullYear() + new Date(nowMs).getUTCMonth() / 12, tv = yr - 1936, voice = yr - 1906;
  const inside = STARS.filter(s => s.ly <= tv);
  return { ok: true, text: `Our first strong TV signals (the 1936 Olympics) are now ${tv.toFixed(0)} light years out, and the first voice broadcast (1906) ${voice.toFixed(0)}. That bubble has passed ${inside.length} of the bright stars I know, including ${inside.slice(-3).map(s => s.name).join(', ')}, and several thousand fainter ones. But by a few light years out the signals are far fainter than space's own noise, so nobody could hear them without a giant antenna aimed our way.` };
}

module.exports = { STARS, birthdayStars, speeds, gravity, relativity, atoms, radioBubble };
