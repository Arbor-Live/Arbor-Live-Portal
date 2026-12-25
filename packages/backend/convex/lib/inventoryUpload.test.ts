import { describe, expect, it } from "vitest";
import { isDeskFileName, validateEventArtifactUploadRequest } from "./inventoryUpload";

describe("event file uploads", () => {
  it.each(["Night.snap", "TONIGHT.SHOW", "band.scn", "set.msz"])("accepts the desk file %s", (fileName) => {
    expect(isDeskFileName(fileName)).toBe(true);
    expect(() =>
      validateEventArtifactUploadRequest({ fileName, contentType: "", contentLength: 2048 }),
    ).not.toThrow();
  });

  it("still refuses an unknown binary", () => {
    expect(() =>
      validateEventArtifactUploadRequest({
        fileName: "setup.exe",
        contentType: "application/octet-stream",
        contentLength: 2048,
      }),
    ).toThrow();
  });

  it("caps a desk file at 25 MB", () => {
    expect(() =>
      validateEventArtifactUploadRequest({
        fileName: "huge.show",
        contentType: "",
        contentLength: 26 * 1024 * 1024,
      }),
    ).toThrow();
  });
});
