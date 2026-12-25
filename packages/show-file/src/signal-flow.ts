import type { RiderInputType } from "@arbor/rider-document";
import { stageBoxOutputs } from "./diagram";
import { DEFAULT_TEMPLATE_FX_ENGINES, DEESSER_MODEL, PCORR_MODEL, inUse, planVocalFx, reverbSendBus, isVocalPort, vocalFxCandidates } from "./fx-plan";
import type { BlueprintEngine } from "./fx-allocate";
import type { LayerPage } from "./layers";
import { portWingColor } from "./palette";
import { processingForFamily } from "./processing";
import { sceneRecallStrips } from "./snap";
import {
  BOX_CAPACITY,
  SNAKE_SHORT_LABEL,
  TALKBACK_LOCAL_INPUT,
  TALKBACK_STRIP,
  USB_MUSIC_AUX,
  USB_MUSIC_CHANNEL,
  aes50Label,
  portLabel,
} from "./slots";
import type {
  EventPatchAllocation,
  PatchPlan,
  PortAssignment,
  SlotFamily,
  SnakeId,
  StageBoxOutput,
} from "./types";

/**
 * Signal flow: where one channel's sound goes, stage by stage, and the night's
 * rig as one picture. Pure — every value here is read off the allocation, the
 * plan, or the generator's own constants (`processing.ts`, `fx-plan.ts`,
 * `slots.ts`), so the Studio's flow view can never disagree with the download.
 */

/** An FX engine the starting file loads; `reserved` ones already sit on a bus or the mains. */
export type RigEngine = BlueprintEngine & { reserved?: boolean };

/** What a house file changes about the rig (`StartingFileSummary`); empty for Arbor's own. */
export type SignalRig = {
  /** FX engines it loads. */
  fxEngines?: readonly RigEngine[];
  /** Which of buses 13 and 14 return an effect in it. */
  reverbBuses?: readonly number[];
  /** The channel its talk key uses. */
  talkback?: RigTalkback;
};

export type RigTalkback = {
  strip: number;
  /** The desk's own input it is patched from, when it is on one. */
  localInput?: number;
};

/** A reverb a channel can be sent to, and how it comes back. */
export type SignalFxSend = {
  bus: number;
  /** Vocals go to the vocal reverb; kick, snare and toms to the plate. */
  kind: "vocal" | "drum";
  dca: SignalDca;
  fader: FaderSpot | null;
};

/** A fader on the WING Compact's USER1 layer. */
export type FaderSpot = { page: number; fader: number };

/** One DCA a channel is tagged into. */
export type SignalDca = { dca: number; name: string };

/** A stage-box XLR output, as printed on the box. */
export type SignalOutput = Pick<StageBoxOutput, "snake" | "output" | "outputLabel" | "feed">;

export type SignalInsert = {
  point: "pre" | "post";
  /** Engine model ("PCORR", "DE-S2"). */
  model: string;
  /** FX slot the engine sits in (FX12 …). */
  slot: number;
};

export type ChannelSignalPath = {
  rowKey: string;
  /** Desk name. */
  label: string;
  family: SlotFamily;
  /** True for a crew write-in. */
  custom: boolean;
  /** 1. What makes the sound: each band's own name for it, and how it is captured. */
  source: {
    perBand: Array<{ fileStem: string; bandName: string; name: string; capture: RiderInputType | null }>;
    /** The capture most bands use (mic unless the night is mostly DI). */
    di: boolean;
  };
  /** 2. Where it plugs in on stage. */
  stageBox: {
    snake: SnakeId;
    snakeLabel: string;
    port: number;
    /** As printed on the box: "5", or "7 (23)" down the chain. */
    portLabel: string;
    /** The pair's right socket, when stereo. */
    rightPortLabel: string | null;
    stereo: boolean;
    phantom: boolean;
    /** Kicks and snares never get 48V. */
    phantomLocked: boolean;
    daisyChained: boolean;
  };
  /** 3. The digital link to the desk. */
  link: { aes50: string; aes50Right: string | null };
  /** 4. The desk channel strip it lands on (socket N → strip N). */
  strip: { strip: number; name: string; color: number };
  /** 5. What the generator sets on that strip. */
  processing: {
    highPass: { on: boolean; hz: number };
    gate: { on: boolean; threshold: number };
    compressor: { on: boolean; threshold: number; ratio: number };
    /** EQ block on/off; the bands are always written flat. */
    eq: { on: boolean };
    inserts: SignalInsert[];
    /** A vocal past the loaded engines gets no insert of that model. */
    vocal: boolean;
    /** A vocal with every effect the crew left on for it (none missing an engine). */
    complete: boolean;
  };
  /** 6. Groups and where the engineer reaches it on the faders. */
  control: {
    dcas: SignalDca[];
    muteGroups: number[];
    /** Its own USER1 fader. */
    fader: FaderSpot | null;
    /** No own fader: ridden from this DCA (Melody, Drums …). */
    riddenFrom: (SignalDca & FaderSpot) | null;
  };
  /** 7. Where it can be heard. */
  outputs: {
    main: SignalOutput[];
    /** Every monitor bus gets a pre-fader send, starting at −∞. */
    monitors: Array<{
      bus: number;
      name: string;
      kind: "wedge" | "iem" | "side_fill";
      outputs: SignalOutput[];
      /** Each band's name for this mix, in show order. */
      mixes: Array<{ bandName: string; label: string }>;
    }>;
    /** The reverb its send is switched on for: vocals and drums only. */
    fxSend: SignalFxSend | null;
  };
  /** 8. Which band scenes it is live in, and whether each scene recalls it. */
  scenes: {
    scoped: boolean;
    perBand: Array<{
      fileStem: string;
      bandName: string;
      live: boolean;
      /** That band's name for it, when live. */
      name: string | null;
      /** The scene touches this strip (it changed from the set before, or scoping is off). */
      recalled: boolean;
    }>;
  };
};

