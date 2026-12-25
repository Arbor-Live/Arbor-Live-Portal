"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TextFormField } from "@/components/forms/text-form-field";
import { MarkdownContent } from "@/components/markdown-content";
import { useConvexForm } from "@/hooks/use-convex-form";
import {
  publicQuoteApprovalSchema,
  type PublicQuoteApprovalFormValues,
} from "@/lib/validations/crew-availability";
import { formatDateTime } from "@/lib/format";

/** A version of the quote as the client's page shows it. */
export type QuoteShown = { version: number | null; totalUsd: number };

type InvoiceApprovalState = {
  clientApprovalStatus: "pending" | "approved" | "changes_requested";
  approvedAt?: number;
  changesRequestedAt?: number;
  clientApprovalSignedName?: string;
};

function formatApprovalDate(ms: number) {
  return formatDateTime(ms, "long");
}

function PaymentSubmitterFields({
  clientIsPaymentSubmitter,
  onClientIsPaymentSubmitterChange,
}: {
  clientIsPaymentSubmitter: boolean;
  onClientIsPaymentSubmitterChange: (checked: boolean) => void;
}) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p className="font-medium">Who will submit payment?</p>

      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={clientIsPaymentSubmitter}
          onChange={(e) => onClientIsPaymentSubmitterChange(e.target.checked)}
          className="mt-1"
        />
        <span>I will be submitting the payment</span>
      </label>

      {!clientIsPaymentSubmitter ? (
        <div className="space-y-3">
          <TextFormField
            name="paymentSubmitterName"
            label="Financial Officer or Paying party name"
            placeholder="Name"
          />
          <TextFormField
            name="paymentSubmitterEmail"
            label="Financial Officer or Paying party email"
            type="email"
            placeholder="fo@example.stanford.edu"
          />
        </div>
      ) : null}
    </div>
  );
}

export function PublicQuoteApprovalSection({
  invoice,
  termsAndConditionsMarkdown,
  termsVersion,
  updatePending = false,
  shown,
  onApprove,
}: {
  invoice: InvoiceApprovalState;
  termsAndConditionsMarkdown: string;
  termsVersion: string;
  /** Staff are changing the quote: approving waits for the version they send next. */
  updatePending?: boolean;
  /** The version the page shows now (null when the quote has none) and its total. */
  shown: QuoteShown;
  /** `signedFor` is the version the client was looking at when they started signing. */
  onApprove: (values: PublicQuoteApprovalFormValues, signedFor: QuoteShown) => Promise<void>;
}) {
  const pending = invoice.clientApprovalStatus === "pending";

  const form = useConvexForm<PublicQuoteApprovalFormValues>({
    schema: publicQuoteApprovalSchema,
    defaultValues: {
      signedName: "",
      clientIsPaymentSubmitter: false,
      paymentSubmitterName: "",
      paymentSubmitterEmail: "",
    },
    mode: "onTouched",
  });

  const clientIsPaymentSubmitter = form.watch("clientIsPaymentSubmitter");

  // The page follows the quote live, so a new version can arrive while the
  // client is signing. Their signature is for the version they started with:
  // when another one arrives, it is cleared and they confirm again.
  const [signingFor, setSigningFor] = useState(shown);
  const sameAsShown = signingFor.version === shown.version && Math.abs(signingFor.totalUsd - shown.totalUsd) < 0.005;
  const hasStarted = form.formState.isDirty;
  if (!sameAsShown && !hasStarted) setSigningFor(shown);
  const updatedWhileSigning = pending && !sameAsShown && hasStarted;

  const onSubmit = form.submitMutation(async (values) => {
    await onApprove(values, signingFor);
    form.reset();
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Terms & conditions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <MarkdownContent>{termsAndConditionsMarkdown || "_No terms configured._"}</MarkdownContent>
        <p className="text-muted-foreground">Terms version {termsVersion}.</p>

        {invoice.clientApprovalStatus === "approved" && invoice.approvedAt ? (
          <Alert>
            <AlertDescription>
              Approved on {formatApprovalDate(invoice.approvedAt)}
              {invoice.clientApprovalSignedName ? ` by ${invoice.clientApprovalSignedName}` : ""}.
            </AlertDescription>
          </Alert>
        ) : null}

        {invoice.clientApprovalStatus === "changes_requested" && invoice.changesRequestedAt ? (
          <Alert>
            <AlertDescription>
              Changes requested on {formatApprovalDate(invoice.changesRequestedAt)}. Our team will
              follow up with an updated quote.
            </AlertDescription>
          </Alert>
        ) : null}

        {pending && updatePending ? (
          <Alert data-testid="public-quote-update-pending">
            <AlertDescription>
              We&apos;re updating this quote. We&apos;ll email you the new version to approve.
            </AlertDescription>
          </Alert>
        ) : updatedWhileSigning ? (
          <Alert data-testid="public-quote-updated-while-signing">
            <AlertDescription className="space-y-3">
              <p>This quote was updated while you were signing. Check the new version above, then sign again.</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  form.reset();
                  form.resetSaveState();
                  setSigningFor(shown);
                }}
              >
                I&apos;ve checked the update
              </Button>
            </AlertDescription>
          </Alert>
        ) : pending ? (
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 border-t pt-4">
              <p className="text-muted-foreground">
                By typing your name below, you electronically sign and agree to these terms.
              </p>
              <TextFormField
                name="signedName"
                label="Full legal name (e-signature)"
                placeholder="Jordan Lee"
                autoComplete="name"
              />

              <PaymentSubmitterFields
                clientIsPaymentSubmitter={clientIsPaymentSubmitter}
                onClientIsPaymentSubmitterChange={(checked) => {
                  form.setValue("clientIsPaymentSubmitter", checked, { shouldDirty: true });
                  if (checked) {
                    form.setValue("paymentSubmitterName", "", { shouldDirty: true });
                    form.setValue("paymentSubmitterEmail", "", { shouldDirty: true });
                  }
                }}
              />

              <Button type="submit" disabled={form.saveStatus === "saving"}>
                {form.saveStatus === "saving" ? "Approving..." : "Approve quote"}
              </Button>

              {form.saveError ? (
                <Alert variant="destructive">
                  <AlertDescription>{form.saveError}</AlertDescription>
                </Alert>
              ) : null}
            </form>
          </Form>
        ) : null}
      </CardContent>
    </Card>
  );
}
