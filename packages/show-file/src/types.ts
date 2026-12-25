import type {
  RiderInputChannel,
  RiderSourceFamily,
  RiderMonitorMix,
  RiderBacklineItem,
  RiderStage,
  RiderStageItem,
} from "@arbor/rider-document";
import type { DeskGroup, FxDca } from "./groups";
import type { LayerPage } from "./layers";
import type { MonitorBus } from "./monitors";

/**
 * Which console family a show package is built for.
 * - `wing`  — Behringer WING `.show` + `.snap` (Arbor’s native rig).
 * - `x32`   — Behringer X32 / Midas M32 `.scn` scene.
 * - `xair`  — Behringer X Air / Midas MR `.scn` scene (XR12/16/18).
 */
/** A desk, and for X32/X Air, which app the scenes are for. */
export type ShowTarget = "wing" | "x32" | "xair" | "x32-ms" | "xair-ms";

/** The physical console a target builds for. */
export type ShowDesk = "wing" | "x32" | "xair";

/** One channel as it lands on a target desk, for the pre-download report. */
export type ConsolePreviewRow = {
  /** Console channel, or “9+10” for a linked stereo pair. */
  span: string;
  name: string;
  /** Target socket for the input, e.g. “A.9” (WING) · “A9” (X32) · “In09”. */
  patch: string;
  stereo: boolean;
  phantom: boolean;
  /** Bands that use this channel tonight. */
  bands: string[];
};

/** One band’s rider inputs as consumed by show-file generation. */
export type ShowBandInput = {
  bandName: string;
  /** Safe filename stem (no extension). */
  fileStem: string;
  role: "headliner" | "support" | "other";
  inputs: RiderInputChannel[];
  /** Optional plot used when building the night rider PDF (prefer headliner). */
  stage?: RiderStage;
  items?: RiderStageItem[];
  monitorMixes?: RiderMonitorMix[];
  backline?: RiderBacklineItem[];
};

/**
 * Template AES50 A port families. Matches Default.snap organization:
 * Vox 1–4 · Guitar/Bass/Flex/Keys · Kick/Snare/Toms/OH.
 */
export type SlotFamily =
  | "vox"
  | "guitar"
  | "bass"
  | "flex"
  | "keys"
  | "kick"
  | "snare"
  | "tom"
  | "oh";

/** Physical stage box. A = AES50 A (always used), B = the second snake. */
export type SnakeId = "A" | "B";

/** What an engineer picks a snake for. Drums always move as one block. */
export type SnakeGroup = "vox" | "guitar" | "bass" | "flex" | "keys" | "drums";

/** Per-event choice of how the two snakes are used. */
export type PatchPlan = {
  /** Second stage box patched tonight. */
  secondSnake: boolean;
  /**
   * Legacy per-group snake picks. Placement is deterministic now (families pack
   * box A, then overflow to B), so this is accepted for stored plans but unused.
   */
  sides?: Partial<Record<SnakeGroup, SnakeId>>;
  /**
   * Scope band scenes down to what changes (default). Off makes every scene a
   * full recall — the escape hatch if a desk ignores the scope block.
   */
  scopeScenes?: boolean;
  /**
   * Hand edits layered over the auto-allocation: renames, socket pins, width,
   * 48V, desk group, colour, dropped rows and write-in inputs. The patch is
   * still generated from the riders every time; edits only steer it, so a rider
   * change flows through and an edit whose row disappeared simply stops
   * applying. See `edits.ts`.
   */
  edits?: PatchEdits;
  /**
   * The crew's FX choices (the Studio's FX view). Absent means the generated
   * default: every vocal gets pitch correction and a de-esser. See `fx-rack.ts`.
   */
  fx?: PatchFx;
  /**
   * How the night lands on the WING Compact's USER1 faders. Absent means the
   * smart layout (vocals exploded, kit on a DCA, band by group). See `layers.ts`.
   */
  faders?: FaderSetup;
};

/** A fader preset (`FADER_PRESETS` in `layers.ts`). */
export type FaderPreset = "smart" | "dcas" | "channels";

