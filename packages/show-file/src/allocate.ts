import type { RiderInputChannel, RiderSourceFamily } from "@arbor/rider-document";
import { displayLabel, familyForInput } from "./family";
import {
  MELODY_FAMILIES,
  VOCAL_FX_BUSES,
  deskGroupsForFamilies,
  melodyDcaFor,
  sourceFamilyFor,
  tagsForGroup,
  vocalFxDcaFor,
  type DeskGroup,
} from "./groups";
import { buildLayerPages, melodyNeedsCompression } from "./layers";
import { planMonitors, type MonitorBus } from "./monitors";
import {
  BOX_CAPACITY,
  MAIN_OUTPUTS,
  OUTPUTS_PER_BOX,
  SNAKE_SHORT_LABEL,
  portLabel,
  stripFor,
} from "./slots";
import type {
  CustomInput,
  EventPatchAllocation,
  MonitorAssignment,
  PatchEditField,
  PatchPlan,
  PatchRowEdit,
  PortAssignment,
  RemovedRow,
  ShowBandInput,
  SlotFamily,
  SnakeId,
} from "./types";
import { DEFAULT_VOCAL_FX, isVocalPort } from "./fx-plan";

type Classified = {
  input: RiderInputChannel;
  family: SlotFamily;
};

/** Families that never get 48V, whatever a rider or an edit asks for. */
const NEVER_PHANTOM: ReadonlySet<SlotFamily> = new Set(["kick", "snare"]);

/** WING channel and socket names hold 16 characters. */
export const MAX_DESK_NAME = 16;

/** Night row key for a crew write-in. */
export function customRowKey(id: string): string {
  return `custom:${id}`;
}

type BandInputs = Map<string, Classified[]>;

export const DEFAULT_PATCH_PLAN: PatchPlan = { secondSnake: false };

/**
 * Night-stable snake, packed in the rider's own channel order.
 *
 * The rider already says what goes where and at what width; we honour that
 * rather than imposing a layout. Rows are the union across the bill, in each
 * band's channel order. A row takes a single socket, or the next legal stereo
 * pair (adjacent, starting on an odd socket) when the rider flagged it stereo.
 *
 * Groups are derived from the sources actually present — one vocal gets no
 * Vocals DCA, a playback-heavy set gets a Tracks DCA — and only supply the DCA
 * tag; they never decide placement. The two hard rules are: 48V only ever
 * reaches overheads, and stereo pairs stay adjacent.
 */
