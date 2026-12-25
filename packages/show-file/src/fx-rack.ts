import { PREMIUM_SLOTS } from "./fx-allocate";
import { isVocalPort } from "./fx-plan";
import { MONITOR_BUS_LIMIT } from "./monitors";
import { showTargetDesk } from "./palette";
import { XAIR_AUX_BUSES } from "./xair";
import type { EventPatchAllocation, ShowDesk, ShowTarget, WingSnap } from "./types";

/**
 * The FX rack: every effect slot the generated file holds, explained for
 * someone who has never patched a reverb.
 *
 * Every builder reads a file the generator **actually wrote** (the WING night
 * snap, the X32 / X Air night scene, or Mixing Station's baseline block that
 * each scene carries). Nothing here guesses what a writer does: when a writer
 * stops loading an engine, the rack stops listing it.
 */

/**
 * - `active`: loaded, and the show routes something into it.
 * - `loaded`: loaded, but nothing is routed to it yet (sends start off).
 * - `free`: nothing loaded; the slot and its DSP are free.
 * - `desk`: the file does not set this slot; the desk keeps what it has.
 */
export type FxSlotState = "active" | "loaded" | "free" | "desk";

export type FxRackSlot = {
  /** 1-based slot, as printed on the desk. */
  slot: number;
  /** Engine code the desk shows (`PCORR`, `VSS3`, `HALL`), or null. */
  model: string | null;
  /** Friendly name ("Vocal reverb (hall)"). */
  name: string;
  /** One plain sentence on what it does and why it is here. */
  purpose: string;
  state: FxSlotState;
  /** Extra engine detail (a preset name), or null. */
  detail: string | null;
  /** What feeds it: channels on its insert, or channels sending to its bus. */
  feeds: string[];
  /** Why `feeds` is empty, or how the sends start; null when nothing to add. */
  feedNote: string | null;
  /** Where the effect comes back, or null when it does not apply. */
  returns: string | null;
  /** WING: whether the slot can run premium (reverb/delay) engines. */
  premium: boolean | null;
};

export type FxRack = {
  target: ShowTarget;
  desk: ShowDesk;
  /** One or two plain sentences about this desk's FX in this show. */
  summary: string;
  slots: FxRackSlot[];
  /** Anything the crew should know: a vocal past the engines, follow-ups. */
  notes: string[];
};

type ModelInfo = {
  name: string;
  /** Name when the engine sits on a vocal FX return. */
  vocalName?: string;
  purpose: string;
};

/** Engines the generated files can hold, keyed by the code the desk writes. */
const MODEL_INFO: Record<string, ModelInfo> = {
  // WING (Default.snap blueprint)
  VSS3: {
    name: "Reverb (hall)",
    vocalName: "Vocal reverb (hall)",
    purpose:
      "Wraps the sound in a smooth hall so it blends into the room instead of sounding dry.",
  },
  PLATE: {
    name: "Reverb (plate)",
    vocalName: "Vocal reverb (plate)",
    purpose:
      "A bright, dense reverb that keeps a voice up front without washing it out.",
  },
  PCORR: {
    name: "Pitch correction",
    purpose:
      "Nudges sung notes toward the nearest pitch, so small slips are less noticeable.",
  },
  "DE-S2": {
    name: "De-esser",
    purpose:
      "Softens harsh “s” and “t” sounds so the voice stays clear without hurting ears.",
  },
  UKROCK: {
    name: "Guitar amp (UK rock)",
    purpose: "Simulates a British rock guitar amp and speaker cabinet.",
  },
  // X Air / XR18 (`xair.ts` FX_DEFAULTS)
  VRM: {
    name: "Room reverb (vintage)",
    purpose: "A short, warm room: adds life to drums or glues the band together.",
  },
  HALL: {
    name: "Reverb (hall)",
    purpose: "A long, smooth reverb: the usual choice to put vocals in a space.",
  },
  MODD: {
    name: "Modulated delay",
    purpose: "Echoes with a gentle wobble: good on solos and vocal throws.",
  },
  DIMC: {
    name: "Chorus (dimension)",
    purpose: "Thickens and widens a sound: try it on keys or backing vocals.",
  },
  // Mixing Station's baseline FX names
  "Hall Reverb": {
    name: "Reverb (hall)",
    purpose: "A long, smooth reverb: the usual choice to put vocals in a space.",
  },
  "Dual GEQ": {
    name: "Graphic EQ (dual)",
    purpose: "A graphic EQ, usually put on a wedge or the mains to tame feedback.",
  },
};

function infoFor(model: string): ModelInfo {
  return (
    MODEL_INFO[model] ?? {
      name: model,
      purpose: "An effect the starting file brings along, with the settings it was saved with.",
    }
  );
}

