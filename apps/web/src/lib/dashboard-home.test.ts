import { describe, expect, it } from "vitest";
import { ARTIST_TYPES } from "./artist-types";
import { resolveDashboardHome } from "./dashboard-home";

const member = { isAdmin: false, isCrewOnly: false };

describe("resolveDashboardHome", () => {
  it.each(ARTIST_TYPES)("lands a %s act on its own home", (type) => {
    expect(
      resolveDashboardHome({ viewer: member, activeOrganizationType: type, organizationLoaded: true }),
    ).toBe("artist");
    expect(
      resolveDashboardHome({
        viewer: { isAdmin: true, isCrewOnly: false },
        activeOrganizationType: type,
        organizationLoaded: true,
      }),
    ).toBe("artist");
  });

  it("keeps Arbor admins on the admin home and other staff on events", () => {
    expect(
      resolveDashboardHome({
        viewer: { isAdmin: true, isCrewOnly: false },
        activeOrganizationType: "arbor_internal",
        organizationLoaded: true,
      }),
    ).toBe("admin");
    expect(
      resolveDashboardHome({
        viewer: member,
        activeOrganizationType: "arbor_internal",
        organizationLoaded: true,
      }),
    ).toBe("events");
  });

  it("sends crew-only viewers to the crew home", () => {
    expect(
      resolveDashboardHome({
        viewer: { isAdmin: false, isCrewOnly: true },
        activeOrganizationType: "arbor_internal",
        organizationLoaded: true,
      }),
    ).toBe("crew");
  });

  it("waits for the session shell", () => {
    expect(
      resolveDashboardHome({ viewer: undefined, activeOrganizationType: null, organizationLoaded: true }),
    ).toBe("loading");
    expect(
      resolveDashboardHome({ viewer: member, activeOrganizationType: null, organizationLoaded: false }),
    ).toBe("loading");
  });
});
