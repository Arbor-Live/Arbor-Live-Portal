import { test, expect } from "@playwright/test";
import { acceptAppDialog } from "../helpers/auth";
import { pollConvex, runConvex } from "../helpers/convex";
import { e2eEnv } from "../helpers/env";

const HOUR = 3_600_000;

type CrewRow = { userId: string | null; section: string | null; startsAt: number; endsAt: number };
type Seeded = {
  runOfShowTemplatePath: string;
  days: Array<{ eventId: string; schedulePath: string }>;
};

const onSection = (rows: CrewRow[] | null, userId: string | null, section: string | null) =>
  (rows ?? []).filter((row) => row.userId === userId && row.section === section);

const crewOn = (eventId: string) =>
  runConvex("e2eHelpers:getEventCrewBySection", { eventId }) as CrewRow[];

test.describe("series template apply keeps crew", () => {
  test("crew move with their sections, and the cleanup only removes empty slots", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const sam = runConvex("e2eHelpers:ensureCrewUser", {
      email: e2eEnv.crewEmail,
      password: e2eEnv.crewPassword,
      name: e2eEnv.crewName,
    }) as { userId: string };
    const maya = runConvex("e2eHelpers:ensureCrewUser", {
      email: "e2e-crew-two@arborlive.test",
      password: e2eEnv.crewPassword,
      name: "E2E Crew Two",
    }) as { userId: string };
    const seeded = runConvex("e2eHelpers:seedStaffedSeries", {
      title: `E2E Staffed Series ${Date.now()}`,
      crew: [
        { userId: sam.userId, name: e2eEnv.crewName },
        { userId: maya.userId, name: "E2E Crew Two" },
      ],
    }) as Seeded;
    const [pastDay, nextDay] = seeded.days;
    const before = crewOn(nextDay.eventId);
    const pastBefore = crewOn(pastDay.eventId);
    const unlinkedSummary = page.getByTestId("crew-unlinked-summary");

    await test.step("apply a template that drops Strike and starts Setup an hour earlier", async () => {
      await page.goto(seeded.runOfShowTemplatePath);
      const panel = page.getByTestId("event-group-panel-run-of-show");
      await expect(panel.getByText("Series schedule template", { exact: true })).toBeVisible({
        timeout: 45_000,
      });
      const template = panel.getByTestId("run-of-show");
      await template.getByRole("button", { name: "Remove Strike" }).click();
      await expect(template.getByRole("button", { name: /^Remove / })).toHaveCount(2);
      await expect(page.getByTestId("series-schedule-apply-scope")).toContainText(
        "All upcoming occurrences",
      );
      await page.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();
      await expect(
        page
          .getByText(
            /updated the Run of Show on 2 occurrences\. 2 assigned shifts are not on a section/,
          )
          .first(),
      ).toBeVisible({ timeout: 30_000 });
    });

    await test.step("crew are on their sections at the new times, and the past day is untouched", async () => {
      const after = await pollConvex<CrewRow[]>(
        "e2eHelpers:getEventCrewBySection",
        { eventId: nextDay.eventId },
        (rows) => onSection(rows, sam.userId, null).length === 1,
      );
      expect(after).toHaveLength(before.length);
      const setupBefore = onSection(before, sam.userId, "Setup")[0];
      expect(onSection(after, sam.userId, "Setup")).toEqual([
        { ...setupBefore, startsAt: setupBefore.startsAt - HOUR },
      ]);
      expect(onSection(after, maya.userId, "Show")).toEqual(onSection(before, maya.userId, "Show"));
      expect(onSection(after, null, null)).toHaveLength(1);
      expect(crewOn(pastDay.eventId)).toEqual(pastBefore);
    });

    await test.step("the cleanup deletes the empty slot and keeps the assigned shift", async () => {
      await page.goto(nextDay.schedulePath);
      await expect(unlinkedSummary).toContainText(
        "2 shifts are not linked to a section. 1 has someone assigned and is kept",
        { timeout: 45_000 },
      );
      await page.getByRole("button", { name: "Delete 1 empty slot" }).click();
      await acceptAppDialog(page, "Delete empty slots");
      await expect(unlinkedSummary).toContainText("1 shift is not linked to a section", {
        timeout: 30_000,
      });
      await expect(page.getByRole("button", { name: /Delete \d+ empty slot/ })).toHaveCount(0);
      expect(onSection(crewOn(nextDay.eventId), sam.userId, null)).toHaveLength(1);
    });

    await test.step("moving the kept shift onto a section links it again", async () => {
      await page
        .getByTestId("crew-move-to-section")
        .getByTestId("searchable-select-trigger")
        .click();
      await page
        .getByTestId("searchable-select-menu")
        .getByRole("option", { name: /^Show · / })
        .click();
      await expect(unlinkedSummary).toHaveCount(0);
      await page.getByRole("button", { name: "Save changes" }).click();
      const moved = await pollConvex<CrewRow[]>(
        "e2eHelpers:getEventCrewBySection",
        { eventId: nextDay.eventId },
        (rows) => onSection(rows, sam.userId, "Show").length === 1,
      );
      expect(moved.filter((row) => row.section === null)).toEqual([]);
    });
  });
});