const FREE_PURPOSE = "Nothing is loaded here, so the slot and its processing power are free.";

/** Slot counts per desk. */
const SLOTS: Record<ShowDesk, number> = { wing: 16, x32: 8, xair: 4 };

type Insert = { on?: unknown; ins?: unknown };

/** `ins: "FX5"` → 5. */
function fxSlotOf(insert: Insert | undefined): number | null {
  const ins = insert?.ins;
  if (typeof ins !== "string") return null;
  const match = /^FX(\d+)$/.exec(ins);
  return match ? Number(match[1]) : null;
}

/**
 * The WING rack, read off a built night snap (`buildNightSnap`): which engine
 * each of the 16 slots holds, which channel or bus insert points at it, which
 * channels send to that bus, and where the bus returns.
 */
export function wingFxRack(snap: WingSnap, allocation: EventPatchAllocation): FxRack {
  const fx = snap.ae_data.fx ?? {};
  const channels = snap.ae_data.ch;
  const buses = (snap.ae_data.bus ?? {}) as Record<
    string,
    {
      name?: string;
      tags?: string;
      preins?: Insert;
      postins?: Insert;
      main?: Record<string, { on?: boolean }>;
    }
  >;
  const dcas = (snap.ae_data.dca ?? {}) as Record<string, { name?: string }>;
  const vocalBuses = new Set(allocation.fxDca?.buses ?? []);

  type ChannelRef = { strip: number; name: string; position: "pre" | "post"; on: boolean };
  type BusRef = { bus: number; position: "pre" | "post" };
  const channelRefs = new Map<number, ChannelRef[]>();
  const busRefs = new Map<number, BusRef[]>();
  const push = <T>(map: Map<number, T[]>, slot: number, ref: T) =>
    map.set(slot, [...(map.get(slot) ?? []), ref]);

  for (const [key, channel] of Object.entries(channels)) {
    const strip = Number(key);
    for (const position of ["pre", "post"] as const) {
      const insert = channel[position === "pre" ? "preins" : "postins"] as Insert | undefined;
      const slot = fxSlotOf(insert);
      if (slot === null) continue;
      push(channelRefs, slot, {
        strip,
        name: channel.name?.trim() || `Ch ${strip}`,
        position,
        on: insert?.on !== false,
      });
    }
  }
  // Effects the rig itself runs inline: a graphic EQ on the mains or a wedge.
  const rigRefs = new Map<number, string[]>();
  const noteRig = (label: string, holder: { preins?: Insert; postins?: Insert }) => {
    for (const position of ["pre", "post"] as const) {
      const slot = fxSlotOf(holder[position === "pre" ? "preins" : "postins"]);
      if (slot !== null) push(rigRefs, slot, `${label}, ${position} insert`);
    }
  };
  for (const [key, bus] of Object.entries(buses)) {
    if (Number(key) <= MONITOR_BUS_LIMIT) {
      noteRig(bus.name?.trim() ? `${bus.name.trim()} (bus ${key})` : `Bus ${key}`, bus);
      continue;
    }
    for (const position of ["pre", "post"] as const) {
      const slot = fxSlotOf(bus[position === "pre" ? "preins" : "postins"]);
      if (slot !== null) push(busRefs, slot, { bus: Number(key), position });
    }
  }
  for (const [group, label] of [
    ["main", "Main"],
    ["mtx", "Matrix"],
    ["aux", "Aux"],
  ] as const) {
    const holders = (snap.ae_data[group] ?? {}) as Record<string, { preins?: Insert; postins?: Insert }>;
    for (const [key, holder] of Object.entries(holders)) noteRig(`${label} ${key}`, holder);
  }

  const busLabel = (bus: number) => {
    const name = buses[String(bus)]?.name?.trim();
    return name ? `bus ${bus} “${name}”` : `bus ${bus}`;
  };

  /** Channels with their send to `bus` switched on (only named strips). */
  const sendersTo = (bus: number) =>
    Object.entries(channels)
      .filter(([, channel]) => {
        const sends = channel.send as Record<string, { on?: boolean }> | undefined;
        return sends?.[String(bus)]?.on === true && (channel.name ?? "").trim() !== "";
      })
      .map(([key, channel]) => `${channel.name!.trim()} (ch ${key})`);

  const vocalStrips = new Set(allocation.ports.filter(isVocalPort).map((port) => port.strip));
  const sendsVocals = (bus: number) =>
    [...vocalStrips].some((strip) => {
      const sends = channels[String(strip)]?.send as Record<string, { on?: boolean }> | undefined;
      return sends?.[String(bus)]?.on === true;
    });

  const returnOf = (bus: number) => {
    const entry = buses[String(bus)];
    const parts = [`Comes back on ${busLabel(bus)}`];
    const mains = Object.entries(entry?.main ?? {})
      .filter(([, send]) => send.on)
      .map(([main]) => `Main ${main}`);
    if (mains.length > 0) parts.push(`into ${mains.join(" and ")}`);
    const dca = /#D(\d+)/.exec(entry?.tags ?? "")?.[1];
    const dcaName = dca ? dcas[dca]?.name?.trim() : undefined;
    if (dcaName) parts.push(`ridden by the ${dcaName}`);
    return parts.join(", ") + ".";
  };

  const slots: FxRackSlot[] = [];
  let loadedCount = 0;
  for (let slot = 1; slot <= SLOTS.wing; slot++) {
    const engine = fx[String(slot)];
    const model = engine?.mdl && engine.mdl !== "NONE" ? engine.mdl : null;
    const premium = PREMIUM_SLOTS.includes(slot);
    if (!model) {
      slots.push({
        slot,
        model: null,
        name: "Free",
        purpose: FREE_PURPOSE,
        state: "free",
        detail: null,
        feeds: [],
        feedNote: null,
        returns: null,
        premium,
      });
      continue;
    }
    loadedCount += 1;
    const onChannels = channelRefs.get(slot) ?? [];
    const onBuses = busRefs.get(slot) ?? [];
    const info = infoFor(model);
    const onRig = rigRefs.get(slot) ?? [];
    const vocal = onBuses.some((ref) => vocalBuses.has(ref.bus) && sendsVocals(ref.bus));
    const preset = typeof engine?.preset === "string" && engine.preset.trim() ? engine.preset.trim() : null;

    const feeds: string[] = [
      ...onChannels.map(
        (ref) =>
          `${ref.name} (ch ${ref.strip}), ${ref.position} insert${ref.on ? "" : " (switched off)"}`,
      ),
      ...onRig,
      ...onBuses.flatMap((ref) => sendersTo(ref.bus)),
    ];
    let feedNote: string | null = null;
    let returns: string | null = null;
    if (onBuses.length > 0) {
      const bus = onBuses[0]!.bus;
      feedNote =
        feeds.length > 0
          ? `Channels send to ${busLabel(bus)}. Each send starts at −∞: turn it up on the channel to hear the effect.`
          : `No channel sends to ${busLabel(bus)} yet. Turn up a channel's send to ${busLabel(bus)} to put it in the effect.`;
      returns = returnOf(bus);
    } else if (onRig.length > 0) {
      returns = "Inline where it sits: the processed sound carries on through it, no return needed.";
    } else if (onChannels.length > 0) {
      returns = "Inline on the channel: the processed sound carries on through it, no return needed.";
    } else {
      feedNote = "Nothing is routed to it.";
    }

    slots.push({
      slot,
      model,
      name: vocal && info.vocalName ? info.vocalName : info.name,
      purpose: info.purpose,
      state: onChannels.length + onBuses.length + onRig.length > 0 ? "active" : "loaded",
      detail: preset ? `Preset: ${preset}` : null,
      feeds,
      feedNote,
      returns,
      premium,
    });
  }

  // A vocal that wants an effect but has no insert ran past the engines.
  const notes: string[] = [];
  const why = (model: string) =>
    [...channelRefs.keys()].some((slot) => fx[String(slot)]?.mdl === model)
      ? "every engine that could hold one is taken"
      : "the starting file has no engine free for it";
  for (const port of allocation.ports) {
    if (!isVocalPort(port) || !port.vocalFx) continue;
    const channel = channels[String(port.strip)];
    if (port.vocalFx.pitchCorrection && fxSlotOf(channel?.preins as Insert) === null) {
      notes.push(`${port.label} gets no pitch correction: ${why("PCORR")}.`);
    }
    if (port.vocalFx.deEsser && fxSlotOf(channel?.postins as Insert) === null) {
      notes.push(`${port.label} gets no de-esser: ${why("DE-S2")}.`);
    }
  }
  notes.push(
    "Reverb types and engine settings come from the starting file; changing them here is a follow-up. Adjust them on the desk for now.",
  );

  return {
    target: "wing",
    desk: "wing",
    summary: `The WING has 16 FX slots: 1–8 can run the big reverbs and delays, 9–16 the lighter effects. This show loads ${loadedCount} and frees the rest.`,
    slots,
    notes,
  };
}

