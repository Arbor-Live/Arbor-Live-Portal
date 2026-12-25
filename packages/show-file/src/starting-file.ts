import { VOCAL_FX_BUSES } from "./groups";
import { AES50_GROUP, BOX_CAPACITY, TALKBACK_LOCAL_INPUT, TALKBACK_STRIP, USB_MUSIC_AUX } from "./slots";
import type { WingSnap } from "./types";

/**
 * A crew's own WING snapshot as the starting point for a show file, in place of
 * Arbor's built-in `Default.snap`. What it brings — FX engines and their
 * settings, global desk setup (`cfg`, solo, talkback, meters, GPIO/MIDI/OSC),
 * bus, main and matrix processing — rides into every download.
 *
 * A house file is usually a console save from a real show, so its channels hold
 * last night's gains, faders, mutes and sends. None of that may reach tonight's
 * bands: `blueprintFromStartingFile` starts every stage-box channel and preamp
 * from Arbor's clean defaults before the riders are patched onto them.
 */

/** Both boxes' sockets and the strips they land on (A.1–32, channels 1–32). */
const PATCHED = BOX_CAPACITY * 2;

/** The snapshot format the generated scenes are written for. */
const SNAP_FORMAT = "snapshot.11";

/** What we read off a starting file, for the Studio to show. */
export type StartingFileSummary = {
  /** `snapshot.11` etc. */
  format: string;
  /** FX engines it loads, slot order ("FX1 VSS3"). Empty slots left out. */
  fxEngines: Array<{
    slot: number;
    model: string;
    /** Sits on one of the file's own buses or mains, so no vocal may take it. */
    reserved?: boolean;
  }>;
  /** Whether it carries the WING Compact surface the fader pages are written to. */
  hasCompactSurface: boolean;
  /** Named buses (reverb returns, matrix feeds …) it brings along. */
  namedBuses: string[];
  /** Which of buses 13 and 14 return an effect. */
  reverbBuses?: number[];
  /** The channel the show file's talk key uses, and the desk input behind it. */
  talkback?: { strip: number; localInput?: number };
};

export type StartingFileCheck =
  | { ok: true; snap: WingSnap; summary: StartingFileSummary; notes: string[] }
  | { ok: false; error: string };

/** Strips the generator writes (40 inputs). */
const STRIPS = 40;
/** A full WING snapshot is about 1 MB of JSON; far past that is not one. */
export const MAX_STARTING_FILE_BYTES = 8 * 1024 * 1024;

type InsertHolder = { name?: string; preins?: unknown; postins?: unknown };

/**
 * FX slots the file's own buses, mains, matrices, aux inputs and spare strips
 * run (a house graphic EQ on the mains, a reverb return). Those engines are
 * spoken for: the vocal chain never borrows one. An unnamed bus is a stray the
 * generator clears (`clearStrayBusInserts`), so it holds nothing.
 */
export function reservedFxSlots(ae: WingSnap["ae_data"]): Set<number> {
  const slots = new Set<number>();
  const scan = (holder: InsertHolder | undefined) => {
    for (const insert of [holder?.preins, holder?.postins]) {
      const ins = (insert as { ins?: unknown } | undefined)?.ins;
      const match = typeof ins === "string" ? /^FX(\d+)$/.exec(ins) : null;
      if (match) slots.add(Number(match[1]));
    }
  };
  for (const bus of Object.values(ae.bus ?? {})) if ((bus.name ?? "").trim()) scan(bus);
  for (const group of [ae.main, ae.mtx, ae.aux]) {
    for (const holder of Object.values((group ?? {}) as Record<string, InsertHolder>)) scan(holder);
  }
  for (let strip = PATCHED + 1; strip <= STRIPS; strip++) {
    scan(ae.ch[String(strip)] as InsertHolder | undefined);
  }
  return slots;
}

/** What decides whether something is heard, and where. Processing is not here. */
const LEVEL_FIELDS = ["fdr", "mute", "send", "main", "tags"] as const;

