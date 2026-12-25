import { allocateSlots, type BlueprintEngine } from "./fx-allocate";
import { VOCAL_FX_BUSES } from "./groups";
import type { EventPatchAllocation, PortAssignment, VocalFxChoice } from "./types";

/**
 * Vocal FX plan: pitch correction and de-essing on the vocal channels.
 *
 * A WING channel has two insert points: `preins` and `postins`. Vocals get
 * PCORR on the pre insert (pitch correct before dynamics) and DE-S2 on the post
 * insert (de-ess after) — one effect on each.
 *
 * Engines are placed by `fx-allocate`: standard engines (PCORR/DE-S2) prefer the
 * standard slots so they never squat a premium reverb slot, and if the blueprint
 * does not already have enough engines we name the ones to load (cloned from an
 * existing engine of the same model) so every vocal gets its own.
 */

/** FX engine models the vocal chain looks for. */
export const PCORR_MODEL = "PCORR";
export const DEESSER_MODEL = "DE-S2";

/**
 * Whether a port is a vocal the vocal chain treats: the vocals desk group, or a
 * row on the vox family sockets. The snap writer, the FX rack and the Studio
 * all ask this one question so they can never disagree on who is a vocal.
 */
export function isVocalPort(
  port: Pick<PortAssignment, "used" | "strip" | "groupId" | "family">,
): boolean {
  return (
    port.used &&
    port.strip !== null &&
    (port.groupId === "vocals" || port.family === "vox")
  );
}

/**
 * The reverb bus a channel's send is switched on for: vocals into the vocal
 * reverb (13), kick, snare and toms into the plate (14), nothing else. The
 * build and the signal-flow view both read it, so they cannot disagree.
 */
export function reverbSendBus(
  port: Pick<PortAssignment, "used" | "strip" | "groupId" | "family">,
): number | null {
  const [vocalReverb, plate] = VOCAL_FX_BUSES;
  if (isVocalPort(port)) return vocalReverb;
  return port.family === "kick" || port.family === "snare" || port.family === "tom" ? plate : null;
}

/** The vocal chain a row gets when the crew has not touched it: both on. */
export const DEFAULT_VOCAL_FX: VocalFxChoice = { pitchCorrection: true, deEsser: true };

export type VocalFxAssignment = {
  /** Console strip the inserts land on. */
  strip: number;
  /** Slot holding this vocal's PCORR engine, or null when none is left. */
  pcorrSlot: number | null;
  /** Slot holding this vocal's DE-S2 engine, or null when none is left. */
  deesserSlot: number | null;
};

export type VocalFxPlan = {
  assignments: VocalFxAssignment[];
  /** Engines to load beyond the blueprint's own (model + target slot). */
  additions: Array<{ model: string; slot: number; cloneFrom: number }>;
};

/**
 * Plan the vocal FX: leads first, then backings, each getting its own PCORR and
 * DE-S2. The blueprint decides how many engines exist; when vocals outnumber
 * them we allocate extra slots for clones rather than sharing one engine.
 *
 * The crew can switch either effect off per vocal (`pitchCorrection` /
 * `deEsser` false). That vocal then takes no engine of that model, so it gets
 * no insert and, when nothing else needs the engine, `clearUnusedFx` blanks it.
 */
