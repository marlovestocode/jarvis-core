'use strict';
// Deterministic filler for the memory suite: user turns that sit between a plant and its probe. No random source and no clock: step i is the same
// text in every run. None of it holds a digit (it cannot carry a 4-digit code by accident) or a fact about the user.
const SUBJECTS = ['The harbour', 'A quiet orchard', 'The old lighthouse', 'A long canal', 'The mountain pass', 'A small bakery', 'The night train', 'A windy meadow', 'The glass bridge', 'A lantern festival'];
const VERBS = ['stretches along', 'rests beside', 'looks over', 'winds between', 'rises above', 'hides behind', 'opens onto', 'turns toward'];
const PLACES = ['the northern hills', 'a field of tall grass', 'the grey sea', 'an empty market square', 'the river bend', 'a row of cedar trees', 'the sleepy village', 'a bank of low cloud'];
const ENDINGS = ['and travellers rarely stop there', 'while the swallows circle overhead', 'and the water stays calm until dusk', 'though few people remember why', 'as the morning light creeps in', 'and the bells ring twice at noon'];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const LEADS = ['Good morning.', 'Hello again.', 'Hi there.', 'Just checking in.', 'Quick hello.', 'Good evening.', 'Hey there.'];
const TAILS = ['How are you today?', 'Nice weather for a walk.', 'It has been a long day.', 'Anything cheerful to say?', 'I am in a good mood.', 'That is all for now.'];

// One sentence, chosen by a counter so neighbouring sentences differ.
const sentence = n => `${SUBJECTS[n % SUBJECTS.length]} ${VERBS[(n * 3 + 1) % VERBS.length]} ${PLACES[(n * 5 + 2) % PLACES.length]} ${ENDINGS[(n * 7 + 3) % ENDINGS.length]}.`;

// A long user message of about `chars` characters, numbered by `index` so every message of a scenario is distinct. The opening line asks for
// a one-word answer, so a real model replies briefly and the next turn is cheap.
function longMessage(index, chars = 1500) {
  let text = `Here is passage ${LETTERS[index % 26]}${LETTERS[Math.floor(index / 26) % 26]} from a travel journal. Just reply with the word "read".`;
  for (let n = index * 11; text.length < chars; n++) text += ` ${sentence(n)}`;
  return text.slice(0, chars).replace(/\s+\S*$/, '.');
}

// A short small-talk message; distinct for the first 42 indexes.
const smallTalk = index => `${LEADS[index % LEADS.length]} ${TAILS[(index * 5 + Math.floor(index / LEADS.length)) % TAILS.length]}`;

// Four profile facts of about 140 characters each, in the user's own words. Stored AFTER another fact they fill the 500-character profile of the
// system prompt (newest first), so the older fact is left to the per-turn recall memo. None shares a word with a locker, a code or a passport.
const PROFILE_FILLERS = [
  'My favourite season is autumn, because the evening light is soft and the river path is quiet before the town wakes up on a Sunday morning.',
  'My neighbour waters the tomatoes in the shared garden every evening, and in return I bring her fresh bread from the bakery on the corner.',
  'My oldest friend is a retired ferry captain who tells long stories about storms, harbours and the strange passengers he met along the coast.',
  'My grandmother kept a small orchard behind the house, and every autumn the whole family gathered there to press apples into sweet cider.',
];

module.exports = { longMessage, smallTalk, PROFILE_FILLERS };
