import { test, expect } from "@playwright/test";
import { acceptAppDialog, dismissAppDialog } from "../helpers/auth";
import { pollConvex, runConvex } from "../helpers/convex";
import { e2eEnv } from "../helpers/env";

const HOUR = 3_600_000;

type CrewRow = { userId: string | null; section: string | null; startsAt: number; endsAt: number };
type Seeded = {
  runOfShowTemplatePath: string;
  crewTemplatePath: string;
  days: Array<{ eventId: string; schedulePath: string }>;
};

const onSection = (rows: CrewRow[] | null, userId: string | null, section: string | null) =>
  (rows ?? []).filter((row) => row.userId === userId && row.section === section);

const crewOn = (eventId: string) =>
  runConvex("e2eHelpers:getEventCrewBySection", { eventId }) as CrewRow[];

function seedStaffedSeries(title: string, options: { fullyStaffed?: boolean } = {}) {
  const stamp = Date.now();
  const [first, second] = ["one", "two"].map((label) => {
    const name = `E2E Template Crew ${label} ${stamp}`;
    const user = runConvex("e2eHelpers:ensureCrewUser", {
      email: `e2e-template-crew-${label}-${stamp}@arborlive.test`,
      password: e2eEnv.crewPassword,
      name,
    }) as { userId: string };
    return { userId: user.userId, name };
  });
  const seeded = runConvex("e2eHelpers:seedStaffedSeries", {
    title: `${title} ${stamp}`,
    crew: [first, second],
    ...options,
  }) as Seeded;
  return { seeded, first, second };
}

