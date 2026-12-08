const { createMediaTool, createMediaStatusTool, createYtMusicTool } = require('../../tools/media');
const { own } = require('../util');

// Other ways people ask for this area, for meaning-based routing (discover.js meaning()): synthetic, never real chat text.
const PHRASINGS = [
  'play',
  'resume the song',
  'skip this',
  'louder',
  'mute it',
  'go back a song',
  'stop the music',
  'turn the volume up a bit',
  'turn Firefox down to 30 percent',
  'set the Discord volume to 50',
  'mute the Edge app',
  'the game is too loud, set it to 40%',
  'Spotify volume to 70',
  'make the browser quieter',
  'turn the app volume up',
  'set Teams to 25 percent volume',
];

function createGroup({ fetch, media, ytm } = {}) {
  const tools = [own(createMediaTool({ fetch, service: media }), ['set_volume', 'media'])];
  if (media) tools.push(own(createMediaStatusTool({ service: media }), ['get_volume']));
  if (ytm) tools.push(own(createYtMusicTool({ ytm }), ['ytm_music', 'youtube', 'play_music']));
  return { id: 'media', phrasings: PHRASINGS, label: 'Music and media playback, volume', triggers: [
    { re: /\bwho (?:sings|sang|is singing|performs|wrote)\b|\bwhat (?:artist|band) is (?:this|that)\b/i, w: 3 },
    { re: /\b(?:put on|throw on|spin|blast)\b (?:some |a |the )?\w+|\b(?:is (?:anything|something|music) playing|anything playing|what(?:'s| is) (?:currently )?playing)\b/i, w: 3 },
    { words: ['play', 'pause', 'resume', 'skip', 'louder', 'quieter', 'mute', 'unmute', 'shuffle', 'queue', 'song', 'songs', 'album', 'albums', 'spotify', 'media'], w: 3 },
    // "track" is a song, except when it is followed by a thing on the globe: "track that plane" / "track the ship 366999712" is globe_track's (skills/globe)
    { re: /\btracks?\b(?! (?:the |that |this )?(?:plane|flight|aircraft|airplane|ship|vessel|satellite|jet|boat|helicopter)\b)/i, w: 3 },
    { re: /^(?!.*\b(?:brightness|screen|display|lights?)\b).*\bturn (?:it |the \w+ )?(?:up|down)\b/i, w: 3 },
    { words: ['volume', 'music'], w: 2 },
    // spoken complaints that mean a control ("it's too quiet", "this song sucks"): without these the turn would load no media tools
    { re: /\b(?:(?:can'?t|cannot|barely|hardly) hear|too (?:quiet|loud|low)|(?:hurting|hurts) my ears|not loud enough|sick of (?:this|it)|tired of (?:this|it)|bored (?:of|with) (?:this|it)|this (?:song|track|one) (?:sucks|is (?:bad|boring|trash|awful|annoying))|something else|another (?:song|one|track)|different (?:song|track))\b/i, w: 3 },
    { re: /\b(?:surprise me|you(?:'d| would) (?:think )?i(?:'d| would)? (?:like|enjoy|love)|i(?:'d| would) (?:like|enjoy|love)|something i(?:'d| would)? (?:like|enjoy)|your picks?|recommend|suggest)\b/i, w: 3 },
  ], tools };
}

module.exports = { createGroup };