export function allocateEventPatch(
  bands: ShowBandInput[],
  plan: PatchPlan = DEFAULT_PATCH_PLAN,
): EventPatchAllocation {
  const warnings: string[] = [];
  const orderedBands = sortBandsForShow(bands);

  const edits = plan.edits ?? {};
  const rowEdits = new Map((edits.rows ?? []).map((edit) => [edit.key, edit]));

  const byBand: BandInputs = new Map();
  for (const band of orderedBands) {
    const classified: Classified[] = [];
    for (const input of band.inputs) {
      if (!input.sourceKey) {
        warnings.push(
          `${band.bandName}: "${input.source || `Ch ${input.channel}`}" has no sourceKey — grouped by name.`,
        );
      }
      classified.push({ input, family: familyForInput(input) });
    }
    // Rider order, not family order: channel number first, then id for stability.
    classified.sort(
      (a, b) => a.input.channel - b.input.channel || a.input.id.localeCompare(b.input.id),
    );
    byBand.set(band.fileStem, classified);
  }

  const snakes: SnakeId[] = plan.secondSnake ? ["A", "B"] : ["A"];

  // The riders' rows plus the crew's write-ins, with hand edits applied. A
  // dropped row leaves the patch but is reported, so it can be put back.
  const removed: RemovedRow[] = [];
  const nightRowList: NightRow[] = [];
  for (const row of sortByFamily([
    ...nightRows(orderedBands, byBand),
    ...customNightRows(edits.custom ?? [], orderedBands, warnings),
  ])) {
    const edit = rowEdits.get(row.key);
    if (edit?.removed) {
      removed.push({ key: row.key, name: row.name, bands: [...row.perBand.keys()] });
      continue;
    }
    nightRowList.push(edit ? withEdit(row, edit, warnings) : row);
  }

  // Which desk groups exist tonight: the families the rows actually carry,
  // counting a hand-moved row where it was moved to.
  const groups = deskGroupsForFamilies(nightRowList.map((row) => row.sourceFamily));
  const groupById = new Map(groups.map((group) => [group.id, group]));

  // One box is on offer when the bill seats on it, breaking stereo rows to mono
  // if that is what it takes (never the overheads). With one snake chosen, those
  // rows patch mono; a second snake keeps every pair the riders asked for.
  const monoToFit = monoRowsToFitOneBox(nightRowList);
  const fitsOneBox = monoToFit !== null;
  const breakToMono = !plan.secondSnake && monoToFit ? monoToFit : [];
  const rows = nightRowList.map((row) =>
    breakToMono.includes(row) ? { ...row, stereo: false } : row,
  );
  if (breakToMono.length > 0) {
    warnings.push(
      `${breakToMono.map((row) => row.name).join(", ")} patched mono to fit one stage box — turn on the second snake to keep it stereo.`,
    );
  }

  // Pinned rows take their sockets first; everything else packs around them,
  // in order — box A fills first, then the next box picks up where it left off.
  const perSnake = new Map<SnakeId, PlacedRow[]>();
  const placers = new Map<SnakeId, BoxPlacer>();
  for (const snake of snakes) {
    perSnake.set(snake, []);
    placers.set(snake, new BoxPlacer(snake));
  }
  const flowing: NightRow[] = [];
  for (const row of rows) {
    if (!row.pin) {
      flowing.push(row);
      continue;
    }
    const placer = placers.get(row.pin.snake);
    if (!placer) {
      warnings.push(
        `${row.name} is pinned to ${SNAKE_SHORT_LABEL[row.pin.snake]}, which is not out tonight — placed automatically.`,
      );
      flowing.push(row);
      continue;
    }
    const placed = placer.pin(row, row.pin.port);
    if (!placed) {
      warnings.push(
        `${row.name} could not take socket ${portLabel(row.pin.snake, row.pin.port)} (already taken) — placed automatically.`,
      );
      flowing.push(row);
      continue;
    }
    if (row.stereo && !placed.stereo) {
      warnings.push(
        `${row.name} runs mono on socket ${portLabel(row.pin.snake, row.pin.port)} — a stereo pair needs an odd socket with its neighbour free.`,
      );
    }
    perSnake.get(row.pin.snake)!.push(placed);
  }

  let cursor = 0;
  let collapsed = 0;
  for (const snake of snakes) {
    const box = placers.get(snake)!;
    const taken = perSnake.get(snake)!;
    while (cursor < flowing.length) {
      const row = flowing[cursor]!;
      // Only the last box breaks a stereo row to mono; an earlier one hands it
      // on, so a free pair down the chain is used before anything collapses.
      const placed = box.place(row, { collapse: snake === snakes[snakes.length - 1] });
      if (!placed) {
        // This box is full. A later box can take the row; the last one cannot.
        if (snake === snakes[snakes.length - 1]) {
          warnings.push(
            `${SNAKE_SHORT_LABEL[snake]} full: could not place "${row.name}".`,
          );
          cursor += 1;
          continue;
        }
        break;
      }
      if (row.stereo && !placed.stereo) collapsed += 1;
      taken.push(placed);
      cursor += 1;
    }
  }

  if (collapsed > 0) {
    warnings.push(
      `${collapsed} stereo row(s) had no legal pair left — patched as mono.`,
    );
  }

  if (!fitsOneBox && !plan.secondSnake) {
    warnings.push(
      "This bill needs more than one stage box — drop an input or turn on the second snake.",
    );
  }

  // Reserved DCAs take the first slots after the bill's family groups, so they
  // can never collide with a family DCA however many families are present.
  const familySlots = groups.map((group) => group.dca);
  const fxDca = vocalFxDcaFor([...VOCAL_FX_BUSES], familySlots);
  const reservedSlots = [...familySlots, ...(fxDca ? [fxDca.dca] : [])];

  const ports: PortAssignment[] = [];
  for (const snake of snakes) {
    ports.push(...buildPorts(snake, perSnake.get(snake)!, groupById));
  }

  // The vocal chain each live vocal gets: on unless the crew switched an
  // effect off for that row in the FX view.
  const vocalFxByKey = new Map((plan.fx?.vocals ?? []).map((entry) => [entry.key, entry]));
  for (const port of ports) {
    if (!isVocalPort(port)) continue;
    const choice = vocalFxByKey.get(port.rowKey);
    port.vocalFx = {
      pitchCorrection: choice?.pitchCorrection ?? DEFAULT_VOCAL_FX.pitchCorrection,
      deEsser: choice?.deEsser ?? DEFAULT_VOCAL_FX.deEsser,
    };
  }

  // Decide whether the melodic frontline compresses into one Melody DCA. This
  // must happen before tags are read, so the compressed channels actually carry
  // the Melody DCA tag rather than their own family's.
  const usedChannels = ports
    .filter((port) => port.used && port.strip !== null)
    .sort((a, b) => (a.strip ?? 0) - (b.strip ?? 0));
  const layerInputs = usedChannels.map((port) => ({
    key: port.rowKey,
    name: port.label,
    strip: port.strip!,
    family: port.family,
    group: groupById.get(port.groupId),
  }));
  const compressMelody =
    melodyNeedsCompression({ groups, channels: layerInputs });
  const melodyDca = compressMelody ? melodyDcaFor(reservedSlots) : null;

  if (melodyDca) {
    // Add the Melody DCA to the melodic channels so its fader rides them all,
    // keeping their own family DCA (Guitar, Brass & winds …) and mute groups —
    // otherwise those DCAs are named on the desk but ride nothing.
    const melodyFamilies = new Set(MELODY_FAMILIES);
    for (const port of usedChannels) {
      const group = groupById.get(port.groupId);
      if (group && melodyFamilies.has(group.id)) {
        port.tags = [`#D${group.dca}`, `#D${melodyDca.dca}`, ...group.muteGroups.map((m) => `#M${m}`)].join(",");
      }
    }
  }

  // Desk pages: vocals exploded, drums collapsed, melodic groups while they fit
  // (else one Melody DCA), tracks/utility separate, USB music pinned to fader 12.
  // Melodic channels folded under the Melody DCA are by design, not overflow.
  const { pages: layers, overflow } = buildLayerPages({
    groups,
    fxDca,
    melodyDca,
    channels: layerInputs,
    layout: plan.faders,
  });

  const pastFaders = overflow.filter((slot) => slot.kind !== "dca").map((slot) => slot.name);
  if (pastFaders.length > 0) {
    warnings.push(
      `${pastFaders.length} input(s) past the USER1 layer: ${pastFaders.join(", ")}. Still patched and named on the desk.`,
    );
  }

  const monitorPlan = planMonitors(orderedBands);
  warnings.push(...monitorPlan.warnings);
  const monitors = monitorOutputs(monitorPlan.buses, snakes, warnings);

  return {
    ports,
    removed,
    warnings,
    bandOrder: orderedBands.map((b) => ({ bandName: b.bandName, fileStem: b.fileStem })),
    snakes,
    groups,
    fxDca,
    melodyDca,
    layers,
    fitsOneBox,
    monoToFit: (monoToFit ?? []).map((row) => row.name),
    monitors,
  };
}