export function planVocalFx(
  vocals: Array<{
    strip: number;
    isLead: boolean;
    pitchCorrection?: boolean;
    deEsser?: boolean;
  }>,
  engines: BlueprintEngine[],
): VocalFxPlan {
  const ordered = [
    ...vocals.filter((vocal) => vocal.isLead),
    ...vocals.filter((vocal) => !vocal.isLead),
  ];
  const wantsPcorr = ordered.filter((vocal) => vocal.pitchCorrection !== false);
  const wantsDeesser = ordered.filter((vocal) => vocal.deEsser !== false);
  const needPcorr = wantsPcorr.length;
  const needDeesser = wantsDeesser.length;

  // Reuse the blueprint's own engines first, in slot order, then allocate extras
  // for the remainder. This keeps engine settings the blueprint configured.
  const existingByModel = (model: string) =>
    engines
      .filter((engine) => engine.model === model)
      .sort((a, b) => a.slot - b.slot)
      .map((engine) => engine.slot);

  const pcorrSlots = existingByModel(PCORR_MODEL);
  const deesserSlots = existingByModel(DEESSER_MODEL);

  // One engine per vocal, of each model, in vocal order; the front of each
  // pool is reused and any miss needs an extra.
  const reusedPcorr = pcorrSlots.slice(0, needPcorr);
  const reusedDeesser = deesserSlots.slice(0, needDeesser);

  // Spares beyond what the vocals need are surplus: `clearUnusedFx` will blank
  // them, so their slots are free for the extras — otherwise a spare PCORR
  // would push a DE-S2 into a premium reverb slot.
  const surplus = new Set<number>([
    ...pcorrSlots.slice(needPcorr),
    ...deesserSlots.slice(needDeesser),
  ]);
  const enginesForAlloc = engines.filter((engine) => !surplus.has(engine.slot));
  const excluded = new Set<number>([...reusedPcorr, ...reusedDeesser]);

  // An extra is a clone, so a model the blueprint never loaded cannot be added:
  // those vocals go without rather than pointing at an empty slot.
  const extrasFor = (model: string, need: number, reused: number) =>
    existingByModel(model).length > 0
      ? new Array<string>(Math.max(0, need - reused)).fill(model)
      : [];
  const extrasNeeded: string[] = [
    ...extrasFor(PCORR_MODEL, needPcorr, reusedPcorr.length),
    ...extrasFor(DEESSER_MODEL, needDeesser, reusedDeesser.length),
  ];

  // Extras go into the best free slot, cloned from the blueprint's own engine of
  // that model so its settings come along.
  const additions: Array<{ model: string; slot: number; cloneFrom: number }> = [];
  const extraSlots = extrasNeeded.length
    ? allocateSlots({ engines: enginesForAlloc, needed: extrasNeeded, excluded })
    : [];
  const extraByModel: Record<string, number[]> = { [PCORR_MODEL]: [], [DEESSER_MODEL]: [] };
  for (const { model, slot } of extraSlots) {
    extraByModel[model] = extraByModel[model] ?? [];
    extraByModel[model]!.push(slot);
    additions.push({ model, slot, cloneFrom: existingByModel(model)[0]! });
  }

  const pcorrSlotsFinal = [...reusedPcorr, ...(extraByModel[PCORR_MODEL] ?? [])];
  const deesserSlotsFinal = [...reusedDeesser, ...(extraByModel[DEESSER_MODEL] ?? [])];

  const assignments = ordered.map((vocal) => {
    const pcorrIndex = wantsPcorr.indexOf(vocal);
    const deesserIndex = wantsDeesser.indexOf(vocal);
    return {
      strip: vocal.strip,
      pcorrSlot: pcorrIndex === -1 ? null : (pcorrSlotsFinal[pcorrIndex] ?? null),
      deesserSlot: deesserIndex === -1 ? null : (deesserSlotsFinal[deesserIndex] ?? null),
    };
  });

  return { assignments, additions };
}

/**
 * An engine already sitting on a bus or the mains. It still holds its slot, but
 * no longer answers to its model name, so no vocal is given it.
 */
export function inUse(engine: BlueprintEngine): BlueprintEngine {
  return { ...engine, model: `${engine.model} (in use)` };
}

/**
 * The vocals that get the PCORR / DE-S2 inserts, in strip order: every live
 * channel in the Vocals group (or on a vox socket). A label with "lead" in it
 * marks a lead, which `planVocalFx` serves first.
 */
export function vocalFxCandidates(
  allocation: Pick<EventPatchAllocation, "ports">,
): Array<{ strip: number; isLead: boolean; pitchCorrection: boolean; deEsser: boolean }> {
  // The crew can switch either effect off per vocal in the FX view; that vocal
  // then takes no engine of that model, and an engine nobody takes is blanked.
  return allocation.ports.filter(isVocalPort).map((port) => ({
    strip: port.strip!,
    isLead: port.label.toLowerCase().includes("lead"),
    pitchCorrection: port.vocalFx?.pitchCorrection ?? DEFAULT_VOCAL_FX.pitchCorrection,
    deEsser: port.vocalFx?.deEsser ?? DEFAULT_VOCAL_FX.deEsser,
  }));
}

/**
 * The FX engines `templates/Default.snap` ships loaded (slot + model) — what
 * `applyVocalFx` reads off the blueprint at build time. Kept here so the
 * browser can show which vocals get which insert without loading the 350 KB
 * template; `signal-flow.test.ts` fails if the two ever disagree.
 */
export const DEFAULT_TEMPLATE_FX_ENGINES: readonly BlueprintEngine[] = [
  { slot: 1, model: "VSS3" },
  { slot: 2, model: "PLATE" },
  { slot: 9, model: "UKROCK" },
  { slot: 10, model: "UKROCK" },
  { slot: 11, model: DEESSER_MODEL },
  { slot: 12, model: PCORR_MODEL },
  { slot: 13, model: PCORR_MODEL },
  { slot: 14, model: PCORR_MODEL },
  { slot: 15, model: PCORR_MODEL },
];
