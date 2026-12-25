import { test, expect, type Page } from "@playwright/test";
import { acceptAppDialog } from "../helpers/auth";
import { pollConvex, runConvex } from "../helpers/convex";
import { e2eEnv } from "../helpers/env";
import {
  addInvoiceLine,
  invoiceEditorHeading,
  invoiceIdFromUrl,
  saveInvoiceEditor,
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

function seedEvent(args: { title: string; days?: 1 | 2; bandOrganizationId?: string; hostName?: string }) {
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
  // The editor saves the lines the link fills in, then drops its `?prefill=1` flag.
  await expect.poll(() => page.url(), { timeout: 60_000 }).not.toContain("prefill=1");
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
  test("Create quote on the Billing tab opens a draft with host, crew, lineup and gear filled in", async ({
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

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/${eventId}/billing`);

    await expect(page.getByTestId("invoice-events-card")).toContainText(title, { timeout: 45_000 });
    await expect(page.getByTestId("invoice-group-crew")).toContainText("Sound", { timeout: 45_000 });
    await expect(page.getByTestId("invoice-group-artists")).toContainText(e2eEnv.bandOrgName, {
      timeout: 45_000,
    });
    await expect(page.getByTestId("invoice-group-equipment")).toBeVisible({ timeout: 45_000 });

    // The prefilled lines are saved without a click, and the event is billed.
    const state = await billingState(eventId, (value) => {
      const sections = new Set(value?.lines.map((line) => line.section));
      return sections.has("crew") && sections.has("artist") && sections.has("equipment_type");
    });
    expect(state.invoiceId).toBe(invoiceId);
    expect(state.invoice).toMatchObject({
      clientGroupName: seeded.hostName,
      clientEmail: seeded.contactEmail,
      linkedEventIds: [eventId],
    });
    expect(state.invoice?.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(state.lines.find((line) => line.section === "artist")?.amountUsd).toBe(500);
    expect(state.lines.find((line) => line.section === "equipment_type")).toMatchObject({
      quantity: 2,
      amountUsd: 40,
    });
    expect(state.lines.find((line) => line.section === "crew")?.crewSource).toBe("event");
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

    for (const eventId of seeded.eventIds) {
      const state = await billingState(eventId, (value) => value?.invoiceId === invoiceId);
      expect(state.groupId).toBe(seeded.groupId);
      expect(state.invoice?.linkedEventIds).toEqual(seeded.eventIds);
    }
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
    const { invoice } = await billingState(billed.eventIds[0]!, (value) => value?.invoiceId === invoiceId);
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
  });

  test("a quote made on day 1 takes day 2 in the editor without touching either pull list or the lineup", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const band = runConvex("e2eHelpers:ensureBandPayeeUser", {
      email: e2eEnv.bandEmail,
      password: e2eEnv.bandPassword,
      name: e2eEnv.bandName,
      bandName: e2eEnv.bandOrgName,
    }) as { organizationId: string };
    const stamp = Date.now();
    const hostName = `E2E Quote Two Day Host ${stamp}`;
    const dayOne = seedEvent({ title: `E2E Two Day Friday ${stamp}`, hostName, bandOrganizationId: band.organizationId });
    const dayTwo = seedEvent({ title: `E2E Two Day Saturday ${stamp}`, hostName });
    const [dayOneId, dayTwoId] = [dayOne.eventIds[0]!, dayTwo.eventIds[0]!];

    const invoiceId = await createQuoteFrom(page, `/dashboard/events/${dayOneId}/billing`);
    // Day 1's gear is billed, and its pull-list row follows the quote.
    const created = await billingState(dayOneId, (value) =>
      Boolean(value?.lines.some((line) => line.section === "artist")),
    );
    expect(created.pullRows).toEqual([{ label: dayOne.gearName, quantityRequired: 2, source: "invoice_type" }]);

    const card = page.getByRole("main").getByTestId("invoice-events-card");
    await pickFromAddPicker(page, card.getByTestId("searchable-select-trigger"), `E2E Two Day Saturday ${stamp}`);
    const prompt = page.getByTestId("booking-link-prompt");
    await expect(prompt).toBeVisible({ timeout: 30_000 });
    await prompt.getByTestId("booking-link-as-day").click();
    await expect(card.getByTestId("invoice-linked-event-day")).toHaveCount(2, { timeout: 30_000 });
    // Day 2 has different gear, so the page says it isn't billed yet.
    await expect(card.getByTestId("invoice-events-gear-notice")).toContainText("pull list wasn't added");

    const joined = await billingState(dayTwoId, (value) =>
      Boolean(value?.invoiceId === invoiceId && value.lines.some((line) => line.label.startsWith("Day 2"))),
    );
    // Both pull lists are exactly as staff typed them.
    expect(joined.pullRows).toEqual([{ label: dayTwo.gearName, quantityRequired: 2, source: "manual" }]);
    const first = await billingState(dayOneId, (value) => value?.groupId != null);
    expect(first.groupId).toBe(joined.groupId);
    expect(first.pullRows).toEqual([{ label: dayOne.gearName, quantityRequired: 2, source: "manual" }]);
    // The quote still bills day 1's gear, and day 1's act is still booked and billed.
    expect(first.lines.filter((line) => line.section === "equipment_type")).toMatchObject([
      { quantity: 2, amountUsd: 40 },
    ]);
    expect(first.bookedActs).toEqual([band.organizationId]);
    expect(first.lines.filter((line) => line.section === "artist")).toMatchObject([{ amountUsd: 500 }]);
    expect(joined.bookedActs).toEqual([]);

    // Taking day 2 off says what leaves, and leaves day 1's act booked.
    await card.getByRole("button", { name: `Take E2E Two Day Saturday ${stamp} off this quote` }).click();
    await expect(page.getByTestId("app-dialog")).toContainText("Equipment lines stay billed");
    await acceptAppDialog(page, "Take off");
    await expect(card.getByTestId("invoice-linked-event-day")).toHaveCount(1, { timeout: 30_000 });
    await billingState(dayTwoId, (value) => value?.invoiceId === null);
    const after = await billingState(dayOneId, (value) =>
      Boolean(value?.groupId === null && !value.lines.some((line) => line.label.startsWith("Day 2"))),
    );
    expect(after.bookedActs).toEqual([band.organizationId]);
    expect(after.lines.filter((line) => line.section === "artist")).toMatchObject([{ amountUsd: 500 }]);
  });

  test("the quote editor links and unlinks an event, and typed crew lines survive both", async ({ page }) => {
    test.setTimeout(240_000);
    const title = `E2E Quote Link ${Date.now()}`;
    const seeded = seedEvent({ title });
    const eventId = seeded.eventIds[0]!;

    // A quote typed before it has an event, with one crew line.
    await page.goto("/dashboard/ops-center/invoices/new");
    await expect(page.getByText(/E2E Admin/i).first()).toBeVisible({ timeout: 45_000 });
    await addInvoiceLine(page, "Crew");
    const typedRow = page.getByTestId("invoice-row-crew-0");
    await typedRow.getByLabel("Crew role").fill("Stage manager");
    await typedRow.getByLabel("Hours").fill("4");
    await saveInvoiceEditor(page);
    await waitForInvoiceEditorUrl(page);
    const invoiceId = invoiceIdFromUrl(page);
    await page.goto(`/dashboard/ops-center/invoices/${invoiceId}`);
    await expect(invoiceEditorHeading(page)).toBeVisible({ timeout: 60_000 });

    const card = page.getByRole("main").getByTestId("invoice-events-card");
    await pickFromAddPicker(page, card.getByTestId("searchable-select-trigger"), title);
    await expect(card.getByTestId("invoice-linked-event-day")).toContainText(title, { timeout: 30_000 });

    // The schedule's crew arrive, and the typed line stays as extra hours.
    await expect(page.getByTestId("invoice-group-crew")).toContainText("Sound", { timeout: 45_000 });
    await expect(page.getByTestId("invoice-group-hours").getByLabel("Description")).toHaveValue("Stage manager");
    const linked = await billingState(eventId, (value) =>
      Boolean(value?.lines.some((line) => line.crewSource === "event")),
    );
    expect(linked.invoiceId).toBe(invoiceId);
    expect(linked.invoice?.clientGroupName).toBe(seeded.hostName);
    expect(linked.lines.filter((line) => line.label === "Stage manager")).toMatchObject([
      { crewSource: "manual", quantity: 4 },
    ]);

    // Taking the event off removes the schedule's lines and keeps the typed one.
    await card.getByRole("button", { name: `Take ${title} off this quote` }).click();
    await acceptAppDialog(page, "Take off");
    await expect(card.getByTestId("invoice-linked-event-day")).toHaveCount(0, { timeout: 30_000 });
    await billingState(eventId, (value) => value?.invoiceId === null);
    await expect(page.getByTestId("invoice-group-crew").getByLabel("Crew role")).toHaveValue("Stage manager");
    await expect(page.getByTestId("invoice-group-crew")).not.toContainText("Sound");

    // Linking it again brings the schedule back, with the typed line still there once.
    await pickFromAddPicker(page, card.getByTestId("searchable-select-trigger"), title);
    await expect(page.getByTestId("invoice-group-crew")).toContainText("Sound", { timeout: 45_000 });
    const relinked = await billingState(eventId, (value) =>
      Boolean(value?.invoiceId === invoiceId && value.lines.some((line) => line.crewSource === "event")),
    );
    expect(relinked.lines.filter((line) => line.label === "Stage manager")).toHaveLength(1);
  });
});