/** What one fader carries in a custom layout. */
export type FaderRef =
  /** A DCA: a desk group id, or "fx" (Vox FX) / "melody". */
  | { kind: "dca"; group: string }
  /** A channel, by night row key. */
  | { kind: "channel"; key: string }
  /** Left blank on purpose. */
  | { kind: "empty" };

/**
 * The crew's fader setup: a preset, or a custom order of faders 1–24 (fader 12
 * is always USB walk-in music and is skipped). `custom` wins when set.
 */
export type FaderSetup = { preset?: FaderPreset; custom?: FaderRef[] };

/** Which effects of the vocal chain a vocal gets. */
export type VocalFxChoice = {
  /** PCORR on the WING pre insert. */
  pitchCorrection: boolean;
  /** DE-S2 on the WING post insert. */
  deEsser: boolean;
};

/**
 * One vocal row's FX choices, by night row key. Unset fields keep the
 * default (on). Only the WING writes the vocal chain today.
 */
export type VocalFxSetting = { key: string } & Partial<VocalFxChoice>;

export type PatchFx = {
  vocals?: VocalFxSetting[];
};

/** One night row's hand edits. Unset fields keep the generated value. */
export type PatchRowEdit = {
  /** Night row key (`PortAssignment.rowKey`). */
  key: string;
  /** Desk / faceplate name. */
  name?: string;
  /** Pinned socket. The rest of the bill packs around it. */
  snake?: SnakeId;
  port?: number;
  /** Force a stereo pair (true) or a mono socket (false). */
  stereo?: boolean;
  /**
   * 48V. Overheads default on; any other row may be switched on except a kick
   * or snare, which never get phantom.
   */
  phantom?: boolean;
  /** Desk group (DCA) the row rolls up into. */
  group?: RiderSourceFamily;
  /** WING colour index (1–18) for the strip and socket. */
  color?: number;
  /** Left off the patch tonight (the socket frees up). */
  removed?: boolean;
};

/**
 * An input no rider lists — a host mic, a laptop, a spare vocal — written in by
 * the crew. It patches like any rider row.
 */
export type CustomInput = {
  /** Stable id; its night row key is `custom:<id>`. */
  id: string;
  name: string;
  /** Role from the rider sources catalogue; drives family, group and colour. */
  sourceKey?: string;
  stereo?: boolean;
  phantom?: boolean;
  /** Captured by DI rather than a mic (faceplate tag). */
  di?: boolean;
  /** Band fileStems live on it; absent or empty means every set. */
  bands?: string[];
};

export type PatchEdits = {
  rows?: PatchRowEdit[];
  custom?: CustomInput[];
};

export type PortAssignment = {
  /**
   * Night row this socket carries (`sourceKey#instance`, `name:…`, or
   * `custom:<id>`) — what a `PatchRowEdit` targets. Empty on an unused socket.
   */
  rowKey: string;
  /** True for a crew write-in rather than a rider channel. */
  custom: boolean;
  /** Which fields a hand edit changed on this row. */
  edited: PatchEditField[];
  /** WING colour override; absent means the family/group colour. */
  color?: number;
  snake: SnakeId;
  port: number;
  /**
   * Console channel strip patched to this port, or null for the right half of
   * a stereo pair (it rides the left socket's strip).
   */
  strip: number | null;
  /** Rider's name for this input ("Kick In", "OH SR") — what goes on the desk. */
  label: string;
  /** Bucket the input sits in, for the faceplate tags and DCA rollup. */
  family: SlotFamily;
  stereo: boolean;
  /** True only for overheads; 48V never reaches anything else. */
  phantom: boolean;
  /** True when the majority capture for this input is DI (faceplate tag). */
  di: boolean;
  /**
   * Band fileStem → that band's channel name for this row. The night label is
   * the anchor band's; a band whose input differs shows its own name.
   */
  bandLabels: Record<string, string>;
  /** Band fileStem → instrument identity (drives the changeover diff). */
  bandInstruments: Record<string, string>;
  /** Band fileStem → human detail name (yellow changeover label). */
  bandDetailLabels: Record<string, string>;
  /** Band fileStem → capture type for DI/mic tags. */
  bandInputTypes: Record<string, string>;
  /**
   * The one sourceKey every band uses this input for, or null when it changes
   * across the bill. Lets the brief tag a role only when the night agrees.
   */
  nightSourceKey: string | null;
  /** DCA/mute tags to write on the strip ("#D3,#M1,#M3"). */
  tags: string;
  /** Desk-group id ("vocals", "playback", …) this input rolls up into. */
  groupId: RiderSourceFamily;
  /** False when no band plugs anything in here — socket left unpatched. */
  used: boolean;
  /**
   * The vocal chain this row gets on the WING (`PatchPlan.fx`). Set on every
   * live vocal row (`isVocalPort`), absent on anything else.
   */
  vocalFx?: VocalFxChoice;
};

