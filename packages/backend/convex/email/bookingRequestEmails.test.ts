// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH } from "@arbor/format";
import { api } from "../_generated/api";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  type Test,
} from "../test/setup.helpers";
import { seedInvoice, seedRequest } from "../test/bookingSeeds.helpers";
import { syncBookingRequestStatusFromInvoice } from "../lib/bookingRequestStatus";
import { scheduleBookingRequestReceivedEmail } from "./bookingRequestEmails";

async function receivedEmailFor(t: Test, assigneeUserId?: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const requestId = await ctx.db.insert("eventRequests", {
      status: "submitted",
      requestNumber: "ALREQ-TEST",
      publicToken: "request-token",
      firstName: "Ada",
      lastName: "Requester",
      email: "ada@stanford.edu",
      phone: "6505550100",
      sponsorType: "Large Voluntary Student Organization",
      eventDateText: "2026-11-10",
      eventStartTimeText: "18:00",
      eventEndTimeText: "22:00",
      earliestSetupText: "2 hours before",
      eventName: "Fall Showcase",
      eventCategory: "Concert / Showcase",
      crewOrRental: "Crewed",
      servicesNeeded: ["Sound"],
      expectedTurnout: 80,
      assigneeUserId,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await scheduleBookingRequestReceivedEmail(ctx, (await ctx.db.get(requestId))!);
    const rows = await ctx.db.query("emailNotifications").collect();
    return rows.find((row) => row.template === "booking_request_received")!;
  });
}

test("the received email names no manager, even with a round-robin assignee", async () => {
  const t = makeTest();
  const assignee = await createUser(t, { name: "Rory Assignee", email: "rory@arbor.test" });

  const email = await receivedEmailFor(t, assignee._id);

  expect(email.payload.managerName).toBeUndefined();
  expect(email.payload.managerEmail).toBeUndefined();
  expect(email.booking?.from).toBe('"Arbor Live" <bookings@arbor.st>');
  expect(email.replyTo).toEqual(["alreq-test@arbor.st"]);
  expect(email.subject).toBe("Arbor Live booking: Fall Showcase (ALREQ-TEST)");
  expect(email.booking?.threadId).toBeDefined();
});

test("without an assignee the received email names no manager", async () => {
  const t = makeTest();

  const email = await receivedEmailFor(t);

  expect(email.payload.managerName).toBeUndefined();
  expect(email.payload.managerEmail).toBeUndefined();
  expect(email.booking?.from).toBe('"Arbor Live" <bookings@arbor.st>');
  expect(email.replyTo).toEqual(["alreq-test@arbor.st"]);
});

test("declining a request keeps the reason for staff and out of the client email", async () => {
  const t = makeTest();
  const admin = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  const requestId = await seedRequest(t);
  await t.run(async (ctx) => ctx.db.patch(requestId, { publicToken: "decline-token" }));

  await asUser(t, admin).mutation(api.eventRequests.updateStatus, {
    id: requestId,
    status: "declined",
    declineReasonCode: "budget",
    declineReasonNote: "Budget is far below our minimum",
  });

  const { request, email } = await t.run(async (ctx) => ({
    request: await ctx.db.get(requestId),
    email: (await ctx.db.query("emailNotifications").collect()).find(
      (row) => row.template === "booking_request_declined",
    ),
  }));
  expect(request?.declineReasonCode).toBe("budget");
  expect(request?.declineReasonNote).toBe("Budget is far below our minimum");
  expect(email).toBeDefined();
  expect(Object.keys(email!.payload).sort()).toEqual([
    "eventDateText",
    "recipientName",
    "requestNumber",
    "trackingUrl",
  ]);
  expect(JSON.stringify(email!.payload)).not.toContain("Budget");
});

async function declineSetup() {
  const t = makeTest();
  const admin = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  const requestId = await seedRequest(t);
  await t.run(async (ctx) => ctx.db.patch(requestId, { publicToken: "decline-token" }));
  return { t, asAdmin: asUser(t, admin), requestId };
}

async function declinedEmail(t: Test) {
  return await t.run(async (ctx) => {
    const rows = await ctx.db.query("emailNotifications").collect();
    return rows.find((row) => row.template === "booking_request_declined") ?? null;
  });
}