/**
 * The X32 or X Air rack, read off a built night `.scn`: the `/fx/N MODEL`
 * lines it writes, the channel sends into each (X Air: FX n is a channel's
 * `/mix/` send 6 + n) and each FX return. An X32 scene writes no `/fx` lines,
 * so every slot stays as the desk has it.
 */
export function sceneFxRack(target: "x32" | "xair", sceneText: string): FxRack {
  const lines = sceneText.split("\n");
  const models = new Map<number, string>();
  const names = new Map<number, string>();
  const sends = new Map<number, number[]>();
  const returns = new Map<number, { on: boolean; level: string }>();
  for (const line of lines) {
    const fx = /^\/fx\/(\d+) (\S+)/.exec(line);
    if (fx) models.set(Number(fx[1]), fx[2]!);
    const config = /^\/ch\/(\d+)\/config "([^"]*)"/.exec(line);
    if (config) names.set(Number(config[1]), config[2]!);
    const send = /^\/ch\/(\d+)\/mix\/(\d+)\s+\S+\s+(ON|OFF)/.exec(line);
    if (send && send[3] === "ON") {
      const slot = Number(send[2]) - XAIR_AUX_BUSES;
      if (target === "xair" && slot >= 1) sends.set(slot, [...(sends.get(slot) ?? []), Number(send[1])]);
    }
    const rtn = /^\/rtn\/(\d+)\/mix (ON|OFF)\s+(\S+)/.exec(line);
    if (rtn) returns.set(Number(rtn[1]), { on: rtn[2] === "ON", level: rtn[3]! });
  }

  const slots: FxRackSlot[] = [];
  for (let slot = 1; slot <= SLOTS[target]; slot++) {
    const model = models.get(slot);
    if (!model) {
      slots.push(deskSlot(slot, `This scene does not write FX, so whatever is loaded in slot ${slot} on the desk stays.`));
      continue;
    }
    const info = infoFor(model);
    const feeds = (sends.get(slot) ?? []).map((ch) => `${names.get(ch) || `Ch ${ch}`} (ch ${ch})`);
    const back = returns.get(slot);
    slots.push({
      slot,
      model,
      name: info.name,
      purpose: info.purpose,
      state: feeds.length > 0 ? "active" : "loaded",
      detail: null,
      feeds,
      feedNote:
        feeds.length > 0
          ? null
          : `No channel sends to it yet: every channel's FX ${slot} send starts off at −∞. Turn the send up on the channels you want in it.`,
      returns: back
        ? `Comes back on FX return ${slot}, ${back.on ? "on" : "muted"} at ${levelLabel(back.level)} into the main mix.`
        : null,
      premium: null,
    });
  }

  const written = models.size > 0;
  return {
    target,
    desk: target,
    summary: written
      ? `The ${target === "xair" ? "X Air" : "X32"} has ${SLOTS[target]} FX slots, each fed by its own FX send and returned on its own FX return. Every scene writes the same rack, so recalling a band resets it.`
      : `The X32 scene leaves the FX rack as it is on the desk. Load your reverbs on the console; recalling Default or a band won't change them.`,
    slots,
    notes: written
      ? ["Choosing a different effect per slot is a follow-up: only these four have settings Arbor can write safely."]
      : ["Writing X32 effects from here is a follow-up: the scene format for them isn't proven in Arbor yet."],
  };
}

