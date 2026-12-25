"use client";

import { NotePencilIcon } from "@phosphor-icons/react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { DraftTextarea } from "@/components/forms/draft-text-input";
import type { InvoiceDraft } from "./use-invoice-draft";

/**
 * Terms templates, extra terms, and notes. New quotes start with the default
 * templates ticked (Ops Center → Settings).
 */
export function InvoiceTermsCard({ draft }: { draft: InvoiceDraft }) {
  const { fields, setField, termsCatalog } = draft;

  return (
    <Card data-testid="invoice-terms-card" id="invoice-terms">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <NotePencilIcon className="size-4 text-muted-foreground" aria-hidden />
          <span>Terms</span>
        </CardTitle>
        <p className="text-sm text-muted-foreground">The client agrees to these when approving.</p>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm md:grid-cols-2">
        <div className="space-y-2">
          <span className="text-xs font-medium">Templates</span>
          <div className="max-h-40 space-y-1.5 overflow-y-auto border p-2">
            {termsCatalog === undefined ? (
              <p className="text-muted-foreground">Loading terms…</p>
            ) : termsCatalog.length === 0 ? (
              <p className="text-muted-foreground">No active terms templates. Add them in Ops Center settings.</p>
            ) : (
              termsCatalog.map((row) => {
                const checked = fields.termsIds.includes(row._id);
                const termsId = `invoice-terms-${row._id}`;
                return (
                  <div key={row._id} className="flex items-start gap-2">
                    <Checkbox
                      id={termsId}
                      className="mt-0.5"
                      checked={checked}
                      onCheckedChange={() =>
                        setField(
                          "termsIds",
                          checked ? fields.termsIds.filter((id) => id !== row._id) : [...fields.termsIds, row._id],
                        )
                      }
                    />
                    <Label htmlFor={termsId} className="block min-w-0 cursor-pointer leading-normal font-normal break-words">
                      {row.label} ({row.version})
                    </Label>
                  </div>
                );
              })
            )}
          </div>
          <Label htmlFor="invoice-additional-terms" className="text-xs">
            Additional terms
          </Label>
          <DraftTextarea
            id="invoice-additional-terms"
            className="min-h-16"
            placeholder="Anything specific to this quote"
            value={fields.additionalTermsMarkdown}
            onCommit={(value) => setField("additionalTermsMarkdown", value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="invoice-notes" className="text-xs">
            Notes
          </Label>
          <DraftTextarea
            id="invoice-notes"
            className="min-h-32"
            value={fields.notes}
            onCommit={(value) => setField("notes", value)}
          />
        </div>
      </CardContent>
    </Card>
  );
}