/**
 * Stage-box outputs for the monitor buses. Box A's outputs 7/8 always carry the
 * main L/R; monitors take the remaining outputs in bus order — one per wedge, an
 * adjacent pair on the same box per IEM. Each SD16 has 8 outputs, so the second
 * snake adds A.9–16.
 */
function monitorOutputs(
  buses: MonitorBus[],
  snakes: SnakeId[],
  warnings: string[],
): MonitorAssignment[] {
  const free = new Set<number>();
  for (let output = 1; output <= OUTPUTS_PER_BOX * snakes.length; output++) {
    if (!(MAIN_OUTPUTS as readonly number[]).includes(output)) free.add(output);
  }
  const assigned: MonitorAssignment[] = [];
  const unrouted: string[] = [];
  for (const bus of buses) {
    const width = bus.stereo ? 2 : 1;
    const start = [...free]
      .sort((a, b) => a - b)
      .find((output) => {
        const last = output + width - 1;
        const sameBox =
          Math.ceil(output / OUTPUTS_PER_BOX) === Math.ceil(last / OUTPUTS_PER_BOX);
        return sameBox && Array.from({ length: width }, (_, i) => output + i).every((o) => free.has(o));
      });
    if (start === undefined) {
      assigned.push({ ...bus, outputs: [] });
      unrouted.push(bus.name);
      continue;
    }
    const outputs = Array.from({ length: width }, (_, index) => start + index);
    for (const output of outputs) free.delete(output);
    assigned.push({ ...bus, outputs });
  }
  if (unrouted.length > 0) {
    warnings.push(
      `No stage-box output left for ${unrouted.join(", ")} — the bus is built but not patched out${snakes.length === 1 ? "; the second snake adds 8 outputs" : ""}.`,
    );
  }
  return assigned;
}

