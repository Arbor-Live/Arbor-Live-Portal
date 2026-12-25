"use client";

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { TextareaFormField } from "@/components/forms/textarea-form-field";
import type { QuoteShown } from "@/components/public/public-quote-approval-section";
import { useConvexForm } from "@/hooks/use-convex-form";
import {
  publicQuoteChangeRequestSchema,
  type PublicQuoteChangeRequestFormValues,
} from "@/lib/validations/crew-availability";

export function PublicQuoteChangeRequestSection({
  disabled,
  shown,
  onRequestChanges,
}: {
  disabled: boolean;
  /** The version the page shows now. Null when there is no quote to ask about yet. */
  shown: QuoteShown | null;
  /** `writtenFor` is the version the client was looking at when they started typing. */
  onRequestChanges: (note: string, writtenFor: QuoteShown | null) => Promise<void>;
}) {
  const form = useConvexForm<PublicQuoteChangeRequestFormValues>({
    schema: publicQuoteChangeRequestSchema,
    defaultValues: { note: "" },
    mode: "onTouched",
  });

  // A request is about the version the client was reading when they started
  // typing. If another arrives, they are told and keep their text, so they
  // can check the new version and send it again.
  const [writingFor, setWritingFor] = useState(shown);
  const sameAsShown =
    writingFor?.version === shown?.version && Math.abs((writingFor?.totalUsd ?? 0) - (shown?.totalUsd ?? 0)) < 0.005;
  const hasStarted = form.formState.isDirty;
  if (!sameAsShown && !hasStarted) setWritingFor(shown);
  const updatedWhileWriting = !sameAsShown && hasStarted;

  const onSubmit = form.submitMutation(async (values) => {
    await onRequestChanges(values.note.trim(), writingFor);
    form.reset({ note: "" });
  });

  if (disabled) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Request Changes</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
            <TextareaFormField
              name="note"
              label="What changes do you need?"
              placeholder="Tell us what changes are needed"
            />
            {updatedWhileWriting ? (
              <Alert data-testid="public-quote-updated-while-writing">
                <AlertDescription className="space-y-3">
                  <p>This quote was updated while you were writing. Check the new version above, then send your request if it still applies.</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      form.resetSaveState();
                      setWritingFor(shown);
                    }}
                  >
                    I&apos;ve checked the update
                  </Button>
                </AlertDescription>
              </Alert>
            ) : (
              <Button type="submit" variant="outline" disabled={form.saveStatus === "saving"}>
                {form.saveStatus === "saving" ? "Sending..." : "Request changes"}
              </Button>
            )}
            {form.saveError ? (
              <Alert variant="destructive">
                <AlertDescription>{form.saveError}</AlertDescription>
              </Alert>
            ) : null}
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
