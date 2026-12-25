import { test, expect } from "@playwright/test";
import { fillDateTimeRangeNearLabel } from "../helpers/auth";
import { pollConvex } from "../helpers/convex";
import { callConvexAs } from "../helpers/convexCall";
import { pickSearchableOption } from "../helpers/select";

type SeriesState = {
  seriesId: string;
  occurrenceCount: number;
  occurrenceIds: string[];
};
type EventFields = { title: string; status: string; notes: string | null };
type EventVenue = { venueId: string | null; venueName: string | null };

const HOUR_MS = 60 * 60 * 1000;

test.describe("event series edit scope", () => {
  test("save with 'this occurrence only' does not alter sibling occurrences", async ({ page }) => {
    test.setTimeout(180_000);

    const title = `E2E Series Scope ${Date.now()}`;
    const now = new Date();
    const dayLabel = String(
      Math.min(28, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()),
    );

    // --- Create series with 3 occurrences ---
    await page.goto("/dashboard/events/new");
    await expect(page.getByText("Create event").first()).toBeVisible({ timeout: 20_000 });

    await page
      .locator("div.space-y-1")
      .filter({ has: page.getByText("Title", { exact: true }) })
      .getByRole("textbox")
      .fill(title);

    await fillDateTimeRangeNearLabel(page, "When", {
      dayLabel,
      startTime: "6:00 PM",
      endTime: "10:00 PM",
    });

    await page.getByText("Recurring event series").click();
    await expect(page.getByText("Weekly").first()).toBeVisible({ timeout: 20_000 });
    await page
      .locator("div.space-y-1")
      .filter({ has: page.getByText("Occurrence count", { exact: true }) })
      .locator("input")
      .fill("3");

    await expect(page.getByText("Preview (3 occurrences)")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Create series" }).first().click();
    await page.waitForURL(/\/dashboard\/events\/(?!new(?:\/|$))[^/?#]+/, { timeout: 60_000 });
    await expect(page.getByTestId("event-workspace")).toBeVisible({ timeout: 25_000 });

    const eventId = page.url().replace(/\/$/, "").split("/").pop()!;
    const series = await pollConvex<SeriesState>(
      "e2eHelpers:getEventSeriesStateByEventId",
      { eventId },
      (row) => (row?.occurrenceCount ?? 0) === 3,
    );

    // --- Navigate to series overview page ---
    await page.getByRole("link", { name: "View series" }).click();
    await page.waitForURL(new RegExp(`/dashboard/events/series/${series.seriesId}`), { timeout: 30_000 });
    await expect(page.getByTestId("event-group-days-summary")).toContainText("3 occurrences", {
      timeout: 30_000,
    });
    await page.getByRole("link", { name: /Run of Show template/ }).click();
    await page.waitForURL(new RegExp(`/dashboard/events/series/${series.seriesId}/run-of-show`), {
      timeout: 30_000,
    });
    await expect(page.getByText("Series schedule template")).toBeVisible({ timeout: 30_000 });

    // --- Step 1: apply blocks to all 3 occurrences via Quick Add + scope "all" ---
    // The schedule template is the first Run of Show editor on the series page
    // (the crew template below shows the same blocks read-only).
    const templateBlocks = page.getByTestId("run-of-show").first();
    await templateBlocks.getByRole("button", { name: /Quick Add/ }).click();
    await expect(templateBlocks.getByRole("button", { name: /^Remove / })).toHaveCount(3, { timeout: 15_000 });

    await page.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();

    for (const occId of series.occurrenceIds) {
      await pollConvex<{ count: number }>(
        "e2eHelpers:getEventScheduleBlockCount",
        { eventId: occId },
        (state) => state?.count === 3,
      );
    }

    // --- Step 2: edit with "this occurrence only" scope ---
    await expect(templateBlocks.getByRole("button", { name: /^Remove / })).toHaveCount(3, { timeout: 15_000 });
    await templateBlocks.getByRole("button", { name: /^Remove / }).nth(2).click();
    await expect(templateBlocks.getByRole("button", { name: /^Remove / })).toHaveCount(2, { timeout: 10_000 });

    await page
      .getByTestId("series-schedule-apply-scope")
      .getByText("This occurrence only", { exact: true })
      .click();
    await pickSearchableOption(
      page,
      page.getByTestId("series-schedule-apply-day").getByTestId("searchable-select-trigger"),
      "#2",
      /^#2 · /,
    );

    await page.getByRole("button", { name: /Save template.*apply blocks/ }).first().click();

    // --- Step 3: assert siblings not affected ---
    await pollConvex<{ count: number }>(
      "e2eHelpers:getEventScheduleBlockCount",
      { eventId: series.occurrenceIds[0] },
      (state) => state?.count === 3,
    );
    await pollConvex<{ count: number }>(
      "e2eHelpers:getEventScheduleBlockCount",
      { eventId: series.occurrenceIds[2] },
      (state) => state?.count === 3,
    );

    await pollConvex<{ count: number }>(
      "e2eHelpers:getEventScheduleBlockCount",
      { eventId: series.occurrenceIds[1] },
      (state) => state?.count === 2,
    );
  });

  test("a notes save skips the scope prompt, and a spread venue keeps each occurrence's notes", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const venueName = `E2E Series Hall ${stamp}`;
    const firstNote = `First night: bring the long snake ${stamp}`;
    const secondNote = `Second night: load in through the back ${stamp}`;

    // --- Seed a weekly series of three and a venue through the real mutations ---
    await page.goto("/dashboard/events");
    await expect(page.getByRole("main")).toBeVisible({ timeout: 25_000 });
    const startAt = Math.ceil((stamp + 7 * 24 * HOUR_MS) / HOUR_MS) * HOUR_MS;
    const created = await callConvexAs(page, "mutation", "eventSeries:create", {
      title: `E2E Series Spread ${stamp}`,
      startAt,
      endAt: startAt + 3 * HOUR_MS,
      intervalWeeks: 1,
      occurrenceCount: 3,
    });
    expect(created.status, created.errorMessage).toBe("success");
    const [first, second, third] = (created.value as { eventIds: string[] }).eventIds;
    const venue = await callConvexAs(page, "mutation", "venues:create", {
      name: venueName,
      kind: "indoor",
      venueType: "Theater",
    });
    expect(venue.status, venue.errorMessage).toBe("success");
    const secondSave = await callConvexAs(page, "mutation", "events:update", {
      id: second,
      notes: secondNote,
    });
    expect(secondSave.status, secondSave.errorMessage).toBe("success");

    // --- A notes-only save has nothing to spread: no prompt, and no detach ---
    await page.goto(`/dashboard/events/${first}`);
    const workspace = page.getByRole("main").getByTestId("event-workspace");
    await expect(workspace).toBeVisible({ timeout: 25_000 });
    const scopeDialog = page.getByTestId("series-edit-scope-dialog");
    await workspace.locator("#event-notes").fill(firstNote);
    await workspace.locator("#event-notes").blur();
    await page.getByRole("button", { name: "Save changes" }).click();
    await pollConvex<EventFields>(
      "e2eHelpers:getEventFields",
      { eventId: first },
      (row) => row?.notes === firstNote,
    );
    await expect(scopeDialog).toHaveCount(0);
    await expect(workspace.getByRole("link", { name: /Recurring · occurrence 1 of 3/ })).not.toContainText(
      "detached",
    );

    // --- A venue change asks, and names what will spread ---
    await pickSearchableOption(
      page,
      workspace
        .locator("div.space-y-1")
        .filter({ has: page.getByText("Venue", { exact: true }) })
        .getByTestId("searchable-select-trigger"),
      venueName,
      new RegExp(venueName),
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(scopeDialog).toBeVisible({ timeout: 15_000 });
    await expect(scopeDialog.getByTestId("series-edit-scope-fields").getByRole("listitem")).toHaveText([
      "Venue",
    ]);
    await expect(scopeDialog.getByRole("link", { name: "Crew template" })).toBeVisible();
    await scopeDialog.getByRole("button", { name: "This and all future occurrences" }).click();

    // --- The venue reached every occurrence; each kept its own notes ---
    for (const eventId of [first, second, third]) {
      await pollConvex<EventVenue>(
        "e2eHelpers:getEventVenueState",
        { eventId },
        (row) => row?.venueName === venueName,
      );
    }
    const firstFields = await pollConvex<EventFields>(
      "e2eHelpers:getEventFields",
      { eventId: first },
      (row) => row !== null,
    );
    const secondFields = await pollConvex<EventFields>(
      "e2eHelpers:getEventFields",
      { eventId: second },
      (row) => row !== null,
    );
    expect(firstFields.notes).toBe(firstNote);
    expect(secondFields.notes).toBe(secondNote);
  });
});