test.describe("series template apply keeps crew", () => {
  test("crew move with their sections, and the cleanup only removes empty slots", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { seeded, first: sam, second: maya } = seedStaffedSeries("E2E Staffed Series");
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
      const save = page.getByRole("button", { name: /Save template.*apply blocks/ }).first();
      const warning = page.getByTestId("app-dialog");

      await save.click();
      await expect(warning).toContainText("Change shift times for 1 person?", { timeout: 30_000 });
      await expect(warning).toContainText("They won't be emailed.");
      await expect(warning.getByTestId("crew-time-changes")).toContainText(sam.name);
      await expect(warning.getByText(/^Setup, .+: start .+ → .+/)).toHaveCount(2);
      await expect(warning).not.toContainText(maya.name);
      await dismissAppDialog(page);
      expect(crewOn(nextDay.eventId)).toEqual(before);

      await save.click();
      await acceptAppDialog(page, "Apply");
      await expect(
        page
          .getByText(
            /updated the Run of Show on 2 occurrences\. 2 assigned shifts are not on a section.*2 crew template slots were on a removed section/,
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

  test("a crew change while the warning is open asks again and keeps the unsaved template", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const { seeded, first: sam } = seedStaffedSeries("E2E Stale Series");
    const nextDay = seeded.days[1];
    const warning = page.getByTestId("app-dialog");

    await page.goto(seeded.runOfShowTemplatePath);
    const runOfShow = page.getByTestId("event-group-panel-run-of-show");
    const removeButtons = runOfShow
      .getByTestId("run-of-show")
      .getByRole("button", { name: /^Remove / });
    await expect(removeButtons).toHaveCount(3, { timeout: 45_000 });
    await runOfShow.getByRole("button", { name: "Remove Strike" }).click();
    await runOfShow.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();
    await expect(warning).toContainText("Change shift times for 1 person?", { timeout: 30_000 });

    runConvex("e2eHelpers:clearCrewShifts", { userId: sam.userId });
    const before = crewOn(nextDay.eventId);
    await warning.getByRole("button", { name: "Apply" }).click();
    await expect(warning).toContainText("Nobody's shift times change now.", { timeout: 30_000 });
    expect(crewOn(nextDay.eventId)).toEqual(before);

    await dismissAppDialog(page);
    await expect(removeButtons).toHaveCount(2);
    await expect(page.getByText("Unsaved changes").first()).toBeVisible();
  });

  test("a section added in front adds no open slots when the crew template is applied again", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { seeded } = seedStaffedSeries("E2E Full Series", { fullyStaffed: true });
    const nextDay = seeded.days[1];
    const before = crewOn(nextDay.eventId);
    expect(before.filter((row) => row.userId === null)).toEqual([]);

    await page.goto(seeded.runOfShowTemplatePath);
    const runOfShow = page.getByTestId("event-group-panel-run-of-show");
    const template = runOfShow.getByTestId("run-of-show");
    await expect(template.getByRole("button", { name: /^Remove / })).toHaveCount(3, {
      timeout: 45_000,
    });
    await template.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: /Early setup/ }).click();
    await page.getByRole("button", { name: "Add early setup" }).click();
    await expect(template.getByRole("button", { name: /^Remove / })).toHaveCount(4);
    await runOfShow.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();
    await acceptAppDialog(page, "Apply");
    await expect(
      page.getByText(/updated the Run of Show on 2 occurrences\. Assigned crew are on their sections/).first(),
    ).toBeVisible({ timeout: 30_000 });

    await page.goto(seeded.crewTemplatePath);
    await page
      .getByTestId("event-group-panel-crew")
      .getByRole("button", { name: /Save template.*apply shifts/ })
      .first()
      .click();
    await expect(page.getByText(/applied open slots on 2 occurrences/).first()).toBeVisible({
      timeout: 30_000,
    });

    const after = crewOn(nextDay.eventId);
    expect(after.map((row) => [row.userId, row.section])).toEqual(
      before.map((row) => [row.userId, row.section]),
    );
  });

  test("unsaved crew template slots survive a Run of Show template save, on their sections", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const { seeded } = seedStaffedSeries("E2E Draft Series", { fullyStaffed: true });
    const nextDay = seeded.days[1];
    const crewPanel = page.getByTestId("event-group-panel-crew");
    const section = (label: RegExp) =>
      crewPanel.getByTestId("crew-template-section").filter({ hasText: label });
    const slotsOn = (label: RegExp) => section(label).getByTestId("crew-template-slot");

    await page.goto(seeded.crewTemplatePath);
    await expect(slotsOn(/Show \(show\)/)).toHaveCount(1, { timeout: 45_000 });
    await section(/Show \(show\)/).getByRole("button", { name: "Add empty shift" }).click();
    await expect(slotsOn(/Show \(show\)/)).toHaveCount(2);

    await page.getByRole("link", { name: "Run of Show template" }).click();
    const runOfShow = page.getByTestId("event-group-panel-run-of-show");
    const template = runOfShow.getByTestId("run-of-show");
    await template.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("menuitem", { name: /Early setup/ }).click();
    await page.getByRole("button", { name: "Add early setup" }).click();
    await runOfShow.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();
    await acceptAppDialog(page, "Apply");
    await expect(page.getByText(/updated the Run of Show on 2 occurrences/).first()).toBeVisible({
      timeout: 30_000,
    });

    await page.getByRole("link", { name: "Crew template" }).click();
    await expect(slotsOn(/Show \(show\)/)).toHaveCount(2);
    await expect(slotsOn(/Setup \(setup\)/)).toHaveCount(1);
    await expect(slotsOn(/Early setup \(setup\)/)).toHaveCount(0);

    await crewPanel.getByRole("button", { name: /Save template.*apply shifts/ }).first().click();
    await expect(page.getByText(/applied open slots on 2 occurrences/).first()).toBeVisible({
      timeout: 30_000,
    });
    const after = await pollConvex<CrewRow[]>(
      "e2eHelpers:getEventCrewBySection",
      { eventId: nextDay.eventId },
      (rows) => (rows ?? []).some((row) => row.userId === null),
    );
    expect(after.filter((row) => row.userId === null).map((row) => row.section)).toEqual(["Show"]);
  });
});