const NEVER_PHANTOM = new Set<SlotFamily>(["kick", "snare"]);

/** Live channels (a stereo pair's right socket rides the left's strip). */
function liveChannels(allocation: EventPatchAllocation): PortAssignment[] {
  return allocation.ports
    .filter((port) => port.used && port.strip !== null)
    .sort((a, b) => a.strip! - b.strip!);
}

/** DCA and mute-group numbers out of a strip's tags ("#D3,#D7,#M1"). */
function parseTags(tags: string): { dcas: number[]; mutes: number[] } {
  const dcas: number[] = [];
  const mutes: number[] = [];
  for (const tag of tags.split(",")) {
    const match = /^#([DM])(\d+)$/.exec(tag.trim());
    if (!match) continue;
    (match[1] === "D" ? dcas : mutes).push(Number(match[2]));
  }
  return { dcas, mutes };
}

function dcaName(allocation: EventPatchAllocation, dca: number): string {
  const group = allocation.groups.find((entry) => entry.dca === dca);
  if (group) return group.label;
  if (allocation.melodyDca?.dca === dca) return allocation.melodyDca.name;
  if (allocation.fxDca?.dca === dca) return allocation.fxDca.name;
  return `DCA ${dca}`;
}

function findFader(
  layers: LayerPage[],
  match: (slot: LayerPage["slots"][number]) => boolean,
): FaderSpot | null {
  for (const page of layers) {
    const index = page.slots.findIndex(match);
    if (index !== -1) return { page: page.page, fader: page.positions[index]! };
  }
  return null;
}

const toSignalOutput = (output: StageBoxOutput): SignalOutput => ({
  snake: output.snake,
  output: output.output,
  outputLabel: output.outputLabel,
  feed: output.feed,
});

/** Desk output number (1–16 on AES50 A) → the box output a cable plugs into. */
function boxOutput(outputs: StageBoxOutput[], desk: number): StageBoxOutput | undefined {
  return outputs.find(
    (output) => output.output + (output.snake === "B" ? 8 : 0) === desk,
  );
}

/**
 * Vocal inserts per strip, exactly as the build assigns them: PCORR on the pre
 * insert, DE-S2 on the post insert, leads first, one engine each while slots
 * last. Defaults to the shipped template's engines; pass a house file's own
 * (`StartingFileSummary.fxEngines`) when the show builds on one.
 */
export function vocalInsertsByStrip(
  allocation: Pick<EventPatchAllocation, "ports">,
  engines: readonly RigEngine[] = DEFAULT_TEMPLATE_FX_ENGINES,
): Map<number, SignalInsert[]> {
  const offered = engines.map((engine) => (engine.reserved ? inUse(engine) : engine));
  const { assignments } = planVocalFx(vocalFxCandidates(allocation), offered);
  const byStrip = new Map<number, SignalInsert[]>();
  for (const { strip, pcorrSlot, deesserSlot } of assignments) {
    const inserts: SignalInsert[] = [];
    if (pcorrSlot !== null) inserts.push({ point: "pre", model: PCORR_MODEL, slot: pcorrSlot });
    if (deesserSlot !== null) inserts.push({ point: "post", model: DEESSER_MODEL, slot: deesserSlot });
    byStrip.set(strip, inserts);
  }
  return byStrip;
}

/** The reverb returns on this rig, and the DCA that rides them. */
function fxReturnsOf(
  allocation: EventPatchAllocation,
  rig: SignalRig,
): { buses: number[]; dca: SignalDca; fader: FaderSpot | null } | null {
  const { fxDca } = allocation;
  if (!fxDca) return null;
  const buses = fxDca.buses.filter((bus) => rig.reverbBuses?.includes(bus) ?? true);
  if (buses.length === 0) return null;
  return {
    buses,
    dca: { dca: fxDca.dca, name: fxDca.name },
    fader: findFader(allocation.layers, (slot) => slot.kind === "dca" && slot.dca === fxDca.dca),
  };
}

