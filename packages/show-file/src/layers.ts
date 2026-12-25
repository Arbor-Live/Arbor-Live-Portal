import type { DeskGroup } from "./groups";
import { MELODY_FAMILIES, groupLayoutFor } from "./groups";
import type { RiderSourceFamily } from "@arbor/rider-document";
import type { FaderRef, FaderSetup, SlotFamily } from "./types";

/**
 * A fader-bank page for the desk surface. The WING Compact's USER layer shows
 * 12 faders at a time; a page is one screenful, and a bank holds two pages.
 */
export type LayerPage = {
  /** Page name, e.g. "Vocals", "Drums", "Melody", "Tracks". */
  name: string;
  /** 1-based page number across the surface. */
  page: number;
  /** Where the page sits in the scheme. */
  kind: "group" | "overflow";
  /** Fader slots on this page, in fader order. */
  slots: LayerSlot[];
  /** 1-based fader each slot sits on (page 1 reserves fader 12 for USB). */
  positions: number[];
};

export type LayerSlot =
  /** `ref` is the group id, or "fx" / "melody" for the reserved DCAs. */
  | { kind: "dca"; name: string; dca: number; ref: string }
  /** `key` is the night row key, so a custom layout can name it. */
  | { kind: "channel"; name: string; strip: number; family: SlotFamily; key: string }
  /** Walk-in music: USB 1/2 stereo in, reserved on the last USER1 fader. */
  | { kind: "usb"; name: string; stereo: true };

/** Faders the WING Compact USER layer shows at once. */
export const WING_COMPACT_FADERS = 12;

/** Slots in the USER bank (two 12-fader pages). */
export const USER_LAYER_SLOTS = WING_COMPACT_FADERS * 2;

/** The fader reserved for USB 1/2 walk-in music (last fader of the first page). */
export const USB_MUSIC_SLOT = WING_COMPACT_FADERS;

export type LayerInput = {
  /** Night row key (`PortAssignment.rowKey`). */
  key: string;
  name: string;
  strip: number;
  family: SlotFamily;
  group?: DeskGroup;
};

/**
 * Whether the melodic frontline must compress into one Melody DCA to keep the
 * whole show on page 1. Shared with the allocator so the DCA tags and the page
 * layout always agree — the compressed Melody DCA has to actually own the
 * melodic channels, or its fader would only ride whichever family sits on that
 * slot.
 *
 * Costs on page 1 (11 usable faders, fader 12 is USB music): the vocals (DCA +
 * channels), the drums (one DCA), the compressed tracks/utility DCAs, and the
 * melodic groups either exploded (DCA + channels each) or as one Melody DCA.
 */
export function melodyNeedsCompression(args: {
  groups: DeskGroup[];
  channels: LayerInput[];
}): boolean {
  const channelsIn = (family: RiderSourceFamily) =>
    args.channels.filter((channel) => channel.group?.id === family);
  const vocalChannels = channelsIn("vocals").length;
  const drumChannels = channelsIn("drums").length;

  // Vocals: DCA (when >1) + every channel.
  let used = vocalChannels > 0 ? vocalChannels + (vocalChannels > 1 ? 1 : 0) : 0;
  // FX DCA sits on the vocal page.
  if (vocalChannels > 0) used += 1;
  // Drums: one DCA when >1, else the single channel.
  used += drumChannels > 0 ? (drumChannels > 1 ? 1 : drumChannels) : 0;
  // Tracks/utility: one DCA each when present.
  used += args.groups.filter(
    (group) =>
      (group.id === "playback" || group.id === "utility") &&
      channelsIn(group.id).length > 0,
  ).length;

  const melodyGroups = args.groups.filter((group) =>
    MELODY_FAMILIES.includes(group.id),
  );
  const exploded = melodyGroups.reduce((count, group) => {
    const members = channelsIn(group.id).length;
    return count + (members > 0 ? members + (members > 1 ? 1 : 0) : 0);
  }, 0);
  const melodicPresent = melodyGroups.some(
    (group) => channelsIn(group.id).length > 0,
  );
  const compressed = melodicPresent ? 1 : 0;

  const pageOneRoom = USB_MUSIC_SLOT - 1;
  return used + exploded > pageOneRoom && used + compressed <= pageOneRoom;
}