export type PatchEditField =
  | "name"
  | "socket"
  | "stereo"
  | "phantom"
  | "group"
  | "color";

/** A night row the crew took off the patch, so it can be put back. */
export type RemovedRow = { key: string; name: string; bands: string[] };

export type EventPatchAllocation = {
  ports: PortAssignment[];
  /** Rows a hand edit dropped from tonight's patch. */
  removed: RemovedRow[];
  warnings: string[];
  /** Bands in show order (support → other → headliner). */
  bandOrder: Array<{ bandName: string; fileStem: string }>;
  /** Stage boxes patched tonight, in order. */
  snakes: SnakeId[];
  /** Desk groups that exist for this bill (only where channels are present). */
  groups: DeskGroup[];
  /** The vocal FX DCA (rides the reverb returns), or null when none. */
  fxDca: FxDca | null;
  /** The Melody DCA when the melodic frontline is compressed, else null. */
  melodyDca: FxDca | null;
  /** Fader-bank pages for the surface, in the order an operator reads them. */
  layers: LayerPage[];
  /**
   * Whether the whole bill fits on a single stage box. False means the crew
   * must either drop an input or run two snakes — one snake is not an option.
   */
  fitsOneBox: boolean;
  /**
   * Stereo rows one box breaks to mono to seat the bill (never the overheads).
   * Empty when the bill fits one box as the riders asked.
   */
  monoToFit: string[];
  /** Night monitor buses (wedges, side fills, IEMs) and their stage-box outputs. */
  monitors: MonitorAssignment[];
};

/** A monitor bus and the AES50 A outputs it feeds (empty when none were left). */
export type MonitorAssignment = MonitorBus & { outputs: number[] };

export type StageBoxPort = {
  snake: SnakeId;
  port: number;
  strip: number | null;
  /** Absolute socket, e.g. "A.23" — unique across both boxes. */
  aes50: string;
  /** Stage-box reading, e.g. "7 (23)". See `portLabel()`. */
  portLabel: string;
  label: string;
  templateLabel: string;
  family: SlotFamily;
  stereo: boolean;
  phantom: boolean;
  di: boolean;
  usedBy: string[];
  /**
   * - same: stays as-is (green)
   * - mute: patched but muted this set (strikethrough)
   * - physical: needs a real stage move / instrument swap (yellow)
   */
  change?: "same" | "mute" | "physical";
  /** Prior instrument detail when `change === "physical"`. */
  previousLabel?: string;
};

export type StageBoxDiagramModel = {
  title: string;
  subtitle: string;
  /** Only ports something plugs into tonight — spares are listed separately. */
  ports: StageBoxPort[];
  /** AES50 labels ("A.8") left unpatched tonight. */
  spare: string[];
  snakes: SnakeId[];
  /** Stage-box outputs that carry something tonight (mains, then monitors). */
  outputs: StageBoxOutput[];
  warnings: string[];
};

/** One XLR output on a stage box and what it feeds. */
export type StageBoxOutput = {
  snake: SnakeId;
  /** Box-relative output, 1–8 as printed on the SD16. */
  output: number;
  /** Output as read at the box, e.g. "3", or "1 (9)" down the chain. */
  outputLabel: string;
  /** What the desk sends there: "Main L", "Wedge L", "IEM 1 R" … */
  feed: string;
  kind: "main" | "wedge" | "side_fill" | "iem";
  /** Each band's own name for this mix, in show order (empty for mains). */
  mixes: Array<{ fileStem: string; bandName: string; label: string }>;
};

