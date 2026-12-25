// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { EMAIL_FROM } from "./email/constants";
import { renderEmailHtml } from "./email/templates";
import { seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import { withExpected } from "./test/replyExpected.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
} from "./test/setup.helpers";

/** Renders React Email; a loaded CI runner needs more than the 5s default. */
const RENDER_TIMEOUT_MS = 15_000;

type Source = FunctionArgs<typeof api.emailPreviews.frame>["source"];
type Staff = Awaited<ReturnType<typeof arborStaff>>;

const MESSAGE = "First line\nsecond line\n\nSecond paragraph";

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

/** A $500 photographer: a quote with no lines can't be sent. */
async function insertLine(ctx: MutationCtx, invoiceId: Id<"invoices">) {
  await ctx.db.insert("invoiceLineItems", {
    invoiceId,
    section: "fee",
    order: 0,
    label: "Photographer",
    quantity: 1,
    rateUsd: 500,
    amountUsd: 500,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

/** A standalone $500 quote with a client and a live link, never sent. */
async function seedQuote(t: Test, extra: Record<string, unknown> = {}) {
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-PREVW01", clientEmail: "jordan@client.test" });
  await t.run(async (ctx) => {
    await ctx.db.patch(invoiceId, {
      clientContactName: "Jordan Client",
      publicApprovalToken: "preview-quote-token",
      feesSubtotalUsd: 500,
      subtotalUsd: 500,
      totalUsd: 500,
      ...extra,
    });
    await insertLine(ctx, invoiceId);
  });
  return invoiceId;
}

async function seedRequestQuote(t: Test) {
  const requestId = await seedRequest(t, { requestNumber: "ALREQ-PREVW01" });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-PREVW02", sourceEventRequestId: requestId });
  await t.run(async (ctx) => {
    const now = Date.now();
    const termsId = await ctx.db.insert("invoiceTerms", {
      label: "Standard",
      version: "v1",
      markdown: "Terms",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(requestId, {
      publicToken: "preview-request-token",
      submittedAt: now,
      linkedInvoiceId: invoiceId,
    });
    await ctx.db.patch(invoiceId, { termsIds: [termsId], feesSubtotalUsd: 500, subtotalUsd: 500, totalUsd: 500 });
    await insertLine(ctx, invoiceId);
  });
  return invoiceId;
}

async function seedProof(t: Test) {
  const invoiceId = await seedQuote(t, {
    status: "finalized",
    clientReviewReadyAt: Date.now(),
    paymentSubmitterName: "Paula Payer",
    paymentSubmitterEmail: "paula@payer.test",
  });
  return await t.run(async (ctx) =>
    ctx.db.insert("eventPaymentProofSubmissions", {
      invoiceId,
      paymentMethod: "assu_epay",
      paymentReference: "ref-1",
      submittedAt: Date.now(),
      createdAt: Date.now(),
    }),
  );
}

async function seedBorrowRequest(t: Test) {
  return await t.run(async (ctx) =>
    ctx.db.insert("equipmentBorrowRequests", {
      status: "submitted",
      requestNumber: "ALBRW-PREVW01",
      requesterName: "Robin Borrower",
      requesterEmail: "robin@stanford.test",
      purpose: "Backyard show",
      startAt: Date.UTC(2026, 10, 7, 18),
      endAt: Date.UTC(2026, 10, 8, 18),
      lines: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
}

async function seedApplication(t: Test) {
  return await t.run(async (ctx) =>
    ctx.db.insert("bandApplications", {
      status: "submitted",
      contactName: "Casey Singer",
      contactEmail: "casey@stanford.edu",
      bandDisplayName: "Moonlit Static",
      isSolo: true,
      members: [],
      submittedAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
}

async function saveQuote(
  staff: Staff,
  invoiceId: Id<"invoices">,
  rateUsd: number,
  approvedChange?: FunctionArgs<typeof api.invoices.updateDraft>["approvedChange"],
) {
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "new-manager",
    managerName: "Morgan Manager",
    managerEmail: "morgan@arbor.test",
    clientGroupName: "Winter Formal",
    clientContactName: "Jordan Client-Smith",
    clientEmail: "jordan.new@client.test",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: [{ section: "fee", order: 0, label: "Photographer", quantity: 1, rateUsd }],
    approvedChange,
  });
}

/** The form as `saveQuote` saves it, still unsaved. */
function editorQuote(totalUsd: number) {
  return {
    clientContactName: "Jordan Client-Smith",
    clientEmail: "jordan.new@client.test",
    clientGroupName: "Winter Formal",
    managerUserId: "new-manager",
    managerName: "Morgan Manager",
    managerEmail: "morgan@arbor.test",
    totalUsd,
  };
}

/** One composer: what it previews, and the action that sends it. */
type Composer = (t: Test, staff: Staff) => Promise<{ source: Source; send: () => Promise<unknown> }>;

const COMPOSERS: Record<string, Composer> = {
  "first send of a standalone quote": async (t, staff) => {
    const invoiceId = await seedQuote(t);
    return {
      source: { kind: "quote", invoiceId, sendAs: "self" },
      send: () => staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: MESSAGE }),
    };
  },
  "first send with unsaved edits": async (t, staff) => {
    const invoiceId = await seedQuote(t);
    return {
      source: { kind: "quote", invoiceId, editor: editorQuote(640) },
      send: async () => {
        await saveQuote(staff, invoiceId, 640);
        await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: MESSAGE });
      },
    };
  },
  "first send of a request quote with unsaved edits": async (t, staff) => {
    const invoiceId = await seedRequestQuote(t);
    const { termsIds } = (await t.run(async (ctx) => ctx.db.get(invoiceId)))!;
    return {
      source: { kind: "quote", invoiceId, editor: editorQuote(640) },
      send: async () => {
        await saveQuote(staff, invoiceId, 640);
        // The editor sends its ticked terms along.
        await staff.mutation(api.invoices.markReadyForClientReview, {
          id: invoiceId,
          clientMessage: MESSAGE,
          termsIds,
        });
      },
    };
  },
  "first send of a request quote, as the manager": async (t, staff) => {
    const invoiceId = await seedRequestQuote(t);
    return {
      source: { kind: "quote", invoiceId, sendAs: "manager", asManagerUserId: "manager" },
      send: () =>
        staff.mutation(api.invoices.markReadyForClientReview, {
          id: invoiceId,
          clientMessage: MESSAGE,
          sendAs: "manager",
          asManagerUserId: "manager",
        }),
    };
  },
  "a revised quote": async (t, staff) => {
    const invoiceId = await seedQuote(t);
    await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "First." });
    return {
      source: { kind: "quote", invoiceId, sendAs: "self" },
      send: () => staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: MESSAGE }),
    };
  },
  "a reply to a change request from before requests were versions": async (t, staff) => {
    const invoiceId = await seedQuote(t, {
      status: "finalized",
      clientReviewReadyAt: Date.now(),
      clientApprovalStatus: "changes_requested",
      clientApprovalNote: "Fewer photographers please",
      changesRequestedAt: Date.now(),
    });
    return {
      source: { kind: "quote", invoiceId, sendAs: "self" },
      send: () => staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: MESSAGE }),
    };
  },
  "a change to an approved quote": async (t, staff) => {
    const invoiceId = await seedQuote(t, {
      status: "finalized",
      clientReviewReadyAt: Date.now(),
      clientApprovalStatus: "approved",
      approvedAt: Date.now(),
    });
    return {
      source: { kind: "approved_quote_change", invoiceId, editor: editorQuote(640) },
      send: () => saveQuote(staff, invoiceId, 640, { decision: "request_reapproval", note: MESSAGE }),
    };
  },
  "a declined request": async (t, staff) => {
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-PREVW02" });
    await t.run(async (ctx) => ctx.db.patch(requestId, { publicToken: "preview-decline-token" }));
    return {
      source: { kind: "request_decline", requestId },
      send: () =>
        staff.mutation(api.eventRequests.updateStatus, {
          id: requestId,
          status: "declined",
          declineReasonCode: "budget",
          declineClientMessage: MESSAGE,
        }),
    };
  },
  "a rejected payment proof": async (t, staff) => {
    const submissionId = await seedProof(t);
    return {
      source: { kind: "payment_proof_rejection", submissionId },
      send: () => staff.mutation(api.paymentProof.invalidateSubmission, { submissionId, note: MESSAGE }),
    };
  },
  "an approved borrow request": async (t, staff) => {
    const requestId = await seedBorrowRequest(t);
    return {
      source: { kind: "borrow_decision", requestId, approved: true },
      send: () => staff.mutation(api.equipmentBorrowRequests.approve, { id: requestId, reviewNote: MESSAGE }),
    };
  },
  "a rejected borrow request": async (t, staff) => {
    const requestId = await seedBorrowRequest(t);
    return {
      source: { kind: "borrow_decision", requestId, approved: false },
      send: () => staff.mutation(api.equipmentBorrowRequests.reject, { id: requestId, reviewNote: MESSAGE }),
    };
  },
  "a declined artist application": async (t, staff) => {
    const applicationId = await seedApplication(t);
    return {
      source: { kind: "artist_decline", applicationId },
      send: () => staff.mutation(api.bandApplications.decline, { applicationId, declineReason: MESSAGE }),
    };
  },
  "a reply as the manager, with the quote attached and people copied": async (t, staff) => {
    const invoiceId = await seedRequestQuote(t);
    const reply = {
      invoiceId,
      attachQuote: true,
      cc: ["Venue@bing.test", "treasurer@client.test"],
      sendAs: "manager" as const,
      asManagerUserId: "manager",
    };
    return {
      source: { kind: "booking_reply", ...reply },
      send: async () =>
        await staff.mutation(
          api.emailThreads.sendReply,
          await withExpected(t, { ...reply, body: MESSAGE, clientRequestId: "attempt-1" }),
        ),
    };
  },
};

