const { createSpaceTools } = require('../../tools/space');
const { own } = require('../util');
const { openOf } = require('../../space/skylab');

// Night sky and space from home. Moving the desktop globe to a planet stays with knowledge (globe_focus).
const SKY = /\b(?:where (?:do|should|can) i (?:look|point)|(?:can|could) i see (?:the )?(?:moon|mercury|venus|mars|jupiter|saturn|uranus|neptune)|telescope|binoculars|stargaz\w*|(?:planets?|stars?|constellations?) (?:up|out|visible) (?:tonight|now)|what(?:'s| is) up (?:in the sky )?tonight|night sky|best nights? (?:to|for)|(?:visible|up) tonight|where is (?:the moon|mercury|venus|mars|jupiter|saturn|uranus|neptune|orion|the big dipper))\b/i;

// personal space facts (space_facts)
const FACTS = /\b(?:birthday stars?|how fast (?:am i|are we|is the earth) (?:moving|going|travel\w*)|(?:what )?would i weigh on|weigh on (?:the )?(?:moon|mars|jupiter|saturn|venus|mercury|pluto)|gravity on (?:the )?(?:moon|mars|jupiter)|time (?:runs?|passes|goes) (?:faster|slower)|time dilation|relativity|where (?:did|do) (?:my|our) atoms come from|made of star ?dust|stardust|radio (?:bubble|signals?) (?:reach|gone|travel\w*)|how far have our (?:radio|tv) signals)\b/i;

// Sun and Moon (sun_moon): rise and set times, twilight, phases, eclipses, meteor showers
const SUNMOON = /\b(?:sun ?rise|sun ?set|sun (?:come up|go down|rise|set)|daylight|day length|how long is the day|twilight|dusk|dawn|when (?:does|will) it get dark|(?:moon ?rise|moon ?set)|moon(?:'s)? phase|phase (?:of )?(?:is )?the moon|what phase|(?:full|new|half|quarter) moon|eclipse|meteor shower|shooting stars|perseids|geminids|leonids|quadrantids|orionids|lyrids)\b/i;

// Sky Lab (sky_lab): "take me somewhere amazing", a space tour, or a named Sky Lab view
const TOUR = /\b(?:take me (?:somewhere|anywhere) (?:amazing|cool|incredible|in space)|(?:show me|take me to) (?:something|somewhere) (?:amazing|cool|incredible|awesome) in space|(?:give me|take me on) a (?:space|sky|cosmic) tour|space tour|tour (?:of )?(?:space|the universe)|sky ?lab|(?:fly|take) me (?:through|into) the orion nebula|show me a black hole|betelgeuse (?:explod\w*|goes? supernova)|ride (?:a|halley'?s?) comet)\b/i;

// any Sky Lab view named with its settings ("the sky in 10,000 BC", "drop a 1 km rock on Dallas"): core/space/skylab.js
const LAB = { test: t => !!openOf(t) };

// Sky Lab or its time machine named outright: a sure match. Without it "open Sky Lab" tied the pc group's "open <app>" and
// "take me to the time machine" tied "the time", the match was only medium, and the interpreter asked instead of opening it.
const NAMED = /\b(?:sky ?lab|(?:sky )?time machine)\b/i;

function createGroup({ getConfig, fetcher, bus, wallpaperClients, viewState, skylab } = {}) {
  const tools = createSpaceTools({ getConfig, fetcher, bus, wallpaperClients, viewState, skylab });
  return { id: 'space', label: 'Night sky from home, sun and moon times, space facts and Sky Lab tours', summary: 'The night sky from home (where to point, best nights), sun and moon times, eclipses, meteor showers, space facts such as weight on Mars, and Sky Lab views on the wallpaper.', examples: ['where do I point to see Saturn', 'what planets are up tonight', 'what would I weigh on Mars'], sideEffects: 'none', triggers: [{ re: SKY, w: 3 }, { re: SUNMOON, w: 3 }, { re: FACTS, w: 3 }, { re: TOUR, w: 4 }, { re: LAB, w: 4 }, { re: NAMED, w: 4 }],
    tools: tools.map(t => own(t, t.name === 'sky_find' ? ['night_sky', 'planet_position', 'find_planet'] : [])) };
}

module.exports = { createGroup, SKY, SUNMOON, FACTS, TOUR, LAB };