export type PatchDiffStep = {
  bandName: string;
  fileStem: string;
  /** What this step is compared against. */
  comparedTo: string;
  /** Ports that differ from the baseline; empty if identical. */
  changes: StageBoxPort[];
  /** Full 16-port state for this band (live labels + muted snake). */
  ports: StageBoxPort[];
};

export type PatchDiffPlan = {
  /** Night-wide physical snake (Default.snap layout). */
  night: StageBoxDiagramModel;
  /** Per-band diffs (first vs night mute/live; later vs previous set). */
  steps: PatchDiffStep[];
};

export type WingSocket = {
  mode?: string;
  name?: string;
  icon?: number;
  col?: number;
  tags?: string;
  g?: number;
  vph?: boolean;
  mute?: boolean;
  [key: string]: unknown;
};

/**
 * Recall scope, as a `snapshot.11` desk writes it: one character per item,
 * `+` in scope and a space out of scope. Anything out of scope keeps whatever
 * the console already has — that is how soundcheck gain and EQ survive a scene
 * change. Same string encoding as `ce_data.safes`.
 */
export type WingScopes = {
  /** 40 console channels. */
  ch: string;
  aux: string;
  bus: string;
  main: string;
  mtx: string;
  dca: string;
  /** Mute groups. */
  mute: string;
  fx: string;
  /** Input sockets per group — `A` is the 48 AES50 A preamps. */
  source: Record<string, string>;
  output: Record<string, string>;
  area: Record<string, string>;
  custom: string;
  setup: string;
  /** Which parameter groups of an in-scope channel recall (Conn, EQ, Fader…). */
  contents: string;
  mainsend: string;
  bussend: string;
};

/** Minimal Wing snap shape we read/write. Full template is opaque JSON. */
export type WingSnap = {
  type: string;
  scopes?: WingScopes;
  ae_data: {
    io: {
      in: {
        A: Record<string, WingSocket>;
        B?: Record<string, WingSocket>;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    ch: Record<
      string,
      {
        name?: string;
        tags?: string;
        mute?: boolean;
        in?: {
          conn?: { grp?: string; in?: number; altgrp?: string; altin?: number };
          [key: string]: unknown;
        };
        [key: string]: unknown;
      }
    >;
    /**
     * The 8 AUX inputs, by number ("1".."8"). Console channels 41–48 on the
     * surface. AUX 1 carries USB 1/2 walk-in music.
     */
    aux?: Record<
      string,
      {
        name?: string;
        col?: number;
        icon?: number;
        in?: {
          conn?: { grp?: string; in?: number; altgrp?: string; altin?: number };
          [key: string]: unknown;
        };
        [key: string]: unknown;
      }
    >;
    /** FX engines by slot number ("1".."16"); each has a `mdl`. */
    fx?: Record<string, { mdl?: string; [key: string]: unknown }>;
    /** DCAs by slot number. */
    dca?: Record<string, Record<string, unknown>>;
    /** Buses by slot number. */
    bus?: Record<
      string,
      { name?: string; preins?: unknown; postins?: unknown; [key: string]: unknown }
    >;
    [key: string]: unknown;
  };
  /**
   * Surface fader assignments, keyed by surface (`L`/`C`/`R`/`CMPCT`/…). We
   * write our pages into the WING Compact surface's USER1/USER2 banks.
   * Surface → bank → slot.
   */
  ce_data?: {
    layer?: Record<string, Record<string, Record<string, unknown>> | undefined>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

export type ShowFileScene = {
  name: string;
  skip: boolean;
  link: boolean;
  type: "SNAP";
  info: string;
  tag: string;
  midi_tx: string;
  file: string;
};

export type ShowFileDocument = {
  type: "showfile.1";
  creator_fw: string;
  creator_sn: string;
  creator_model: string;
  creator_version: string;
  creator_name: string;
  created: string;
  scenes: { count: number } & Record<string, ShowFileScene | number>;
};