/** One channel's path through the rig, or null when the row is not live. */
export function channelSignalPath(
  allocation: EventPatchAllocation,
  plan: Pick<PatchPlan, "scopeScenes">,
  rowKey: string,
  rig: SignalRig = {},
): ChannelSignalPath | null {
  const port = liveChannels(allocation).find((entry) => entry.rowKey === rowKey);
  if (!port || port.strip === null) return null;
  const strip = port.strip;

  const perBand = allocation.bandOrder.flatMap((band) => {
    const name = port.bandLabels[band.fileStem];
    if (name === undefined) return [];
    const capture = (port.bandInputTypes[band.fileStem] as RiderInputType | undefined) ?? null;
    return [{ fileStem: band.fileStem, bandName: band.bandName, name, capture }];
  });

  const preset = processingForFamily(port.family);
  const vocalInserts = vocalInsertsByStrip(allocation, rig.fxEngines);
  const vocal = vocalInserts.has(strip);

  const { dcas: dcaNumbers, mutes } = parseTags(port.tags);
  const dcas = dcaNumbers.map((dca) => ({ dca, name: dcaName(allocation, dca) }));
  const fader = findFader(allocation.layers, (slot) => slot.kind === "channel" && slot.strip === strip);
  let riddenFrom: ChannelSignalPath["control"]["riddenFrom"] = null;
  if (!fader) {
    // The DCA that has a fader — Melody before the family's own when compressed.
    for (const dca of [...dcas].reverse()) {
      const spot = findFader(allocation.layers, (slot) => slot.kind === "dca" && slot.dca === dca.dca);
      if (spot) {
        riddenFrom = { ...dca, ...spot };
        break;
      }
    }
  }

  const boxOutputs = stageBoxOutputs(allocation);
  const main = boxOutputs.filter((output) => output.kind === "main").map(toSignalOutput);
  const monitors = allocation.monitors.map((monitor) => ({
    bus: monitor.bus,
    name: monitor.name,
    kind: monitor.kind,
    outputs: monitor.outputs.flatMap((desk) => {
      const output = boxOutput(boxOutputs, desk);
      return output ? [toSignalOutput(output)] : [];
    }),
    mixes: allocation.bandOrder.flatMap((band) => {
      const label = monitor.bandMixes[band.fileStem];
      return label ? [{ bandName: band.bandName, label }] : [];
    }),
  }));
  const sendBus = reverbSendBus(port);
  const returns = fxReturnsOf(allocation, rig);
  const fxSend: SignalFxSend | null =
    sendBus !== null && returns?.buses.includes(sendBus)
      ? { bus: sendBus, kind: isVocalPort(port) ? "vocal" : "drum", dca: returns.dca, fader: returns.fader }
      : null;

  const scoped = plan.scopeScenes ?? true;
  const scenes = allocation.bandOrder.map((band, index) => {
    const previous = index === 0 ? null : allocation.bandOrder[index - 1]!.fileStem;
    const name = port.bandLabels[band.fileStem] ?? null;
    return {
      fileStem: band.fileStem,
      bandName: band.bandName,
      live: name !== null,
      name,
      recalled: scoped ? sceneRecallStrips(allocation, band.fileStem, previous).has(strip) : true,
    };
  });

  return {
    rowKey: port.rowKey,
    label: port.label,
    family: port.family,
    custom: port.custom,
    source: { perBand, di: port.di },
    stageBox: {
      snake: port.snake,
      snakeLabel: SNAKE_SHORT_LABEL[port.snake],
      port: port.port,
      portLabel: portLabel(port.snake, port.port),
      rightPortLabel: port.stereo ? portLabel(port.snake, port.port + 1) : null,
      stereo: port.stereo,
      phantom: port.phantom,
      phantomLocked: NEVER_PHANTOM.has(port.family),
      daisyChained: port.snake === "B",
    },
    link: {
      aes50: aes50Label(port.snake, port.port),
      aes50Right: port.stereo ? aes50Label(port.snake, port.port + 1) : null,
    },
    strip: { strip, name: port.label, color: portWingColor(port) },
    processing: {
      highPass: { on: preset.filter.lc, hz: preset.filter.lcf },
      gate: { on: preset.gate.on, threshold: preset.gate.thr },
      compressor: { on: preset.dyn.on, threshold: preset.dyn.thr, ratio: preset.dyn.ratio },
      eq: { on: preset.eq.on },
      inserts: vocalInserts.get(strip) ?? [],
      vocal,
      complete:
        !vocal ||
        (vocalInserts.get(strip)?.length ?? 0) ===
          Number(port.vocalFx?.pitchCorrection ?? true) + Number(port.vocalFx?.deEsser ?? true),
    },
    control: { dcas, muteGroups: mutes, fader, riddenFrom },
    outputs: { main, monitors, fxSend },
    scenes: { scoped, perBand: scenes },
  };
}

