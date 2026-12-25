import { describe, expect, it } from "vitest";
import type { RiderInputChannel, RiderMonitorMix } from "@arbor/rider-document";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  channelSignalPath,
  checkStartingFile,
  fileStem,
  nightSignalOverview,
  portForRow,
  type ShowBandInput,
} from "./index";
import { DEFAULT_TEMPLATE_FX_ENGINES } from "./fx-plan";
import { buildBandSnap, buildNightSnap, loadDefaultTemplate, loadStartingBlueprint } from "./node";

function input(
  partial: Partial<RiderInputChannel> & Pick<RiderInputChannel, "id" | "channel" | "source">,
): RiderInputChannel {
  return { inputType: "mic", stand: "tall_boom", phantom: false, providedBy: "arbor", ...partial };
}

const mix = (id: string, mixNumber: number, label: string, type: RiderMonitorMix["type"] = "wedge"): RiderMonitorMix => ({
  id,
  mixNumber,
  label,
  type,
  sends: 1,
});

function band(
  name: string,
  role: ShowBandInput["role"],
  inputs: RiderInputChannel[],
  monitorMixes: RiderMonitorMix[] = [],
): ShowBandInput {
  return { bandName: name, fileStem: fileStem(name), role, inputs, monitorMixes };
}

const openers = band(
  "Openers",
  "support",
  [
    input({ id: "o1", channel: 1, source: "Lead Vox", sourceKey: "vox.lead" }),
    input({ id: "o2", channel: 2, source: "Kick", sourceKey: "drum.kick" }),
    input({ id: "o3", channel: 3, source: "Snare", sourceKey: "drum.snare.top" }),
    input({ id: "o4", channel: 4, source: "Gtr", sourceKey: "gtr" }),
    input({ id: "o5", channel: 5, source: "Keys", sourceKey: "keys", inputType: "di", stereo: true }),
  ],
  [mix("om1", 1, "Vocals")],
);
const headliners = band(
  "Headliners",
  "headliner",
  [
    input({ id: "h1", channel: 1, source: "Maya", sourceKey: "vox.lead" }),
    input({ id: "h2", channel: 2, source: "BV", sourceKey: "vox.backing" }),
    input({ id: "h3", channel: 3, source: "Bass", sourceKey: "bass", inputType: "di" }),
    input({ id: "h4", channel: 4, source: "Kick In", sourceKey: "drum.kick" }),
  ],
  [mix("hm1", 1, "Maya"), mix("hm2", 2, "Drums"), mix("hm3", 3, "Bass IEM", "iem")],
);
const bands = [openers, headliners];
const allocation = allocateEventPatch(bands, DEFAULT_PATCH_PLAN);