type Strip = WingSnap["ae_data"]["ch"][string];

/** Give a kept strip or bus the clean blueprint's levels and routing, in place. */
function resetLevels(kept: Record<string, unknown>, clean: Record<string, unknown> | undefined): void {
  if (!clean) return;
  for (const field of LEVEL_FIELDS) {
    if (field in clean) kept[field] = structuredClone(clean[field]);
  }
}

const isPatched = ({ in: input }: Pick<Strip, "in">) => (input?.conn?.grp ?? "OFF") !== "OFF";

const isOnStageBox = (strip: Strip | undefined) => {
  const conn = strip?.in?.conn;
  return conn?.grp === AES50_GROUP && (conn.in ?? 0) <= PATCHED;
};

/**
 * The channel a house file's talk key points at, when tonight leaves it alone;
 * null when it points at a channel the riders patch over (pressing Talk would
 * put a band mic in the wedges) or at something other than a channel.
 */
function houseTalkStrip(ae: WingSnap["ae_data"]): string | null {
  const assign = (ae.cfg as { talk?: { assign?: unknown } } | undefined)?.talk?.assign;
  const strip = typeof assign === "string" ? /^CH(\d+)$/.exec(assign)?.[1] : undefined;
  if (!strip || Number(strip) <= PATCHED || isOnStageBox(ae.ch[strip])) return null;
  return strip;
}

/** Where talkback ends up in a show built on this file. */
function talkbackOf(ae: WingSnap["ae_data"]): NonNullable<StartingFileSummary["talkback"]> {
  const kept = houseTalkStrip(ae);
  const conn = kept ? ae.ch[kept]?.in?.conn : undefined;
  const strip = Number(kept ?? TALKBACK_STRIP);
  if (conn?.grp === "LCL" && typeof conn.in === "number") return { strip, localInput: conn.in };
  // On its usual channel the build gives it its usual input; elsewhere it stays as wired.
  return String(strip) === TALKBACK_STRIP ? { strip, localInput: TALKBACK_LOCAL_INPUT } : { strip };
}

/**
 * The blueprint a house file becomes: its rig, with everything that could make
 * a sound swapped for Arbor's clean defaults. Nothing from last night's show
 * may be live tonight, on a band's channel or anywhere else.
 *
 * - Channels 1–32 and preamps A.1–32 are Arbor's: the riders patch onto these.
 * - Channels 33–40 and AUX 2–8 keep their name, input and processing (a host
 *   mic on a desk input), but start muted with the fader down, no sends and no
 *   groups. One fed from a stage-box socket is cleared like channels 1–32.
 * - AUX 1 is the walk-in music channel, always Arbor's.
 * - Gain and 48V start clean on every input but the talkback mic's.
 * - Buses keep their EQ, dynamics and effects; faders, sends and routing are
 *   Arbor's. Mains and matrices stay the file's, levels included: they are the
 *   PA's setup, and nothing reaches them until a channel comes up.
 * - Talkback stays on the file's channel unless the riders patch over it.
 * - DCAs start where Arbor leaves them (0 dB), mute groups open, no channel
 *   safes — a safe would make the desk skip that channel on recall.
 * - Recall scopes are dropped: the generator writes its own.
 */