export type NightSignalOverview = {
  /** Live inputs (a stereo pair counts once) and how many are DI. */
  sources: { inputs: number; di: number; stereo: number; bands: number };
  snakes: Array<{
    snake: SnakeId;
    label: string;
    /** "A.1–16", "A.17–32". */
    range: string;
    socketsUsed: number;
    capacity: number;
    daisyChained: boolean;
  }>;
  desk: {
    channels: number;
    dcas: SignalDca[];
    /** USER1 faders in use (USB music included). */
    faders: number;
    pages: number;
  };
  outputs: {
    main: SignalOutput[];
    monitors: Array<{ bus: number; name: string; kind: "wedge" | "iem" | "side_fill"; outputs: SignalOutput[] }>;
    fxReturns: { buses: number[]; dca: SignalDca; fader: FaderSpot | null } | null;
  };
  /** Fixed rig furniture that never touches the stage boxes. */
  furniture: {
    /** `localInput` is null when a house file feeds it from somewhere other than the desk's own jacks. */
    talkback: { strip: number; localInput: number | null };
    usbMusic: { channel: number; aux: number; fader: FaderSpot | null };
  };
  scenes: { count: number; scoped: boolean; bands: string[] };
  /** Live channels, for a picker (strip order). */
  channels: Array<{ rowKey: string; strip: number; label: string; color: number; groupId: PortAssignment["groupId"] }>;
};

/** The night's rig as one picture: stage → snakes → desk → mains, monitors and FX. */
export function nightSignalOverview(
  allocation: EventPatchAllocation,
  plan: Pick<PatchPlan, "scopeScenes">,
  rig: SignalRig = {},
): NightSignalOverview {
  const channels = liveChannels(allocation);
  const boxOutputs = stageBoxOutputs(allocation);
  const usedDcas = new Set(channels.flatMap((port) => parseTags(port.tags).dcas));
  const dcas = [...usedDcas]
    .sort((a, b) => a - b)
    .map((dca) => ({ dca, name: dcaName(allocation, dca) }));
  const returns = fxReturnsOf(allocation, rig);
  const fed = new Set(channels.map(reverbSendBus));
  const fxBuses = returns?.buses.filter((bus) => fed.has(bus)) ?? [];
  const talkback = rig.talkback ?? { strip: Number(TALKBACK_STRIP), localInput: TALKBACK_LOCAL_INPUT };

  return {
    sources: {
      inputs: channels.length,
      di: channels.filter((port) => port.di).length,
      stereo: channels.filter((port) => port.stereo).length,
      bands: allocation.bandOrder.length,
    },
    snakes: allocation.snakes.map((snake) => ({
      snake,
      label: SNAKE_SHORT_LABEL[snake],
      range: `${aes50Label(snake, 1)}–${aes50Label(snake, BOX_CAPACITY).split(".")[1]}`,
      socketsUsed: allocation.ports.filter((port) => port.snake === snake && port.used).length,
      capacity: BOX_CAPACITY,
      daisyChained: snake === "B",
    })),
    desk: {
      channels: channels.length,
      dcas,
      faders: allocation.layers.reduce((count, page) => count + page.slots.length, 0),
      pages: allocation.layers.length,
    },
    outputs: {
      main: boxOutputs.filter((output) => output.kind === "main").map(toSignalOutput),
      monitors: allocation.monitors.map((monitor) => ({
        bus: monitor.bus,
        name: monitor.name,
        kind: monitor.kind,
        outputs: monitor.outputs.flatMap((desk) => {
          const output = boxOutput(boxOutputs, desk);
          return output ? [toSignalOutput(output)] : [];
        }),
      })),
      fxReturns: returns && fxBuses.length > 0 ? { ...returns, buses: fxBuses } : null,
    },
    furniture: {
      talkback: { strip: talkback.strip, localInput: talkback.localInput ?? null },
      usbMusic: {
        channel: USB_MUSIC_CHANNEL,
        aux: Number(USB_MUSIC_AUX),
        fader: findFader(allocation.layers, (slot) => slot.kind === "usb"),
      },
    },
    scenes: {
      count: allocation.bandOrder.length + 1,
      scoped: plan.scopeScenes ?? true,
      bands: allocation.bandOrder.map((band) => band.bandName),
    },
    channels: channels.map((port) => ({
      rowKey: port.rowKey,
      strip: port.strip!,
      label: port.label,
      color: portWingColor(port),
      groupId: port.groupId,
    })),
  };
}
