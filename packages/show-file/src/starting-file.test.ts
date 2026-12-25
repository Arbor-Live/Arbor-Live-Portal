import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import type { RiderInputChannel } from "@arbor/rider-document";
import { checkStartingFile, fileStem, type ShowBandInput, type WingSnap } from "./index";
import { buildShowPackage, loadDefaultTemplate, loadStartingBlueprint, serializeSnap } from "./node";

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
      input({ id: "4", channel: 4, source: "Gtr", sourceKey: "gtr" }),
    ],
  },
];

const nightSnap = (template: WingSnap) => {
  const pkg = buildShowPackage({ eventName: "Night", bands, template });
  return JSON.parse(strFromU8(unzipSync(pkg.zipBytes)["Default.snap"]!)) as WingSnap;
};

describe("starting file", () => {
  it("accepts Arbor's own blueprint and summarises it", () => {
    const check = checkStartingFile(serializeSnap(loadDefaultTemplate()));
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.summary.fxEngines.map((e) => e.model)).toContain("PLATE");
    expect(check.summary.hasCompactSurface).toBe(true);
    expect(check.notes).toEqual([]);
  });

  it("refuses a .show index, a non-JSON file and a partial snapshot, saying what to do", () => {
    expect(checkStartingFile('{"type":"showfile.1","scenes":{}}')).toMatchObject({ ok: false, error: expect.stringMatching(/\.show index/) });
    expect(checkStartingFile("#4.0# scene")).toMatchObject({ ok: false, error: expect.stringMatching(/isn't a WING snapshot/) });
    const partial = loadDefaultTemplate();
    delete (partial.ae_data as Record<string, unknown>).fx;
    expect(checkStartingFile(JSON.stringify(partial))).toMatchObject({ ok: false, error: expect.stringMatching(/FX engines/) });
  });

  it("carries the starting file's FX and globals into the download", () => {
    const template = loadDefaultTemplate();
    template.ae_data.fx!["2"] = { ...template.ae_data.fx!["2"], mdl: "PLATE", marker: "house-plate" };
    (template.ce_data as Record<string, unknown>).cfg = { ...(template.ce_data!.cfg as object), marker: "house-cfg" };
    const night = nightSnap(template);
    expect((night.ae_data.fx!["2"] as Record<string, unknown>).marker).toBe("house-plate");
    expect((night.ce_data!.cfg as Record<string, unknown>).marker).toBe("house-cfg");
    // The bill still drives the patch: no stale channel name survives.
    expect(night.ae_data.ch["1"]!.name).toBe("Lead");
  });

  it("still builds when the starting file has no pitch correction or de-esser", () => {
    const template = loadDefaultTemplate();
    for (const engine of Object.values(template.ae_data.fx!)) {
      if (engine.mdl === "PCORR" || engine.mdl === "DE-S2") engine.mdl = "NONE";
    }
    const check = checkStartingFile(JSON.stringify(template));
    expect(check.ok && check.notes.length).toBe(2);
    expect(() => nightSnap(template)).not.toThrow();
  });

  it("still builds without a WING Compact surface", () => {
    const template = loadDefaultTemplate();
    delete template.ce_data!.layer!.CMPCT;
    expect(() => nightSnap(template)).not.toThrow();
  });

  /** A console save after a show: gains up, faders up, sends open, a mute group on. */
  function savedAfterAShow(): WingSnap {
    const house = loadDefaultTemplate();
    const strip = house.ae_data.ch["3"] as Record<string, unknown>;
    strip.fdr = 5;
    strip.send = { ...(strip.send as object), "13": { on: true, lvl: 0, mode: "POST" } };
    house.ae_data.io.in.A["3"]!.g = 45;
    house.ae_data.io.in.A["3"]!.vph = true;
    house.ae_data.dca!["1"] = { ...house.ae_data.dca!["1"], fdr: -144, mute: true };
    (house.ae_data.mgrp as Record<string, { mute: boolean }>)["1"]!.mute = true;
    (house.ce_data!.safes as { ch: string }).ch = "+".repeat(40);
    house.scopes = { ch: " ".repeat(40) } as WingSnap["scopes"];
    return house;
  }

  it("never carries last night's gains, faders, sends, mutes or safes onto tonight", () => {
    const night = nightSnap(loadStartingBlueprint(savedAfterAShow()));
    const strip = night.ae_data.ch["3"] as Record<string, unknown>;
    expect(strip.fdr).toBe(-144);
    expect((strip.send as Record<string, { lvl: number }>)["13"]!.lvl).toBe(-144);
    expect(night.ae_data.io.in.A["3"]!.g).toBe(0);
    expect(night.ae_data.io.in.A["3"]!.vph).toBe(false);
    expect(night.ae_data.dca!["1"]).toMatchObject({ fdr: 0, mute: false });
    expect((night.ae_data.mgrp as Record<string, { mute: boolean }>)["1"]!.mute).toBe(false);
    expect((night.ce_data!.safes as { ch: string }).ch.trim()).toBe("");
    // A full-recall band scene must not inherit the file's own recall scope.
    expect(loadStartingBlueprint(savedAfterAShow()).scopes).toBeUndefined();
  });

  it("starts the file's own spare channels, AUX inputs, buses and local preamps silent too", () => {
    const house = loadDefaultTemplate();
    const open = { on: true, lvl: 0, mode: "PRE" };
    const lcl = { grp: "LCL", in: 1, altgrp: "OFF", altin: 1 };
    const host = house.ae_data.ch["33"] as Record<string, unknown>;
    Object.assign(host, { name: "House mic", fdr: 0, mute: false, tags: "#D1", in: { conn: lcl } });
    host.send = { ...(host.send as object), "3": open };
    const laptop = house.ae_data.aux!["2"] as Record<string, unknown>;
    Object.assign(laptop, { name: "Laptop", fdr: 0, mute: false, in: { conn: { ...lcl, grp: "AUX" } } });
    laptop.send = { ...(laptop.send as object), "3": open };
    Object.assign(house.ae_data.aux!["1"]!, { fdr: 3, mute: false });
    const inputs = house.ae_data.io.in as unknown as Record<string, Record<string, Record<string, unknown>>>;
    Object.assign(inputs.LCL!["1"]!, { g: 40, vph: true });
    Object.assign(inputs.LCL!["24"]!, { g: 30 });
    const bus = house.ae_data.bus!["3"] as Record<string, unknown>;
    bus.send = { ...(bus.send as object), MX1: open };

    const night = nightSnap(loadStartingBlueprint(house));
    const quiet = (strip: unknown) => {
      const { fdr, mute, tags, send } = strip as Record<string, unknown>;
      return { fdr, mute, tags, bus3: (send as Record<string, { on: boolean }>)["3"]!.on };
    };
    expect(night.ae_data.ch["33"]!.name).toBe("House mic");
    expect(quiet(night.ae_data.ch["33"])).toEqual({ fdr: -144, mute: true, tags: "", bus3: false });
    expect(night.ae_data.aux!["2"]!.name).toBe("Laptop");
    expect(quiet(night.ae_data.aux!["2"])).toEqual({ fdr: -144, mute: true, tags: "", bus3: false });
    expect(night.ae_data.aux!["1"]).toMatchObject({ fdr: -144, mute: true });
    const after = night.ae_data.io.in as unknown as typeof inputs;
    expect(after.LCL!["1"]).toMatchObject({ g: 0, vph: false });
    // The talkback mic is rig setup, not last night's show.
    expect(after.LCL!["24"]!.g).toBe(30);
    expect((night.ae_data.bus!["3"] as { send: Record<string, { on: boolean }> }).send.MX1!.on).toBe(false);
  });

  it("keeps the house's main and matrix levels, which are the PA's setup", () => {
    const house = loadDefaultTemplate();
    (house.ae_data.main as Record<string, { fdr: number }>)["1"]!.fdr = -6;
    (house.ae_data.mtx as Record<string, { fdr: number }>)["1"]!.fdr = -3;
    const night = nightSnap(loadStartingBlueprint(house));
    expect((night.ae_data.main as Record<string, { fdr: number }>)["1"]!.fdr).toBe(-6);
    expect((night.ae_data.mtx as Record<string, { fdr: number }>)["1"]!.fdr).toBe(-3);
  });

  it("never leaves the talk key on a channel a band uses", () => {
    const house = loadDefaultTemplate();
    const talk = (house.ae_data.cfg as { talk: { assign: string } }).talk;
    talk.assign = "CH3";
    const check = checkStartingFile(JSON.stringify(house));
    expect(check.ok && check.notes.join(" ")).toMatch(/Talkback was on CH3.*moves to channel 40/);
    const night = nightSnap(loadStartingBlueprint(house));
    expect((night.ae_data.cfg as { talk: { assign: string } }).talk.assign).toBe("CH40");
    expect(night.ae_data.ch["40"]).toMatchObject({ name: "TALKBACK", in: { conn: { grp: "LCL", in: 24 } } });
  });

  it("frees an effect the house had on a wedge nobody uses tonight", () => {
    const house = loadDefaultTemplate();
    house.ae_data.fx!["5"] = { mdl: "GEQ" };
    Object.assign(house.ae_data.bus!["4"] as object, { name: "Drum Mon", preins: { on: true, ins: "FX5" } });
    const night = nightSnap(loadStartingBlueprint(house));
    expect((night.ae_data.bus!["4"] as { preins: { ins: string } }).preins.ins).toBe("NONE");
    expect(night.ae_data.fx!["5"]!.mdl).toBe("NONE");
  });

  it("refuses a snapshot in another format rather than mixing two", () => {
    const old = { ...loadDefaultTemplate(), type: "snapshot.9" };
    expect(checkStartingFile(JSON.stringify(old))).toMatchObject({ ok: false, error: expect.stringMatching(/saved as snapshot\.9/) });
    const { type: _type, ...untyped } = loadDefaultTemplate();
    expect(checkStartingFile(JSON.stringify(untyped))).toMatchObject({ ok: false });
  });

  it("keeps a spare channel on a local input, but not one fed from a stage-box socket", () => {
    const house = loadDefaultTemplate();
    house.ae_data.ch["33"] = {
      ...house.ae_data.ch["33"],
      name: "House mic",
      in: { conn: { grp: "LCL", in: 1, altgrp: "OFF", altin: 1 } },
    };
    house.ae_data.ch["34"] = {
      ...house.ae_data.ch["34"],
      name: "Old gtr",
      in: { conn: { grp: "A", in: 5, altgrp: "OFF", altin: 1 } },
    };
    const night = nightSnap(loadStartingBlueprint(house));
    expect(night.ae_data.ch["33"]!.name).toBe("House mic");
    expect(night.ae_data.ch["34"]!.in!.conn!.grp).toBe("OFF");
  });

  it("keeps a house effect on the mains, and never lends its engine to a vocal", () => {
    const house = loadDefaultTemplate();
    house.ae_data.fx!["3"] = { mdl: "GEQ", marker: "house-eq" };
    // The only de-esser engine sits on the mains.
    (house.ae_data.main as Record<string, Record<string, unknown>>)["1"] = {
      ...(house.ae_data.main as Record<string, Record<string, unknown>>)["1"],
      preins: { on: true, ins: "FX3" },
      postins: { on: true, ins: "FX11" },
    };
    const check = checkStartingFile(JSON.stringify(house));
    expect(check.ok && check.summary.fxEngines.filter((e) => e.reserved).map((e) => e.slot)).toEqual([1, 2, 3, 11]);
    const night = nightSnap(loadStartingBlueprint(house));
    expect(night.ae_data.fx!["3"]).toMatchObject({ mdl: "GEQ", marker: "house-eq" });
    expect(night.ae_data.fx!["11"]!.mdl).toBe("DE-S2");
    const inserts = Object.values(night.ae_data.ch).map((ch) => (ch.postins as { ins?: string } | undefined)?.ins);
    expect(inserts).not.toContain("FX11");
  });

  it("leaves a house talkback wired the way the house has it", () => {
    const house = loadDefaultTemplate();
    house.ae_data.ch["40"]!.in!.conn = { grp: "LCL", in: 8, altgrp: "OFF", altin: 1 };
    expect(nightSnap(loadStartingBlueprint(house)).ae_data.ch["40"]!.in!.conn).toMatchObject({ grp: "LCL", in: 8 });

    (house.ae_data.cfg as { talk: { assign: string } }).talk.assign = "CH38";
    house.ae_data.ch["40"]!.name = "Wireless 4";
    const check = checkStartingFile(JSON.stringify(house));
    expect(check.ok && check.notes.join(" ")).toMatch(/Talkback stays on CH38/);
    expect(nightSnap(loadStartingBlueprint(house)).ae_data.ch["40"]!.name).toBe("Wireless 4");
  });

  it("says when the reverb return buses hold no effect", () => {
    const house = loadDefaultTemplate();
    (house.ae_data.bus!["14"] as Record<string, unknown>).preins = { on: false, ins: "NONE" };
    const check = checkStartingFile(JSON.stringify(house));
    expect(check.ok && check.notes.join(" ")).toMatch(/no effect on bus 14/);
  });

  it("builds the same night from Arbor's own snapshot as from the built-in one", () => {
    expect(nightSnap(loadStartingBlueprint(loadDefaultTemplate()))).toEqual(nightSnap(loadDefaultTemplate()));
  });
});
