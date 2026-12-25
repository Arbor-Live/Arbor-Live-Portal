import { test, expect, type Page } from "@playwright/test";
import { e2eEnv } from "../helpers/env";
import { runConvex } from "../helpers/convex";

type Seed = {
  requestIds: string[];
  requestNumbers: string[];
  threadIds: string[];
  unmatchedIds: string[];
};

/**
 * The staff inbox and the reply's CC pills. Seeds three booking conversations
 * (one with CCs added mid-thread), a queued and a failed reply, and two
 * unmatched emails, all labelled so the spec finds its own rows.
 */
test.describe("email inbox", () => {
  const label = `E2E ${Date.now()}`;
  let seeded: Seed;

  test.beforeAll(() => {
    seeded = runConvex("e2eHelpers:seedEmailInbox", {
      assigneeEmail: e2eEnv.adminEmail,
      label,
    }) as Seed;
  });

  test.afterAll(() => {
    for (const requestId of seeded.requestIds) {
      runConvex("e2eHelpers:deleteBookingRequestFixture", { requestId });
    }
  });

  async function openGala(page: Page) {
    await page.goto(`/dashboard/inbox?thread=${seeded.threadIds[0]}`);
    await expect(page.getByTestId("inbox-thread-title")).toHaveText(
      `Spring Gala at Bing Concert Hall ${label}`,
      { timeout: 30_000 },
    );
  }

  test("lists the conversations and shows who each email copied", async ({ page }) => {
    await page.goto("/dashboard/inbox");
    await page.getByTestId("inbox-search").fill(label);
    const rows = page.getByTestId("inbox-row");
    await expect(rows).toHaveCount(3, { timeout: 30_000 });
    // Newest activity first.
    await expect(rows.first()).toContainText("Spring Gala");

    await page.getByTestId("inbox-view-needs_reply").click();
    await expect(rows).toHaveCount(2);
    await page.getByTestId("inbox-view-mine").click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Spring Gala");

    await rows.first().click();
    const jordan = page.getByTestId("booking-message").filter({ hasText: "Jordan Lee" }).last();
    await expect(jordan.getByTestId("booking-message-recipients")).toContainText("sam.okafor@stanford.edu");
    await expect(jordan.getByTestId("booking-message-recipients")).toContainText("venue-ops@bing.stanford.edu");
    await expect(jordan.getByTestId("booking-message-joined")).toContainText("added to the thread");
    // Opening it marks it read.
    await expect(rows.first()).not.toHaveAttribute("data-unread", "true");
  });

  test("turns typed and pasted addresses into pills and flags bad ones", async ({ page }) => {
    await openGala(page);
    const cc = page.locator("#inbox-reply-cc");
    const pills = page.getByTestId("recipient-pill");
    const send = page.getByTestId("booking-reply-send");
    await page.locator("#inbox-reply-body").fill("Load-in at 2pm is confirmed.");

    await cc.click();
    await cc.pressSequentially("tara@stanford.edu ");
    await expect(pills).toHaveText(["tara@stanford.edu"]);
    await expect(cc).toHaveValue("");

    await cc.pressSequentially("bob@,");
    await expect(pills.nth(1)).toHaveAttribute("data-invalid", "true");
    await expect(page.getByTestId("booking-reply-invalid")).toContainText("“bob@” isn't an email address");
    await expect(send).toBeDisabled();

    // Clicking the bad pill puts it back into text to fix.
    await pills.nth(1).click();
    await expect(cc).toHaveValue("bob@");
    await cc.pressSequentially("stanford.edu");
    await cc.press("Enter");
    await expect(pills).toHaveText(["tara@stanford.edu", "bob@stanford.edu"]);
    await expect(send).toBeEnabled();

    // The client is already the To.
    await cc.pressSequentially("maya.rivera@stanford.edu ");
    await expect(page.getByTestId("recipient-hint")).toContainText("already the recipient");
    await expect(pills).toHaveCount(2);

    // Backspace selects the last pill, then removes it.
    await cc.press("Backspace");
    await cc.press("Backspace");
    await expect(pills).toHaveText(["tara@stanford.edu"]);

    // People already on the thread are one click away.
    await page.getByTestId("booking-reply-suggestions").getByRole("button", { name: "Jordan Lee" }).click();
    await expect(pills).toHaveText(["tara@stanford.edu", "Jordan Lee"]);

    // Suggestions match names as you type.
    await cc.click();
    await cc.pressSequentially("venue");
    await page.getByRole("option", { name: /venue-ops@bing\.stanford\.edu/ }).click();
    await expect(pills).toHaveText(["tara@stanford.edu", "Jordan Lee", "venue-ops@bing.stanford.edu"]);
  });

  test("shows the email around a reply, and previews it with everyone copied", async ({ page }) => {
    await openGala(page);
    const reply = page.getByTestId("booking-reply");
    await expect(reply.getByTestId("email-frame-below")).toContainText("Arbor Live", { timeout: 25_000 });

    const body = page.locator("#inbox-reply-body");
    await body.fill("Load-in at 2pm is confirmed.\n\nThanks,\nArbor Live");
    await expect(reply.getByTestId("doubled-sign-off")).toContainText("repeats the email's sign-off");
    await reply.getByTestId("doubled-sign-off").getByRole("button").click();
    await expect(body).toHaveValue("Load-in at 2pm is confirmed.");
    // Thanking the client by name is not a signature.
    await body.fill("Load-in at 2pm is confirmed.\n\nThanks, Maya");
    await expect(reply.getByTestId("doubled-sign-off")).toHaveCount(0);
    await body.fill("Load-in at 2pm is confirmed.");

    // Still being typed, not a pill yet: Send would copy them, so the preview does too.
    await page.locator("#inbox-reply-cc").fill("tara@stanford.edu");
    await reply.getByTestId("email-preview-open").click();
    const dialog = page.getByTestId("email-preview-dialog");
    const envelope = dialog.getByTestId("email-preview-envelope");
    await expect(envelope).toContainText("maya.rivera@stanford.edu", { timeout: 45_000 });
    await expect(envelope).toContainText("tara@stanford.edu");
    // Exact: the hidden inbox-preview line starts with the same words.
    await expect(
      dialog.frameLocator("iframe").getByText("Load-in at 2pm is confirmed.", { exact: true }),
    ).toBeVisible();
  });

  test("offers the sender's bookings for unmatched mail, and moves a misfiled email", async ({ page }) => {
    await page.goto(`/dashboard/inbox?view=unmatched&email=${seeded.unmatchedIds[0]}`);
    await expect(page.getByTestId("inbox-unmatched")).toContainText(label, { timeout: 30_000 });
    const suggestions = page.getByTestId("inbox-unmatched-suggestions").getByRole("button");
    await expect(suggestions).toHaveCount(2);
    await suggestions.filter({ hasText: "A Cappella Showcase" }).click();
    await expect(page.getByTestId("inbox-thread-title")).toContainText("A Cappella Showcase", { timeout: 15_000 });
    const lena = page.getByTestId("booking-message").filter({ hasText: "Lena Park" });
    await expect(lena).toContainText("Filed by staff");

    // Wrong one: move it to the Spring Gala by its number.
    await lena.getByRole("button", { name: "Wrong booking?" }).click();
    await page.getByLabel("Move to another booking").fill(seeded.requestNumbers[0]!);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.getByTestId("booking-message").filter({ hasText: "Lena Park" })).toHaveCount(0, {
      timeout: 15_000,
    });
    await page.goto(`/dashboard/inbox?thread=${seeded.threadIds[0]}`);
    await expect(page.getByTestId("booking-conversation")).toContainText("Lena Park", { timeout: 30_000 });
  });

  test("files a fresh email from a client on their one booking", async ({ page }) => {
    await page.goto(`/dashboard/inbox?thread=${seeded.threadIds[1]}`);
    const fresh = page.getByTestId("booking-message").filter({ hasText: "music stand" });
    await expect(fresh).toContainText("Matched by sender", { timeout: 30_000 });
    await expect(fresh.getByRole("button", { name: "Wrong booking?" })).toBeVisible();

    // Confirmed, it's no longer a guess; it can still be moved.
    await fresh.getByRole("button", { name: "Right booking" }).click();
    await expect(fresh).toContainText("Filed by staff", { timeout: 15_000 });
    await expect(fresh.getByRole("button", { name: "Right booking" })).toHaveCount(0);
    await expect(fresh.getByRole("button", { name: "Wrong booking?" })).toBeVisible();
  });
});