describe("channel signal path", () => {
  it("walks a lead vocal from each band's name to the desk strip it lands on", () => {
    const port = portForRow(allocation, "vox.lead#0")!;
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "vox.lead#0")!;

    expect(path.source.perBand).toEqual([
      { fileStem: "Openers", bandName: "Openers", name: "Lead Vox", capture: "mic" },
      { fileStem: "Headliners", bandName: "Headliners", name: "Maya", capture: "mic" },
    ]);
    expect(path.stageBox).toMatchObject({ snake: "A", port: port.port, stereo: false, phantom: false });
    expect(path.link.aes50).toBe(`A.${port.port}`);
    // Socket N → strip N.
    expect(path.strip.strip).toBe(port.strip);
  });

  it("gives a vocal the generator's processing and its PCORR / DE-S2 inserts", () => {
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "vox.lead#0")!;
    expect(path.processing).toMatchObject({
      highPass: { on: true, hz: 80 },
      gate: { on: false },
      compressor: { on: true, ratio: 3 },
      eq: { on: false },
    });
    expect(path.processing.inserts.map((insert) => [insert.point, insert.model])).toEqual([
      ["pre", "PCORR"],
      ["post", "DE-S2"],
    ]);
    // The view's inserts match what the build writes on the strip.
    const snap = buildNightSnap(loadDefaultTemplate(), allocation);
    const channel = snap.ae_data.ch[String(path.strip.strip)] as Record<string, { ins?: string }>;
    expect(channel.preins?.ins).toBe(`FX${path.processing.inserts[0]!.slot}`);
    expect(channel.postins?.ins).toBe(`FX${path.processing.inserts[1]!.slot}`);
    // A vocal is sent to the vocal reverb, which the Vox FX DCA rides.
    expect(path.outputs.fxSend).toMatchObject({ bus: 13, kind: "vocal", dca: { name: "Vox FX DCA" } });
    const sends = channel.send as unknown as Record<string, { on?: boolean }>;
    expect([sends["13"]!.on, sends["14"]!.on]).toEqual([true, false]);
  });

  it("puts each vocal on its own USER1 fader", () => {
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "vox.lead#0")!;
    expect(path.control.fader).not.toBeNull();
    expect(path.control.riddenFrom).toBeNull();
    expect(path.control.dcas.map((dca) => dca.name)).toContain("Vocals");
  });

  it("rides a drum from the Drums DCA, gated, with no inserts", () => {
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "drum.snare.top#0")!;
    expect(path.processing).toMatchObject({
      highPass: { on: true },
      gate: { on: true },
      compressor: { on: true },
      eq: { on: true },
      inserts: [],
      vocal: false,
    });
    expect(path.control.fader).toBeNull();
    expect(path.control.riddenFrom).toMatchObject({ name: "Drums", page: 1 });
    expect(path.stageBox.phantomLocked).toBe(true);
    // Drums go to the plate, not the vocal reverb.
    expect(path.outputs.fxSend).toMatchObject({ bus: 14, kind: "drum" });
    expect(channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "bass#0")!.outputs.fxSend).toBeNull();
  });

  it("sends to every monitor bus and lists mains on box A outputs 7/8", () => {
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "drum.kick#0")!;
    expect(path.outputs.main.map((output) => [output.snake, output.output, output.feed])).toEqual([
      ["A", 7, "Main L"],
      ["A", 8, "Main R"],
    ]);
    expect(path.outputs.monitors.map((monitor) => monitor.bus)).toEqual(
      allocation.monitors.map((monitor) => monitor.bus),
    );
    const iem = path.outputs.monitors.find((monitor) => monitor.kind === "iem")!;
    expect(iem.outputs).toHaveLength(2);
    expect(iem.mixes).toEqual([{ bandName: "Headliners", label: "Bass IEM" }]);
  });

  it("marks a stereo row with both sockets", () => {
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "keys#0")!;
    expect(path.stageBox.stereo).toBe(true);
    expect(path.stageBox.rightPortLabel).toBe(String(path.stageBox.port + 1));
    expect(path.link.aes50Right).toBe(`A.${path.stageBox.port + 1}`);
    expect(path.source.perBand[0]!.capture).toBe("di");
  });

  it("knows which band scenes it is live in and which scenes recall it", () => {
    const keys = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "keys#0")!;
    expect(keys.scenes.perBand.map((scene) => [scene.bandName, scene.live])).toEqual([
      ["Openers", true],
      ["Headliners", false],
    ]);
    // Keys unmute for the openers and mute for the headliners: both recall it.
    expect(keys.scenes.perBand.every((scene) => scene.recalled)).toBe(true);

    // The kick is live in both sets, so the headliner scene leaves it alone —
    // exactly what the band snap's scope says.
    const kick = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "drum.kick#0")!;
    const snap = buildBandSnap(loadDefaultTemplate(), allocation, headliners, { previous: openers });
    const inScope = snap.scopes!.ch[kick.strip.strip - 1] === "+";
    expect(kick.scenes.perBand[1]!.recalled).toBe(inScope);

    const full = channelSignalPath(allocation, { scopeScenes: false }, "drum.kick#0")!;
    expect(full.scenes.scoped).toBe(false);
    expect(full.scenes.perBand.every((scene) => scene.recalled)).toBe(true);
  });

  it("returns null for a row that is not on the patch", () => {
    expect(channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "nope#0")).toBeNull();
  });

  it("follows a house file's own engines, never the ones it uses itself", () => {
    const house = loadDefaultTemplate();
    // The only de-esser is on the mains, and one PCORR is all the house loads.
    for (const slot of ["12", "13", "14"]) house.ae_data.fx![slot] = { mdl: "NONE" };
    (house.ae_data.main as Record<string, Record<string, unknown>>)["1"]!.postins = { on: true, ins: "FX11" };
    const check = checkStartingFile(JSON.stringify(house));
    if (!check.ok) throw new Error(check.error);
    const path = channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "vox.lead#0", check.summary)!;
    expect(path.processing.inserts).toEqual([{ point: "pre", model: "PCORR", slot: 15 }]);
    expect(path.processing.complete).toBe(false);
    const channel = buildNightSnap(loadStartingBlueprint(house), allocation).ae_data.ch[
      String(path.strip.strip)
    ] as Record<string, { ins?: string }>;
    expect(channel.preins?.ins).toBe("FX15");
    expect(channel.postins?.ins).toBe("NONE");
  });

  it("leaves a vocal past the loaded engines without that insert", () => {
    const choir = band(
      "Choir",
      "headliner",
      Array.from({ length: 8 }, (_, index) =>
        input({ id: `c${index}`, channel: index + 1, source: `Voice ${index + 1}`, sourceKey: "vox.backing" }),
      ),
    );
    const big = allocateEventPatch([choir], DEFAULT_PATCH_PLAN);
    const snap = buildNightSnap(loadDefaultTemplate(), big);
    for (const port of big.ports.filter((p) => p.used && p.strip !== null)) {
      const path = channelSignalPath(big, DEFAULT_PATCH_PLAN, port.rowKey)!;
      const channel = snap.ae_data.ch[String(port.strip)] as Record<string, { on?: boolean; ins?: string }>;
      const pre = path.processing.inserts.find((insert) => insert.point === "pre");
      const post = path.processing.inserts.find((insert) => insert.point === "post");
      expect(channel.preins?.on ? channel.preins.ins : null).toBe(pre ? `FX${pre.slot}` : null);
      expect(channel.postins?.on ? channel.postins.ins : null).toBe(post ? `FX${post.slot}` : null);
    }
  });
});

