import { describe, expect, it } from "vitest";
import type { RiderInputChannel } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdit,
  customIndexToFader,
  faderRefsFromPages,
  faderToCustomIndex,
  fileStem,
  type PatchPlan,
  type ShowBandInput,
} from "./index";
import { buildNightSnap, loadDefaultTemplate } from "./node";

const input = (
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel => ({ inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial });

const bands: ShowBandInput[] = [
  {
    bandName: "Night",
    fileStem: fileStem("Night"),
    role: "headliner",
    inputs: [
      input({ id: "1", channel: 1, source: "Lead", sourceKey: "vox.lead" }),
      input({ id: "2", channel: 2, source: "BV", sourceKey: "vox.bgv" }),
      input({ id: "3", channel: 3, source: "Kick", sourceKey: "drum.kick" }),
      input({ id: "4", channel: 4, source: "Snare", sourceKey: "drum.snare.top" }),
      input({ id: "5", channel: 5, source: "Gtr", sourceKey: "gtr" }),
      input({ id: "6", channel: 6, source: "Bass", sourceKey: "bass" }),
    ],
  },
];
const allocate = (plan: PatchPlan) => allocateEventPatch(bands, plan);
const faders = (plan: PatchPlan) =>
  allocate(plan).layers.flatMap((page) =>
    page.slots.map((slot, i) => [`${(page.page - 1) * 12 + page.positions[i]!}`, slot.name] as const),
  );

describe("fader setup", () => {
  it("smart is the default and keeps USB on fader 12", () => {
    const list = faders(DEFAULT_PATCH_PLAN);
    expect(list[0]).toEqual(["1", "Vocals"]);
    expect(list).toContainEqual(["12", "USB 1/2"]);
  });

  it("DCAs only gives one fader per group (a lone channel stays a channel)", () => {
    const plan = applyPatchEdit(DEFAULT_PATCH_PLAN, { type: "setFaderPreset", preset: "dcas" }, allocate(DEFAULT_PATCH_PLAN));
    const names = faders(plan).map(([, name]) => name);
    expect(names).toEqual(["Vocals", "Vox FX DCA", "Gtr", "Bass", "Drums", "USB 1/2"]);
  });

  it("every channel puts each channel on its own fader in channel order, DCAs after", () => {
    const plan = applyPatchEdit(DEFAULT_PATCH_PLAN, { type: "setFaderPreset", preset: "channels" }, allocate(DEFAULT_PATCH_PLAN));
    const names = faders(plan).map(([, name]) => name);
    expect(names.slice(0, 6)).toEqual(["Lead", "BV", "Kick", "Snare", "Bass", "Gtr"].slice(0, 6).sort((a, b) =>
      allocate(DEFAULT_PATCH_PLAN).ports.find((p) => p.label === a)!.strip! -
      allocate(DEFAULT_PATCH_PLAN).ports.find((p) => p.label === b)!.strip!,
    ));
    expect(names).toContain("Vocals");
  });

  it("a custom layout lands on the exact faders, with blanks and fader 12 kept for USB", () => {
    const custom = Array.from({ length: 23 }, () => ({ kind: "empty" as const })) as Array<
      { kind: "empty" } | { kind: "channel"; key: string } | { kind: "dca"; group: string }
    >;
    custom[faderToCustomIndex(1)] = { kind: "channel", key: "drum.kick#0" };
    custom[faderToCustomIndex(13)] = { kind: "dca", group: "vocals" };
    custom[faderToCustomIndex(2)] = { kind: "channel", key: "gone#0" }; // stale ref → blank
    const plan = applyPatchEdit(DEFAULT_PATCH_PLAN, { type: "setFaderLayout", custom }, allocate(DEFAULT_PATCH_PLAN));
    expect(faders(plan)).toEqual([
      ["1", "Kick"],
      ["12", "USB 1/2"],
      ["13", "Vocals"],
    ]);
    // And it reaches the desk's USER1 bank.
    const snap = buildNightSnap(loadDefaultTemplate(), allocate(plan));
    const bank = (snap.ce_data!.layer!.CMPCT as Record<string, Record<string, { type?: string }>>);
    const user1 = Object.values(bank).find((b) => (b as { name?: string }).name === "USER1") ?? bank["8"]!;
    expect(user1["1"]?.type).toBe("CH");
    expect(user1["13"]?.type).toBe("DCA");
  });

  it("customise starts from what is on screen", () => {
    const allocation = allocate(DEFAULT_PATCH_PLAN);
    const refs = faderRefsFromPages(allocation.layers);
    expect(refs).toHaveLength(23);
    const plan = applyPatchEdit(DEFAULT_PATCH_PLAN, { type: "setFaderLayout", custom: refs }, allocation);
    expect(faders(plan)).toEqual(faders(DEFAULT_PATCH_PLAN));
  });

  it("maps fader numbers around the USB fader", () => {
    expect(faderToCustomIndex(11)).toBe(10);
    expect(faderToCustomIndex(13)).toBe(11);
    expect(customIndexToFader(11)).toBe(13);
    expect(customIndexToFader(0)).toBe(1);
  });

  it("only warns about inputs that lost their fader, never about DCAs alone", () => {
    // 23 singers take all 23 free faders, so only the DCAs are left over.
    const choir: ShowBandInput = {
      ...bands[0]!,
      inputs: Array.from({ length: 23 }, (_, i) =>
        input({ id: `c${i}`, channel: i + 1, source: `Voice ${i + 1}`, sourceKey: "vox.bgv" }),
      ),
    };
    const { warnings } = allocateEventPatch([choir], { secondSnake: true, faders: { preset: "channels" } });
    expect(warnings.filter((warning) => /past the USER1 layer/.test(warning))).toEqual([]);
  });

  it("smart preset and reset clear the stored setup", () => {
    let plan = applyPatchEdit(DEFAULT_PATCH_PLAN, { type: "setFaderPreset", preset: "dcas" }, allocate(DEFAULT_PATCH_PLAN));
    expect(plan.faders).toEqual({ preset: "dcas" });
    plan = applyPatchEdit(plan, { type: "setFaderPreset", preset: "smart" }, allocate(plan));
    expect(plan.faders).toBeUndefined();
  });
});