/**
 * Build the USER1 pages for the night.
 *
 * Priority, highest first:
 *  1. Vocals — always exploded (DCA + every vocal channel); pages as needed.
 *  2. Drums — always one collapsed DCA.
 *  3. Melodic groups (guitar/bass/keys/strings/winds/perc) — each gets its own
 *     DCA-and-members page while faders remain; once they run out, whatever is
 *     left collapses into a single **Melody** DCA.
 *  4. Tracks and utility — their own DCA page (kept out of Melody).
 *  5. Reserved: USB 1/2 music on fader 12 of the first page.
 *
 * Anything past the USER bank is returned as overflow (still patched and named).
 * Melodic channels folded under the Melody DCA are not overflow — the DCA is
 * how they are reached.
 */
export function buildLayerPages(args: {
  groups: DeskGroup[];
  channels: LayerInput[];
  /** The vocal FX DCA, when the desk has vocal FX returns. */
  fxDca?: { name: string; dca: number } | null;
  /** The Melody DCA, present only when the melodic frontline is compressed. */
  melodyDca?: { name: string; dca: number } | null;
  /** The crew's fader setup; absent means the smart layout below. */
  layout?: FaderSetup;
}): { pages: LayerPage[]; overflow: LayerSlot[] } {
  const groupsById = new Map(args.groups.map((group) => [group.id, group]));
  const channelsIn = (id: RiderSourceFamily) =>
    args.channels.filter((channel) => channel.group?.id === id);
  const dcaSlot = (group: DeskGroup): LayerSlot => ({
    kind: "dca",
    name: group.label,
    dca: group.dca,
    ref: group.id,
  });
  const channelSlots = (inputs: LayerInput[]): LayerSlot[] =>
    inputs.map((input) => ({
      kind: "channel" as const,
      name: input.name,
      strip: input.strip,
      family: input.family,
      key: input.key,
    }));
  const fxSlot = (): LayerSlot | null =>
    args.fxDca ? { kind: "dca", name: args.fxDca.name, dca: args.fxDca.dca, ref: "fx" } : null;
  const melodySlot = (): LayerSlot | null =>
    args.melodyDca
      ? { kind: "dca", name: args.melodyDca.name, dca: args.melodyDca.dca, ref: "melody" }
      : null;

  const preset = args.layout?.custom ? "custom" : (args.layout?.preset ?? "smart");
  if (preset !== "smart") {
    const flat = presetSlots(preset, args.layout?.custom ?? [], {
      groups: args.groups,
      channels: [...args.channels].sort((a, b) => a.strip - b.strip),
      channelsIn,
      dcaSlot,
      channelSlots,
      fxSlot,
      melodySlot,
    });
    return layOut(flat, preset === "custom" ? "Custom" : FADER_PRESET_LABEL[preset]);
  }

  const queue: Array<{ name: string; slots: LayerSlot[] }> = [];

  // 1) Vocals: DCA + the Vox FX DCA + every vocal, paged as needed (top
  //    priority). A lone vocal needs no channel DCA, but the FX DCA still sits
  //    with it — it rides the reverb returns, not the mic.
  const vocals = groupsById.get("vocals");
  const vocalChannels = channelsIn("vocals");
  if (vocals && vocalChannels.length > 0) {
    const lead: LayerSlot[] = [];
    if (vocalChannels.length > 1) lead.push(dcaSlot(vocals));
    const fx = fxSlot();
    if (fx) lead.push(fx);
    queue.push({ name: "Vocals", slots: [...lead, ...channelSlots(vocalChannels)] });
  }

  // 2) Drums: one collapsed DCA (the kit is handled as one); a lone drum mono
  //    is just the channel.
  const drums = groupsById.get("drums");
  const drumChannels = channelsIn("drums");
  if (drums && drumChannels.length > 1) {
    queue.push({ name: "Drums", slots: [dcaSlot(drums)] });
  } else if (drumChannels.length === 1) {
    queue.push({ name: "Drums", slots: channelSlots(drumChannels) });
  }

  // 3) Melodic groups: every channel wants a fader, but only if the whole desk
  //    still fits PAGE 1. The point of USER1 is a one-screen layout, so we
  //    compress rather than spill: if the drum/track/utility groups plus every
  //    melodic channel will not fit the first page, the melodic frontline folds
  //    into a single Melody DCA.
  const melodyGroups = args.groups.filter((group) =>
    MELODY_FAMILIES.includes(group.id),
  );
  const melodyMembers = melodyGroups.flatMap((group) => channelsIn(group.id));
  const otherGroups = args.groups.filter(
    (group) => group.id === "playback" || group.id === "utility",
  );

  // The allocator decides compression (so the DCA tags agree); layers just
  // lays it out. Its melody DCA is null when we are not compressing.
  const compress = melodyMembers.length > 0 && Boolean(args.melodyDca);

  if (compress) {
    queue.push({ name: "Melody", slots: [melodySlot()!] });
    // The melodic channels are not given faders here — they are still patched
    // and named on the desk, and ridden from the Melody DCA.
  } else {
    for (const group of melodyGroups) {
      const members = channelsIn(group.id);
      if (members.length === 0) continue;
      // A DCA over a single channel is a wasted fader — show just the channel.
      const lead: LayerSlot[] = members.length > 1 ? [dcaSlot(group)] : [];
      queue.push({ name: group.label, slots: [...lead, ...channelSlots(members)] });
    }
  }

  // 4) Tracks and utility keep their own collapsed DCA (they are cued as a unit,
  //    not ridden like the band); a single-channel group is just the channel.
  for (const group of otherGroups) {
    const members = channelsIn(group.id);
    if (members.length === 0) continue;
    queue.push({
      name: group.label,
      slots: members.length > 1 ? [dcaSlot(group)] : channelSlots(members),
    });
  }

  return layOut(
    queue.flatMap((entry) => entry.slots),
    queue[0]?.name ?? "USER1",
  );
}