/**
 * A Mixing Station target. The `.msz` scenes rewrite input channels only, so
 * each carries Mixing Station's offline baseline FX block unchanged
 * (`mixingStationFx`). Arbor routes nothing to it.
 */
export function mixingStationFxRack(
  target: "x32-ms" | "xair-ms",
  fx: Array<{ name: string }>,
): FxRack {
  const desk = showTargetDesk(target) as "x32" | "xair";
  const slots: FxRackSlot[] = [];
  for (let slot = 1; slot <= SLOTS[desk]; slot++) {
    const model = fx[slot - 1]?.name || null;
    if (!model) {
      slots.push(deskSlot(slot, "Arbor doesn't set this slot."));
      continue;
    }
    const info = infoFor(model);
    slots.push({
      ...deskSlot(
        slot,
        `Arbor doesn't set this slot. The scene file carries Mixing Station's default here, so check it on the desk after recall.`,
      ),
      model,
      name: info.name,
      purpose: info.purpose,
    });
  }
  return {
    target,
    desk,
    summary:
      "Arbor doesn't set up effects for Mixing Station scenes. Each scene carries Mixing Station's own default FX, listed here, with nothing routed to them.",
    slots,
    notes: ["Setting Mixing Station effects from here is a follow-up."],
  };
}

function deskSlot(slot: number, feedNote: string): FxRackSlot {
  return {
    slot,
    model: null,
    name: "As on the desk",
    purpose: "Not set by this file.",
    state: "desk",
    detail: null,
    feeds: [],
    feedNote,
    returns: null,
    premium: null,
  };
}

function levelLabel(level: string): string {
  if (level === "-oo") return "−∞";
  const value = Number(level);
  return Number.isFinite(value) ? `${value === 0 ? "0" : value} dB` : level;
}
