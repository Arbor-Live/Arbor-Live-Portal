import { expect, test } from "@playwright/test";
import { adminAuthFile, crewAuthFile } from "../helpers/auth";
import { runConvex } from "../helpers/convex";
import { e2eEnv } from "../helpers/env";

const PASSWORD = "E2eTestPassword1!";

function seedShiftEvent(title: string, options: { viewerOffCrew?: boolean; asAdmin?: boolean } = {}) {
  const crew = (
    options.asAdmin
      ? runConvex("e2eHelpers:ensureAdmin", {
          email: e2eEnv.adminEmail,
          password: e2eEnv.adminPassword,
          name: e2eEnv.adminName,
        })
      : runConvex("e2eHelpers:ensureCrewUser", {
          email: e2eEnv.crewEmail,
          password: e2eEnv.crewPassword,
          name: e2eEnv.crewName,
        })
  ) as { userId: string };
  const teammate = runConvex("e2eHelpers:ensureCrewUser", {
    email: "e2e-teammate@arborlive.test",
    password: PASSWORD,
    name: "Sam Teammate",
  }) as { userId: string };
  const lead = runConvex("e2eHelpers:ensureCrewUser", {
    email: "e2e-day-of-lead@arborlive.test",
    password: PASSWORD,
    name: "Lee Lead",
  }) as { userId: string };
  return runConvex("e2eHelpers:seedCrewShiftCardEvent", {
    userId: crew.userId,
    teammateUserId: teammate.userId,
    leadUserId: lead.userId,
    title,
    viewerOffCrew: options.viewerOffCrew ?? false,
  }) as { eventId: string };
}

test.describe("crew viewer", () => {
  test.use({ storageState: crewAuthFile, viewport: { width: 390, height: 844 } });

  test("sees their shift first and the staff form collapsed", async ({ page }) => {
    const { eventId } = seedShiftEvent(`E2E Your Shift ${Date.now()}`);
    try {
      await page.goto(`/dashboard/events/${eventId}`);
      const card = page.getByRole("main").getByTestId("your-shift-card");
      await expect(card).toBeVisible({ timeout: 25_000 });

      const rows = card.getByTestId("your-shift-rows");
      await expect(rows.getByRole("listitem")).toHaveCount(2);
      await expect(rows).toContainText("Setup");
      await expect(rows).toContainText("Stagehand");
      await expect(rows).toContainText("Strike");
      await expect(rows).toContainText("Load-out");
      await expect(rows.getByText(/^Call time \d/)).toHaveCount(2);
      // Strike starts after midnight, so its call time names the night before.
      await expect(rows.getByText(/^Call time \w{3}, /)).toHaveCount(1);

      await expect(card.getByRole("link", { name: /Open in Maps/ })).toHaveAttribute(
        "href",
        "https://maps.example/e2e-hall",
      );
      const leads = card.getByTestId("your-shift-leads");
      await expect(leads).toContainText("Lee Lead");
      await expect(leads).toContainText("Day-of lead");
      await expect(leads.getByRole("link", { name: "650-555-0142" })).toHaveAttribute(
        "href",
        "tel:650-555-0142",
      );

      const crew = card.getByTestId("your-shift-crew");
      await expect(crew).toContainText("Sam Teammate");
      await expect(crew).toContainText("You");

      await expect(page.getByRole("main").getByText("Read-only view")).toBeHidden();
      const details = page.getByRole("main").getByTestId("event-details-disclosure");
      await expect(details.getByText("Teams interested")).toBeHidden();
      await details.getByRole("button", { name: "Event details" }).click();
      await expect(details.getByText("Teams interested")).toBeVisible();
      await expect(details.getByText("Read-only view")).toBeVisible();
    } finally {
      runConvex("e2eHelpers:clearOnShiftEvent", { eventId });
    }
  });

  test("a crew member with no shift on the event sees the read-only form, not the card", async ({
    page,
  }) => {
    const { eventId } = seedShiftEvent(`E2E No Shift ${Date.now()}`, { viewerOffCrew: true });
    try {
      await page.goto(`/dashboard/events/${eventId}`);
      await expect(page.getByRole("main").getByText("Read-only view")).toBeVisible({ timeout: 25_000 });
      await expect(page.getByRole("main").getByTestId("your-shift-card")).toHaveCount(0);
    } finally {
      runConvex("e2eHelpers:clearOnShiftEvent", { eventId });
    }
  });
});

test.describe("editor", () => {
  test.use({ storageState: adminAuthFile });

  test("keeps the event details form and gets no shift card, even with a shift on the event", async ({
    page,
  }) => {
    const { eventId } = seedShiftEvent(`E2E Editor ${Date.now()}`, { asAdmin: true });
    try {
      await page.goto(`/dashboard/events/${eventId}`);
      const main = page.getByRole("main");
      await expect(main.getByText("Teams interested")).toBeVisible({ timeout: 25_000 });
      await expect(main.getByTestId("your-shift-card")).toHaveCount(0);
      await expect(main.getByTestId("event-details-disclosure")).toHaveCount(0);
      await expect(main.getByText("Read-only view")).toBeHidden();
    } finally {
      runConvex("e2eHelpers:clearOnShiftEvent", { eventId });
    }
  });
});