/**
 * The night's rows: the union across the bill, in the order the bands wrote
 * them. Rows merge by identity, not array position — bands list different
 * inputs, so "channel 5" is a different thing on each. A row is stereo if any
 * band using that identity flagged it stereo.
 */
type NightRow = {
  name: string;
  family: SlotFamily;
  stereo: boolean;
  /** Stable merge key (sourceKey + instance, else the normalized name). */
  key: string;
  /** Band fileStem → that band's channel for this row, for per-band views. */
  perBand: Map<string, Classified>;
  /** Desk group the row rolls up into. */
  sourceFamily: RiderSourceFamily;
  /** A crew write-in, not a rider channel. */
  custom: boolean;
  /** 48V asked for (before the kick/snare rule). */
  phantom: boolean;
  /** DI capture when no band plays the row (a write-in nobody is on yet). */
  di: boolean;
  /** Socket a hand edit pinned this row to. */
  pin?: { snake: SnakeId; port: number };
  /** An edit insisted on this width: one box must not break it to mono. */
  stereoLocked?: boolean;
  color?: number;
  edited: PatchEditField[];
};

function nightRows(
  orderedBands: ShowBandInput[],
  byBand: BandInputs,
): NightRow[] {
  const rows: NightRow[] = [];
  const byKey = new Map<string, NightRow>();

  for (const band of orderedBands) {
    // How many of each role we have already seen *in this band*. A mapped input
    // is identified by role plus its position among that role, so the bands'
    // free-text names never split a shared channel: an opener's "BV" and a
    // headliner's "Backing vocal" are the same first backing vocal.
    const seenPerKey = new Map<string, number>();
    for (const item of byBand.get(band.fileStem) ?? []) {
      const key = rowKey(item, seenPerKey);
      let row = byKey.get(key);
      if (!row) {
        row = {
          name: item.input.source?.trim() || displayLabel(item.input),
          family: item.family,
          stereo: false,
          key,
          perBand: new Map(),
          sourceFamily: sourceFamilyFor(item.input),
          custom: false,
          phantom: item.family === "oh",
          di: false,
          edited: [],
        };
        byKey.set(key, row);
        rows.push(row);
      }
      row.perBand.set(band.fileStem, item);
      if (item.input.stereo) row.stereo = true;
    }
  }

  return rows;
}

/**
 * Group the night patch by family so voices sit together, the kit sits
 * together, and so on — the faceplate reads like the DCAs. Within a family,
 * rows keep the order the bands wrote them (write-ins after), so Vox 1 stays
 * before Vox 2.
 */
function sortByFamily(rows: NightRow[]): NightRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        FAMILY_RANK[a.row.family] - FAMILY_RANK[b.row.family] ||
        a.index - b.index,
    )
    .map((entry) => entry.row);
}

/**
 * The crew's write-ins as night rows. Each is a synthetic rider channel, so it
 * classifies, groups and colours exactly like one a band wrote.
 */
