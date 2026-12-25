import { test, expect, type Page } from "@playwright/test";
import { pollConvex, runConvex } from "../helpers/convex";
import { e2eEnv } from "../helpers/env";
import {
  addInvoiceLine,
  invoiceEditorHeading,
  invoiceIdFromUrl,
  waitForInvoiceEditorUrl,
} from "../helpers/invoice";
import { fillSearchableSelectQuery } from "../helpers/select";

type SeededEvent = {
  eventIds: string[];
  groupId: string | null;
  hostName: string;
  contactEmail: string;
  gearName: string;
};
type BillingState = {
  invoiceId: string | null;
  groupId: string | null;
  extraInvoiceIds: string[];
  invoice: {
    invoiceNumber: string;
    clientGroupName: string | null;
    clientEmail: string | null;
    dueDate: string | null;
    totalUsd: number;
    linkedEventIds: string[];
  } | null;
  lines: Array<{ section: string; label: string; quantity: number; amountUsd: number; crewSource: string | null }>;
  pullRows: Array<{ label: string; quantityRequired: number; source: string }>;
  bookedActs: string[];
};

function seedEvent(args: {
  title: string;
  days?: 1 | 2;
  bandOrganizationId?: string;
  hostName?: string;
  bare?: boolean;
}) {
  return runConvex("e2eHelpers:seedEventReadyToQuote", args) as SeededEvent;
}

function billingState(eventId: string, predicate: (state: BillingState | null) => boolean) {
  return pollConvex<BillingState>("e2eHelpers:getEventBillingState", { eventId }, predicate);
}

/** Click "Create quote" and land in the editor of the new draft. */
async function createQuoteFrom(page: Page, path: string) {
  await page.goto(path);
  const createQuote = page.getByRole("main").getByTestId("create-quote-from-event");
  await expect(createQuote).toBeEnabled({ timeout: 45_000 });
  await createQuote.click();
  await waitForInvoiceEditorUrl(page);
  return invoiceIdFromUrl(page);
}

/** Pick an option from a SearchableSelect whose trigger keeps its label (an "add" picker). */
async function pickFromAddPicker(page: Page, trigger: ReturnType<Page["getByTestId"]>, query: string) {
  await trigger.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await trigger.click();
  const menu = page.getByTestId("searchable-select-menu");
  await expect(menu).toBeVisible({ timeout: 25_000 });
  await fillSearchableSelectQuery(menu, query);
  const option = menu.getByRole("option", { name: query }).first();
  await expect(option).toBeVisible({ timeout: 25_000 });
  await option.click({ force: true });
}