test("a decline message reaches the client email and public page, and the reason and note do not", async () => {
  const { t, asAdmin, requestId } = await declineSetup();

  await asAdmin.mutation(api.eventRequests.updateStatus, {
    id: requestId,
    status: "declined",
    declineReasonCode: "budget",
    declineReasonNote: "Internal: budget is far below our minimum",
    declineClientMessage: "  We can't cover that date.\nTry the following Saturday.  ",
  });

  const email = await declinedEmail(t);
  expect(email?.payload.clientMessage).toBe("We can't cover that date.\nTry the following Saturday.");
  const publicRequest = await t.query(api.eventRequests.getPublicRequestByToken, {
    token: "decline-token",
  });
  expect(publicRequest?.declineClientMessage).toBe(
    "We can't cover that date.\nTry the following Saturday.",
  );
  const exposed = JSON.stringify([email?.payload, publicRequest]);
  expect(exposed).not.toContain("Internal");
  expect(exposed).not.toContain("budget is far below");
  expect(publicRequest).not.toHaveProperty("declineReasonCode");
  expect(publicRequest).not.toHaveProperty("declineReasonNote");
  const stored = await t.run(async (ctx) => ctx.db.get(requestId));
  expect(stored?.declineReasonNote).toBe("Internal: budget is far below our minimum");
  expect(stored?.declineClientMessage).toBe("We can't cover that date.\nTry the following Saturday.");
});

test("declining with no message leaves the email without one", async () => {
  const { t, asAdmin, requestId } = await declineSetup();

  await asAdmin.mutation(api.eventRequests.updateStatus, {
    id: requestId,
    status: "declined",
    declineReasonCode: "capacity",
    declineClientMessage: "   ",
  });

  const email = await declinedEmail(t);
  expect(email?.payload).not.toHaveProperty("clientMessage");
  const publicRequest = await t.query(api.eventRequests.getPublicRequestByToken, {
    token: "decline-token",
  });
  expect(publicRequest?.declineClientMessage).toBeUndefined();
});

test("a decline message over the limit is refused and nothing is declined", async () => {
  const { t, asAdmin, requestId } = await declineSetup();

  await expect(
    asAdmin.mutation(api.eventRequests.updateStatus, {
      id: requestId,
      status: "declined",
      declineReasonCode: "other",
      declineClientMessage: "x".repeat(BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH + 1),
    }),
  ).rejects.toThrow(/under 1000 characters/);

  const stored = await t.run(async (ctx) => ctx.db.get(requestId));
  expect(stored?.status).toBe("submitted");
  expect(await declinedEmail(t)).toBeNull();

  await asAdmin.mutation(api.eventRequests.updateStatus, {
    id: requestId,
    status: "declined",
    declineReasonCode: "other",
    declineClientMessage: "x".repeat(BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH),
  });
  expect((await t.run(async (ctx) => ctx.db.get(requestId)))?.status).toBe("declined");
});

test("a message is only public while the request is declined and reopening clears it", async () => {
  const { t, asAdmin, requestId } = await declineSetup();
  await asAdmin.mutation(api.eventRequests.updateStatus, {
    id: requestId,
    status: "declined",
    declineReasonCode: "capacity",
    declineReasonNote: "Internal note",
    declineClientMessage: "Sorry, we are full.",
  });
  const invoiceId = await seedInvoice(t, {
    invoiceNumber: "ALINV-DECLINE",
    sourceEventRequestId: requestId,
  });

  await t.run(async (ctx) => {
    const invoice = (await ctx.db.get(invoiceId))!;
    await syncBookingRequestStatusFromInvoice(ctx, invoice);
  });

  const reopened = await t.run(async (ctx) => ctx.db.get(requestId));
  expect(reopened?.status).toBe("action_required");
  expect(reopened?.declinedAt).toBeUndefined();
  expect(reopened?.declineReasonNote).toBeUndefined();
  expect(reopened?.declineClientMessage).toBeUndefined();
  const publicRequest = await t.query(api.eventRequests.getPublicRequestByToken, {
    token: "decline-token",
  });
  expect(publicRequest?.declineClientMessage).toBeUndefined();
});
