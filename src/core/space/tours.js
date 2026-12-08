// Sky Lab tour stops for sky_tour ("take me somewhere amazing"): which wallpaper Sky Lab view to open and a few facts to say.
// The facts match what each view shows (jarvis-desktop wallpaper/skylab); `label` says when a view is a simulation or illustration.
const STOPS = [
  { id: 'orion', view: 'orion', title: 'a flight through the Orion Nebula', label: 'an illustration: the layout is real, the cloud shapes are made up',
    facts: ['It is 1,344 light years away; the light left it around the year 680.', 'The glow is a thin skin of gas on the face of a dark cloud, lit by four young giant stars called the Trapezium.'] },
  { id: 'supernova', view: 'supernova', title: 'Betelgeuse exploding over home', label: 'a simulation of a typical supernova of its kind',
    facts: ['At its peak it would be as bright as a half Moon, packed into one point, and stay visible in daylight for over a year.', 'Betelgeuse is 548 light years away, too far to harm us, and may not explode for 100,000 years.'] },
  { id: 'halley', view: 'comet', params: { comet: 'halley' }, title: "a ride on Halley's Comet",
    facts: ['Halley turned round beyond Neptune in late 2023 and is falling back toward the Sun for July 2061.', 'Near the Sun it moves about 54 kilometres a second.'] },
  { id: 'halebopp', view: 'comet', params: { comet: 'halebopp' }, title: 'a ride on Comet Hale-Bopp',
    facts: ['In 1996 and 1997 it stayed visible to the naked eye for about 18 months, a record.', 'Its nucleus is about 40 to 60 kilometres across, one of the largest known.'] },
  { id: 'sirius', view: 'neighbours', params: { at: 'Sirius' }, title: 'our Sun seen from Sirius',
    facts: ['From Sirius, 8.6 light years away, our Sun is just an ordinary star of about magnitude 1.9.'] },
  { id: 'trappist', view: 'exoplanets', params: { sys: 'TRAPPIST-1' }, title: 'the TRAPPIST-1 system',
    facts: ['Seven Earth-sized planets circle a small cool star about 40 light years away; three are in its habitable zone.'] },
  { id: 'blackhole', view: 'blackhole', title: 'a black hole, traced ray by ray',
    facts: ['Its gravity bends light so much that you see the far side of its glowing disk above and below it.'] },
  { id: 'voyager', view: 'craft', title: 'where our spacecraft are',
    facts: ['Voyager 1 is about one light-day from Earth from late 2026, and still talking.'] },
  { id: 'rewind', view: 'rewind', title: 'a rewind from tonight to the first light', label: 'a time-lapse; the early chapters are simulations',
    facts: ['In two minutes it goes back 13.8 billion years, past the birth of the Moon and the Sun, to the first light of the universe.'] },
  { id: 'andromeda', view: 'galaxies', title: 'the Milky Way meeting Andromeda', label: 'a simulation',
    facts: ['In the 2012 Hubble-based forecast the two galaxies first pass each other in about 4 billion years and merge about 2 billion years later; newer measurements make a merger less certain.'] },
  { id: 'mars', view: 'worlds', title: 'standing on Mars',
    facts: ['A day on Mars is about 40 minutes longer than ours.'] },
];
const BY_ID = new Map(STOPS.map(s => [s.id, s]));
// words that pick a stop
const WORDS = [[/orion|nebula/i, 'orion'], [/supernova|betelgeuse|explod/i, 'supernova'], [/hale[- ]?bopp/i, 'halebopp'], [/hall?e?y|comet/i, 'halley'], [/sirius|neighbou?r|nearby stars?/i, 'sirius'],
  [/trappist|exoplanet|other stars?'? planets|alien planets?/i, 'trappist'], [/black ?hole/i, 'blackhole'], [/voyager|spacecraft|probes?/i, 'voyager'], [/big bang|first light|beginning|rewind/i, 'rewind'],
  [/andromeda|galax(?:y|ies) (?:collid|merg|meet)/i, 'andromeda'], [/mars/i, 'mars']];

let last = null;
// a named destination, or a surprise that is not the same as last time
function pick(destination, random = Math.random) {
  const d = String(destination || '').trim();
  if (d) {
    const hit = BY_ID.get(d.toLowerCase()) || BY_ID.get((WORDS.find(([re]) => re.test(d)) || [])[1]);
    if (hit) return (last = hit.id, hit);
    // the tool gets the whole sentence ("open Sky Lab", "take me somewhere amazing"): a plain ask for Sky Lab or a surprise picks one
    if (!/\b(?:surprise|anywhere|somewhere|random|amazing|sky ?lab|tour)\b/i.test(d)) return null;
  }
  const pool = STOPS.filter(s => s.id !== last), s = pool[Math.floor(random() * pool.length) % pool.length];
  last = s.id; return s;
}

module.exports = { STOPS, pick };
