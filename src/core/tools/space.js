// Space tools: the telescope helper (where to point, best nights, what's up tonight). Computed on the PC from home's coordinates.
const sky = require('../space/sky');
const facts = require('../space/facts');
const { createSkyLab } = require('../space/skylab-control');
const { resolvePlace } = require('../knowledge/location');

const obj = properties => ({ type: 'object', properties, additionalProperties: false });

function createSpaceTools({ getConfig, fetcher, bus, wallpaperClients, viewState = null, skylab = null } = {}) {
  const cfg = () => getConfig?.() || {};
  const skyFind = {
    name: 'sky_find',
    effect: 'read', volatile: true,
    examples: ['where do I point to see Saturn', 'can I see Jupiter tonight', 'where is the moon', 'what planets are up tonight', 'best nights to see Mars', 'where is Orion', 'best night to go stargazing this week'],
    hint: 'sky_find: where to look for a planet, the Moon, a bright star or a constellation from home (mode where), the best nights ahead for it (best_nights), what is up tonight (tonight), or the best nights this week to stargaze, with clouds and Moon (stargazing).',
    description: 'Sky from home, computed locally: where to point (altitude and compass direction) for a planet, the Moon, a named star or a constellation, when it is best placed tonight, the best nights in the next two weeks, the planets up tonight, or a 7-night stargazing forecast (cloud cover from the weather service plus the Moon).',
    params: obj({
      target: { type: 'string', description: 'e.g. "Saturn", "the Moon", "Vega", "Orion". Not needed for mode tonight.' },
      mode: { type: 'string', enum: ['where', 'best_nights', 'tonight', 'stargazing'], description: 'where (default), best_nights, tonight, or stargazing.' },
    }),
    async run(args = {}) {
      const mode = args.mode || (args.target ? 'where' : 'tonight');
      if (mode === 'tonight') return sky.tonight(cfg()).text;
      if (mode === 'stargazing') return sky.stargazing(cfg(), await clouds()).text;
      if (!String(args.target || '').trim()) return 'Say what to look for: a planet, the Moon, a star or a constellation.';
      return mode === 'best_nights' ? sky.bestNights(args.target, cfg()).text : sky.describe(args.target, cfg()).text;
    },
  };
  // hourly cloud cover for home, next 7 days (only the coordinates go out; same host and source as the weather tool)
  async function clouds() {
    const loc = cfg().location || {};
    if (!fetcher || cfg().online?.enabled === false || !Number.isFinite(loc.lat)) return null;
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${Number(loc.lat).toFixed(4)}&longitude=${Number(loc.lon).toFixed(4)}&hourly=cloud_cover&timezone=GMT&forecast_days=8`;
      const h = (await fetcher.getJson('weather', url, { ttlMs: 30 * 60000 })).data?.hourly;
      return h && Array.isArray(h.time) ? { time: h.time, cover: h.cloud_cover } : null;
    } catch { return null; }
  }
  const spaceFacts = {
    name: 'space_facts',
    effect: 'read',
    examples: ['what are my birthday stars', 'how fast am I moving through space', 'what would I weigh on Mars', 'how much faster does time run here', 'where did my atoms come from', 'how far have our radio signals gone'],
    hint: 'space_facts: personal space facts computed locally (birthday stars need the birth date; gravity takes a weight).',
    description: 'Personal space facts: birthday stars (stars whose light left them when the user was born), how fast you are moving, weight on other worlds, how time runs faster at home than at sea level vs GPS and the ISS, where the atoms in a body were made, how far Earth radio signals have travelled.',
    params: obj({
      topic: { type: 'string', enum: ['birthday_stars', 'speed', 'gravity', 'relativity', 'atoms', 'radio_bubble'], description: 'Which fact.' },
      birth_date: { type: 'string', description: 'YYYY-MM-DD, for birthday_stars and relativity.' },
      weight: { type: 'number', description: 'For gravity: the weight on Earth.' },
      unit: { type: 'string', enum: ['lb', 'kg'], description: 'Unit of weight, lb by default.' },
    }),
    async run(args = {}) {
      const loc = cfg().location || {}, birth = args.birth_date ? Date.parse(String(args.birth_date).slice(0, 10) + 'T12:00:00Z') : NaN;
      switch (args.topic) {
        case 'birthday_stars': return Number.isFinite(birth) ? facts.birthdayStars(birth).text : 'Ask the user for their birth date (year, month, day).';
        case 'speed': return facts.speeds(loc.lat).text;
        case 'gravity': return facts.gravity(args.weight, args.unit || 'lb').text;
        case 'relativity': return facts.relativity(loc.elevM, birth).text;
        case 'atoms': return facts.atoms().text;
        case 'radio_bubble': return facts.radioBubble().text;
        default: return 'Pick a topic: birthday_stars, speed, gravity, relativity, atoms or radio_bubble.';
      }
    },
  };
  // Sky Lab (core/space/skylab-control.js): opens and steers the wallpaper views; trusted, its claims rest on the wallpaper's own ack.
  // main.js passes the one instance it also uses for the fast path and the narrator; a harness without it gets its own.
  const lab = skylab || createSkyLab({ bus, wallpaperClients, viewState, fetcher, getConfig, resolvePlace });
  return [skyFind, spaceFacts, lab.tool];
}

module.exports = { createSpaceTools };
