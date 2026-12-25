import { test, expect } from "@playwright/test";
import { pollConvex, runConvex } from "../helpers/convex";
import { acceptAppDialog, dismissAppDialog } from "../helpers/auth";
import { waitForSentEmail } from "../helpers/email";
import { e2eEnv } from "../helpers/env";
import { invoiceEditorHeading, type InvoiceRevisionsState } from "../helpers/invoice";

type ReviewState = {
  status: string;
  isRequestLinked: boolean;
  clientReviewReadyAt: number | null;
  clientReadyMessage: string | null;
  clientApprovalStatus: string | null;
  requestTrackPath: string | null;
};

/**
 * Sending a booking-request quote to the client, withdrawing it, and re-sending.
 *
 * The editor renders one of two mutually exclusive cards: "Request portal" when
 * the invoice has a `sourceEventRequestId`, "Quote approval" otherwise.
 * `regeneratePublicApprovalToken` rejects a request-linked quote, so this spec
 * asserts the card split as well as the round trip;
 * `invoice-token-regeneration.spec.ts` covers the other half, and
 * `quote-send-lifecycle.spec.ts` the standalone send.
 *
 * Two things here are new as of #68 and had no coverage: the personal message is
 * required (the mutation rejects an empty one, and the sheet disables Send), and
 * it is persisted to `clientReadyMessage` so the email body can include it.
 * Sending also requires at least one terms template on the quote (seeded by
 * `seedRequestLinkedDraftQuote`, enforced by `markReadyForClientReview`).
 *
 * The re-send assertion matters because `scheduleBookingQuoteReadyEmail` keys
 * idempotency on `booking_quote_ready:{invoiceId}:{clientReviewReadyAt}`: a
 * withdraw/re-send has to move `clientReviewReadyAt` for the client to be
 * emailed a second time.
 */
