// @vitest-environment edge-runtime
import { describe, expect, it } from "vitest";
import { inviteOnboardingPath } from "./invitations";

describe("inviteOnboardingPath", () => {
  it.each(["band", "dj", "singer_songwriter", "other"])(
    "sends a %s invite to artist onboarding",
    (type) => {
      expect(inviteOnboardingPath(type, undefined)).toBe("/onboarding/artist");
      expect(inviteOnboardingPath(type, false)).toBe("/onboarding/artist");
    },
  );

  it("sends Arbor staff to onboarding unless it is skipped", () => {
    expect(inviteOnboardingPath("arbor_internal", undefined)).toBe("/onboarding");
    expect(inviteOnboardingPath("arbor_internal", false)).toBe("/dashboard");
    expect(inviteOnboardingPath(undefined, true)).toBe("/onboarding");
  });
});
