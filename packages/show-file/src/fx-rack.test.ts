import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import type { RiderInputChannel } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdit,
  describePatchEdit,
  fileStem,
  portForRow,
  sceneFxRack,
  type PatchEditOp,
  type PatchPlan,
  type ShowBandInput,
  type WingSnap,
} from "./index";
import { buildBandSnap, buildNightSnap, buildShowPackage, loadDefaultTemplate } from "./node";
import { wingFxRack } from "./fx-rack";
import { mixingStationFx } from "./mixing-station";
import { planVocalFx } from "./fx-plan";

function input(
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel {
  return { inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial };
}

function band(name: string, role: ShowBandInput["role"], inputs: RiderInputChannel[]): ShowBandInput {
  return { bandName: name, fileStem: fileStem(name), role, inputs };
}

const headliners = band("Headliners", "headliner", [
  input({ id: "v1", channel: 1, source: "Maya", sourceKey: "vox.lead" }),
  input({ id: "v2", channel: 2, source: "BV", sourceKey: "vox.bgv" }),
  input({ id: "k", channel: 3, source: "Kick", sourceKey: "drum.kick" }),
  input({ id: "g", channel: 4, source: "Gtr", sourceKey: "gtr" }),
]);
const bands = [headliners];
const allocate = (plan: PatchPlan) => allocateEventPatch(bands, plan);
const edit = (plan: PatchPlan, op: PatchEditOp) => applyPatchEdit(plan, op, allocate(plan));
const LEAD = "vox.lead#0";
const BACKING = "vox.bgv#0";

type Inserts = { preins?: { on: boolean; ins?: string }; postins?: { on: boolean; ins?: string } };
const strip = (snap: WingSnap, plan: PatchPlan, key: string) =>
  snap.ae_data.ch[String(portForRow(allocate(plan), key)!.strip)] as Inserts;
const models = (snap: WingSnap) =>
  Object.fromEntries(
    Object.entries(snap.ae_data.fx ?? {}).map(([slot, engine]) => [slot, engine.mdl]),
  );
const night = (plan: PatchPlan) => buildNightSnap(loadDefaultTemplate(), allocate(plan));
const wingRack = (plan: PatchPlan) =>
  buildShowPackage({ eventName: "Gig", bands, plan, archive: false }).fxRack;

describe("WING FX rack", () => {
  it("lists all 16 slots exactly as the night snap loads them", () => {
    const snap = night(DEFAULT_PATCH_PLAN);
    const rack = wingRack(DEFAULT_PATCH_PLAN);
    expect(rack.desk).toBe("wing");
    expect(rack.slots).toHaveLength(16);
    for (const slot of rack.slots) {
      const mdl = snap.ae_data.fx?.[String(slot.slot)]?.mdl ?? "NONE";
      expect(slot.model ?? "NONE").toBe(mdl);
      expect(slot.state === "free").toBe(mdl === "NONE");
      expect(slot.premium).toBe(slot.slot <= 8);
    }
  });

  it("explains the vocal reverbs: what feeds them and where they come back", () => {
    const rack = wingRack(DEFAULT_PATCH_PLAN);
    const hall = rack.slots[0]!;
    expect(hall).toMatchObject({ slot: 1, model: "VSS3", name: "Vocal reverb (hall)", state: "active" });
    expect(hall.detail).toBe("Preset: Medium Vocal Hall");
    // Bus 13 is the Vox reverb return, into the mains, ridden by the Vox FX DCA.
    expect(hall.returns).toBe("Comes back on bus 13 “Vox Rvrb”, into Main 1, ridden by the Vox FX DCA.");
    // Vocals send to the vocal reverb, drums to the plate, all starting at −∞.
    const lead = portForRow(allocate(DEFAULT_PATCH_PLAN), LEAD)!;
    expect(hall.feeds).toContain(`Maya (ch ${lead.strip})`);
    expect(hall.feeds.join()).not.toMatch(/Kick/);
    expect(hall.feedNote).toMatch(/starts at −∞/);

    const plate = rack.slots[1]!;
    expect(plate).toMatchObject({ slot: 2, model: "PLATE", name: "Reverb (plate)" });
    expect(plate.feeds).toEqual([expect.stringMatching(/^Kick \(ch \d+\)$/)]);
    expect(plate.returns).toMatch(/^Comes back on bus 14 “Plate Rvrb”/);
  });

  it("shows each vocal's pitch correction and de-esser on its inserts", () => {
    const snap = night(DEFAULT_PATCH_PLAN);
    const rack = wingRack(DEFAULT_PATCH_PLAN);
    const lead = strip(snap, DEFAULT_PATCH_PLAN, LEAD);
    const pcorr = rack.slots[Number(lead.preins!.ins!.slice(2)) - 1]!;
    expect(pcorr).toMatchObject({ model: "PCORR", name: "Pitch correction", state: "active" });
    expect(pcorr.feeds).toEqual([expect.stringMatching(/^Maya \(ch \d+\), pre insert$/)]);
    expect(pcorr.returns).toMatch(/^Inline on the channel/);
    const deEss = rack.slots[Number(lead.postins!.ins!.slice(2)) - 1]!;
    expect(deEss).toMatchObject({ model: "DE-S2", name: "De-esser" });
    expect(deEss.feeds).toEqual([expect.stringMatching(/^Maya \(ch \d+\), post insert$/)]);
    // The amp sims nobody uses are freed, so nothing in the rack is idle.
    expect(rack.slots.filter((slot) => slot.state === "loaded")).toEqual([]);
    expect(rack.slots.some((slot) => slot.model === "UKROCK")).toBe(false);
  });

  it("keeps the reverb send with the singer when the vocal moves socket", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "move", key: LEAD, snake: "A", port: 16 });
    const snap = night(plan);
    const sends = Object.entries(snap.ae_data.ch).flatMap(([key, channel]) => {
      const send = (channel.send as Record<string, { on: boolean; lvl: number }>)["13"]!;
      return send.on && channel.name ? [[key, send.lvl]] : [];
    });
    expect(sends).toContainEqual(["16", -144]);
    expect(sends.every(([, level]) => level === -144)).toBe(true);
    const kick = portForRow(allocate(plan), "drum.kick#0")!;
    expect(sends.map(([key]) => key)).not.toContain(String(kick.strip));
  });

  it("shows a house effect on the mains as in use, not idle", () => {
    const house = loadDefaultTemplate();
    house.ae_data.fx!["3"] = { mdl: "GEQ" };
    (house.ae_data.main as Record<string, Record<string, unknown>>)["1"]!.preins = { on: true, ins: "FX3" };
    const snap = buildNightSnap(house, allocate(DEFAULT_PATCH_PLAN));
    expect(wingFxRack(snap, allocate(DEFAULT_PATCH_PLAN)).slots[2]).toMatchObject({
      model: "GEQ",
      state: "active",
      feeds: ["Main 1, pre insert"],
    });
  });

  it("names a vocal that ran past the engines", () => {
    // Twelve vocals: more PCORR and DE-S2 engines than the 16 slots can hold.
    const choir = band(
      "Choir",
      "headliner",
      Array.from({ length: 12 }, (_, i) =>
        input({ id: `c${i}`, channel: i + 1, source: `Voice ${i + 1}`, sourceKey: "vox.bgv" }),
      ),
    );
    const plan = { ...DEFAULT_PATCH_PLAN, secondSnake: true };
    const rack = buildShowPackage({ eventName: "Gig", bands: [choir], plan, archive: false }).fxRack;
    expect(rack.notes.some((note) => /gets no (pitch correction|de-esser)/.test(note))).toBe(true);
  });
});