/** Everything a send would touch. */
async function stored(t: Test) {
  return await t.run(async (ctx) => ({
    emails: await ctx.db.query("emailNotifications").collect(),
    threads: await ctx.db.query("emailThreads").collect(),
    messages: await ctx.db.query("emailMessages").collect(),
    bell: await ctx.db.query("notifications").collect(),
    invoices: await ctx.db.query("invoices").collect(),
    revisions: await ctx.db.query("invoiceRevisions").collect(),
    requests: await ctx.db.query("eventRequests").collect(),
    proofs: await ctx.db.query("eventPaymentProofSubmissions").collect(),
    borrowRequests: await ctx.db.query("equipmentBorrowRequests").collect(),
    applications: await ctx.db.query("bandApplications").collect(),
    events: await ctx.db.query("events").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
}

describe.each(Object.entries(COMPOSERS))("previewing %s", (_name, compose) => {
  test(
    "shows the email the send then queues, and writes nothing",
    async () => {
      const t = makeTest();
      const staff = await arborStaff(t);
      const { source, send } = await compose(t, staff);
      const before = await stored(t);

      const framed = await staff.query(api.emailPreviews.frame, { source });
      const draft = await staff.query(internal.emailPreviews.draft, { source, message: ` ${MESSAGE}\n` });
      const preview = await staff.action(api.emailPreviewRender.render, { source, message: MESSAGE });

      expect(await stored(t)).toEqual(before);
      if (framed.problem !== null || draft.problem !== null || preview.problem !== null) {
        throw new Error("expected an email");
      }

      await send();
      const known = new Set(before.emails.map((email) => email._id));
      const queued = (await stored(t)).emails.filter((email) => !known.has(email._id));
      const email = queued.find((row) => row.to === preview.to)!;
      expect(email.template).toBe(draft.template);
      expect(draft.payload).toEqual(email.payload);
      expect(preview.html).toBe(await renderEmailHtml(email.template, email.payload));
      expect(preview).toMatchObject({
        from: email.booking?.from ?? EMAIL_FROM,
        cc: email.cc ?? [],
        subject: email.subject,
        attachment: ["booking_quote_ready", "booking_reply"].includes(email.template) ? "ALINV-PREVW02.pdf" : null,
      });
      expect(queued.map((row) => row.to).sort()).toEqual([preview.to, ...preview.others].sort());
      expect(framed.others.map((other) => other.to)).toEqual(preview.others);
    },
    RENDER_TIMEOUT_MS,
  );

  test("is refused to anyone who can't send it", async () => {
    const t = makeTest();
    const { source } = await compose(t, await arborStaff(t));
    const band = await createOrg(t, { type: "band" });
    const artist = await createUser(t, { role: "admin", name: "Band Admin" });
    await addMembership(t, artist._id, band.organizationId, "org_admin", true);
    await setActiveOrg(t, artist._id, band.organizationId);

    for (const caller of [t, asUser(t, artist)]) {
      await expect(caller.query(api.emailPreviews.frame, { source })).rejects.toThrow();
      await expect(caller.action(api.emailPreviewRender.render, { source, message: MESSAGE })).rejects.toThrow();
    }
  });
});

test("crew can't preview the decisions only admins and Operations make", async () => {
  const t = makeTest();
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const crew = await createUser(t, { name: "Casey Crew" });
  await addMembership(t, crew._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, crew._id, arbor.organizationId);
  await setVerticals(t, crew._id, ["Crew"]);
  const sources: Source[] = [
    { kind: "borrow_decision", requestId: await seedBorrowRequest(t), approved: true },
    { kind: "artist_decline", applicationId: await seedApplication(t) },
    { kind: "booking_reply", invoiceId: await seedRequestQuote(t), attachQuote: false },
  ];
  for (const source of sources) {
    await expect(asUser(t, crew).query(api.emailPreviews.frame, { source })).rejects.toThrow();
    await expect(
      asUser(t, crew).action(api.emailPreviewRender.render, { source, message: MESSAGE }),
    ).rejects.toThrow();
  }
});

test("an admin viewing an artist's organization can't preview a reply, as they can't send one", async () => {
  const t = makeTest();
  const admin = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const band = await createOrg(t, { type: "band" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  await addMembership(t, admin._id, band.organizationId, "org_admin", true);
  const invoiceId = await seedRequestQuote(t);
  const frame = () =>
    asUser(t, admin).query(api.emailPreviews.frame, {
      source: { kind: "booking_reply", invoiceId, attachQuote: false },
    });

  await setActiveOrg(t, admin._id, band.organizationId);
  await expect(frame()).rejects.toThrow(/Arbor internal/);
  await setActiveOrg(t, admin._id, arbor.organizationId);
  expect(await frame()).toMatchObject({ problem: null });
});

test("the frame follows who the quote is sent as", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedQuote(t);
  const signOff = async (sendAs: "self" | "manager") => {
    const framed = await staff.query(api.emailPreviews.frame, { source: { kind: "quote", invoiceId, sendAs } });
    return framed.problem === null ? framed.frame.signOff : framed.problem;
  };
  expect(await signOff("self")).toEqual(["Best regards,", "Sam Staff", "Arbor Live"]);
  expect(await signOff("manager")).toEqual(["Best regards,", "Alex Manager", "Arbor Live"]);
});

test("a reply's frame names its writer, and a quote with no lines can't be previewed as attached", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-PREVW03", clientEmail: "jordan@client.test" });
  const frame = (attachQuote: boolean) =>
    staff.query(api.emailPreviews.frame, { source: { kind: "booking_reply", invoiceId, attachQuote } });
  expect(await frame(false)).toMatchObject({
    problem: null,
    frame: { greeting: null, above: [["Message from Sam Staff"]], signOff: ["Sam Staff", "Arbor Live"] },
  });
  expect(await frame(true)).toEqual({ problem: "This quote has no lines yet. Open it to add them, then attach it." });
});

test("a rejected proof names everyone who gets a copy, with their own greeting", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const submissionId = await seedProof(t);
  expect(
    await staff.query(api.emailPreviews.frame, { source: { kind: "payment_proof_rejection", submissionId } }),
  ).toMatchObject({
    recipientName: "Jordan Client",
    frame: { greeting: ["Hi Jordan Client,"] },
    others: [{ to: "paula@payer.test", greeting: ["Hi Paula Payer,"] }],
  });
});

test("says why when no email can go out, instead of failing the page", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedQuote(t, { clientEmail: undefined });
  expect(await staff.query(api.emailPreviews.frame, { source: { kind: "quote", invoiceId } })).toEqual({
    problem: "Add the client's email so they get the quote.",
  });
  expect(
    await staff.action(api.emailPreviewRender.render, { source: { kind: "quote", invoiceId }, message: MESSAGE }),
  ).toEqual({ problem: "Add the client's email so they get the quote." });

  await t.run(async (ctx) => ctx.db.patch(invoiceId, { clientEmail: "jordan@client.test" }));
  expect(
    await staff.query(api.emailPreviews.frame, {
      source: { kind: "quote", invoiceId, sendAs: "manager", asManagerUserId: "someone-else" },
    }),
  ).toMatchObject({ problem: expect.stringContaining("manager changed") });

  await t.run(async (ctx) => ctx.db.patch(invoiceId, { publicApprovalTokenExpiresAt: Date.now() - 1000 }));
  expect(await staff.query(api.emailPreviews.frame, { source: { kind: "quote", invoiceId } })).toEqual({
    problem: "The quote link has expired. Regenerate it, then send.",
  });
});

test("previews a re-approval for an approved quote that never had a link", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedQuote(t, {
    publicApprovalToken: undefined,
    clientApprovalStatus: "approved",
    approvedAt: Date.now(),
  });
  const framed = await staff.query(api.emailPreviews.frame, {
    source: { kind: "approved_quote_change", invoiceId, editor: editorQuote(640) },
  });
  expect(framed.problem).toBeNull();
});