test.describe("quote from an event", () => {
  test("Create quote on the Billing tab opens a saved draft with host, crew and lineup, and leaves the pull list alone", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const band = runConvex("e2eHelpers:ensureBandPayeeUser", {
      email: e2eEnv.bandEmail,
      password: e2eEnv.bandPassword,
      name: e2eEnv.bandName,
      bandName: e2eEnv.bandOrgName,
    }) as { organizationId: string };
    const title = `E2E Quote Event ${Date.now()}`;
    const seeded = seedEvent({ title, bandOrganizationId: band.organizationId });
    const eventId = seeded.eventIds[0]!;
    const typedPullRows = (await billingState(eventId, () => true)).pullRows;

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/${eventId}/billing`);

    const card = page.getByTestId("invoice-events-card");
    await expect(card).toContainText(title, { timeout: 45_000 });
    await expect(page.getByTestId("invoice-group-crew")).toContainText("Sound", { timeout: 45_000 });
    await expect(page.getByTestId("invoice-group-artists")).toContainText(e2eEnv.bandOrgName, {
      timeout: 45_000,
    });
    // The pull list isn't read into the quote; the page says so instead.
    await expect(card.getByTestId("invoice-pull-list-note")).toContainText("Add the gear under Equipment");
    await expect(page.getByTestId("invoice-group-equipment")).toHaveCount(0);

    // The new quote has no stored lines, so what the link filled in is unsaved
    // and the unsent draft saves it without a click.
    const state = await billingState(eventId, (value) => {
      const sections = new Set(value?.lines.map((line) => line.section));
      return sections.has("crew") && sections.has("artist");
    });
    expect(state.invoiceId).toBe(invoiceId);
    expect(state.invoice).toMatchObject({
      clientGroupName: seeded.hostName,
      clientEmail: seeded.contactEmail,
      linkedEventIds: [eventId],
    });
    expect(state.invoice?.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(state.lines.find((line) => line.section === "artist")?.amountUsd).toBe(500);
    expect(state.lines.find((line) => line.section === "crew")?.crewSource).toBe("event");
    expect(state.lines.some((line) => line.section.startsWith("equipment"))).toBe(false);
    // Nothing on the event's pull list or bill changed.
    expect(state.pullRows).toEqual(typedPullRows);
    expect(typedPullRows).toEqual([{ label: seeded.gearName, quantityRequired: 2, source: "manual" }]);
    expect(state.bookedActs).toEqual([band.organizationId]);
  });

  test("Create quote on a multi-day booking's Budget tab links every day", async ({ page }) => {
    test.setTimeout(180_000);
    const title = `E2E Quote Booking ${Date.now()}`;
    const seeded = seedEvent({ title, days: 2 });

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/series/${seeded.groupId}/budget`);

    const linked = page.getByTestId("invoice-linked-event-day");
    await expect(linked).toHaveCount(2, { timeout: 45_000 });
    await expect(linked.nth(0)).toContainText("Day 1");
    await expect(linked.nth(1)).toContainText("Day 2");
    await expect(page.getByTestId("invoice-group-crew")).toContainText("Day 2", { timeout: 45_000 });
    await expect(page.getByTestId("invoice-pull-list-note")).toBeVisible();

    for (const eventId of seeded.eventIds) {
      const state = await billingState(eventId, (value) => value?.invoiceId === invoiceId);
      expect(state.groupId).toBe(seeded.groupId);
      expect(state.invoice?.linkedEventIds).toEqual(seeded.eventIds);
      expect(state.pullRows).toEqual([{ label: seeded.gearName, quantityRequired: 2, source: "manual" }]);
    }
  });

  test("a quote created with nothing to fill in saves the first line staff type", async ({ page }) => {
    test.setTimeout(180_000);
    const title = `E2E Quote Bare ${Date.now()}`;
    const seeded = seedEvent({ title, bare: true });
    const eventId = seeded.eventIds[0]!;

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/${eventId}/billing`);
    await expect(page.getByTestId("invoice-events-card")).toContainText(title, { timeout: 45_000 });
    expect((await billingState(eventId, (value) => value?.invoiceId === invoiceId)).lines).toEqual([]);

    // On any later open too, not only the first: the quote still stores no lines.
    await page.goto(`/dashboard/ops-center/invoices/${invoiceId}`);
    await expect(invoiceEditorHeading(page)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("main").getByTestId("invoice-events-card")).toContainText(title, {
      timeout: 45_000,
    });

    // An empty quote can't be sent, and it shows before anyone clicks Send.
    const checklist = page.getByTestId("invoice-send-checklist");
    const sendButton = page.getByTestId("invoice-send-quote-to-client");
    await expect(checklist).toHaveText("Add at least one line", { timeout: 25_000 });
    await expect(sendButton).toBeDisabled();

    await addInvoiceLine(page, "External rental");
    const row = page.getByTestId("invoice-row-external-rental-0");
    await row.getByPlaceholder("Line item").fill("Generator");
    await row.getByPlaceholder("Rate").fill("75");
    await page.keyboard.press("Tab");
    await expect(checklist).toHaveCount(0);
    await expect(sendButton).toBeEnabled();

    // No Save click: the draft is unsent, so the typed line saves by itself.
    const saved = await billingState(eventId, (value) => value?.lines.length === 1);
    expect(saved.lines).toMatchObject([{ section: "external_rental", label: "Generator", amountUsd: 75 }]);
  });

  test("linking an invoice that already bills another event asks: one booking, or a separate event", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const stamp = Date.now();
    const hostName = `E2E Quote Prompt Host ${stamp}`;
    const billed = seedEvent({ title: `E2E Prompt Billed ${stamp}`, hostName });
    const separate = seedEvent({ title: `E2E Prompt Separate ${stamp}`, hostName });
    const secondDay = seedEvent({ title: `E2E Prompt Second Day ${stamp}`, hostName });

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/${billed.eventIds[0]}/billing`);
    // Wait for the filled-in crew line to save before leaving the editor.
    const { invoice } = await billingState(billed.eventIds[0]!, (value) =>
      Boolean(value?.invoiceId === invoiceId && value.lines.some((line) => line.section === "crew")),
    );
    await expect(page.getByText("Unsaved changes")).toHaveCount(0, { timeout: 30_000 });
    const invoiceNumber = invoice!.invoiceNumber;

    async function linkFromBillingTab(eventId: string, choice: "booking-link-as-day" | "booking-link-as-extra") {
      await page.goto(`/dashboard/events/${eventId}/billing`);
      const field = page.getByRole("main").getByTestId("event-linked-invoices");
      await expect(field).toBeVisible({ timeout: 45_000 });
      await pickFromAddPicker(page, field.getByTestId("searchable-select-trigger"), invoiceNumber);
      const prompt = page.getByTestId("booking-link-prompt");
      await expect(prompt).toContainText(`${invoiceNumber} already bills`, { timeout: 30_000 });
      await prompt.getByTestId(choice).click();
      await expect(prompt).toHaveCount(0, { timeout: 15_000 });
      await expect(field).toContainText(invoiceNumber);
      await page.getByRole("button", { name: "Save changes" }).click();
    }

    // A separate event keeps its own billing: the invoice is an extra, and no booking forms.
    await linkFromBillingTab(separate.eventIds[0]!, "booking-link-as-extra");
    const kept = await billingState(separate.eventIds[0]!, (value) => value?.extraInvoiceIds.length === 1);
    expect(kept).toMatchObject({ invoiceId: null, groupId: null, extraInvoiceIds: [invoiceId] });
    expect((await billingState(billed.eventIds[0]!, () => true)).groupId).toBeNull();

    // Days of one booking share the invoice and a group.
    await linkFromBillingTab(secondDay.eventIds[0]!, "booking-link-as-day");
    const day = await billingState(secondDay.eventIds[0]!, (value) => value?.invoiceId === invoiceId);
    expect(day.groupId).not.toBeNull();
    expect((await billingState(billed.eventIds[0]!, (value) => value?.groupId != null)).groupId).toBe(
      day.groupId,
    );
    // The quote lists both days, and the separate event apart from them.
    await page.goto(`/dashboard/ops-center/invoices/${invoiceId}`);
    await expect(invoiceEditorHeading(page)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("invoice-linked-event-day")).toHaveCount(2, { timeout: 45_000 });
    await expect(page.getByTestId("invoice-linked-event-extra")).toContainText(`E2E Prompt Separate ${stamp}`);
  });
});