function customNightRows(
  custom: CustomInput[],
  orderedBands: ShowBandInput[],
  warnings: string[],
): NightRow[] {
  const known = new Set(orderedBands.map((band) => band.fileStem));
  return custom.map((entry) => {
    const name = entry.name.trim().slice(0, MAX_DESK_NAME) || "Write-in";
    const input: RiderInputChannel = {
      id: customRowKey(entry.id),
      channel: 0,
      source: name,
      sourceKey: entry.sourceKey || undefined,
      inputType: entry.di ? "di" : "mic",
      stand: "none",
      phantom: Boolean(entry.phantom),
      providedBy: "arbor",
      stereo: Boolean(entry.stereo),
    };
    const family = familyForInput(input);
    // No list means every set. A list whose bands have all left the bill means
    // none: an openers-only mic must not open up in the headliner's scene.
    const listed = entry.bands?.length ? entry.bands.filter((stem) => known.has(stem)) : null;
    const stems = listed ?? [...known];
    if (stems.length === 0) {
      warnings.push(`${name} was only for bands that are no longer on the bill, so it stays muted. Pick its sets again.`);
    }
    return {
      name,
      family,
      stereo: Boolean(entry.stereo),
      key: customRowKey(entry.id),
      perBand: new Map(stems.map((stem) => [stem, { input, family }])),
      sourceFamily: sourceFamilyFor(input),
      custom: true,
      phantom: entry.phantom ?? family === "oh",
      di: Boolean(entry.di),
      edited: [],
    };
  });
}

/** A night row with the crew's hand edit applied. */
function withEdit(row: NightRow, edit: PatchRowEdit, warnings: string[]): NightRow {
  const next: NightRow = { ...row, edited: [...row.edited] };
  const name = edit.name?.trim().slice(0, MAX_DESK_NAME);
  if (name && name !== row.name) {
    next.name = name;
    next.edited.push("name");
  }
  if (edit.stereo !== undefined) {
    next.stereoLocked = true;
    if (edit.stereo !== row.stereo) {
      next.stereo = edit.stereo;
      next.edited.push("stereo");
    }
  }
  if (edit.phantom !== undefined && edit.phantom !== row.phantom) {
    if (edit.phantom && NEVER_PHANTOM.has(row.family)) {
      warnings.push(`${next.name}: a ${row.family} never gets 48V — left off.`);
    } else {
      next.phantom = edit.phantom;
      next.edited.push("phantom");
    }
  }
  if (edit.group && edit.group !== row.sourceFamily) {
    next.sourceFamily = edit.group;
    next.edited.push("group");
  }
  if (edit.color !== undefined && edit.color >= 1 && edit.color <= 18) {
    next.color = edit.color;
    next.edited.push("color");
  }
  if (edit.snake && edit.port !== undefined) {
    next.pin = { snake: edit.snake, port: edit.port };
    next.edited.push("socket");
  }
  return next;
}

/**
 * Family packing order: voices first (what an engineer rides), then the kit,
 * then the melodic mid, then flexible/overflow. Order matches the DCA and layer
 * rollups so the desk reads consistently.
 */
const FAMILY_RANK: Record<SlotFamily, number> = {
  vox: 0,
  kick: 1,
  snare: 2,
  tom: 3,
  oh: 4,
  bass: 5,
  guitar: 6,
  keys: 7,
  flex: 8,
};

/**
 * Identity of a night row across bands. A mapped source merges by its role plus
 * its instance within the band — the 1st guitar is the 1st guitar however each
 * band spells it, and a second guitar is its own row. Anything unmapped falls
 * back to its normalized name, so an unmapped "Floor tom" stays distinct from
 * "Rack tom". The per-band counter is mutated as a side effect.
 */