/**
 * Lay slots into fader positions 1..N, skipping fader 12 for USB 1/2. Slots
 * flow straight through the reserved fader — a group does not backfill around
 * it, so page 1 reads 1–11, then the USB strip, then page 2 continues. Empty
 * entries (`null`) keep their fader blank on purpose.
 */
function layOut(
  flat: Array<LayerSlot | null>,
  firstPageName: string,
): { pages: LayerPage[]; overflow: LayerSlot[] } {
  const placed: Array<LayerSlot | null | undefined> = [];
  let cursor = 0;
  for (let slot = 1; slot <= USER_LAYER_SLOTS; slot++) {
    if (slot === USB_MUSIC_SLOT) {
      placed.push({ kind: "usb", name: "USB 1/2", stereo: true });
      continue;
    }
    placed.push(cursor < flat.length ? flat[cursor++] : undefined);
  }
  const overflow = flat.slice(cursor).filter((slot): slot is LayerSlot => slot !== null);

  // A page is a fixed 12-fader window; each slot carries its fader number so the
  // USB strip stays pinned to fader 12 rather than sliding up.
  const pages: LayerPage[] = [];
  for (let page = 0; page < USER_LAYER_SLOTS / WING_COMPACT_FADERS; page++) {
    const window = placed.slice(
      page * WING_COMPACT_FADERS,
      (page + 1) * WING_COMPACT_FADERS,
    );
    const entries = window.flatMap((slot, index) =>
      slot ? [{ slot, fader: index + 1 }] : [],
    );
    if (entries.length === 0) continue;
    pages.push({
      name: page === 0 ? firstPageName : "USER1",
      page: page + 1,
      kind: "group",
      slots: entries.map((entry) => entry.slot),
      positions: entries.map((entry) => entry.fader),
    });
  }

  return { pages, overflow };
}

/** The fader setups a crew can pick, by what a newbie would call them. */
export const FADER_PRESETS = ["smart", "dcas", "channels"] as const;

export const FADER_PRESET_LABEL: Record<(typeof FADER_PRESETS)[number], string> = {
  smart: "Smart",
  dcas: "DCAs only",
  channels: "Every channel",
};