describe("vocal FX switches", () => {
  it("defaults every live vocal to both effects on, and nothing else gets a chain", () => {
    const allocation = allocate(DEFAULT_PATCH_PLAN);
    expect(portForRow(allocation, LEAD)?.vocalFx).toEqual({ pitchCorrection: true, deEsser: true });
    expect(portForRow(allocation, BACKING)?.vocalFx).toEqual({ pitchCorrection: true, deEsser: true });
    expect(portForRow(allocation, "drum.kick#0")?.vocalFx).toBeUndefined();
  });

  it("pitch correction off: no PCORR pre insert, and the engine is blanked when unused", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setVocalFx", key: LEAD, effect: "pitchCorrection", on: false });
    expect(plan.fx).toEqual({ vocals: [{ key: LEAD, pitchCorrection: false }] });
    let snap = night(plan);
    expect(strip(snap, plan, LEAD).preins).toMatchObject({ on: false, ins: "NONE" });
    // The de-esser stays.
    expect(strip(snap, plan, LEAD).postins).toMatchObject({ on: true });
    // The backing keeps its PCORR; one engine is still loaded.
    const backingSlot = strip(snap, plan, BACKING).preins!.ins!;
    expect(Object.values(models(snap)).filter((mdl) => mdl === "PCORR")).toHaveLength(1);
    expect(models(snap)[backingSlot.slice(2)]).toBe("PCORR");

    // Off on both: no PCORR survives anywhere in the file.
    plan = edit(plan, { type: "setVocalFx", key: BACKING, effect: "pitchCorrection", on: false });
    snap = night(plan);
    expect(strip(snap, plan, BACKING).preins).toMatchObject({ on: false, ins: "NONE" });
    expect(Object.values(models(snap))).not.toContain("PCORR");
    const rack = buildShowPackage({ eventName: "Gig", bands, plan, archive: false }).fxRack;
    expect(rack.slots.some((slot) => slot.model === "PCORR")).toBe(false);
  });

  it("de-esser off: no DE-S2 post insert, and the engine is blanked when unused", () => {
    let plan = DEFAULT_PATCH_PLAN;
    for (const key of [LEAD, BACKING]) {
      plan = edit(plan, { type: "setVocalFx", key, effect: "deEsser", on: false });
    }
    const snap = night(plan);
    for (const key of [LEAD, BACKING]) {
      expect(strip(snap, plan, key).postins).toMatchObject({ on: false, ins: "NONE" });
      expect(strip(snap, plan, key).preins).toMatchObject({ on: true });
    }
    expect(Object.values(models(snap))).not.toContain("DE-S2");
  });

  it("band scenes carry the same chain as the night", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "setVocalFx", key: LEAD, effect: "pitchCorrection", on: false });
    const scene = buildBandSnap(loadDefaultTemplate(), allocate(plan), headliners);
    expect(strip(scene, plan, LEAD).preins).toMatchObject({ on: false, ins: "NONE" });
  });

  it("switching back on removes the entry, so an untouched plan stores no fx", () => {
    const off = edit(DEFAULT_PATCH_PLAN, { type: "setVocalFx", key: LEAD, effect: "deEsser", on: false });
    const on = edit(off, { type: "setVocalFx", key: LEAD, effect: "deEsser", on: true });
    expect(on).toEqual(DEFAULT_PATCH_PLAN);
    expect("fx" in on).toBe(false);
  });

  it("survives other edits and a reset of the patch", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setVocalFx", key: LEAD, effect: "deEsser", on: false });
    plan = edit(plan, { type: "rename", key: LEAD, name: "Lead" });
    plan = edit(plan, { type: "setSecondSnake", on: true });
    expect(plan.fx?.vocals).toEqual([{ key: LEAD, deEsser: false }]);
    expect(portForRow(allocate(plan), LEAD)?.vocalFx).toEqual({ pitchCorrection: true, deEsser: false });
    plan = edit(plan, { type: "resetAll" });
    expect(plan.fx?.vocals).toEqual([{ key: LEAD, deEsser: false }]);
  });

  it("describes itself for the undo history", () => {
    const allocation = allocate(DEFAULT_PATCH_PLAN);
    expect(
      describePatchEdit({ type: "setVocalFx", key: LEAD, effect: "pitchCorrection", on: false }, allocation),
    ).toBe("Maya: pitch correction off");
    expect(describePatchEdit({ type: "setVocalFx", key: LEAD, effect: "deEsser", on: true }, allocation)).toBe(
      "Maya: de-esser on",
    );
  });

  it("with everything on, plans exactly what it planned before the switches", () => {
    const engines = [
      { slot: 11, model: "DE-S2" },
      { slot: 12, model: "PCORR" },
      { slot: 13, model: "PCORR" },
    ];
    const vocals = [
      { strip: 1, isLead: false },
      { strip: 2, isLead: true },
    ];
    const plain = planVocalFx(vocals, engines);
    const explicit = planVocalFx(
      vocals.map((vocal) => ({ ...vocal, pitchCorrection: true, deEsser: true })),
      engines,
    );
    expect(explicit).toEqual(plain);
    expect(plain.assignments).toEqual([
      { strip: 2, pcorrSlot: 12, deesserSlot: 11 },
      { strip: 1, pcorrSlot: 13, deesserSlot: plain.additions[0]!.slot },
    ]);
  });

  it("never clones a model the blueprint does not load", () => {
    const plan = planVocalFx([{ strip: 1, isLead: true }], [{ slot: 11, model: "DE-S2" }]);
    expect(plan.additions).toEqual([]);
    expect(plan.assignments).toEqual([{ strip: 1, pcorrSlot: null, deesserSlot: 11 }]);
  });
});