test.describe("invoice send for client review", () => {
  // Send, withdraw, re-send, two email round trips, plus a public page load in a
  // second context — well past the 90s project default.
  test.setTimeout(180_000);

  test("admin sends with a message, withdraws, and re-sends a request-linked quote", async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const seeded = runConvex("e2eHelpers:seedRequestLinkedDraftQuote", {
      eventName: `E2E Send Review ${stamp}`,
    }) as {
      invoiceId: string;
      invoiceNumber: string;
      editorPath: string;
      trackPath: string;
    };
    const clientEmail = "e2e.requester@stanford.edu";
    const firstMessage = `E2E first send ${stamp}`;
    const secondMessage = `E2E second send ${stamp}`;

    await page.goto(seeded.editorPath);
    await expect(invoiceEditorHeading(page)).toBeVisible({
      timeout: 25_000,
    });

    // Request-linked quotes get the portal card and never the standalone link.
    await expect(page.getByTestId("invoice-request-portal")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("invoice-quote-approval")).toHaveCount(0);
    await expect(page.getByTestId("invoice-request-portal-link")).toHaveValue(
      new RegExp(seeded.trackPath.replace(/\//g, "\\/")),
    );

    // Open the send sheet.
    const beforeFirstSend = Date.now() - 5_000;
    await page.getByTestId("invoice-send-quote-to-client").click();
    await expect(page.getByRole("heading", { name: "Send quote to client" })).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.locator("#quote-ready-to")).toHaveValue(clientEmail);
    const standingCc = ["arborlive@stanford.edu", "e2e-admin@arborlive.test"];
    await expect(page.getByTestId("quote-ready-cc")).toHaveText(standingCc.join(", "));

    // The message is required: blanking it disables Send.
    const messageField = page.locator("#quote-ready-message");
    await messageField.fill("   ");
    await expect(page.getByRole("button", { name: "Send email" })).toBeDisabled();

    await messageField.fill(firstMessage);
    await page.getByRole("button", { name: "Send email" }).click();

    const sent = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientReviewReadyAt != null,
    );
    expect(sent.isRequestLinked).toBe(true);
    expect(sent.status).toBe("finalized");
    expect(sent.clientReadyMessage).toBe(firstMessage);

    const firstEmail = await waitForSentEmail({
      to: clientEmail,
      template: "booking_quote_ready",
      afterCreatedAt: beforeFirstSend,
    });
    expect(firstEmail.subject).toContain("E2E Send Review");
    expect(firstEmail.cc).toEqual(standingCc);

    // The card flips to Withdraw once the quote is out for review.
    await expect(page.getByTestId("invoice-withdraw-review")).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId("invoice-send-quote-to-client")).toHaveCount(0);

    // Withdraw asks first, saying what the client loses. Cancelling leaves the quote sent.
    await page.getByTestId("invoice-withdraw-review").click();
    await expect(page.getByTestId("app-dialog")).toContainText("The client loses access to the quote");
    await dismissAppDialog(page);
    await expect(page.getByRole("button", { name: "Invoice status: Sent" })).toBeVisible();
    const stillSent = runConvex("e2eHelpers:getInvoiceReviewState", { invoiceId: seeded.invoiceId }) as ReviewState;
    expect(stillSent.clientReviewReadyAt).toBe(sent.clientReviewReadyAt);

    // Confirming puts it back to a draft the client cannot act on.
    await page.getByTestId("invoice-withdraw-review").click();
    await acceptAppDialog(page, "Withdraw");

    const withdrawn = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientReviewReadyAt === null,
    );
    expect(withdrawn.status).toBe("draft");
    await expect(page.getByTestId("invoice-send-quote-to-client")).toBeVisible({ timeout: 25_000 });

    // Re-send with a different message: a new readyAt means a new idempotency
    // key, so the client is emailed again rather than the send being swallowed.
    await page.getByTestId("invoice-send-quote-to-client").click();
    await expect(page.getByRole("heading", { name: "Send quote to client" })).toBeVisible({
      timeout: 25_000,
    });
    await page.locator("#quote-ready-message").fill(secondMessage);
    await page.getByRole("button", { name: "Send email" }).click();

    const resent = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientReadyMessage === secondMessage,
    );
    expect(resent.clientReviewReadyAt).not.toBe(sent.clientReviewReadyAt);

    const secondEmail = await waitForSentEmail({
      to: clientEmail,
      template: "booking_quote_ready",
      afterCreatedAt: firstEmail.createdAt + 1,
    });
    expect(secondEmail.id).not.toBe(firstEmail.id);

    // Finally, confirm the client actually sees a reviewable quote on the
    // portal link — in a clean context, without the admin session. `baseURL` is
    // passed explicitly because a hand-rolled context does not inherit the
    // project's `use` options.
    const clientContext = await browser.newContext({ baseURL: e2eEnv.baseURL });
    try {
      const clientPage = await clientContext.newPage();
      await clientPage.goto(`${seeded.trackPath}?tab=quote`);
      await expect(
        clientPage.getByText(/Terms & conditions|Approve quote/i).first(),
      ).toBeVisible({ timeout: 25_000 });
    } finally {
      await clientContext.close();
    }
  });

  test("replying to a change request keeps it in the history and reopens approval", async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const seeded = runConvex("e2eHelpers:seedRequestLinkedDraftQuote", {
      eventName: `E2E Resend After Changes ${stamp}`,
    }) as {
      invoiceId: string;
      trackPath: string;
      editorPath: string;
    };
    const resendMessage = `E2E resend after changes ${stamp}`;

    await page.goto(seeded.editorPath);
    await expect(invoiceEditorHeading(page)).toBeVisible({
      timeout: 25_000,
    });

    await page.getByTestId("invoice-send-quote-to-client").click();
    await page.locator("#quote-ready-message").fill(`E2E first send ${stamp}`);
    await page.getByRole("button", { name: "Send email" }).click();

    await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientReviewReadyAt != null,
    );

    const clientContext = await browser.newContext({ baseURL: e2eEnv.baseURL });
    try {
      const clientPage = await clientContext.newPage();
      await clientPage.goto(`${seeded.trackPath}?tab=quote`);
      await expect(clientPage.getByText(/Terms & conditions/i).first()).toBeVisible({
        timeout: 25_000,
      });
      await clientPage.getByPlaceholder("Tell us what changes are needed").fill("Please adjust crew hours.");
      await clientPage.getByRole("button", { name: "Request changes" }).click();
      await expect(clientPage.getByText(/Changes requested on/i).first()).toBeVisible({
        timeout: 20_000,
      });
    } finally {
      await clientContext.close();
    }

    const changesRequested = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientApprovalStatus === "changes_requested",
    );
    expect(changesRequested.clientApprovalStatus).toBe("changes_requested");

    // Reply straight from the request, unchanged: no withdraw, and the request stays in the history.
    await page.getByTestId("invoice-reply-to-changes").click();
    const sheet = page.getByTestId("revised-quote-sheet");
    await expect(sheet).toContainText("Please adjust crew hours.");
    await expect(sheet.getByTestId("revised-quote-unchanged")).toBeVisible({ timeout: 20_000 });
    await sheet.getByTestId("revised-quote-message").fill(resendMessage);
    await sheet.getByTestId("revised-quote-send").click();

    const resent = await pollConvex<ReviewState>(
      "e2eHelpers:getInvoiceReviewState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.clientReadyMessage === resendMessage,
    );
    expect(resent.clientApprovalStatus).toBe("pending");
    const history = await pollConvex<InvoiceRevisionsState>(
      "e2eHelpers:getInvoiceRevisionsState",
      { invoiceId: seeded.invoiceId },
      (row) => row?.revisions.length === 3,
    );
    expect(history.revisions.map((revision) => [revision.kind, revision.note])).toEqual([
      ["sent", `E2E first send ${stamp}`],
      ["changes_requested", "Please adjust crew hours."],
      ["sent", resendMessage],
    ]);
    await expect(page.getByTestId("quote-version-2")).toContainText("Please adjust crew hours.");

    const recheckContext = await browser.newContext({ baseURL: e2eEnv.baseURL });
    try {
      const recheckPage = await recheckContext.newPage();
      await recheckPage.goto(`${seeded.trackPath}?tab=quote`);
      await expect(recheckPage.getByRole("button", { name: "Approve quote" })).toBeVisible({
        timeout: 25_000,
      });
      await expect(recheckPage.getByTestId("public-quote-revised")).toContainText("Please adjust crew hours.");
      await expect(recheckPage.getByText(/Terms & conditions/i).first()).toBeVisible({
        timeout: 25_000,
      });
    } finally {
      await recheckContext.close();
    }
  });
});
