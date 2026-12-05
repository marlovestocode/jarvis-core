// Per-turn routing: quick chat → fast model; anything technical → main model;
// "thinking" only where step-by-step reasoning pays for its latency.
const MATH = /\d\s*[-+*/^×÷=]\s*\d|\b(calculat|comput|solve|equation|integra|derivat|differentiat|limit|matrix|vector|probabilit|percent|average|mean|median|deviation|variance|sum of|factor|prime|logarithm|exponent|sqrt|square root|raised to|power of|\d+\s*!)/i;
const SCIENCE = /\b(physic|velocity|speed of|accelerat|force|energy|momentum|mass|gravity|gravitational|orbit|wavelength|frequency|photon|electron|quantum|relativ|thermo|entropy|pressure|voltage|current|resistance|circuit|chemi|molecul|reaction|moles?|atom|biolog|dna|enzyme|projectile|escape velocity|pendulum)/i;
const UNITS = /\b(convert|conversion|in (?:meters|feet|miles|km|kilograms|pounds|celsius|fahrenheit|kelvin)|mph|km\/h|m\/s|kwh|psi)\b/i;
const CODE = /```|\b(code|function|script|python|javascript|typescript|node|powershell|c\+\+|rust|java|sql|regex|bug|error|exception|stack trace|compile|debug|api|algorithm)\b/i;
const MUSIC_STATS = /\b(listen(?:ed|ing)? (?:to|stats|history|habits)|my (?:top|most played|favou?rite|most listened)|music (?:taste|stats|statistics|analytics|profile|habits|history)|skip(?:ped|ping)? rate|how (?:often|much|many) (?:do|did) i (?:skip|listen|play|replay)|what (?:do|did) i (?:listen|play)|most played|listening (?:time|stats|statistics|analytics|history|habits)|taste in music|(?:my |the )?(?:top|favou?rite) (?:artists?|songs?|tracks?)|how long (?:have|did) i (?:been )?listen)/i;
const SYSTEM = /\b(my (?:pc|computer|gpu|cpu|ram|system|machine)|this (?:pc|computer)|gpu|cpu|vram|temperature|temps|fps|sysmon|wallpaper|jarvis status|play|pause|next track|volume|music|song)\b/i;
// JARVIS asked about itself: its health, skills, version, settings, log (the self skill group triggers on this too)
const SELF = /\b(?:(?:what|which) (?:model|llm) (?:are you|do you (?:run|use))|how (?:fast|slow) are you|your (?:latency|response time)|diagnos\w*|self[- ]?(?:check|test)|health check|troubleshoot\w*|what can you do|are you (?:working|running|functioning) (?:properly|correctly|ok|okay|fine)|(?:what|which) version (?:are you|is this|of jarvis)|what (?:skills|tools|abilities) do you have|(?:your|jarvis'?s?) (?:skills|tools|abilities|capabilities|version|settings|config\w*|logs?)|(?:list|show)(?: me)?(?: all)?(?: of)? (?:your|the) (?:skills?|tools)|(?:give|tell|show) me (?:your|the) (?:skill|tool|ability) ?(?:list|set|sets)|(?:your|the) (?:skill|tool) ?(?:list|set)|what version are you|errors? log|(?:recent|last|latest) errors?|what went wrong|is (?:everything|anything) (?:working|broken|ok(?:ay)?))\b/i;
const DATES = /\b(days? (?:between|until|since|from)|how many (?:days|weeks|months)|what day|weekday|date|what time|time is it|the time|time\?|today)\b|^time\b/i;
const EXPLAIN = /\b(explain|why|how does|how do|compare|difference between|analy[sz]e|design|plan|strategy|summari[sz]e|essay|write)\b/i;
const THINK = /\b(prove|proof|derive|derivation|show that|step by step|puzzle|riddle|logic|paradox|optimi[sz]e|trade-?offs?|catch up|how far|how long until|word problem)\b/i;
const ASK_THINK = /\b(think (?:hard|carefully|deeply|step by step)|reason carefully)\b/i;
const CHAT = /^(hi|hey|hello|yo|thanks|thank you|thx|ok|okay|cool|nice|good (?:morning|night|evening|afternoon)|bye|goodbye|who are you|what are you|how are you|tell me a joke|joke)\b/i;
const LIVE = /\b(weather|forecast|rain|snow|wind|humidity|alerts?|warnings?|advisories|news|headlines?|sports?|scores?|standings|schedule|games?|nfl|nba|mlb|nhl|cowboys|mavericks|rangers|stars|chiefs|lakers|warriors|yankees|tomorrow)\b/i;
const FACT = /^(?:who|what|when|where|why|which|how (?:does|do|did|many|much|big|old|tall|long|far|fast|heavy|large)|tell me (?:about|more about|who|what|where|when|why)|whose|(?:please |can you |could you )?(?:search|look|google|find out|check)\b|explain|define|describe|is there|are there|did|does)\b|\b(read|article|section)\b/i;
// Asking JARVIS to do something on the PC or to the media: needs tools even when short. Without them the
// quick-chat model "did" things it could not do ("Chrome volume is now at 90%" with no tool call).
const ACTION = /\b(?:forget|remove|delete|erase|wipe|clean|clear)\b[^.?!]{0,60}\bmemor(?:y|ies)\b|\b(resume|unpause|skip|replay|rewind|mute|unmute|louder|quieter|lower|raise|turn (?:it |the \w+ )?(?:up|down|off|on)|put on|shuffle|repeat|queue|add|save|undo|playlists?|tracks?|albums?|songs?|liked songs|media|chrome|youtube|spotify|open|launch|close|stop)\b|\b(?:remind(?:er)?s?|alarms?|timers?|schedule|snooze|cancel|download|install|search|screenshots?|calculate)\b|^(?:please|try)\b|^(?:can|could|would|will) you (?!tell me a joke|(?:hear|help|see|understand) me\W*$|help me with (?:something|a question|a thing)\W*$)/i;
// A statement, not a request: no question mark and nothing that asks for a tool. Short or long, it is quick chat
// ("I'm feeling tired today", "Hey Jarvis, I was just wondering how your day is going ...").
const STATEMENT = /^(?:hey|hi|hello|yo|good (?:morning|evening|afternoon|night)|i['’]?m|i am|i feel|i['’]?ve|i was|i have been|that['’]?s|this is|it['’]?s been|what a)\b/i;
// Moving the desktop globe (globe_focus) or opening a Sky Lab view (sky_lab): a request for a tool even when it is short ("take me to Israel", "zoom into Kenya", "take me somewhere amazing").
const GLOBE = /\b(?:globe|zoom(?:ed|ing)?(?: (?:in|out|into|on|to))?|fly(?:ing)? (?:me |us )?(?:to|over|into|through)|take me to|take me (?:somewhere|anywhere)|(?:space|sky|cosmic) tour|sky ?lab|show me a black hole|show me (?:\w+ ){0,3}on (?:the )?(?:globe|map)|(?:show me|go to|take me to|fly to|zoom (?:in )?(?:on|to|into)) (?:the )?(?:moon|sun|solar system|planets?|mercury|venus|mars|jupiter|saturn|uranus|neptune|galilean moons|io|europa|ganymede|callisto|mimas|enceladus|tethys|dione|rhea|titan|iapetus|miranda|ariel|umbriel|titania|oberon|triton|phobos|deimos|halley'?s? comet|haley'?s? comet|comet halley|encke|67p|swift[- ]?tuttle|hale[- ]?bopp|comets?)|solar system|(?:world )?map of|(?:rewind|fast[- ]?forward|time[- ]?lapse) (?:the )?(?:planets|solar system|time)|(?:planets?|solar system|orbits?) (?:in|on|as (?:they|it) (?:were|was|will be)) (?:the )?(?:year )?(?:-?\d{3,5}|(?:\d+|a|one) (?:years?|centuries|decades|millennia) (?:ago|from now))|(?:run|speed up|slow down) (?:the )?(?:planets|time)|planets? (?:move|moving|orbit(?:ing)?) (?:faster|forward|backward))\b/i;
// A Sky Lab view named with its settings (sky_lab): "the sky in 10,000 BC", "Betelgeuse on day 300", "drop a 1 km rock on Dallas" (core/space/skylab.js openOf)
const SKYLAB = { test: t => !!openOf(t) };
// Asking the globe's live feeds (globe_count, globe_list): a live-data noun together with a question or area word, so a short question with no FACT word
// still becomes a tool turn ("how many planes are over Texas"). "flights" and "fires" count only with a counting or area word, and "jets" only in the
// plural ("jet lag"). An altitude on its own ("anything above 40,000 feet near me") says it too, but only a real cruising figure, 20,000 feet or more
// ("I'm over 6 feet tall", "over 8000 feet is cold" are not questions about planes). Left out on purpose: a remark that starts "I was" / "I'm" with no question mark ("I was just
// watching planes fly over my house": no question mark and no asking word), an organisation ("how many ships are in the Navy"), a maker ("how many planes does Boeing make"), and a booking
// ("any flights in the morning to Boston": "any flights" counts only with over, above, near, overhead or in the air).
const LIVE_NOUN = '(?:planes?|aircraft|airplanes?|jets|helicopters?|ships?|vessels?|tankers?|quakes?|earthquakes?|wild ?fires?|disasters?|dams?|data ?cent(?:er|re)s?|(?:undersea|submarine|subsea|internet) cables?)';   // plan 27: the saved infrastructure lists answer the same questions ("how many dams are in Texas", "data centers near Dallas")
const LIVE_ASK = '(?:how many|which|any|anything|biggest|largest|strongest|highest|fastest|nearest|closest|over|above|below|near|nearby|overhead|in the air|airborne|flying|sailing|burning|heading|bound for|squawking)';
// Also left out: a general or historical question ("the biggest earthquake in history", "the fastest ship ever", "who built the fastest plane", "tell me about the
// largest ship in the world", "how many ships sank in 1912", "how many wildfires per year", "any fires in my kitchen"): it is knowledge, and a globe match would load
// only the globe group (a high-confidence rule match skips the interpreter). Live questions say "right now", "today", "near me", a place; these say ever, history, a year.
const NOT_LIVE = [
  /\W*(?:i was|i['’]?m|i am|i['’]?ve|i have been|we were|we['’]re)\b(?![\s\S]*(?:\?|\b(?:how many|which|what|any|anything|biggest|largest|strongest|highest|fastest|nearest|closest)\b))/,   // a remark: no question mark, no asking word
  /[\s\S]*\bin (?:the |a )?(?:navy|army|air force|marines|coast guard|military|fleet)\b/,                // "how many ships are in the Navy"
  /[\s\S]*\b(?:does|do|did) [\w .'-]{1,30}? (?:make|build|produce|manufacture|sell|operate|own|have|run)\b/,   // "how many planes does Boeing make / Delta have"
  /[\s\S]*\bwho (?:built|builds|made|makes|invented|designed|owns|owned|operates|discovered)\b/,         // "who built the fastest plane", "who owns the biggest ship"
  /\W*(?:tell me about|history of|what is the history)\b/,                                               // "tell me about the largest ship in the world"
  /[\s\S]*\b(?:ever|in history|in the world(?! (?:right now|today|now|currently))|of all time|per year|a year|each year|every year|last year|this year|a day|per day|a month|per month)\b/,   // "the fastest ship ever", "how many fires per year"
  /[\s\S]*\b(?:in|since|before|during|of) (?:1[0-9]|20)\d\d\b/,                                          // "how many ships sank in 1912"
  /[\s\S]*\b(?:sank|sunk|sink|crashed|invented|founded)\b/,                                              // history, not the feeds
  /[\s\S]*\b(?:in|at|on) (?:my|our) (?:kitchen|house|home|apartment|fireplace|oven|stove|yard|garden|backyard|room|building)\b/,   // "any fires in my kitchen"
  /[\s\S]*\b(?:songs?|music|movies?|films?|games?|bands?|albums?|lyrics|novels?|books?)\b/,              // "any good jets songs"
].map(r => r.source).join('|');
// A bare altitude is a cruising figure: 20,000 feet or more (a hiking remark "over 8000 feet is cold", "above 10,000 ft" is not). With an aircraft noun any height routes.
const CRUISE = /(?:(?:[2-9]\d|\d{3,})(?:,\d{3})+|[2-9]\d{4}|\d{6,}|(?:(?:[2-9]\d|\d{3,})(?:\.\d+)?|(?:twenty|thirty|forty|fifty|sixty)(?:-\w+)?) thousand)/.source;   // 40,000 | 40000 | 20 thousand | forty thousand
const GLOBE_Q = new RegExp(
  `^(?!${NOT_LIVE})(?:(?=[\\s\\S]*\\b${LIVE_NOUN}\\b)(?=[\\s\\S]*\\b${LIVE_ASK}\\b)|[\\s\\S]*?(?:`
  + [
    new RegExp(String.raw`\b(?:above|below|over|under|higher than|lower than) ${CRUISE} ?(?:feet|foot|ft)\b`).source,
    /\bhow many (?:flights|fires)\b/.source,
    /\bany fires (?:are )?(?:over|above|near|in|burning)\b/.source,
    /\bany flights (?:are )?(?:over|above|near|overhead|in the air|airborne)\b/.source,
    /\b(?:flights|fires) (?:are |is )?(?:over|above|near|in the air|overhead|burning)\b/.source,
    // transit (the one agency the user set up): "where's the 7 bus", "how many buses are running", "the nearest tram"; not a stop, a ticket or a schedule
    /\bwhere(?:['’]s| is| are) (?:the |my )?(?:(?:route|number|line) )?[a-z]?\d{1,3}[a-z]? (?:bus|tram|metro|streetcar|train)\b(?! (?:to|from|stop|station|pass|ticket|schedule|fare|timetable))/.source,
    /\bhow many (?:buses|trams|streetcars) (?:are )?(?:running|moving|near|nearby|out|on (?:the )?road|in service|right now)\b/.source,
    /\b(?:nearest|closest) (?:bus|tram|streetcar)\b(?! (?:stop|station|pass|ticket|schedule|fare|timetable))/.source,
  ].join('|')
  + '))', 'i');
// A follow-up with no noun and no FACT word ("which of those is the closest?", "show me the fastest"). Anchored, so a noun after the superlative, or no
// superlative at all, does not match; it loads the group only with the +1 for a group used last turn (skills/globe).
const SUPERLATIVE = '(?:closest|nearest|highest|lowest|fastest|slowest|biggest|newest)';
const GLOBE_FOLLOW = new RegExp(
  `^\\W*(?:which (?:of those|of them|one|is)(?: is)?(?: the)? ${SUPERLATIVE}(?: (?:one|is it))?|(?:what about|and) the ${SUPERLATIVE}(?: (?:one|is it))?|the ${SUPERLATIVE} one|show me (?:that one|the ${SUPERLATIVE}(?: one)?))\\W*$`, 'i');
// Asking when rockets launch (globe_launches): a rocket word with "launch", "the next launch", "a launch tonight", "launches today", "what's launching this week". A bare
// "launch" is the app or product kind far more often ("launch Chrome", "launch tonight's playlist"), so a singular "launch" next to a time word needs a noun
// context (the, a, next, another, every), and a plural "launches" is the noun by itself. "any launches" alone is not enough ("any launches in my calendar").
// Left out on purpose: the same NOT_LIVE history and remark cases, a product, app or game launch, a launch button or code, "first" and "last" launch, what a
// launch costs, the Space Launch System (a rocket's name, not a launch) and a calendar.
const NOT_LAUNCH = [
  /[\s\S]*\b(?:products?|apps?|games?|albums?|campaigns?|websites?|startups?|iphones?|android|software|brands?|podcasts?|phones?|buttons?|codes?|chrome|spotify|steam|youtube)\b/,
  /[\s\S]*\b(?:first|last|history|historic|cost|costs|price)\b/,
  /[\s\S]*\b(?:space launch system|sls|calendars?)\b/,
].map(r => r.source).join('|');
const ROCKETISH = '(?:rockets?|orbital|spacex|nasa|starship|falcon ?(?:9|heavy)|satellites?|ula|blue origin|rocket lab|arianespace|isro|roscosmos)';
const SOON = String.raw`(?:today|tonight|tomorrow|this (?:week|weekend|evening|morning|afternoon)|next week|soon|coming up|scheduled|planned|upcoming)(?![’'\w])`;   // not "tonight's"
const LAUNCH_Q = new RegExp(
  `^(?!${NOT_LIVE}|${NOT_LAUNCH})[\\s\\S]*?(?:`
  + [
    String.raw`\b${ROCKETISH}['’]?s? (?:launch|launches|liftoff|lift-off)\b`,
    String.raw`\bspace launch(?:es)?\b(?! system)`,
    String.raw`\b(?:rockets?|spacex|starship|falcon ?(?:9|heavy)) (?:is |are )?(?:launching|lifting off|going up|taking off)\b`,
    String.raw`\bnext (?:rocket |space |spacex |orbital )?(?:launch|liftoff)\b`,
    String.raw`\b(?:(?:the|a|an|another|every) (?:\w+ ){0,2}?(?:launch|liftoff)|launches|liftoffs) (?:are |is |will be |happening )?${SOON}`,
    String.raw`\b(?:launching|lifting off) ${SOON}`,
    String.raw`\bupcoming (?:rocket |space )?launches\b`,
  ].join('|')
  + ')', 'i');
// "What's this?" about the thing selected on the globe (globe_whats_this), and "what's on the globe?". Both are WHOLE-utterance matches: a leading "jarvis",
// "hey jarvis", "and", "so" or "okay" and a trailing "please", "sir" or punctuation are allowed, nothing else. Anchoring at both ends keeps "what's it like in Paris",
// "what is this song", "how high is it going to get tomorrow" and "where is it going to rain" out. GLOBE_THIS counts only when the turn has a fresh selection
// (route() and selectGroups() take a `selection` flag); GLOBE_VIEW needs no selection but must say "globe" or "map", so "what's the view like from Mars" is not
// one. A bare "what am I looking at" with no selection is the screen's question (screen_look), not the globe's.
const SAY_LEAD = String.raw`^\W*(?:(?:(?:hey|ok|okay)[\s,]+)?jarvis\b\W*|(?:and|so|okay|ok)\b\W*)*`;
const SAY_TAIL = String.raw`(?:\W+(?:please|sir))*\W*$`;
const THINGS = 'plane|ship|aircraft|satellite|vessel|jet|boat|helicopter';
const DEICTIC = String.raw`(?:this|that|it)(?: (?:${THINGS}|thing|dot|spot))?`;
const GLOBE_THIS = new RegExp(`${SAY_LEAD}(?:` + [
  String.raw`what(?:['’]?s| is) ${DEICTIC}`,
  String.raw`what (?:kind of |type of )?(?:${THINGS}) (?:is|was) (?:this|that|it)`,
  String.raw`where(?:['’]?s| is) ${DEICTIC} (?:going|headed|heading|coming from)`,
  String.raw`how (?:high(?: up)?|fast|big) (?:is|was) ${DEICTIC}(?: (?:going|flying|moving))?`,
  String.raw`who (?:owns|operates|flies) ${DEICTIC}`,
  String.raw`(?:tell me (?:more )?about|describe) ${DEICTIC}`,
  String.raw`what am i looking at`,
].join('|') + `)${SAY_TAIL}`, 'i');
const ON_GLOBE = String.raw`(?:the |this |my )?(?:globe|map)`;
const GLOBE_VIEW = new RegExp(`${SAY_LEAD}(?:` + [
  String.raw`what am i (?:looking at|seeing) (?:on|in) ${ON_GLOBE}`,
  String.raw`what(?:['’]?s| is) (?:on|in) ${ON_GLOBE}`,
  String.raw`what(?:['’]?s| is) ${ON_GLOBE} (?:showing|displaying)`,
  String.raw`describe (?:what(?:['’]?s| is) (?:on|in) )?${ON_GLOBE}`,
].join('|') + `)${SAY_TAIL}`, 'i');
// "Track that plane" (globe_track): follow a plane, ship or satellite. Whole-utterance matches like GLOBE_THIS (same leading and trailing allowances, and "can you" / "please" in front).
// GLOBE_TRACK needs a thing word, so "track my package", "track this song", "keep track of my spending", "follow me", "follow up on that" and "follow the money" never match; "a plane"
// and "a flight" are left out too ("track a flight" is a booking). It also takes "stop tracking" and its forms. GLOBE_TRACK_THIS is the bare "track it", "follow that": it counts only
// while something is selected (a trigger with when: 'selection'), so "track this" with nothing selected does not claim a song or a parcel.
const TRACK_THINGS = `${THINGS}|flight|airplane`;
const TRACK_VERB = '(?:track|follow|keep an eye on|keep tabs on)';
const TRACK_ID = String.raw`(?:\d{9}|(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{3,8})`;      // a 9-digit MMSI, or a callsign: 3 to 8 letters and digits with both kinds in it
const TRACK_LEAD = String.raw`(?:(?:can|could|would|will) you )?(?:please )?`;
const GLOBE_TRACK = new RegExp(`${SAY_LEAD}${TRACK_LEAD}(?:` + [
  String.raw`${TRACK_VERB} (?:the |that |this )?(?:${TRACK_THINGS})(?: ${TRACK_ID})?(?: for me)?`,
  String.raw`stop (?:tracking|following)(?: (?:it|that|this|that one|this one|(?:the |that |this )(?:${TRACK_THINGS})))?`,
  String.raw`(?:unfollow|untrack)(?: (?:it|that|this|that one|this one))?`,
].join('|') + `)${SAY_TAIL}`, 'i');
const GLOBE_TRACK_THIS = new RegExp(`${SAY_LEAD}${TRACK_LEAD}${TRACK_VERB} (?:it|that|this|that one|this one)(?: for me)?${SAY_TAIL}`, 'i');
// "Show only military planes" (globe_filter_flights): narrow the planes the globe draws, or clear that. A WHOLE-utterance match like GLOBE_TRACK (same leading and trailing allowances and
// "can you" / "please" in front). The subject must be a plane word: military, a class (helicopters, jets, turboprops, piston planes), an airline from the table (src/core/globe/airlines.js),
// or planes with an altitude band that says feet or thousand ("planes above 30,000 feet"). A class or an airline needs "only" or "just" ("only Delta", "only helicopters"), or "show" with
// "military" or a plane word after it ("show Delta flights", "show military planes"); a bare "show Delta" is no command. "clear / remove / reset the filter" is the way out.
// Left out on purpose, because the subject is not the planes or the sentence is a question or not a command: "anything above 40,000 feet near me" and "how many military planes are over
// Texas" (GLOBE_Q), "only me", "show only the unread emails", "clear the cache", "filter my inbox", "only play jazz", "military history of Rome", "show me the planes over Texas".
const NUMBER_WORDS = '(?:\\d[\\d,.]*|[a-z]+(?:-[a-z]+)? thousand)';
const FT = '(?:\\d[\\d,.]* ?(?:feet|foot|ft)|[a-z]+(?:-[a-z]+)? thousand(?: ?(?:feet|foot|ft))?)';
const ALT_BAND = `(?:(?:above|over|below|under|higher than|lower than|more than|less than|at least|at most) ${FT}|between ${NUMBER_WORDS} (?:and|to) ${FT})`;
const PLANE_WORD = '(?:planes?|aircraft|airplanes?|flights?|jets)';
const MIL_CLASS = '(?:military(?: (?:planes?|aircraft|airplanes?|flights?|jets|helicopters?|choppers?|turboprops?))?|helicopters?|choppers?|turboprops?|jets|piston (?:planes|aircraft))';
const { openOf } = require('../space/skylab');
const AIRLINE_SAID = `(?:${require('../globe/airlines').SPOKEN.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?:\\s+(?:air ?lines?|airways))?`;
const ONLY_LEAD = '(?:(?:show|display|keep|give)(?: me)?\\s+(?:only|just)|(?:only|just)(?:\\s+(?:show|display)(?: me)?)?)(?:\\s+the)?';
const SHOW_LEAD = '(?:show|display)(?: me)?(?:\\s+the)?';
const GLOBE_FILTER = new RegExp(`${SAY_LEAD}${TRACK_LEAD}(?:` + [
  `${ONLY_LEAD}\\s+(?:${MIL_CLASS}|${AIRLINE_SAID}(?:\\s+${PLANE_WORD})?)(?:\\s+${ALT_BAND})?`,
  `${ONLY_LEAD}\\s+(?:the\\s+)?${PLANE_WORD}\\s+${ALT_BAND}`,
  `${SHOW_LEAD}\\s+(?:${MIL_CLASS}|${AIRLINE_SAID}\\s+${PLANE_WORD})(?:\\s+${ALT_BAND})?`,
  `${SHOW_LEAD}\\s+${PLANE_WORD}\\s+${ALT_BAND}`,
  '(?:clear|remove|reset|drop|cancel|turn off|get rid of)(?: (?:the|all|my))?(?: (?:plane|planes|flight|flights|aircraft|airline|military|globe|map))? filters?(?: (?:on|from) the (?:globe|map))?',
].join('|') + `)${SAY_TAIL}`, 'i');
// "Play a radio station from Tokyo", "play jazz radio near Paris", "stop the radio" (radio_play, radio_stop; radio spec, Voice). The media side already claims the word: a YouTube Music "radio"
// is a mix of songs (rank.js has `radio` in its MOOD words; intent.js takes "play ..." and bare "stop"), so a radio word counts only with a command verb and a place, "near me" or a
// station word, or in "the radio" or "stop the radio": "play jazz radio", "play some chill radio", "start a radio from this song" and "play Radio Gaga by Queen" stay with the
// media tools. A "<name> radio" is a station only when the name itself holds the word radio or fm ("play Radio Paradise radio"); an artist or mood name ("play Kanye West radio", "Drake radio",
// "K-pop radio", "play the Beatles radio") is a YouTube Music mix and stays with the media tools. "play Radio Paradise" (a capitalised "Radio <Name>", the way a transcript writes a station) is a station
// too, except the song "Radio Ga Ga"; that one form is tested case-sensitively (RADIO_CAPS, folded into RADIO_Q.test). "stop radio", "pause the radio" and "stop the radio" are radio_stop. A request
// about a song, album, playlist, artist or "by" someone is a mix, and "from this song" never names a place. Bare "stop" is not here: it stays the media player's (and also stops the radio
// while the wallpaper says one plays, see media/skill.js). Anything that matches is no media control (media/intent.js).
const NOT_RADIO = [
  /[\s\S]*\b(?:songs?|albums?|playlists?|lyrics|podcasts?|artists?|by|am radio|ham radio|car radio|satellite radio)\b/,
  /[\s\S]*\b(?:from|like|based on|similar to) (?:this|that|it|the (?:current )?(?:song|track|artist|album))\b/,
].map(r => r.source).join('|');
const RADIO_VERB = '(?:play|put on|turn on|switch on|tune (?:in )?(?:to|into)|listen to|find|get me|give me)';
const RADIO_Q = new RegExp(
  `^(?!${NOT_RADIO})${SAY_LEAD}${TRACK_LEAD}(?:` + [
    String.raw`${RADIO_VERB}(?: me)?(?: (?:a|an|some|any|the|one))?(?: [a-z0-9'-]+){0,2} radio stations?\b`,                                  // play a radio station from Tokyo
    String.raw`${RADIO_VERB}(?: me)?(?: (?:some|any|the))?(?: [a-z0-9'-]+){0,2} radio (?:station )?(?:near|from|around|in(?! the (?:background|car|kitchen|living room|bedroom|house|morning|evening|afternoon|night|office|garage|shower|bathroom)\b)) \S`,   // play jazz radio near Paris, play radio near me
    String.raw`${RADIO_VERB}(?: me)? the radio\b`,                                                                                          // put on the radio
    String.raw`(?:play|put on|tune in to|listen to)(?: me)? (?!(?:a|an|some|any|my|this|that|the|more|new|good) )(?:[a-z0-9'-]+ ){0,2}(?:radio|fm)(?: [a-z0-9'-]+){0,2} radio${SAY_TAIL}`,   // play Radio Paradise radio
    String.raw`(?:(?:stop|pause|turn off|switch off|shut off|shut down|kill|end|cut)(?: playing)?(?: (?:the|this|that))? radio(?: station)?|turn (?:the |this )?radio off|switch (?:the |this )?radio off|radio off)${SAY_TAIL}`,   // stop the radio
  ].join('|')
  + ')', 'i');
const RADIO_CAPS = /^(?:[Pp]lay|[Pp]ut on|[Tt]une in to|[Ll]isten to)(?: me)? Radio (?!Ga ?Ga\b|Gaga\b)[A-Z0-9][\w'&-]*(?: [A-Z0-9][\w'&-]*){0,2}[.!?]?\W*$/;
const RADIO_LEAD = new RegExp(`^${SAY_LEAD}${TRACK_LEAD}`, 'i');
const radioMain = RADIO_Q.test.bind(RADIO_Q);
RADIO_Q.test = t => { const x = String(t == null ? '' : t); return radioMain(x) || RADIO_CAPS.test(x.replace(RADIO_LEAD, '')); };
// ---- map drawing (plan 21, map-drawing spec "Voice routing"): outline a place, measure a distance, drop a pin, draw a circle, clear the map ----
// Whole-utterance matches like GLOBE_TRACK (same leading and trailing allowances, "can you" / "please" in front). Each needs more than a verb: a place after it, a number and "around", "on the map", or a mark word.
// Left out on purpose: "outline an essay about Texas", "outline the plan", "highlight the text" (a document or screen word anywhere in the object), "how far is the moon" or Mars or the sun (a body or light-year word),
// "how far is the nearest gas station" and "how far is it to the airport" (no named place), "how far is Paris from London by car" (a route, not a straight line), "pin this tab", "put a pin in that" (the
// colloquial one), "draw a circle in my notes" (needs a number and "around"), "clear the filter" (GLOBE_FILTER), "clear the timer", "clear my history". A bare "remove the last one" or "undo that" is only the weak
// GLOBE_UNDO: it loads the globe group only right after a globe turn.
const MAP_LEAD = `${SAY_LEAD}${TRACK_LEAD}`;
const ON_MAP = String.raw`(?:\s+(?:on|in|onto|over|at) (?:the |this |my )?(?:globe|map|earth))?(?:\s+for me)?`;
const PLACE_RUN = String.raw`[a-z][a-z.'’-]*(?:[ ,]+[a-z][a-z.'’-]*){0,5}`;                    // one to six words: "Texas", "the Gulf of Mexico", "Paris, France"
const HOME_RUN = String.raw`(?:here|home|me|my (?:location|area|place|house|home))`;
const NOT_A_PLACE = String.raw`(?:an?|my|your|our|his|her|their|some|any|all|every|each|it|this|that|these|those|them|there|nearest|closest|farthest|furthest|cheapest|best|next)\b`;
const A_PLACE = String.raw`(?:${HOME_RUN}\b|(?!${NOT_A_PLACE})${PLACE_RUN})`;
const DOC_WORD = String.raw`(?:essays?|plans?|papers?|documents?|docs?|reports?|talks?|presentations?|stor(?:y|ies)|articles?|books?|speech(?:es)?|projects?|lectures?|slides?|chapters?|proposals?|steps|text|words?|paragraphs?|sentences?|lines?|code|notes?|emails?|messages?|history|arguments?|summary|approach|strategy|ideas?|thesis|novel|scripts?|agenda|meetings?|pitch|posts?|memo|outlines?|cells?|rows?|columns?|buttons?|fields?|selection|sections?|files?|pages?|tabs?|windows?|links?|results?|errors?|parts?|everything|anything|something)`;
const BODY_WORD = String.raw`(?:moon|sun|mars|venus|jupiter|saturn|mercury|neptune|uranus|pluto|earth|planets?|stars?|galax\w+|andromeda|proxima|alpha centauri|light[- ]?years?|space|orbit|iss|space station|satellites?|comets?|asteroids?|universe)`;
const OUTLINE_VERB = String.raw`(?:outline|highlight|(?:trace|draw|show)(?: me)?(?: the| an?)? (?:borders?|outline|boundar(?:y|ies)) (?:of|around))`;
const GLOBE_OUTLINE = new RegExp(`${MAP_LEAD}${OUTLINE_VERB}\\s+(?!.*\\b${DOC_WORD}\\b)(?!${NOT_A_PLACE})(?:the\\s+)?${PLACE_RUN}${ON_MAP}${SAY_TAIL}`, 'i');
const DIST_UNIT = String.raw`(?:\s+in (?:miles|kilometers|kilometres|km|kms))?`;
const DIST_GUARD = String.raw`(?!.*\b(?:by (?:car|bus|train|plane|bike|foot|road)|driving|drive|walk|walking|cycling|flight time|flying time|long|take|takes|nearest|closest|farthest|furthest|cheapest|best|the (?:airport|store|shop|school|office|gym|supermarket|grocery store|mall|hospital|bank|station|bus stop|park|library|restaurant|bar|pharmacy|hotel|church|beach))\b)(?!.*\b${BODY_WORD}\b)`;
const GLOBE_DISTANCE = new RegExp(`${MAP_LEAD}${DIST_GUARD}(?:` + [
  String.raw`how far (?:away )?(?:is|are) ${A_PLACE} (?:away )?from ${A_PLACE}`,                 // how far is Paris from London, how far is Tokyo from here
  String.raw`how far (?:is it|is the distance) from ${A_PLACE} to ${A_PLACE}`,                    // how far is it from Paris to London
  String.raw`how far apart (?:are|is) ${A_PLACE} and ${A_PLACE}`,                                  // how far apart are Rome and Berlin
  String.raw`how far (?:are|is) ${A_PLACE} and ${A_PLACE}(?: apart| from each other)`,
  String.raw`(?:(?:what(?:['’]?s| is)|show me|tell me|give me|measure) )?the distance (?:between ${A_PLACE} and ${A_PLACE}|from ${A_PLACE} to ${A_PLACE})`,
  String.raw`distance (?:between ${A_PLACE} and ${A_PLACE}|from ${A_PLACE} to ${A_PLACE})`,
].join('|') + `)${DIST_UNIT}${SAY_TAIL}`, 'i');
const PIN_GUARD = String.raw`(?!.*\b(?:discussion|conversation|topic|idea|meeting|plan|thought|matter|issue|question|subject|tab|tabs|window|taskbar|start|dock|toolbar|app|folder|file|message|chat|email|post|comment)\b)`;
const GLOBE_PIN = new RegExp(`${MAP_LEAD}${PIN_GUARD}(?:` + [
  String.raw`(?:drop|put|place|add|stick|set|leave)(?: me)?(?: an?)?(?: map)? pin (?:on|in|at|over|onto|near|by) (?:the |this )?${A_PLACE}${ON_MAP}`,   // drop a pin on Mount Everest
  String.raw`(?:drop|put|place|add|stick|set|leave)(?: me)?(?: an?)?(?: map)? pin (?:here|home)`,                                                                  // drop a pin here
  String.raw`pin (?:the )?(?:location of )?${A_PLACE} (?:on|to|onto|in) (?:the |this |my )?(?:globe|map)`,                                                          // pin Tokyo on the map
].join('|') + `)${SAY_TAIL}`, 'i');
const NUM_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and|a)';
const NUM = String.raw`(?:\d[\d,.]*|${NUM_WORD}(?:[- ]${NUM_WORD}){0,3})`;
const CIRCLE_UNIT = String.raw`(?:km|kms|kilomet(?:er|re)s?|miles?|mi)`;
const MAKE = String.raw`(?:(?:draw|make|put|show|add|create|plot|give)(?: me)?\s+)?`;
const AROUND = String.raw`(?:around|about|centered (?:on|at)|centred (?:on|at)|at|on|over|in)`;
const GLOBE_CIRCLE = new RegExp(`${MAP_LEAD}(?:` + [
  String.raw`${MAKE}(?:an?\s+)?${NUM}[- ]?${CIRCLE_UNIT}(?:\s+radius)?\s+circle\s+${AROUND}\s+(?:the )?${A_PLACE}`,                                       // a 50 mile circle around Denver
  String.raw`${MAKE}(?:an?\s+)?circle\s+(?:of|with)\s+(?:an?\s+)?(?:radius\s+of\s+)?${NUM}[- ]?${CIRCLE_UNIT}(?:\s+radius)?\s+${AROUND}\s+(?:the )?${A_PLACE}`,   // a circle of 200 km around home
].join('|') + `)${ON_MAP}${SAY_TAIL}`, 'i');
const MARK_WORD = String.raw`(?:drawings?|marks?|markings?|pins?|outlines?|circles?|lines?|arcs?|distances?)`;
const OFF_MAP = String.raw`(?:\s+(?:off|from|on) (?:the |this |my )?(?:globe|map))?`;
const GLOBE_CLEAR_MAP = new RegExp(`${MAP_LEAD}(?:` + [
  String.raw`(?:clear|wipe|erase|remove|delete|get rid of|take off|hide)(?: (?:all|all of))?(?: (?:the|my|these|those))? (?:(?:globe|map) )?${MARK_WORD}s?${OFF_MAP}`,   // clear the drawings, remove the pins
  String.raw`(?:clear|reset|wipe|erase|empty|clean)(?: (?:all|everything))?(?: (?:off|on|from))?(?: (?:the|this|my))? (?:globe|map)`,                                  // clear the map, reset the globe
  String.raw`(?:clear|wipe|erase|remove|delete)(?: all| everything| all of it)? (?:on|from|off) (?:the |this |my )?(?:globe|map)`,                                       // clear everything on the globe
  String.raw`(?:remove|delete|undo|erase|take off|get rid of)(?: the)? (?:last|latest|newest|previous|most recent) ${MARK_WORD}${OFF_MAP}`,                              // remove the last mark
  String.raw`undo (?:the )?(?:${MARK_WORD}|last ${MARK_WORD})`,                                                                                                        // undo the outline
].join('|') + `)${SAY_TAIL}`, 'i');
const GLOBE_UNDO = new RegExp(`${MAP_LEAD}(?:(?:remove|delete|undo|erase|take off|get rid of)(?: the)? (?:last|latest|newest|previous|most recent)(?: one)?|undo(?: that| it)?|remove that one)${SAY_TAIL}`, 'i');
// ---- directions and tours (plan 23 Task 5): GLOBE_ROUTE (globe_route) and GLOBE_TOUR (globe_tour) ----
// GLOBE_ROUTE needs a mode or "directions" word and BOTH ends named after from/between: "show me the drive from Austin to Dallas", "directions from Waco to Fort Worth", "how do I get from Rome to Florence", "walk from A to B",
// "drive from here to Austin" (the tool refuses a home end with its fixed line; the router still sends it there so the refusal is spoken, not a web search).
// Left out on purpose: "plan a drive to Dallas" and "how long to work" (no two ends), "how far is Paris from London" (GLOBE_DISTANCE: a straight line), "show me the drive" (no places).
// GLOBE_TOUR needs a tour name with "tour" (or the unambiguous orbital watch, home sweep), "fly the route", "take me along it", or "stop the tour". "tour of the house", "tour dates", "night lights" alone and a bare "stop" do not match.
const ROUTE_NOUN = String.raw`(?:(?:driving |walking |cycling |biking |bike |road )?(?:directions|route)|drive|walk|(?:bike|cycle|bicycle) (?:ride|route))`;
const ROUTE_ENDS = String.raw`${A_PLACE} (?:to|and) ${A_PLACE}`;
const ROUTE_FLY = String.raw`(?:\s+and (?:fly|take me) (?:along )?(?:it|the route))?`;
const GLOBE_ROUTE = new RegExp(`${MAP_LEAD}(?:` + [
  String.raw`(?:(?:show|draw|give|get|find|map|plot)(?: me)?|i (?:want|need)|i['�]d like)(?: (?:the|a|an))? ${ROUTE_NOUN} (?:from|between) ${ROUTE_ENDS}`,   // show me the drive from Austin to Dallas
  String.raw`(?:(?:driving |walking |cycling |biking )?directions) (?:from|between) ${ROUTE_ENDS}`,                                                          // directions from Waco to Fort Worth
  String.raw`how (?:do|can|would|should) (?:i|we) (?:get|go|drive|walk|bike|cycle) from ${A_PLACE} to ${A_PLACE}`,                                          // how do I get from Rome to Florence
  String.raw`(?:walk|drive|bike|cycle) from ${A_PLACE} to ${A_PLACE}`,                                                                                      // walk from A to B
  String.raw`(?:bike|walking|driving|cycling|road) (?:route|directions) from ${A_PLACE} to ${A_PLACE}`,                                                     // bike route from X to Y
].join('|') + `)${ROUTE_FLY}${ON_MAP}${SAY_TAIL}`, 'i');
const TOUR_NAME = String.raw`(?:orbital watch|night lights tour|storm tour|home sweep|solar system tour|tour of the solar system)`;
const GLOBE_TOUR = new RegExp(`${MAP_LEAD}(?:` + [
  String.raw`(?:(?:play|start|run|begin|do|show|give|take)(?: me)?(?: on)?(?: (?:the|a|an))? )?${TOUR_NAME}`,                                                 // play the orbital watch, night lights tour, give me a storm tour
  String.raw`(?:fly|follow)(?: along)?(?: (?:the|this|that))? (?:route|drive|walk|ride)`,                                                                      // fly the route
  String.raw`take me along (?:it|the (?:route|drive|walk|ride))`,                                                                                              // take me along it
  String.raw`(?:stop|end|cancel|quit|exit|finish)(?: (?:the|this))?(?: (?:globe|map|camera))? tour`,                                                           // stop the tour
  String.raw`(?:stop|end|cancel|quit|exit|finish)(?: (?:the|this))? ${TOUR_NAME}`,
].join('|') + `)${ON_MAP}${SAY_TAIL}`, 'i');
// ---- voice control of the globe's layers (plan 27): GLOBE_LAYER (globe_layer) ----
// A show or hide verb and a layer's spoken name; the names are the aliases of tools/globe-layer.js (the one table of layer ids and names). Whole-utterance, like the other globe commands ("can you", "please").
// A name that is also an everyday word elsewhere (news, radio, memory, planes, storms, wind, air, labels, links ...) needs "layer" after it or "on the globe / map": "hide the wind layer", "show the quakes on the map".
// Only the names that mean nothing else work bare (LAYER_BARE): "show the satellite view", "hide the clouds", "turn on undersea cables".
// Left out on purpose: "turn on the lights" (not a layer), "turn off the radio" (radio_stop), "show me the news", "show me the satellite" (one satellite, not the imagery), "turn off the memory", a question ("are the clouds on").
const LAYER_BARE = ['satellite view', 'satellite imagery', 'satellite images', 'satellite pictures', 'satellite photos', 'real imagery', 'undersea cables', 'submarine cables', 'internet cables', 'sea cables', 'subsea cables',
  'data centers', 'data centres', 'datacenters', 'server farms', 'dams', 'clouds', 'cloud cover', 'weather radar', 'rain radar', 'storm tracks', 'gps interference', 'gps jamming', 'fire perimeters', 'wildfire perimeters', 'burn areas'];
const layerWords = require('../tools/globe-layer').LAYERS;
const layerAlt = words => [...new Set(words.map(w => w.toLowerCase().replace(/^the /, '')))].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|');
const LAYER_ANY = layerAlt(Object.entries(layerWords).flatMap(([id, w]) => [id, ...w]));
const LAYER_SHOW = String.raw`(?:show|display|turn on|switch on|enable|bring up|put up|switch to|hide|turn off|switch off|disable|stop showing|remove|get rid of|take off)(?: me)?(?: (?:the|all|my))?`;
const LAYER_ON_MAP = String.raw`\s+(?:on|in|from|over) (?:the |this |my )?(?:globe|map|earth)`;
const GLOBE_LAYER = new RegExp(`${MAP_LEAD}(?:` + [
  String.raw`${LAYER_SHOW} (?:${layerAlt(LAYER_BARE)})(?: layers?)?(?:${LAYER_ON_MAP})?(?: for me)?`,                        // show the satellite view, hide the clouds, turn on undersea cables
  String.raw`${LAYER_SHOW} (?:${LAYER_ANY})(?: layers?|${LAYER_ON_MAP})(?: for me)?`,                                          // hide the wind layer, show the quakes on the map
  String.raw`turn (?:the |my )?(?:${layerAlt(LAYER_BARE)})(?: layers?)? (?:on|off)(?: for me)?`,                              // turn the satellite view on
  String.raw`turn (?:the |my )?(?:${LAYER_ANY}) layers? (?:on|off)(?: for me)?`,                                               // turn the wind layer off
].join('|') + `)${SAY_TAIL}`, 'i');
const STEPS = /\b(?:and then|then|after that|afterwards|and also|also|and)\b/gi;

// depth: 0 = chat, 1 = a task or a lookup (tools, no thinking), 2 = reasoning (thinking on). steps = how many things the request asks for.
function route(text, { source = 'text', selection = false } = {}) {
  const t = String(text || '').trim();
  const globeAsk = GLOBE_VIEW.test(t) || (!!selection && (GLOBE_THIS.test(t) || GLOBE_TRACK_THIS.test(t)));
  const words = t.split(/\s+/).filter(Boolean).length;
  const asked = ASK_THINK.test(t);
  const technical = MATH.test(t) || MUSIC_STATS.test(t) || SCIENCE.test(t) || UNITS.test(t) || CODE.test(t) || SYSTEM.test(t) || SELF.test(t) || DATES.test(t) || ACTION.test(t) || GLOBE.test(t) || SKYLAB.test(t) || GLOBE_Q.test(t) || LAUNCH_Q.test(t) || GLOBE_FOLLOW.test(t) || GLOBE_TRACK.test(t) || GLOBE_FILTER.test(t) || GLOBE_OUTLINE.test(t) || GLOBE_DISTANCE.test(t) || GLOBE_PIN.test(t) || GLOBE_CIRCLE.test(t) || GLOBE_CLEAR_MAP.test(t) || GLOBE_ROUTE.test(t) || GLOBE_TOUR.test(t) || GLOBE_LAYER.test(t) || RADIO_Q.test(t) || globeAsk;
  const knowledge = LIVE.test(t) || (!CHAT.test(t) && FACT.test(t));
  // a statement with no task in it is chat even when a stray word ("today") or its length looks technical
  const strong = MATH.test(t) || MUSIC_STATS.test(t) || SCIENCE.test(t) || UNITS.test(t) || CODE.test(t) || SYSTEM.test(t) || SELF.test(t) || LIVE.test(t) || ACTION.test(t) || GLOBE.test(t) || SKYLAB.test(t) || GLOBE_Q.test(t) || LAUNCH_Q.test(t) || GLOBE_FOLLOW.test(t) || GLOBE_TRACK.test(t) || GLOBE_FILTER.test(t) || GLOBE_OUTLINE.test(t) || GLOBE_DISTANCE.test(t) || GLOBE_PIN.test(t) || GLOBE_CIRCLE.test(t) || GLOBE_CLEAR_MAP.test(t) || GLOBE_ROUTE.test(t) || GLOBE_TOUR.test(t) || GLOBE_LAYER.test(t) || RADIO_Q.test(t) || globeAsk;
  if (!asked && STATEMENT.test(t) && !strong && !EXPLAIN.test(t) && !FACT.test(t) && !t.includes('?') && words <= 60) return { tier: 'fast', think: false, tools: false, depth: 0, steps: 0, reason: 'chat' };
  const heavy = technical || knowledge || EXPLAIN.test(t) || words > 25 || (t.match(/\?/g) || []).length > 1;
  // quick chat: no tools and a short prompt — answers start in well under a second
  if (!heavy && !asked && (CHAT.test(t) || words <= 12)) return { tier: 'fast', think: false, tools: false, depth: 0, steps: 0, reason: 'chat' };
  // reasoning: proofs/derivations/multi-step word problems; long multi-part asks
  const reasoning = THINK.test(t) || (words > 30 && (MATH.test(t) || SCIENCE.test(t)));
  const think = asked || (source !== 'voice' && reasoning);
  const steps = Math.min(4, 1 + (t.match(STEPS) || []).length);
  return { tier: 'deep', tools: true, think, depth: think ? 2 : 1, steps, reason: asked ? 'asked to think' : reasoning ? 'reasoning' : knowledge ? 'knowledge' : technical ? 'technical' : 'long' };
}

module.exports = { route, GLOBE, GLOBE_Q, LAUNCH_Q, RADIO_Q, GLOBE_FOLLOW, GLOBE_THIS, GLOBE_VIEW, GLOBE_TRACK, GLOBE_TRACK_THIS, GLOBE_FILTER, GLOBE_OUTLINE, GLOBE_DISTANCE, GLOBE_PIN, GLOBE_CIRCLE, GLOBE_CLEAR_MAP, GLOBE_ROUTE, GLOBE_TOUR, GLOBE_LAYER, GLOBE_UNDO, MATH, SCIENCE, UNITS, DATES, FACT, SELF };
