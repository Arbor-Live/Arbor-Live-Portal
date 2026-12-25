import { test, expect, type Browser, type Page } from "@playwright/test";
import { acceptAppDialog, dismissAppDialog } from "../helpers/auth";
import { pollConvex, runConvex } from "../helpers/convex";
import { waitForSentEmail } from "../helpers/email";
import { e2eEnv } from "../helpers/env";
import {
  createDraftInvoiceWithArtistLine,
  invoiceEditorHeading,
  invoiceIdFromUrl,
  saveInvoiceEditor,
  waitForInvoiceEditorUrl,
  type InvoiceRevisionsState,
} from "../helpers/invoice";

type ReviewState = {
  status: string;
  clientReviewReadyAt: number | null;
  publicApprovalToken: string | null;
};

const CLIENT_EMAIL = "e2e-send-lifecycle@example.com";

async function asClient(browser: Browser, path: string, check: (client: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL: e2eEnv.baseURL });
  try {
    const client = await context.newPage();
    await client.goto(path);
    await check(client);
  } finally {
    await context.close();
  }
}

function statusPill(page: Page, label: "Not sent" | "Sent") {
  return page.getByRole("button", { name: `Invoice status: ${label}` });
}

/**
 * One send lifecycle for every quote: a blank quote is unsent until staff send
 * it (or copy its link), the client then sees that version until a revised one
 * is sent, and withdrawing asks first.
 */
