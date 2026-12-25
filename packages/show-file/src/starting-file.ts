import type { WingSnap } from "./types";

/**
 * A crew's own WING snapshot as the starting point for a show file, in place of
 * Arbor's built-in `Default.snap`. It is used exactly like the built-in one:
 * a **blueprint**. What it brings — FX engines and their settings, global desk
 * setup (`cfg`, solo, talkback, meters, GPIO/MIDI/OSC), bus and main processing
 * — rides into every download. What the bill drives — patch, channel names,
 * DCAs, monitor buses, fader layers, vocal inserts — is rebuilt from the riders
 * as always, so a starting file never smuggles a stale patch onto the desk.
 */

/** What we read off a starting file, for the Studio to show. */
export type StartingFileSummary = {
  /** `snapshot.11` etc. */
  format: string;
  /** FX engines it loads, slot order ("FX1 VSS3"). Empty slots left out. */
  fxEngines: Array<{ slot: number; model: string }>;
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
/** A full WING snapshot is a few MB; far past that is not one. */
export const MAX_STARTING_FILE_BYTES = 25 * 1024 * 1024;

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

  const fxEngines = Object.entries(ae.fx ?? {})
    .map(([slot, engine]) => ({ slot: Number(slot), model: String(engine?.mdl ?? "NONE") }))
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
  const models = new Set(fxEngines.map((engine) => engine.model));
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
