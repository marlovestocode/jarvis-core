const { createSpaceTools } = require('../../tools/space');
const { own } = require('../util');

// Night sky and space from home. Moving the desktop globe to a planet stays with knowledge (globe_focus).
const SKY = /\b(?:where (?:do|should|can) i (?:look|point)|(?:can|could) i see (?:the )?(?:moon|mercury|venus|mars|jupiter|saturn|uranus|neptune)|telescope|binoculars|stargaz\w*|(?:planets?|stars?|constellations?) (?:up|out|visible) (?:tonight|now)|what(?:'s| is) up (?:in the sky )?tonight|night sky|best nights? (?:to|for)|(?:visible|up) tonight|where is (?:the moon|mercury|venus|mars|jupiter|saturn|uranus|neptune|orion|the big dipper))\b/i;

// personal space facts (space_facts)
const FACTS = /\b(?:birthday stars?|how fast (?:am i|are we|is the earth) (?:moving|going|travel\w*)|(?:what )?would i weigh on|weigh on (?:the )?(?:moon|mars|jupiter|saturn|venus|mercury|pluto)|gravity on (?:the )?(?:moon|mars|jupiter)|time (?:runs?|passes|goes) (?:faster|slower)|time dilation|relativity|where (?:did|do) (?:my|our) atoms come from|made of star ?dust|stardust|radio (?:bubble|signals?) (?:reach|gone|travel\w*)|how far have our (?:radio|tv) signals)\b/i;

function createGroup({ getConfig, fetcher } = {}) {
  const tools = createSpaceTools({ getConfig, fetcher });
  return { id: 'space', label: 'Night sky from home and personal space facts', summary: 'Works out the night sky from home (where to point, best nights) and personal space facts such as birthday stars and weight on Mars.', examples: ['where do I point to see Saturn', 'what planets are up tonight', 'what would I weigh on Mars'], sideEffects: 'none', triggers: [{ re: SKY, w: 3 }, { re: FACTS, w: 3 }],
    tools: tools.map(t => own(t, t.name === 'sky_find' ? ['night_sky', 'planet_position', 'find_planet'] : [])) };
}

module.exports = { createGroup, SKY, FACTS };