/** One sentence each, for the picker. */
export const FADER_PRESET_HINT: Record<(typeof FADER_PRESETS)[number], string> = {
  smart:
    "Every vocal on its own fader, the kit on one DCA, the band by group while there's room. Best for most nights.",
  dcas:
    "One fader per group (Vocals, Drums, Guitars …). Fewest faders to watch — good for a first show on the desk.",
  channels:
    "Every channel on its own fader in channel order, DCAs after. Most control, most faders.",
};

function presetSlots(
  preset: "dcas" | "channels" | "custom",
  custom: FaderRef[],
  ctx: {
    groups: DeskGroup[];
    channels: LayerInput[];
    channelsIn: (id: RiderSourceFamily) => LayerInput[];
    dcaSlot: (group: DeskGroup) => LayerSlot;
    channelSlots: (inputs: LayerInput[]) => LayerSlot[];
    fxSlot: () => LayerSlot | null;
    melodySlot: () => LayerSlot | null;
  },
): Array<LayerSlot | null> {
  const groupSlots = (): LayerSlot[] =>
    ctx.groups.flatMap((group) => {
      const members = ctx.channelsIn(group.id);
      if (members.length === 0) return [];
      // A DCA over one channel is a wasted fader — give the channel instead.
      const slots = members.length > 1 ? [ctx.dcaSlot(group)] : ctx.channelSlots(members);
      if (group.id === "vocals") {
        const fx = ctx.fxSlot();
        if (fx) slots.push(fx);
      }
      return slots;
    });

  if (preset === "dcas") return groupSlots();
  if (preset === "channels") {
    const dcas = ctx.groups
      .filter((group) => ctx.channelsIn(group.id).length > 1)
      .map((group) => ctx.dcaSlot(group));
    const fx = ctx.fxSlot();
    return [...ctx.channelSlots(ctx.channels), ...dcas, ...(fx ? [fx] : [])];
  }

  // Custom: the crew's own order. A ref that no longer exists (a channel taken
  // off, a group gone) leaves its fader blank rather than shifting the rest.
  const byKey = new Map(ctx.channels.map((input) => [input.key, input]));
  const byGroup = new Map(ctx.groups.map((group) => [group.id as string, group]));
  return custom.slice(0, USER_LAYER_SLOTS - 1).map((ref) => {
    if (ref.kind === "channel") {
      const input = byKey.get(ref.key);
      return input ? ctx.channelSlots([input])[0]! : null;
    }
    if (ref.kind === "dca") {
      if (ref.group === "fx") return ctx.fxSlot();
      if (ref.group === "melody") return ctx.melodySlot();
      const group = byGroup.get(ref.group);
      return group ? ctx.dcaSlot(group) : null;
    }
    return null;
  });
}

/**
 * The faders as a custom layout, 23 entries for faders 1–11 and 13–24 (12 is
 * USB). Starting "Customise" from what is on screen means nothing jumps.
 */
export function faderRefsFromPages(pages: LayerPage[]): FaderRef[] {
  const refs: FaderRef[] = Array.from({ length: USER_LAYER_SLOTS - 1 }, () => ({ kind: "empty" }));
  for (const page of pages) {
    page.slots.forEach((slot, index) => {
      const fader = (page.page - 1) * WING_COMPACT_FADERS + page.positions[index]!;
      if (fader === USB_MUSIC_SLOT) return;
      const at = faderToCustomIndex(fader);
      if (slot.kind === "channel") refs[at] = { kind: "channel", key: slot.key };
      else if (slot.kind === "dca") refs[at] = { kind: "dca", group: slot.ref };
    });
  }
  return refs;
}

/** Custom-layout index for a fader number (1–24, never 12). */
export function faderToCustomIndex(fader: number): number {
  return fader < USB_MUSIC_SLOT ? fader - 1 : fader - 2;
}

/** Fader number (1–24) for a custom-layout index. */
export function customIndexToFader(index: number): number {
  return index < USB_MUSIC_SLOT - 1 ? index + 1 : index + 2;
}
