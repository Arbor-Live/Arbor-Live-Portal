import { describe, expect, it } from "vitest";
import { suggestNextAssetId } from "./next-asset-id";

describe("suggestNextAssetId", () => {
  it("starts at ALE-0001 when nothing is tagged", () => {
    expect(suggestNextAssetId([])).toEqual({ assetId: "1", label: "ALE-0001" });
  });

  it("continues bare numeric tags, shown the way they print", () => {
    expect(suggestNextAssetId(["41", "7", "142"])).toEqual({ assetId: "143", label: "ALE-0143" });
  });

  it("follows the org's most common prefix and keeps its zero padding", () => {
    expect(suggestNextAssetId(["CASE-007", "CASE-012", "CASE-3", "9"])).toEqual({
      assetId: "CASE-013",
      label: "CASE-013",
    });
  });

  it("ignores tags with no number and blank entries", () => {
    expect(suggestNextAssetId(["SPARE", "", "  ", "12"])).toEqual({ assetId: "13", label: "ALE-0013" });
  });

  it("ignores serial-length numbers instead of counting up from them", () => {
    expect(suggestNextAssetId(["10000000000000000", "SN-9007199254740993", "41"])).toEqual({
      assetId: "42",
      label: "ALE-0042",
    });
  });

  it("counts tags already picked in the same batch", () => {
    expect(suggestNextAssetId(["41", "42", "43"])).toEqual({ assetId: "44", label: "ALE-0044" });
  });
});