test.describe("quote send lifecycle", () => {
  test.setTimeout(240_000);

  test("a blank quote is sent, edited privately, then revised", async ({ page, browser }) => {
    const stamp = Date.now();
    const invoiceId = await createDraftInvoiceWithArtistLine(page, {
      label: `E2E Send Artist ${stamp}`,
      quantity: "1",
      rate: "100",
    });
    const drafted = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => Boolean(row?.publicApprovalToken),
    );
    const quotePath = `/event/${drafted.publicApprovalToken}?tab=quote`;

    // Unsent: the pill says so, and the link doesn't open for anyone.
    await expect(statusPill(page, "Not sent")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("invoice-approval-status")).toHaveCount(0);
    await expect(page.getByTestId("invoice-link-not-open")).toBeVisible();
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Quote unavailable").first()).toBeVisible({ timeout: 25_000 });
    });

    // The one first send needs a client email; the checklist says so until there is one.
    await expect(page.getByTestId("invoice-send-quote-to-client")).toBeDisabled();
    await expect(page.getByTestId("invoice-send-checklist")).toContainText("Add the client's email");
    await page.getByTestId("invoice-client-card").getByRole("button", { name: /Billing details/ }).click();
    const emailField = page.locator("#invoice-clientEmail");
    await emailField.fill(CLIENT_EMAIL);
    await emailField.blur();
    await expect(page.getByTestId("invoice-send-checklist")).toHaveCount(0);

    const beforeSend = Date.now() - 5_000;
    await page.getByTestId("invoice-send-quote-to-client").click();
    await expect(page.getByRole("heading", { name: "Send quote to client" })).toBeVisible({ timeout: 25_000 });
    await expect(page.locator("#quote-ready-to")).toHaveValue(CLIENT_EMAIL);
    await page.locator("#quote-ready-message").fill(`E2E first send ${stamp}`);
    await page.getByTestId("send-quote-submit").click();

    const sent = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => row?.clientReviewReadyAt != null,
    );
    expect(sent.status).toBe("finalized");
    await waitForSentEmail({ to: CLIENT_EMAIL, template: "quote_updated", afterCreatedAt: beforeSend });
    await expect(statusPill(page, "Sent")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("invoice-approval-status")).toHaveText("Awaiting approval");
    await expect(page.getByTestId("invoice-send-quote-to-client")).toHaveCount(0);

    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Total: $100.00").first()).toBeVisible({ timeout: 25_000 });
      await expect(client.getByRole("button", { name: "Approve quote" })).toBeVisible();
    });

    // Staff change the price and save. The client keeps the version they were
    // sent, and can't approve while a change is on its way.
    await page.getByTestId("invoice-row-artist-0").getByPlaceholder("Rate").fill("140");
    await expect(page.getByText("Unsaved changes")).toBeVisible({ timeout: 30_000 });
    await saveInvoiceEditor(page);
    await expect(page.getByTestId("invoice-unsent-changes")).toContainText("The client still sees v1", {
      timeout: 30_000,
    });
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Total: $100.00").first()).toBeVisible({ timeout: 25_000 });
      await expect(client.getByText("Total: $140.00")).toHaveCount(0);
      await expect(client.getByTestId("public-quote-update-pending")).toBeVisible();
      await expect(client.getByRole("button", { name: "Approve quote" })).toHaveCount(0);
    });

    // Send revised quote shares the change.
    await page.getByTestId("invoice-send-revised").click();
    const sheet = page.getByTestId("revised-quote-sheet");
    await expect(sheet).toContainText("$100.00 → $140.00", { timeout: 25_000 });
    await sheet.getByTestId("revised-quote-message").fill(`E2E revised ${stamp}`);
    await sheet.getByTestId("revised-quote-send").click();

    const history = await pollConvex<InvoiceRevisionsState>(
      "e2eHelpers:getInvoiceRevisionsState",
      { invoiceId },
      (row) => row?.revisions.length === 2,
    );
    expect(history.revisions.map((revision) => [revision.kind, revision.totalUsd])).toEqual([
      ["sent", 100],
      ["sent", 140],
    ]);
    await expect(page.getByTestId("invoice-unsent-changes")).toHaveCount(0, { timeout: 25_000 });
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Total: $140.00").first()).toBeVisible({ timeout: 25_000 });
      await expect(client.getByRole("button", { name: "Approve quote" })).toBeVisible();
    });
  });

  test("copying an unsent quote's link shares it, and withdrawing asks first", async ({ page, browser }) => {
    const stamp = Date.now();
    const invoiceId = await createDraftInvoiceWithArtistLine(page, {
      label: `E2E Share Artist ${stamp}`,
      quantity: "1",
      rate: "80",
    });
    const drafted = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => Boolean(row?.publicApprovalToken),
    );
    const quotePath = `/event/${drafted.publicApprovalToken}?tab=quote`;

    // Copying the link is a send: it asks once, and cancelling shares nothing.
    await page.getByTestId("invoice-copy-quote-link").click();
    await expect(page.getByTestId("app-dialog")).toContainText("Copying the link marks the quote as sent");
    await dismissAppDialog(page);
    await expect(statusPill(page, "Not sent")).toBeVisible();

    await page.getByTestId("invoice-copy-quote-link").click();
    await acceptAppDialog(page, "Copy link");
    await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => row?.clientReviewReadyAt != null && row.status === "finalized",
    );
    await expect(statusPill(page, "Sent")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("invoice-approval-link")).toHaveValue(new RegExp(`${drafted.publicApprovalToken}$`));
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Total: $80.00").first()).toBeVisible({ timeout: 25_000 });
    });

    // Picking "Not sent" in the pill withdraws, and says what the client loses first.
    await statusPill(page, "Sent").click();
    await page.getByRole("menuitemradio", { name: "Not sent" }).click();
    await expect(page.getByTestId("app-dialog")).toContainText("The client loses access to the quote");
    await dismissAppDialog(page);
    await expect(statusPill(page, "Sent")).toBeVisible();

    await page.getByTestId("invoice-withdraw-review").click();
    await acceptAppDialog(page, "Withdraw");
    const withdrawn = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => row?.clientReviewReadyAt === null,
    );
    expect(withdrawn.status).toBe("draft");
    await expect(statusPill(page, "Not sent")).toBeVisible({ timeout: 25_000 });
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Quote unavailable").first()).toBeVisible({ timeout: 25_000 });
    });
  });

  test("a booking-request quote with no terms: Send says what's missing, and the terms ticked are the ones sent", async ({
    page,
  }) => {
    const stamp = Date.now();
    const pickedLabel = `E2E Picked Terms ${stamp}`;
    const seeded = runConvex("e2eHelpers:seedRequestLinkedDraftQuote", {
      eventName: `E2E Send Checklist ${stamp}`,
      withoutTerms: true,
    }) as { invoiceId: string; editorPath: string };
    // No default template yet, and one more template to tick by hand.
    runConvex("e2eHelpers:setDefaultInvoiceTerms", { labels: [], alsoEnsure: [pickedLabel] });

    try {
      await page.goto(seeded.editorPath);
      await expect(invoiceEditorHeading(page)).toBeVisible({ timeout: 25_000 });

      // Terms are a requirement here, and it shows before anyone clicks Send.
      const checklist = page.getByTestId("invoice-send-checklist");
      const sendButton = page.getByTestId("invoice-send-quote-to-client");
      await expect(checklist).toContainText("Pick a terms template", { timeout: 25_000 });
      await expect(sendButton).toBeDisabled();

      // With a default template the send can go out, and the editor says what it will carry.
      runConvex("e2eHelpers:setDefaultInvoiceTerms", { labels: ["E2E Default Terms"], alsoEnsure: [pickedLabel] });
      await expect(checklist).toContainText("the default terms go out with it", { timeout: 25_000 });
      await expect(sendButton).toBeEnabled();

      // Staff tick another template instead. That one, not the default, is what the client gets.
      await page
        .getByTestId("invoice-terms-card")
        .getByRole("checkbox", { name: new RegExp(pickedLabel) })
        .check();
      await expect(checklist).toHaveCount(0);

      await sendButton.click();
      await page.locator("#quote-ready-message").fill(`E2E checklist send ${stamp}`);
      await page.getByTestId("send-quote-submit").click();
      const sent = await pollConvex<ReviewState>(
        "e2eHelpers:getInvoiceReviewState",
        { invoiceId: seeded.invoiceId },
        (row) => row?.clientReviewReadyAt != null,
      );
      expect(sent.status).toBe("finalized");
      await expect(statusPill(page, "Sent")).toBeVisible({ timeout: 25_000 });

      const picked = await pollConvex<{ id: string }>(
        "e2eHelpers:getInvoiceTermsTemplateByLabel",
        { label: pickedLabel },
        (row) => Boolean(row?.id),
      );
      const terms = await pollConvex<{ termsIds: string[] }>(
        "e2eHelpers:getInvoiceTermsState",
        { invoiceId: seeded.invoiceId },
        (row) => (row?.termsIds.length ?? 0) > 0,
      );
      expect(terms.termsIds).toEqual([picked.id]);
    } finally {
      runConvex("e2eHelpers:setDefaultInvoiceTerms", { labels: [] });
    }
  });
  test("a quote created from an event is closed to the client until it is sent, and goes out with the lines its link filled in", async ({
    page,
    browser,
  }) => {
    const band = runConvex("e2eHelpers:ensureBandPayeeUser", {
      email: e2eEnv.bandEmail,
      password: e2eEnv.bandPassword,
      name: e2eEnv.bandName,
      bandName: e2eEnv.bandOrgName,
    }) as { organizationId: string };
    const stamp = Date.now();
    const seeded = runConvex("e2eHelpers:seedEventReadyToQuote", {
      title: `E2E Send From Event ${stamp}`,
      bandOrganizationId: band.organizationId,
    }) as { eventIds: string[]; contactEmail: string };

    await page.goto(`/dashboard/events/${seeded.eventIds[0]}/billing`);
    const createQuote = page.getByRole("main").getByTestId("create-quote-from-event");
    await expect(createQuote).toBeEnabled({ timeout: 45_000 });
    await createQuote.click();
    await waitForInvoiceEditorUrl(page);
    const invoiceId = invoiceIdFromUrl(page);
    const drafted = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => Boolean(row?.publicApprovalToken),
    );
    const quotePath = `/event/${drafted.publicApprovalToken}?tab=quote`;

    // The link fills the band's line in and the unsent draft saves it. None of that is a send.
    await expect(page.getByTestId("invoice-group-artists")).toContainText(e2eEnv.bandOrgName, { timeout: 45_000 });
    await expect(statusPill(page, "Not sent")).toBeVisible();
    await expect(page.getByTestId("invoice-unsent-changes")).toHaveCount(0);
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText("Quote unavailable").first()).toBeVisible({ timeout: 25_000 });
    });

    // Send waits for the link's lines and saves them first, so the client gets them.
    const beforeSend = Date.now() - 5_000;
    await page.getByTestId("invoice-send-quote-to-client").click();
    await expect(page.locator("#quote-ready-to")).toHaveValue(seeded.contactEmail, { timeout: 25_000 });
    await page.locator("#quote-ready-message").fill(`E2E from event ${stamp}`);
    await page.getByTestId("send-quote-submit").click();
    await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId },
      (row) => row?.clientReviewReadyAt != null && row.status === "finalized",
    );
    await waitForSentEmail({ to: seeded.contactEmail, template: "quote_updated", afterCreatedAt: beforeSend });
    await expect(statusPill(page, "Sent")).toBeVisible({ timeout: 25_000 });

    const history = await pollConvex<InvoiceRevisionsState>(
      "e2eHelpers:getInvoiceRevisionsState",
      { invoiceId },
      (row) => row?.revisions.length === 1,
    );
    expect(history.revisions[0]).toMatchObject({ number: 1, kind: "sent" });
    // The band's $500 booking is on the version sent, and nothing saved is left unsent.
    expect(history.revisions[0]!.totalUsd).toBeGreaterThanOrEqual(500);
    await expect(page.getByTestId("invoice-unsent-changes")).toHaveCount(0);
    await asClient(browser, quotePath, async (client) => {
      await expect(client.getByText(e2eEnv.bandOrgName).first()).toBeVisible({ timeout: 25_000 });
      await expect(client.getByRole("button", { name: "Approve quote" })).toBeVisible();
    });
  });
});
