import { v, type Infer } from "convex/values";
import { BORROW_AGREEMENT_TERM_KEYS, BORROW_AGREEMENT_TERMS, BORROW_AGREEMENT_VERSION } from "@arbor/format";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { scheduleEquipmentBorrowRequestSubmittedEmail } from "../email/equipmentBorrowRequestEmails";
import { appError } from "./errors";
import { allocateBorrowRequestNumber } from "./publicReferenceIds";
import { resolveVenueLink } from "./venues";

const MAX_LINES = 40;
const MAX_LINE_QUANTITY = 999;

const borrowLineInput = v.object({
  lineKind: v.union(v.literal("type"), v.literal("package")),
  typeId: v.optional(v.id("inventoryTypes")),
  packageId: v.optional(v.id("inventoryPackages")),
  quantity: v.number(),
});

/** What a borrower fills in, signed in or through a one-time link. */
export const borrowRequestInput = v.object({
  purpose: v.string(),
  venueId: v.optional(v.id("venues")),
  usedOffCampus: v.boolean(),
  notes: v.optional(v.string()),
  startAt: v.number(),
  endAt: v.number(),
  lines: v.array(borrowLineInput),
  agreement: v.object({
    version: v.string(),
    acceptedTermKeys: v.array(v.string()),
    signedName: v.string(),
  }),
});

export type BorrowRequester = {
  name: string;
  email: string;
  /** Unset when the request came through a one-time link. */
  userId?: string;
  organizationId?: string;
  organizationName?: string;
  link?: Doc<"borrowRequestLinks">;
};

type ResolvedLine = Doc<"equipmentBorrowRequests">["lines"][number];

/**
 * Canonicalize a requested line: verify the referenced catalog row still
 * exists and freeze its display label onto the request.
 */
async function resolveLine(
  ctx: QueryCtx | MutationCtx,
  line: Infer<typeof borrowLineInput>,
): Promise<ResolvedLine> {
  const quantity = Math.floor(line.quantity);
  if (!Number.isFinite(quantity) || quantity < 1) {
    appError("BORROW_LINE_QUANTITY", "Each equipment line needs a quantity of at least 1.");
  }
  if (quantity > MAX_LINE_QUANTITY) {
    appError("BORROW_LINE_QUANTITY", `Quantity must be ${MAX_LINE_QUANTITY} or less per line.`);
  }
  if (line.lineKind === "package") {
    if (!line.packageId) appError("BORROW_LINE_PACKAGE", "Package lines require a package.");
    const pkg = await ctx.db.get(line.packageId);
    if (!pkg?.active) appError("BORROW_LINE_PACKAGE", "That package isn't available anymore. Pick another one.");
    return {
      lineKind: "package",
      packageId: line.packageId,
      typeId: undefined,
      label: pkg.name,
      quantity,
    };
  }
  const type = line.typeId ? await ctx.db.get(line.typeId) : null;
  if (!type) appError("BORROW_LINE_TYPE", "Inventory type not found.");
  return {
    lineKind: "type",
    typeId: type._id,
    packageId: undefined,
    label: type.name,
    quantity,
  };
}

/**
 * Validate and store a borrow request, then email the reviewers. Callers have
 * already established who the requester is and that they may borrow.
 */
export async function createBorrowRequest(
  ctx: MutationCtx,
  input: Infer<typeof borrowRequestInput>,
  requester: BorrowRequester,
): Promise<{ id: Id<"equipmentBorrowRequests">; requestNumber: string }> {
  const purpose = input.purpose.trim();
  if (!purpose) appError("BORROW_PURPOSE", "Add a short purpose for the borrow.");
  if (!Number.isFinite(input.startAt) || !Number.isFinite(input.endAt)) {
    appError("BORROW_WINDOW", "Pick a pickup and return time.");
  }
  if (input.endAt <= input.startAt) {
    appError("BORROW_WINDOW", "Return time must be after the pickup time.");
  }
  if (input.lines.length === 0) appError("BORROW_LINES", "Add at least one piece of equipment.");
  if (input.lines.length > MAX_LINES) appError("BORROW_LINES", `Too many lines (max ${MAX_LINES}).`);

  const lines: ResolvedLine[] = [];
  for (const line of input.lines) lines.push(await resolveLine(ctx, line));

  if (input.agreement.version !== BORROW_AGREEMENT_VERSION) {
    appError(
      "BORROW_AGREEMENT_VERSION",
      "The loan agreement was updated. Reload the page and review it again.",
    );
  }
  const accepted = new Set(input.agreement.acceptedTermKeys);
  if (BORROW_AGREEMENT_TERM_KEYS.some((key) => !accepted.has(key))) {
    appError("BORROW_AGREEMENT_TERMS", "Tick every box in the loan agreement before submitting.");
  }
  const signedName = input.agreement.signedName.trim();
  if (signedName.length < 2) {
    appError("BORROW_AGREEMENT_SIGNATURE", "Type your full legal name to sign the loan agreement.");
  }

  const venueLink = await resolveVenueLink(ctx, input.venueId);
  const now = Date.now();
  const requestNumber = await allocateBorrowRequestNumber(ctx);
  const id = await ctx.db.insert("equipmentBorrowRequests", {
    status: "submitted",
    requestNumber,
    requesterUserId: requester.userId,
    requesterName: requester.name,
    requesterEmail: requester.email,
    requesterOrganizationId: requester.organizationId,
    requesterOrganizationName: requester.organizationName,
    borrowLinkId: requester.link?._id,
    borrowLinkCreatedByName: requester.link?.createdByUserName,
    purpose,
    venueId: venueLink.venueId,
    venueName: venueLink.venueName,
    usedOffCampus: input.usedOffCampus,
    notes: input.notes?.trim() || undefined,
    startAt: input.startAt,
    endAt: input.endAt,
    lines,
    agreement: {
      version: BORROW_AGREEMENT_VERSION,
      terms: BORROW_AGREEMENT_TERMS.map((term) => ({ key: term.key, text: term.text })),
      signedName,
      signedEmail: requester.email,
      signedByUserId: requester.userId,
      signedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  });

  const inserted = await ctx.db.get(id);
  if (inserted) await scheduleEquipmentBorrowRequestSubmittedEmail(ctx, inserted);

  return { id, requestNumber };
}