export function blueprintFromStartingFile(house: WingSnap, clean: WingSnap): WingSnap {
  const snap = structuredClone(house);
  const base = structuredClone(clean);
  delete snap.scopes;

  const talk = houseTalkStrip(house.ae_data);
  const channels = snap.ae_data.ch;
  if (talk === null) {
    channels[TALKBACK_STRIP] = base.ae_data.ch[TALKBACK_STRIP]!;
    const cfg = snap.ae_data.cfg as { talk?: Record<string, unknown> } | undefined;
    if (cfg?.talk) cfg.talk.assign = `CH${TALKBACK_STRIP}`;
  }
  for (let number = 1; number <= STRIPS; number++) {
    const key = String(number);
    const fresh = base.ae_data.ch[key];
    if (!fresh || (talk === null && key === TALKBACK_STRIP)) continue;
    const kept = channels[key];
    if (!kept || number <= PATCHED || isOnStageBox(kept)) {
      channels[key] = fresh;
      continue;
    }
    // Strip 40's clean levels are the talkback mic's; any other use of it is a spare channel.
    const spare = key === TALKBACK_STRIP && talk !== TALKBACK_STRIP;
    resetLevels(kept, spare ? base.ae_data.ch[String(PATCHED + 1)] : fresh);
    if (isPatched(kept) && key !== talk) kept.mute = true;
  }

  for (const [key, fresh] of Object.entries(base.ae_data.aux ?? {})) {
    const kept = snap.ae_data.aux?.[key];
    if (!snap.ae_data.aux || !kept) continue;
    if (key === USB_MUSIC_AUX) {
      snap.ae_data.aux[key] = fresh;
      continue;
    }
    resetLevels(kept, fresh);
    if (isPatched(kept)) kept.mute = true;
  }

  for (const [key, kept] of Object.entries(snap.ae_data.bus ?? {})) {
    resetLevels(kept, base.ae_data.bus?.[key]);
  }

  const talkInput = channels[talk ?? TALKBACK_STRIP]?.in?.conn;
  const inputs = snap.ae_data.io.in as unknown as Record<string, Record<string, Record<string, unknown>>>;
  const freshInputs = base.ae_data.io.in as unknown as Record<string, Record<string, Record<string, unknown>>>;
  for (const [group, sockets] of Object.entries(inputs)) {
    for (const [number, socket] of Object.entries(sockets ?? {})) {
      const fresh = freshInputs[group]?.[number];
      if (!fresh || typeof socket !== "object" || socket === null) continue;
      if (group === AES50_GROUP && Number(number) <= PATCHED) {
        sockets[number] = fresh;
      } else if (!(talkInput?.grp === group && String(talkInput.in) === number)) {
        if ("g" in fresh) socket.g = fresh.g;
        if ("vph" in fresh) socket.vph = fresh.vph;
      }
    }
  }

  snap.ae_data.dca = base.ae_data.dca;
  for (const group of Object.values((snap.ae_data.mgrp ?? {}) as Record<string, { mute?: boolean }>)) {
    group.mute = false;
  }
  if (snap.ce_data && base.ce_data?.safes) snap.ce_data.safes = base.ce_data.safes;
  return snap;
}

/**
 * Check that text is a full WING console snapshot the generator can build on,
 * and summarise what it brings. A `.show` index, a Wing-Edit fragment or an X32
 * scene is refused with a message that says what to export instead.
 */