test("a request quote whose request has no link says no email goes out, whatever is unsaved", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedRequestQuote(t);
  await t.run(async (ctx) => {
    const invoice = (await ctx.db.get(invoiceId))!;
    await ctx.db.patch(invoice.sourceEventRequestId!, { publicToken: undefined });
    await ctx.db.patch(invoiceId, { clientApprovalStatus: "approved", approvedAt: Date.now() });
  });
  const framed = await staff.query(api.emailPreviews.frame, {
    source: { kind: "approved_quote_change", invoiceId, editor: editorQuote(640) },
  });
  expect(framed.problem).toMatch(/No email can go out/);
});

test("the send sheet's CC and subject follow unsaved edits, like the preview", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  // An unsent quote with no link yet: saving gives it one.
  const invoiceId = await seedQuote(t, { publicApprovalToken: undefined });
  const editor = editorQuote(640);
  const sheet = await staff.query(api.emailThreads.bookingEmailPreview, { invoiceId, to: editor.clientEmail, editor });
  const draft = await staff.query(internal.emailPreviews.draft, {
    source: { kind: "quote", invoiceId, editor },
    message: MESSAGE,
  });
  if (draft.problem !== null) throw new Error(draft.problem);
  expect(sheet.cc).toContain("morgan@arbor.test");
  expect(sheet.subject).toContain("Winter Formal");
  expect({ cc: sheet.cc, subject: sheet.subject }).toEqual({ cc: draft.cc, subject: draft.subject });
});