describe("night signal overview", () => {
  it("summarises stage → snakes → desk → outputs, with the rig furniture", () => {
    const night = nightSignalOverview(allocation, DEFAULT_PATCH_PLAN);
    const live = allocation.ports.filter((p) => p.used && p.strip !== null);
    expect(night.sources.inputs).toBe(live.length);
    expect(night.sources.bands).toBe(2);
    expect(night.snakes).toEqual([
      {
        snake: "A",
        label: "Snake A",
        range: "A.1–16",
        socketsUsed: allocation.ports.filter((p) => p.used).length,
        capacity: 16,
        daisyChained: false,
      },
    ]);
    expect(night.desk.channels).toBe(live.length);
    expect(night.desk.dcas.map((dca) => dca.name)).toEqual(
      expect.arrayContaining(["Vocals", "Drums"]),
    );
    expect(night.outputs.main.map((output) => output.output)).toEqual([7, 8]);
    expect(night.outputs.monitors).toHaveLength(allocation.monitors.length);
    expect(night.outputs.fxReturns?.buses).toEqual([13, 14]);
    expect(night.furniture).toEqual({
      talkback: { strip: 40, localInput: 24 },
      usbMusic: { channel: 41, aux: 1, fader: { page: 1, fader: 12 } },
    });
    expect(night.scenes).toEqual({ count: 3, scoped: true, bands: ["Openers", "Headliners"] });
    expect(night.channels.map((channel) => channel.strip)).toEqual(
      live.map((p) => p.strip).sort((a, b) => a! - b!),
    );
  });

  it("describes a house file's own talkback, and only the reverbs it returns", () => {
    const house = loadDefaultTemplate();
    (house.ae_data.cfg as { talk: { assign: string } }).talk.assign = "CH38";
    house.ae_data.ch["38"]!.in!.conn = { grp: "LCL", in: 7, altgrp: "OFF", altin: 1 };
    const plate = (house.ae_data.bus as Record<string, Record<string, unknown>>)["14"]!;
    plate.preins = { on: false, ins: "NONE" };
    plate.postins = { on: false, ins: "NONE" };
    const check = checkStartingFile(JSON.stringify(house));
    if (!check.ok) throw new Error(check.error);
    const night = nightSignalOverview(allocation, DEFAULT_PATCH_PLAN, check.summary);
    expect(night.furniture.talkback).toEqual({ strip: 38, localInput: 7 });
    expect(night.outputs.fxReturns?.buses).toEqual([13]);
    expect(channelSignalPath(allocation, DEFAULT_PATCH_PLAN, "drum.kick#0", check.summary)!.outputs.fxSend).toBeNull();
  });

  it("names box B as daisy-chained on A.17–32", () => {
    const night = nightSignalOverview(
      allocateEventPatch(bands, { secondSnake: true }),
      DEFAULT_PATCH_PLAN,
    );
    expect(night.snakes.map((snake) => [snake.label, snake.range, snake.daisyChained])).toEqual([
      ["Snake A", "A.1–16", false],
      ["Snake B", "A.17–32", true],
    ]);
  });
});

describe("template FX engines", () => {
  it("match the engines Default.snap ships loaded", () => {
    const fx = loadDefaultTemplate().ae_data.fx ?? {};
    const loaded = Object.entries(fx)
      .map(([slot, engine]) => ({ slot: Number(slot), model: engine.mdl ?? "" }))
      .filter((engine) => engine.model && engine.model !== "NONE")
      .sort((a, b) => a.slot - b.slot);
    expect(loaded).toEqual(DEFAULT_TEMPLATE_FX_ENGINES);
  });
});
