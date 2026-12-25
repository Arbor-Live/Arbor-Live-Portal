import { VOCAL_FX_BUSES } from "./groups";
import { AES50_GROUP, BOX_CAPACITY, TALKBACK_STRIP } from "./slots";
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

/**
 * The blueprint a house file becomes: the file, with everything last night's
 * show left on the channels swapped for Arbor's clean defaults.
 *
 * - Channels 1–32 and preamps A.1–32: faders at −∞, gain at 0, no sends,
 *   delays or polarity flips. The riders patch onto these.
 * - Channels 33–40 stay the file's (a host mic on a local input, talkback),
 *   unless one is fed from a stage-box socket the riders will use.
 * - DCAs start where Arbor leaves them (0 dB), mute groups open, no channel safes — a safe would make
 *   the desk skip that channel on recall.
 * - Recall scopes are dropped: the generator writes its own.
 */
export function blueprintFromStartingFile(house: WingSnap, clean: WingSnap): WingSnap {
  const snap = structuredClone(house);
  const base = structuredClone(clean);
  delete snap.scopes;

  const channels = snap.ae_data.ch;
  for (let strip = 1; strip <= STRIPS; strip++) {
    const key = String(strip);
    const conn = channels[key]?.in?.conn;
    const onStageBox = conn?.grp === AES50_GROUP && (conn.in ?? 0) <= PATCHED;
    if ((strip <= PATCHED || onStageBox) && base.ae_data.ch[key]) {
      channels[key] = base.ae_data.ch[key]!;
    }
  }
  const sockets = snap.ae_data.io.in.A;
  for (let socket = 1; socket <= PATCHED; socket++) {
    const fresh = base.ae_data.io.in.A[String(socket)];
    if (fresh) sockets[String(socket)] = fresh;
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
  if (snap.type && snap.type !== SNAP_FORMAT) {
    notes.push(`It was saved as ${snap.type}, not ${SNAP_FORMAT}. Load the show on the desk before the day to check it.`);
  }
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
    notes.push(`Talkback stays on ${talk}, as this file has it, instead of channel ${TALKBACK_STRIP}.`);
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
    },
    notes,
  };
}
