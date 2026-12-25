import { describe, expect, it } from "vitest";
import type { RiderInputChannel } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdit,
  applyPatchEdits,
  countPatchEdits,
  describePatchEdit,
  fileStem,
  portForRow,
  type PatchEditOp,
  type PatchPlan,
  type ShowBandInput,
} from "./index";
import { buildNightSnap, buildShowPackage, loadDefaultTemplate } from "./node";

function input(
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel {
  return { inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial };
}

function band(name: string, role: ShowBandInput["role"], inputs: RiderInputChannel[]): ShowBandInput {
  return { bandName: name, fileStem: fileStem(name), role, inputs };
}

const openers = band("Openers", "support", [
  input({ id: "o1", channel: 1, source: "Vox", sourceKey: "vox.lead" }),
  input({ id: "o2", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
  input({ id: "o3", channel: 3, source: "Snare", sourceKey: "drum.snare.top" }),
  input({ id: "o4", channel: 4, source: "Gtr", sourceKey: "gtr" }),
  input({ id: "o5", channel: 5, source: "Keys", sourceKey: "keys", inputType: "di", stereo: true }),
]);
const headliners = band("Headliners", "headliner", [
  input({ id: "h1", channel: 1, source: "Maya", sourceKey: "vox.lead" }),
  input({ id: "h2", channel: 2, source: "Bass", sourceKey: "bass", inputType: "di" }),
  input({ id: "h3", channel: 3, source: "Kick", sourceKey: "drum.kick" }),
]);
const bands = [openers, headliners];
const allocate = (plan: PatchPlan) => allocateEventPatch(bands, plan);
const edit = (plan: PatchPlan, op: PatchEditOp) => applyPatchEdit(plan, op, allocate(plan));
const live = (plan: PatchPlan, key: string) => portForRow(allocate(plan), key)!;

describe("patch edits", () => {
  it("gives every live socket its night row key", () => {
    const allocation = allocate(DEFAULT_PATCH_PLAN);
    const keys = allocation.ports.filter((p) => p.used && p.strip !== null).map((p) => p.rowKey);
    expect(keys).toContain("vox.lead#0");
    expect(keys).toContain("drum.kick#0");
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("renames a row on the desk and marks it edited", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "rename", key: "vox.lead#0", name: "  Lead vox  " });
    const port = live(plan, "vox.lead#0");
    expect(port.label).toBe("Lead vox");
    expect(port.edited).toEqual(["name"]);
    const snap = buildNightSnap(loadDefaultTemplate(), allocate(plan));
    expect(snap.ae_data.ch[String(port.strip)]?.name).toBe("Lead vox");
  });

  it("caps a desk name at 16 characters", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "rename",
      key: "vox.lead#0",
      name: "An extremely long channel name",
    });
    expect(live(plan, "vox.lead#0").label).toHaveLength(16);
  });

  it("moving one row freezes the rest and swaps with a same-width occupant", () => {
    const before = allocate(DEFAULT_PATCH_PLAN);
    const vox = portForRow(before, "vox.lead#0")!;
    const kick = portForRow(before, "drum.kick#0")!;
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "move", key: "vox.lead#0", snake: "A", port: kick.port });
    expect(live(plan, "vox.lead#0").port).toBe(kick.port);
    expect(live(plan, "drum.kick#0").port).toBe(vox.port);
    // Nobody else moved.
    for (const port of before.ports.filter((p) => p.used && p.strip !== null)) {
      if (port.rowKey === "vox.lead#0" || port.rowKey === "drum.kick#0") continue;
      expect(live(plan, port.rowKey).port).toBe(port.port);
    }
  });

  it("moves a row onto a free socket without disturbing the others", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "move", key: "gtr#0", snake: "A", port: 16 });
    const allocation = allocate(plan);
    expect(portForRow(allocation, "gtr#0")!.port).toBe(16);
    expect(allocation.warnings.filter((w) => w.includes("pinned") || w.includes("could not take"))).toEqual([]);
  });

  it("snaps a stereo row dropped on an even socket to its odd pair start", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "move", key: "keys#0", snake: "A", port: 14 });
    const keys = live(plan, "keys#0");
    expect(keys.port).toBe(13);
    expect(keys.stereo).toBe(true);
  });

  it("moves a row onto the second snake", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setSecondSnake", on: true });
    plan = edit(plan, { type: "move", key: "gtr#0", snake: "B", port: 3 });
    const gtr = live(plan, "gtr#0");
    expect(gtr.snake).toBe("B");
    expect(gtr.strip).toBe(19);
  });

  it("re-packs rows pinned to snake B when the second snake goes away", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setSecondSnake", on: true });
    plan = edit(plan, { type: "move", key: "gtr#0", snake: "B", port: 3 });
    plan = edit(plan, { type: "setSecondSnake", on: false });
    expect(live(plan, "gtr#0").snake).toBe("A");
    expect(allocate(plan).warnings.some((w) => w.includes("not out tonight"))).toBe(false);
  });

  it("falls back and warns when a pinned socket is already taken", () => {
    const plan: PatchPlan = {
      secondSnake: false,
      edits: {
        rows: [
          { key: "gtr#0", snake: "A", port: 2 },
          { key: "bass#0", snake: "A", port: 2 },
        ],
      },
    };
    // Pins seat in packing order: bass packs before guitar, so it wins.
    const allocation = allocate(plan);
    expect(portForRow(allocation, "bass#0")!.port).toBe(2);
    expect(portForRow(allocation, "gtr#0")!.port).not.toBe(2);
    expect(portForRow(allocation, "gtr#0")!.edited).not.toContain("socket");
    expect(allocation.warnings.some((w) => w.startsWith("Gtr could not take socket 2"))).toBe(true);
  });

  it("takes a row off the patch and puts it back", () => {
    const removed = edit(DEFAULT_PATCH_PLAN, { type: "remove", key: "gtr#0" });
    const allocation = allocate(removed);
    expect(portForRow(allocation, "gtr#0")).toBeUndefined();
    expect(allocation.removed).toEqual([{ key: "gtr#0", name: "Gtr", bands: [openers.fileStem] }]);
    const restored = edit(removed, { type: "restore", key: "gtr#0" });
    expect(live(restored, "gtr#0")).toBeDefined();
    expect(restored.edits).toBeUndefined();
  });

  it("forces width: mono keys, stereo guitar", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setStereo", key: "keys#0", stereo: false });
    expect(live(plan, "keys#0").stereo).toBe(false);
    plan = edit(plan, { type: "setStereo", key: "gtr#0", stereo: true });
    const gtr = live(plan, "gtr#0");
    expect(gtr.stereo).toBe(true);
    expect(gtr.port % 2).toBe(1);
  });

  it("changes one channel's width without moving any other", () => {
    const sockets = (plan: PatchPlan) =>
      Object.fromEntries(
        allocate(plan)
          .ports.filter((p) => p.used && p.strip !== null && p.rowKey !== "keys#0")
          .map((p) => [p.rowKey, p.port]),
      );
    const before = live(DEFAULT_PATCH_PLAN, "keys#0");
    expect(before.stereo).toBe(true);
    const mono = edit(DEFAULT_PATCH_PLAN, { type: "setStereo", key: "keys#0", stereo: false });
    expect(live(mono, "keys#0").port).toBe(before.port);
    expect(sockets(mono)).toEqual(sockets(DEFAULT_PATCH_PLAN));
    // Its neighbour is still free, so it widens again where it stands.
    const stereo = edit(mono, { type: "setStereo", key: "keys#0", stereo: true });
    expect(live(stereo, "keys#0")).toMatchObject({ port: before.port, stereo: true });
    expect(sockets(stereo)).toEqual(sockets(DEFAULT_PATCH_PLAN));
  });

  it("switches 48V on a guitar but never on a kick", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "setPhantom", key: "gtr#0", phantom: true });
    plan = edit(plan, { type: "setPhantom", key: "drum.kick#0", phantom: true });
    const allocation = allocate(plan);
    expect(portForRow(allocation, "gtr#0")!.phantom).toBe(true);
    expect(portForRow(allocation, "drum.kick#0")!.phantom).toBe(false);
    expect(allocation.warnings.some((w) => w.includes("never gets 48V"))).toBe(true);
    const snap = buildNightSnap(loadDefaultTemplate(), allocation);
    const gtr = portForRow(allocation, "gtr#0")!;
    expect(snap.ae_data.io.in.A[String(gtr.port)]?.vph).toBe(true);
  });

  it("moves a row into another DCA group", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "setGroup", key: "gtr#0", group: "keys" });
    const allocation = allocate(plan);
    const gtr = portForRow(allocation, "gtr#0")!;
    expect(gtr.groupId).toBe("keys");
    // Guitar was the only guitar: its DCA disappears.
    expect(allocation.groups.map((g) => g.id)).not.toContain("guitar");
    const keysDca = allocation.groups.find((g) => g.id === "keys")!.dca;
    expect(gtr.tags).toContain(`#D${keysDca}`);
  });

  it("recolours a strip on the desk", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, { type: "setColor", key: "vox.lead#0", color: 3 });
    const allocation = allocate(plan);
    const vox = portForRow(allocation, "vox.lead#0")!;
    expect(vox.color).toBe(3);
    const snap = buildNightSnap(loadDefaultTemplate(), allocation);
    expect(snap.ae_data.ch[String(vox.strip)]?.col).toBe(3);
  });

  it("patches a write-in for every band and unmutes it in each scene", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "addCustom",
      input: { id: "host", name: "Host mic", sourceKey: "vox.mc" },
    });
    const allocation = allocate(plan);
    const host = portForRow(allocation, "custom:host")!;
    expect(host.custom).toBe(true);
    expect(host.family).toBe("vox");
    expect(Object.keys(host.bandLabels).sort()).toEqual(
      [headliners.fileStem, openers.fileStem].sort(),
    );
    // Vocals sit together: the write-in packs with the voices, not at the end.
    expect(host.port).toBeLessThan(portForRow(allocation, "drum.kick#0")!.port);

    const pkg = buildShowPackage({ eventName: "Night", bands, plan });
    expect(pkg.preview.some((row) => row.name === "Host mic")).toBe(true);
  });

  it("adds a write-in on a socket without shifting anything else", () => {
    const before = allocate(DEFAULT_PATCH_PLAN);
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "addCustom",
      input: { id: "host", name: "Host mic", sourceKey: "vox.mc" },
      at: { snake: "A", port: 16 },
    });
    const after = allocate(plan);
    expect(portForRow(after, "custom:host")!.port).toBe(16);
    for (const port of before.ports.filter((p) => p.used && p.strip !== null)) {
      expect(portForRow(after, port.rowKey)!.port).toBe(port.port);
    }
  });

  it("runs a stereo write-in mono on the socket picked when its neighbour is in use", () => {
    const full = [
      band(
        "Choir",
        "headliner",
        Array.from({ length: 15 }, (_, i) =>
          input({ id: `m${i}`, channel: i + 1, source: `Vox ${i + 1}`, sourceKey: "vox.bgv" }),
        ),
      ),
    ];
    for (const secondSnake of [false, true]) {
      const start: PatchPlan = { ...DEFAULT_PATCH_PLAN, secondSnake };
      const before = allocateEventPatch(full, start);
      const plan = applyPatchEdit(
        start,
        {
          type: "addCustom",
          input: { id: "lap", name: "Laptop", sourceKey: "pb", stereo: true },
          at: { snake: "A", port: 16 },
        },
        before,
      );
      const after = allocateEventPatch(full, plan);
      expect(portForRow(after, "custom:lap")).toMatchObject({ snake: "A", port: 16, stereo: false });
      for (const port of before.ports.filter((p) => p.used && p.strip !== null)) {
        expect(portForRow(after, port.rowKey)).toMatchObject({ snake: port.snake, port: port.port });
      }
    }
  });

  it("starts a stereo write-in on the odd socket when the pair is free", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "addCustom",
      input: { id: "lap", name: "Laptop", sourceKey: "pb", stereo: true },
      at: { snake: "A", port: 16 },
    });
    expect(live(plan, "custom:lap")).toMatchObject({ port: 15, stereo: true });
  });

  it("limits a write-in to the sets that use it", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "addCustom",
      input: { id: "sax", name: "Guest sax", sourceKey: "wind.sax.tenor", bands: [headliners.fileStem] },
    });
    const sax = live(plan, "custom:sax");
    expect(Object.keys(sax.bandLabels)).toEqual([headliners.fileStem]);
    expect(sax.groupId).toBe("winds");
  });

  it("keeps a write-in muted when the only band it was for leaves the bill", () => {
    const plan = edit(DEFAULT_PATCH_PLAN, {
      type: "addCustom",
      input: { id: "host", name: "Host mic", sourceKey: "vox.mc", bands: ["Cancelled"] },
    });
    const allocation = allocate(plan);
    expect(portForRow(allocation, "custom:host")!.bandLabels).toEqual({});
    expect(allocation.warnings.some((w) => w.startsWith("Host mic was only for bands"))).toBe(true);
  });

  it("deletes a write-in outright when removed", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "addCustom", input: { id: "x", name: "Laptop", stereo: true } });
    plan = edit(plan, { type: "rename", key: "custom:x", name: "Playback" });
    expect(plan.edits?.custom?.[0]?.name).toBe("Playback");
    plan = edit(plan, { type: "remove", key: "custom:x" });
    expect(plan.edits).toBeUndefined();
    expect(allocate(plan).removed).toEqual([]);
  });

  it("re-pack forgets pins and reset-all returns to the riders", () => {
    let plan = edit(DEFAULT_PATCH_PLAN, { type: "move", key: "gtr#0", snake: "A", port: 16 });
    plan = edit(plan, { type: "rename", key: "gtr#0", name: "Strat" });
    const repacked = edit(plan, { type: "repack" });
    expect(repacked.edits?.rows).toEqual([{ key: "gtr#0", name: "Strat" }]);
    expect(edit(plan, { type: "resetAll" }).edits).toBeUndefined();
    // One drag pins the layout but counts as the rename only.
    expect(countPatchEdits(plan)).toBe(1);
  });

  it("drops stale edits for rows no rider has any more, without failing", () => {
    const plan: PatchPlan = {
      secondSnake: false,
      edits: { rows: [{ key: "wind.flute#0", name: "Flute", snake: "A", port: 1 }] },
    };
    expect(() => allocate(plan)).not.toThrow();
    expect(live(plan, "vox.lead#0").port).toBe(1);
  });

  it("applies a batch of edits in order", () => {
    const plan = applyPatchEdits(
      DEFAULT_PATCH_PLAN,
      [
        { type: "addCustom", input: { id: "h", name: "Host", sourceKey: "vox.mc" } },
        { type: "rename", key: "vox.lead#0", name: "Lead" },
        { type: "move", key: "custom:h", snake: "A", port: 16 },
      ],
      allocate,
    );
    expect(live(plan, "custom:h").port).toBe(16);
    expect(live(plan, "vox.lead#0").label).toBe("Lead");
  });

  it("seats a stereo row on box B's free pair before collapsing it on box A", () => {
    const busy = band("Busy", "headliner", [
      ...Array.from({ length: 15 }, (_, i) =>
        input({ id: `m${i}`, channel: i + 1, source: `Vox ${i + 1}`, sourceKey: "vox.bgv" }),
      ),
      input({ id: "pb", channel: 16, source: "Tracks", sourceKey: "pb", stereo: true }),
    ]);
    const allocation = allocateEventPatch([busy], { secondSnake: true });
    const tracks = portForRow(allocation, "pb#0")!;
    expect(tracks.snake).toBe("B");
    expect(tracks.stereo).toBe(true);
    // Moving something afterwards keeps the pair where it is.
    const plan = applyPatchEdit(
      { secondSnake: true },
      { type: "move", key: "vox.bgv#0", snake: "B", port: 16 },
      allocation,
    );
    const after = portForRow(allocateEventPatch([busy], plan), "pb#0")!;
    expect([after.snake, after.port, after.stereo]).toEqual(["B", tracks.port, true]);
  });

  it("keeps a pinned stereo row on its socket, mono, when no pair fits there", () => {
    const plan: PatchPlan = { secondSnake: false, edits: { rows: [{ key: "keys#0", snake: "A", port: 16 }] } };
    const allocation = allocate(plan);
    const keys = portForRow(allocation, "keys#0")!;
    expect([keys.port, keys.stereo]).toEqual([16, false]);
    expect(allocation.warnings.some((w) => w.startsWith("Keys runs mono on socket 16"))).toBe(true);
  });

  it("describes edits in plain words", () => {
    const allocation = allocate(DEFAULT_PATCH_PLAN);
    expect(describePatchEdit({ type: "rename", key: "vox.lead#0", name: "Maya" }, allocation)).toBe(
      "Rename Vox → Maya",
    );
    expect(describePatchEdit({ type: "move", key: "gtr#0", snake: "B", port: 7 }, allocation)).toBe(
      "Move Gtr to Snake B socket 7 (23)",
    );
    // An add says everything it switches on, and which sets it is for.
    expect(
      describePatchEdit(
        {
          type: "addCustom",
          input: { id: "x", name: "Choir", phantom: true, bands: [openers.fileStem] },
          at: { snake: "A", port: 16 },
        },
        allocation,
      ),
    ).toBe("Add Choir on Snake A socket 16, 48V on, only for Openers");
  });
});
