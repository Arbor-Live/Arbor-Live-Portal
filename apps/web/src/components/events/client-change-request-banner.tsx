import Link from "next/link";
import { WarningIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { replyToChangesHref, type ClientChangeRequest } from "@/lib/event-request-status";

/** What the client asked for on their quote, with the way to answer it. */
export function ClientChangeRequestBanner({
  changeRequest,
  invoiceId,
}: {
  changeRequest: ClientChangeRequest;
  invoiceId?: string;
}) {
  return (
    <Alert data-testid="request-change-request">
      <WarningIcon aria-hidden />
      <AlertDescription className="space-y-2">
        <p className="font-medium text-foreground">
          {changeRequest.requestedByName ?? "The client"} asked for changes on{" "}
          {formatDateTime(changeRequest.requestedAt)}
        </p>
        <p className="whitespace-pre-wrap" data-testid="request-change-request-note">
          Client asked: “{changeRequest.note}”
        </p>
        {invoiceId ? (
          <Button asChild size="sm" variant="outline">
            <Link href={replyToChangesHref(invoiceId)}>Reply with revised quote</Link>
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