export function checkStartingFile(text: string): StartingFileCheck {
  if (text.length > MAX_STARTING_FILE_BYTES) {
    return { ok: false, error: "That file is too big to be a WING snapshot." };
  }
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) {
    return {
      ok: false,
      error: "That isn't a WING snapshot. Save a .snap on the console (or in Wing-Edit) and upload that.",
    };
  }
  let snap: WingSnap;
  try {
    snap = JSON.parse(trimmed) as WingSnap;
  } catch {
    return { ok: false, error: "The file isn't valid JSON, so it isn't a WING .snap." };
  }
  if ((snap as { type?: unknown }).type === "showfile.1") {
    return {
      ok: false,
      error: "That's a .show index — it only lists scenes. Upload one of its .snap files instead.",
    };
  }
  const { type } = snap as { type?: unknown };
  if (snap.ae_data && type !== SNAP_FORMAT) {
    // The scenes are written in one format; mixing it into another is unproven on a desk.
    return {
      ok: false,
      error: `That file was saved as ${typeof type === "string" ? type : "an unknown format"}. Arbor writes ${SNAP_FORMAT}, so update the desk or Wing-Edit and save it again.`,
    };
  }
  const ae = snap.ae_data as WingSnap["ae_data"] | undefined;
  if (!ae || typeof ae !== "object") {
    return { ok: false, error: "That file has no WING desk data (ae_data)." };
  }
  const missing: string[] = [];
  if (!ae.io?.in?.A || typeof ae.io.in.A !== "object") missing.push("input sockets");
  if (!ae.ch || typeof ae.ch !== "object") missing.push("channels");
  else if (Object.keys(ae.ch).filter((key) => Number(key) >= 1 && Number(key) <= STRIPS).length < STRIPS) {
    missing.push("all 40 channels");
  }
  if (!ae.bus || typeof ae.bus !== "object") missing.push("buses");
  if (!ae.dca || typeof ae.dca !== "object") missing.push("DCAs");
  if (!ae.fx || typeof ae.fx !== "object") missing.push("FX engines");
  if (missing.length > 0) {
    return {
      ok: false,
      error: `That snapshot is missing ${missing.join(", ")}. Save a full scene on the console rather than a partial one.`,
    };
  }

  const reserved = reservedFxSlots(ae);
  const fxEngines = Object.entries(ae.fx ?? {})
    .map(([slot, engine]) => ({
      slot: Number(slot),
      model: String(engine?.mdl ?? "NONE"),
      ...(reserved.has(Number(slot)) ? { reserved: true } : {}),
    }))
    .filter((engine) => Number.isInteger(engine.slot) && engine.model !== "NONE")
    .sort((a, b) => a.slot - b.slot);
  const hasCompactSurface = Boolean(snap.ce_data?.layer?.CMPCT);
  const namedBuses = Object.entries(ae.bus ?? {})
    .filter(([, bus]) => typeof bus?.name === "string" && bus.name.trim())
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([slot, bus]) => `Bus ${slot} ${String(bus!.name).trim()}`);

  const notes: string[] = [];
  if (!hasCompactSurface) {
    notes.push("It has no WING Compact surface, so the fader pages won't be written — the desk keeps its own layers.");
  }
  const models = new Set(fxEngines.filter((engine) => !engine.reserved).map((engine) => engine.model));
  const reverbs = VOCAL_FX_BUSES.filter((bus) => {
    const holder = ae.bus?.[String(bus)] as InsertHolder | undefined;
    const inserts = [holder?.preins, holder?.postins] as Array<{ ins?: unknown } | undefined>;
    return Boolean(holder?.name?.trim()) && inserts.some((insert) => /^FX\d+$/.test(String(insert?.ins)));
  });
  if (reverbs.length < VOCAL_FX_BUSES.length) {
    const missing = VOCAL_FX_BUSES.filter((bus) => !reverbs.includes(bus)).join(" and ");
    notes.push(`Arbor returns the vocal reverbs on buses 13 and 14, but this file has no effect on bus ${missing}.`);
  }
  const talk = (ae.cfg as { talk?: { assign?: unknown } } | undefined)?.talk?.assign;
  if (typeof talk === "string" && talk !== `CH${TALKBACK_STRIP}`) {
    notes.push(
      houseTalkStrip(ae)
        ? `Talkback stays on ${talk}, as this file has it, instead of channel ${TALKBACK_STRIP}.`
        : `Talkback was on ${talk}, which tonight's bands may use. It moves to channel ${TALKBACK_STRIP}, desk input ${TALKBACK_LOCAL_INPUT}.`,
    );
  }
  if (!models.has("PCORR")) notes.push("No pitch-correction (PCORR) engine, so vocals get no pitch correction.");
  if (!models.has("DE-S2")) notes.push("No de-esser (DE-S2) engine, so vocals get no de-essing.");

  return {
    ok: true,
    snap,
    summary: {
      format: typeof (snap as { type?: unknown }).type === "string" ? String(snap.type) : "snapshot",
      fxEngines,
      hasCompactSurface,
      namedBuses,
      reverbBuses: reverbs,
      talkback: talkbackOf(ae),
    },
    notes,
  };
}
