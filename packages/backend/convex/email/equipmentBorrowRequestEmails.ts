import type { EquipmentBorrowRequestDecidedEmailProps } from "@arbor/email/types";
import { formatDateTimeRange } from "@arbor/format";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { listAdminEmailsForVertical } from "../lib/auth";
import { borrowLinkUrl, equipmentBorrowRequestsUrl, subjectForTemplate } from "./constants";
import { type EnqueueEmailArgs, enqueueEmail } from "./enqueue";

type BorrowRequestSummary = Pick<
  Doc<"equipmentBorrowRequests">,
  | "_id"
  | "requestNumber"
  | "purpose"
  | "requesterName"
  | "requesterEmail"
  | "requesterOrganizationName"
  | "borrowLinkId"
  | "usedOffCampus"
  | "startAt"
  | "endAt"
  | "lines"
>;

function summarizeLines(request: BorrowRequestSummary) {
  if (request.lines.length === 0) return "No equipment";
  return request.lines.map((line) => `${line.quantity}× ${line.label}`).join(", ");
}

export async function scheduleEquipmentBorrowRequestSubmittedEmail(
  ctx: MutationCtx,
  request: BorrowRequestSummary,
) {
  const dateRangeLabel = formatDateTimeRange(request.startAt, request.endAt);
  const itemSummary = summarizeLines(request);
  const reviewUrl = equipmentBorrowRequestsUrl();
  const subject = subjectForTemplate("equipment_borrow_request_admin", request.purpose);

  for (const to of await listAdminEmailsForVertical(ctx, "Crew")) {
    await enqueueEmail(ctx, {
      template: "equipment_borrow_request_admin",
      to,
      subject,
      idempotencyKey: `equipment_borrow_request_admin:${request._id}:${to}`,
      payload: {
        requesterName: request.requesterName,
        requesterEmail: request.requesterEmail,
        requesterOrganizationName: request.requesterOrganizationName,
        usedOffCampus: request.usedOffCampus,
        requestNumber: request.requestNumber,
        purpose: request.purpose,
        dateRangeLabel,
        itemSummary,
        reviewUrl,
      },
    });
  }
}

type BorrowDecidedEmailArgs = {
  request: BorrowRequestSummary;
  approved: boolean;
  reviewNote?: string;
};

/** The email `scheduleEquipmentBorrowRequestDecidedEmail` queues and the review panel previews. */
export async function buildEquipmentBorrowRequestDecidedEmail(
  ctx: QueryCtx | MutationCtx,
  args: BorrowDecidedEmailArgs,
): Promise<EnqueueEmailArgs | null> {
  const { request, approved, reviewNote } = args;
  if (!request.requesterEmail) return null;
  // Without an account they can't open the dashboard, so their link shows the request.
  const link = request.borrowLinkId ? await ctx.db.get(request.borrowLinkId) : null;

  return {
    template: "equipment_borrow_request_decided",
    to: request.requesterEmail,
    subject: subjectForTemplate(
      "equipment_borrow_request_decided",
      `${request.purpose} — ${approved ? "approved" : "not approved"}`,
    ),
    idempotencyKey: `equipment_borrow_request_decided:${request._id}:${approved ? "approved" : "rejected"}`,
    payload: {
      recipientName: request.requesterName,
      requestNumber: request.requestNumber,
      purpose: request.purpose,
      dateRangeLabel: formatDateTimeRange(request.startAt, request.endAt),
      approved,
      reviewNote: reviewNote?.trim() || undefined,
      requestsUrl: link ? borrowLinkUrl(link.token) : equipmentBorrowRequestsUrl(),
      viaLink: link !== null,
    } satisfies EquipmentBorrowRequestDecidedEmailProps,
  };
}

export async function scheduleEquipmentBorrowRequestDecidedEmail(ctx: MutationCtx, args: BorrowDecidedEmailArgs) {
  const email = await buildEquipmentBorrowRequestDecidedEmail(ctx, args);
  if (email) await enqueueEmail(ctx, email);
}