describe("X32 and X Air FX racks", () => {
  it("X32: the scene writes no FX, so every slot stays as the desk has it", () => {
    const result = buildShowPackage({ eventName: "Gig", bands, target: "x32" });
    const scene = strFromU8(unzipSync(result.zipBytes)["Default.scn"]!);
    expect(scene).not.toMatch(/^\/fx\//m);
    expect(result.fxRack.desk).toBe("x32");
    expect(result.fxRack.slots).toHaveLength(8);
    expect(result.fxRack.slots.every((slot) => slot.state === "desk" && slot.model === null)).toBe(true);
    expect(result.fxRack.summary).toMatch(/leaves the FX rack as it is on the desk/);
  });

  it("XR18: lists the four engines the scene writes, fed by sends that start off", () => {
    const result = buildShowPackage({ eventName: "Gig", bands, target: "xair" });
    const scene = strFromU8(unzipSync(result.zipBytes)["Default.scn"]!);
    const rack = result.fxRack;
    expect(rack.slots.map((slot) => slot.model)).toEqual(["VRM", "HALL", "MODD", "DIMC"]);
    for (const slot of rack.slots) {
      expect(scene).toContain(`/fx/${slot.slot} ${slot.model} `);
      expect(slot.state).toBe("loaded");
      expect(slot.feeds).toEqual([]);
      expect(slot.feedNote).toMatch(new RegExp(`FX ${slot.slot} send starts off`));
      expect(slot.returns).toBe(`Comes back on FX return ${slot.slot}, on at 0 dB into the main mix.`);
    }
    expect(rack.slots[1]).toMatchObject({ name: "Reverb (hall)" });
  });

  it("XR18: a channel whose FX send is on shows as feeding that slot", () => {
    const text = [
      '/ch/01/config "Maya" 1 In01 U01',
      "/ch/01/mix/08   -oo ON POST",
      "/fx/2 HALL OFF",
      "/rtn/2/mix ON   0.0 ON +0",
    ].join("\n");
    const slot = sceneFxRack("xair", text).slots[1]!;
    expect(slot).toMatchObject({ state: "active", feeds: ["Maya (ch 1)"], feedNote: null });
  });

  it("Mixing Station: names the baseline FX block each scene carries, unchanged", () => {
    for (const [target, desk, slots] of [
      ["xair-ms", "xr18", 4],
      ["x32-ms", "x32", 8],
    ] as const) {
      const result = buildShowPackage({ eventName: "Gig", bands, target });
      const msz = Object.values(unzipSync(result.zipBytes))[0]!;
      const inner = unzipSync(msz);
      const json = Object.entries(inner).find(([name]) => name !== "preset_meta_info.json")![1];
      const fx = (JSON.parse(strFromU8(json)) as { fx: Array<{ fxName: string }> }).fx;
      // What the rack reads is exactly what the file carries.
      expect(fx.map((entry) => ({ name: entry.fxName }))).toEqual(mixingStationFx(desk));
      expect(result.fxRack.slots).toHaveLength(slots);
      expect(result.fxRack.slots.map((slot) => slot.model)).toEqual(fx.map((entry) => entry.fxName));
      expect(result.fxRack.slots.every((slot) => slot.state === "desk")).toBe(true);
    }
  });
});
