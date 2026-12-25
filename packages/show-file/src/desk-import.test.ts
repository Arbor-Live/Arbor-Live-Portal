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

  const x32Scene = (show = bands) =>
    strFromU8(unzipSync(buildShowPackage({ eventName: "Night", bands: show, target: "x32" }).zipBytes)["Default.scn"]!);
  const headamp = (index: number) => `/headamp/${String(index).padStart(3, "0")}`;

  it("reads our own X32 scene back with nothing to change", () => {
    const long: ShowBandInput[] = [
      {
        ...bands[0]!,
        inputs: [
          ...bands[0]!.inputs,
          input({ id: "5", channel: 5, source: "Synthesizer Pad", sourceKey: "keys", stereo: true }),
          input({ id: "6", channel: 6, source: "Tenor Saxophone", sourceKey: "wind.sax.tenor" }),
        ],
      },
    ];
    const patch = allocateEventPatch(long, DEFAULT_PATCH_PLAN);
    expect(deskChanges(readDeskFile(x32Scene(long)), patch, newId)).toEqual([]);
  });

  it("reads X32 names, and 48V from the stage box's preamps only", () => {
    const gtr = portForRow(allocation, "gtr#0")!;
    // Stage-box socket N is headamp 31 + N; 0–31 are the desk's own jacks.
    const scene =
      x32Scene()
        .replace('"Gtr"', '"Tele"')
        .replace(`${headamp(31 + gtr.port)} +0.0 OFF`, `${headamp(31 + gtr.port)} +0.0 ON`) +
      Array.from({ length: 32 }, (_, i) => `${headamp(i)} +0.0 ON\n`).join("");
    const changes = deskChanges(readDeskFile(scene), allocation, newId);
    expect(changes.map((c) => c.op)).toEqual([
      { type: "rename", key: "gtr#0", name: "Tele" },
      { type: "setPhantom", key: "gtr#0", phantom: true },
    ]);
  });

  it("follows an X32 re-patch, and ignores channels on the desk's own inputs", () => {
    const vox = portForRow(allocation, "vox.lead#0")!;
    const scene = [
      '#4.0# "Night" "" %000000000 1',
      "/config/routing/IN A1-8 AN9-16 A17-24 A25-32 AUX1-6",
      `/ch/20/config "Maya" 1 RD ${vox.port}`,
      '/ch/09/config "House mic" 1 RD 9',
    ].join("\n");
    expect(deskChanges(readDeskFile(scene), allocation, newId).map((c) => c.op)).toEqual([
      { type: "rename", key: "vox.lead#0", name: "Maya" },
    ]);
  });

  it("adopts a width change without moving any other channel off its socket", () => {
    const show: ShowBandInput[] = [
      {
        ...bands[0]!,
        inputs: [...bands[0]!.inputs, input({ id: "7", channel: 7, source: "Keys", sourceKey: "keys", stereo: true })],
      },
    ];
    const patch = allocateEventPatch(show, DEFAULT_PATCH_PLAN);
    const snap = buildNightSnap(loadDefaultTemplate(), patch);
    const oh = portForRow(patch, "drum.oh#0")!;
    snap.ae_data.io.in.A[String(oh.port)]!.mode = "M";
    const changes = deskChanges(readDeskFile(JSON.stringify(snap)), patch, newId);
    expect(changes.map((c) => c.op)).toEqual([{ type: "setStereo", key: "drum.oh#0", stereo: false }]);
    const plan = applyPatchEdits(DEFAULT_PATCH_PLAN, changes.map((c) => c.op), (p) => allocateEventPatch(show, p));
    const after = allocateEventPatch(show, plan);
    for (const port of patch.ports.filter((p) => p.used && p.strip !== null)) {
      expect(portForRow(after, port.rowKey)!.port).toBe(port.port);
    }
  });

  it("refuses a file that is neither", () => {
    expect(() => readDeskFile("hello")).toThrow(/WING .snap or an X32 .scn/);
    expect(() => readDeskFile('{"type":"showfile.1"}')).toThrow(/\.show index/);
  });
});
