import { describe, expect, it } from "vitest";
import type { RiderInputChannel } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdits,
  deskChanges,
  fileStem,
  portForRow,
  readDeskFile,
  type ShowBandInput,
} from "./index";
import { buildNightSnap, buildShowPackage, loadDefaultTemplate, serializeSnap } from "./node";
import { unzipSync, strFromU8 } from "fflate";

const input = (
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel => ({ inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial });

const bands: ShowBandInput[] = [
  {
    bandName: "Night",
    fileStem: fileStem("Night"),
    role: "headliner",
    inputs: [
      input({ id: "1", channel: 1, source: "Vox", sourceKey: "vox.lead" }),
      input({ id: "2", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
      input({ id: "3", channel: 3, source: "Gtr", sourceKey: "gtr" }),
      input({ id: "4", channel: 4, source: "OH", sourceKey: "drum.oh", stereo: true }),
    ],
  },
];
const allocation = allocateEventPatch(bands, DEFAULT_PATCH_PLAN);
let n = 0;
const newId = () => `d${++n}`;

describe("desk file import", () => {
  it("reads our own night snap back with nothing to change", () => {
    const snap = serializeSnap(buildNightSnap(loadDefaultTemplate(), allocation));
    expect(deskChanges(readDeskFile(snap), allocation, newId)).toEqual([]);
  });

  it("adopts names, colours and 48V the engineer changed on the desk", () => {
    const snap = buildNightSnap(loadDefaultTemplate(), allocation);
    const gtr = portForRow(allocation, "gtr#0")!;
    const kick = portForRow(allocation, "drum.kick#0")!;
    snap.ae_data.ch[String(gtr.strip)]!.name = "Strat";
    snap.ae_data.ch[String(gtr.strip)]!.col = 3;
    snap.ae_data.io.in.A[String(gtr.port)]!.vph = true;
    snap.ae_data.io.in.A[String(kick.port)]!.vph = true; // never adopted
    const changes = deskChanges(readDeskFile(JSON.stringify(snap)), allocation, newId);
    expect(changes.map((c) => c.op)).toEqual([
      { type: "rename", key: "gtr#0", name: "Strat" },
      { type: "setColor", key: "gtr#0", color: 3 },
      { type: "setPhantom", key: "gtr#0", phantom: true },
    ]);
  });

  it("offers a write-in for a named socket the patch leaves empty, and ignores desk defaults", () => {
    const snap = buildNightSnap(loadDefaultTemplate(), allocation);
    snap.ae_data.io.in.A["14"] = { ...snap.ae_data.io.in.A["14"], name: "Talkback 2" };
    snap.ae_data.io.in.A["15"] = { ...snap.ae_data.io.in.A["15"], name: "Ch 15" };
    const changes = deskChanges(readDeskFile(JSON.stringify(snap)), allocation, newId);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.op).toMatchObject({
      type: "addCustom",
      input: { name: "Talkback 2" },
      at: { snake: "A", port: 14 },
    });
    const plan = applyPatchEdits(DEFAULT_PATCH_PLAN, changes.map((c) => c.op), (p) => allocateEventPatch(bands, p));
    const after = allocateEventPatch(bands, plan);
    expect(after.ports.find((p) => p.port === 14)!.label).toBe("Talkback 2");
  });

  it("reads X32 scene names and headamps", () => {
    const pkg = buildShowPackage({ eventName: "Night", bands, target: "x32" });
    const files = unzipSync(pkg.zipBytes);
    const scene = strFromU8(files["Default.scn"]!).replace('"Gtr"', '"Tele"');
    const changes = deskChanges(readDeskFile(scene), allocation, newId);
    expect(changes.map((c) => c.op)).toContainEqual({ type: "rename", key: "gtr#0", name: "Tele" });
  });

  it("refuses a file that is neither", () => {
    expect(() => readDeskFile("hello")).toThrow(/WING .snap or an X32 .scn/);
    expect(() => readDeskFile('{"type":"showfile.1"}')).toThrow(/\.show index/);
  });
});
