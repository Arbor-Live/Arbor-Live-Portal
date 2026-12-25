import type { BandApplicationDecisionEmailProps } from "@arbor/email/types";
import type { Doc } from "../_generated/dataModel";
import { subjectForTemplate } from "./constants";
import type { EnqueueEmailArgs } from "./enqueue";

/** The email `bandApplications.decline` queues and the application panel previews. */
export function buildBandApplicationDeclinedEmail(
  application: Pick<Doc<"bandApplications">, "_id" | "contactEmail" | "contactName" | "bandDisplayName">,
  declineReason: string | undefined,
): EnqueueEmailArgs {
  return {
    template: "band_application_declined",
    to: application.contactEmail,
    subject: subjectForTemplate("band_application_declined", application.bandDisplayName),
    idempotencyKey: `band_application_declined:${application._id}`,
    payload: {
      recipientName: application.contactName.split(" ")[0] ?? application.contactName,
      bandName: application.bandDisplayName,
      declineReason,
    } satisfies BandApplicationDecisionEmailProps,
  };
}
