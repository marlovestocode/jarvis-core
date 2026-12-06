// Speaker recognition: why a turn whose voice is not known to be the owner's is refused (turn.speaker 'unsure' | 'guest' | 'remote' | 'household').
// One wording for the tool runner, the task runner and plan checks, and skills that refuse on their own (clipboard).
const REASON = {
  unsure: "I can't be sure it's you, so I won't do that by voice. Confirm with the keyboard or the hotkey.",
  guest: 'I only do that for my owner.',
  household: "That isn't something I do from this phone. This is a rule for this phone, not a fault: retrying will not change it.",
  remote: "I don't do that over chat. Do it on the PC. This is a rule for chat, not a fault: nothing is broken or disconnected, and retrying will not change it.",
};

// speakerReason(turn) → the reason text (no "Error: "), or null when the turn is the owner's
const speakerReason = turn => REASON[turn?.speaker] || null;

module.exports = { speakerReason };
