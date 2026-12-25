import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import type { RiderInputChannel } from "@arbor/rider-document";
import { checkStartingFile, fileStem, type ShowBandInput, type WingSnap } from "./index";
import { buildShowPackage, loadDefaultTemplate, serializeSnap } from "./node";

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
});