function rowKey(item: Classified, seenPerKey: Map<string, number>): string {
  const sourceKey = item.input.sourceKey;
  if (sourceKey) {
    const instance = seenPerKey.get(sourceKey) ?? 0;
    seenPerKey.set(sourceKey, instance + 1);
    return `${sourceKey}#${instance}`;
  }
  const normalized = (item.input.source || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return `name:${normalized}`;
}

/** A row that has found a home on a box. */
type PlacedRow = {
  name: string;
  family: SlotFamily;
  stereo: boolean;
  snake: SnakeId;
  port: number;
  /** The night row this seated, so per-band views can find it. */
  row: NightRow;
};

/**
 * Greedy left-to-right placer for one 16-socket box: mono rows take the next
 * free socket, stereo rows the next free odd-start pair (1-2, 3-4, 5-6 …).
 * A stereo row that finds no pair still gets a free socket, and the caller
 * reports the collapse.
 */
class BoxPlacer {
  private readonly occupied = new Set<number>();
  constructor(private readonly snake: SnakeId) {}

  place(row: NightRow, options: { collapse?: boolean } = {}): PlacedRow | undefined {
    if (row.stereo) {
      // A stereo pair needs two adjacent sockets; A.8's talkback breaks the
      // 7–8 pair, so a stereo row slides to the next legal pair instead.
      const start = this.nextPairStart();
      if (start !== undefined) {
        this.occupied.add(start);
        this.occupied.add(start + 1);
        return this.row(row, start, true);
      }
      if (options.collapse === false) return undefined;
    }
    const single = this.nextSingle();
    if (single === undefined) return undefined;
    this.occupied.add(single);
    return this.row(row, single, false);
  }

  /** Seat a row on one exact socket (a stereo row needs an odd start pair). */
  pin(row: NightRow, port: number): PlacedRow | undefined {
    if (!Number.isInteger(port) || port < 1 || port > BOX_CAPACITY) return undefined;
    if (this.occupied.has(port)) return undefined;
    if (row.stereo) {
      // Pinned where no pair fits (an even socket, a taken neighbour): keep the
      // socket and run mono, so a frozen layout never jumps.
      if (port % 2 === 0 || port + 1 > BOX_CAPACITY || this.occupied.has(port + 1)) {
        this.occupied.add(port);
        return this.row(row, port, false);
      }
      this.occupied.add(port);
      this.occupied.add(port + 1);
      return this.row(row, port, true);
    }
    this.occupied.add(port);
    return this.row(row, port, false);
  }

  private row(row: NightRow, port: number, stereo: boolean): PlacedRow {
    return {
      name: row.name,
      family: row.family,
      stereo,
      snake: this.snake,
      port,
      row,
    };
  }

  private nextPairStart(): number | undefined {
    for (let port = 1; port <= 15; port += 2) {
      if (!this.occupied.has(port) && !this.occupied.has(port + 1)) return port;
    }
    return undefined;
  }

  private nextSingle(): number | undefined {
    for (let port = 1; port <= BOX_CAPACITY; port++) {
      if (!this.occupied.has(port)) return port;
    }
    return undefined;
  }
}

/**
 * The stereo rows one 16-socket box has to break to mono to seat the whole
 * bill — empty when it fits as asked, null when it cannot fit at all. Keys
 * break first, then the latest stereo rows in packing order; the overheads
 * never do.
 */
function monoRowsToFitOneBox(rows: NightRow[]): NightRow[] | null {
  const candidates = rows
    .filter((row) => row.stereo && row.family !== "oh" && !row.stereoLocked)
    .reverse()
    .sort((a, b) => Number(b.family === "keys") - Number(a.family === "keys"));
  for (let count = 0; count <= candidates.length; count++) {
    const mono = candidates.slice(0, count);
    if (seatsOnOneBox(rows, new Set(mono))) return mono;
  }
  return null;
}

/** Whether every row seats on one box, each remaining stereo row on a real pair. */
function seatsOnOneBox(rows: NightRow[], mono: Set<NightRow>): boolean {
  const box = new BoxPlacer("A");
  return rows.every((row) => {
    const stereo = row.stereo && !mono.has(row);
    const placed = box.place(stereo === row.stereo ? row : { ...row, stereo });
    return Boolean(placed) && placed!.stereo === stereo;
  });
}

/**
 * Every socket on one box, occupied or not, with the rows that light it. Strip
 * is the socket's own channel — no nulls, no spares. A stereo pair's right
 * socket mirrors the left (same name, tags, and channel strip).
 */
function buildPorts(
  snake: SnakeId,
  placed: PlacedRow[],
  groupById: Map<RiderSourceFamily, DeskGroup>,
): PortAssignment[] {
  const rowByPort = new Map(placed.map((row) => [row.port, row]));
  // The right socket of each live stereo pair mirrors its left neighbour.
  const stereoRightPorts = new Map(
    placed.filter((row) => row.stereo).map((row) => [row.port + 1, row]),
  );

  const ports: PortAssignment[] = [];
  for (let port = 1; port <= BOX_CAPACITY; port++) {
    const strip = stripFor(snake, port);
    const rightOf = stereoRightPorts.get(port);
    const left = rightOf ? ports.find((p) => p.port === port - 1) : undefined;

    if (left && rightOf) {
      // Right half of a live stereo pair: same input, same strip, mirrored.
      ports.push({ ...left, port, strip: null });
      continue;
    }

    const row = rowByPort.get(port);
    const hasUse = Boolean(row);
    const bandInputTypes = row
      ? Object.fromEntries(
          [...row.row.perBand].map(([fileStem, item]) => [fileStem, item.input.inputType]),
        )
      : {};
    const inputTypes = Object.values(bandInputTypes);
    const diCount = inputTypes.filter((t) => t === "di").length;
    const bandLabels = row
      ? Object.fromEntries(
          [...row.row.perBand].map(([fileStem, item]) => [
            fileStem,
            item.input.source?.trim() || displayLabel(item.input),
          ]),
        )
      : {};
    const bandInstruments = row
      ? Object.fromEntries(
          [...row.row.perBand].map(([fileStem, item]) => [
            fileStem,
            instrumentKey(item.family, item.input.sourceKey),
          ]),
        )
      : {};
    const bandDetailLabels = row
      ? Object.fromEntries(
          [...row.row.perBand].map(([fileStem, item]) => [
            fileStem,
            displayLabel(item.input),
          ]),
        )
      : {};
    // DCA/mute subscription comes from the row's source family, so a rewritten
    // patch still lands in the right DCAs (Vox in Vox DCA, tracks in Tracks DCA).
    const group = row ? groupById.get(row.row.sourceFamily) : undefined;
    const instruments = Object.values(bandInstruments);
    const consistent =
      instruments.length > 0 && instruments.every((key) => key === instruments[0]);

    const night = row?.row;
    // A pinned row that had to fall back did not get its socket.
    const missedPin =
      night?.pin !== undefined && (night.pin.snake !== snake || night.pin.port !== port);
    const edited = (night?.edited ?? []).filter((field) => !(missedPin && field === "socket"));
    ports.push({
      rowKey: night?.key ?? "",
      custom: Boolean(night?.custom),
      edited,
      ...(night?.color !== undefined ? { color: night.color } : {}),
      snake,
      port,
      strip,
      label: row?.name ?? "",
      family: row?.family ?? "flex",
      stereo: Boolean(row?.stereo),
      // 48V reaches overheads, and whatever else the crew switched on — never
      // a kick or snare, whatever a rider asked for.
      phantom: hasUse && Boolean(night?.phantom) && !NEVER_PHANTOM.has(night!.family),
      di:
        hasUse &&
        (inputTypes.length === 0
          ? Boolean(night?.di)
          : diCount >= Math.ceil(inputTypes.length / 2)),
      bandLabels,
      bandInstruments,
      bandDetailLabels,
      bandInputTypes,
      nightSourceKey:
        consistent && instruments[0]?.includes(".") ? instruments[0] : null,
      tags: hasUse ? tagsForGroup(group) : "",
      groupId: group?.id ?? "utility",
      used: hasUse,
    });
  }

  return ports;
}

export function sortBandsForShow(bands: ShowBandInput[]): ShowBandInput[] {
  const roleRank = { support: 0, other: 1, headliner: 2 } as const;
  return [...bands].sort((a, b) => {
    const roleDiff = roleRank[a.role] - roleRank[b.role];
    if (roleDiff !== 0) return roleDiff;
    return a.bandName.localeCompare(b.bandName);
  });
}

/**
 * What counts as “the same thing on stage” across bands.
 * Fixed roles (vox, kick, …) stay the same even when the singer changes;
 * flex uses sourceKey so sax→guitar is a physical move.
 */
export function instrumentKey(family: SlotFamily, sourceKey?: string): string {
  if (family === "flex") return sourceKey ?? "flex";
  return family;
}
