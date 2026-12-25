/**
 * Plain-words definitions for the Show File Studio's learn mode. Short, true
 * for this rig (WING Compact, SD16 stage boxes on AES50), and written for
 * someone on their first crew shift.
 */
export const GLOSSARY = {
  stageBox: {
    term: "Stage box (SD16)",
    definition:
      "The metal box on stage that mics and DIs plug into. Ours are Behringer SD16s: 16 inputs and 8 outputs each, turned into digital audio for the desk.",
  },
  snake: {
    term: "Snake",
    definition:
      "Crew slang for the stage box and its cable to the desk. Snake A is always out; Snake B is a second SD16 chained off A when the bill needs more than 16 sockets.",
  },
  aes50: {
    term: "AES50",
    definition:
      "The single network cable that carries every channel between the stage boxes and the desk. Both boxes share link A: box A is A.1–16, box B is A.17–32.",
  },
  socket: {
    term: "Socket",
    definition:
      "One numbered XLR input on the stage box. On box B the number printed on the box is shown first, with the desk's number in brackets: 7 (23).",
  },
  channelStrip: {
    term: "Channel strip",
    definition:
      "One input's controls on the desk: gain, filter, gate, EQ, compressor, fader. Socket N always lands on strip N, so a socket number tells you the strip.",
  },
  preampGain: {
    term: "Preamp gain",
    definition:
      "How much the stage box boosts a mic before anything else happens. Set at soundcheck. Band scenes leave it alone unless Scene recall is on Full recall.",
  },
  phantom: {
    term: "48V phantom",
    definition:
      "Power sent down the mic cable for condenser mics and active DIs. On for overheads by default, and never on a kick or snare.",
  },
  di: {
    term: "DI",
    definition:
      "Direct input: a box that turns an instrument's cable (keys, bass, laptop) into a mic-level signal the stage box takes. No mic involved.",
  },
  stereoPair: {
    term: "Stereo pair",
    definition:
      "A left and right input on two side-by-side sockets, starting on an odd one (9–10). They share one channel strip on the desk.",
  },
  gate: {
    term: "Gate",
    definition:
      "Shuts a channel when it goes quiet, so a tom mic doesn't pick up the rest of the kit between hits. We switch it on for drums.",
  },
  highPass: {
    term: "High-pass filter",
    definition:
      "Cuts the low rumble below a set pitch (80 Hz here) so stage thumps and handling noise stay out. On for almost every mic.",
  },
  compressor: {
    term: "Compressor",
    definition:
      "Evens out loud and quiet moments by turning the loudest peaks down. On, gently, for vocals, kick, snare and toms; off for everything else.",
  },
  eq: {
    term: "EQ",
    definition:
      "Tone controls: boost or cut bass, middle and treble. The file starts every EQ flat so the engineer shapes it at soundcheck.",
  },
  insert: {
    term: "Insert",
    definition:
      "An effect placed inside one channel's path. Vocals get pitch correction (PCORR) on the first insert and a de-esser (DE-S2) on the second.",
  },
  dca: {
    term: "DCA",
    definition:
      "One fader that turns a whole group up or down (all vocals, the whole kit) without changing the balance inside it.",
  },
  muteGroup: {
    term: "Mute group",
    definition:
      "One button that mutes a set of channels at once. Here mute group 1 holds the vocals, guitars, bass, keys and drums. Winds, strings, percussion and tracks are not in it.",
  },
  bus: {
    term: "Bus",
    definition:
      "A mix the desk builds from many channels and sends somewhere else: a wedge, an in-ear pack, or an effect.",
  },
  monitorMix: {
    term: "Monitor mix",
    definition:
      "What the band hears on stage: a wedge (speaker on the floor), an IEM (in-ear monitor, stereo) or a side fill (speaker at the side of the stage). Each one is its own bus.",
  },
  preFader: {
    term: "Pre-fader send",
    definition:
      "A send taken before the channel fader, so moving the front-of-house fader doesn't change what the band hears. Every send starts at −∞ (silent) and the engineer brings it up.",
  },
  mainLR: {
    term: "Main L/R",
    definition: "The stereo mix the audience hears. It leaves the desk on box A's outputs 7 and 8 to the PA.",
  },
  fxReturn: {
    term: "FX return",
    definition:
      "Where an effect like reverb comes back into the mix. The vocal reverb returns on bus 13 and the drums’ plate on bus 14, ridden together by the Vox FX DCA.",
  },
  scene: {
    term: "Scene",
    definition:
      "A saved snapshot of the desk. There is one for load-in (Default) and one per band, recalled at each changeover.",
  },
  sceneScoping: {
    term: "Scene scoping",
    definition:
      "With Only what changes, a band's scene touches just the channels that differ from the set before, and never the gain. Full recall resets every channel, gain included.",
  },
  userLayer: {
    term: "USER layer",
    definition:
      "A custom fader page on the WING Compact. USER1 holds two pages of 12, laid out in the Faders view, and fader 12 is always the walk-in music.",
  },
  writeIn: {
    term: "Write-in",
    definition: "An input no rider lists, added by the crew: a host mic, a laptop, a spare vocal. It patches like any rider input.",
  },
  changeover: {
    term: "Changeover",
    definition:
      "The gap between two bands when the stage is reset. The patch stays put; only mics and instruments that differ get swapped.",
  },
  talkback: {
    term: "Talkback",
    definition:
      "The engineer's mic for talking to the stage. It plugs into the desk itself, not a stage box. On Arbor's setup that is local input 24, on strip 40.",
  },
} as const satisfies Record<string, { term: string; definition: string }>;

export type GlossaryKey = keyof typeof GLOSSARY;
