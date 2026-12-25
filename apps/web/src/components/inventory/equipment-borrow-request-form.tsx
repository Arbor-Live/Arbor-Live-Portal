"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { api } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  InventoryPackageSearchSelect,
  InventoryTypeSearchSelect,
} from "@/components/inventory/inventory-search-select";
import { BorrowAgreementStep } from "@/components/inventory/borrow-agreement-step";
import {
  BorrowDetailsFields,
  useBorrowRequestDraft,
  type GearSelectProps,
} from "@/components/inventory/borrow-request-fields";
import { useSessionShell } from "@/components/session-shell-provider";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

function renderGearSelect({ kind, value, onChange }: GearSelectProps) {
  return kind === "type" ? (
    <InventoryTypeSearchSelect value={value} onChange={(next) => onChange(next)} emptyLabel="Select type" />
  ) : (
    <InventoryPackageSearchSelect
      value={value}
      onChange={(next) => onChange(next)}
      emptyLabel="Select package"
      activeOnly
    />
  );
}

export function EquipmentBorrowRequestForm({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
}) {
  const submit = useMutation(api.equipmentBorrowRequests.submit);
  const signerEmail = useSessionShell()?.account?.email ?? undefined;
  const draft = useBorrowRequestDraft();
  const { step, error } = draft;
  const [busy, setBusy] = useState(false);

  async function handleSubmit() {
    const request = draft.buildRequest();
    if (!request) return;
    setBusy(true);
    try {
      await submit(request);
      notify.success("Borrow request submitted.");
      draft.reset();
      onOpenChange(false);
      onCreated?.();
    } catch (err) {
      const message = getConvexErrorMessage(err, "Unable to submit the borrow request.");
      draft.setError(message);
      notify.error(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) draft.reset();
        onOpenChange(next);
      }}
    >
      <SheetContent className="flex w-full flex-col overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>
            {step === "details" ? "New borrow request" : "Loan agreement"}
          </SheetTitle>
          <SheetDescription>
            {step === "details"
              ? "Step 1 of 2 · What you need and when"
              : "Step 2 of 2 · Confirm each term and sign"}
          </SheetDescription>
        </SheetHeader>

        {step === "agreement" ? (
          <div className="px-4 pb-4">
            <BorrowAgreementStep {...draft.agreement} signerEmail={signerEmail} />
            {error ? <p className="mt-4 text-sm text-status-rose-600">{error}</p> : null}
          </div>
        ) : (
          <div className="space-y-4 px-4 pb-4">
            <BorrowDetailsFields details={draft.details} renderGearSelect={renderGearSelect} allowCreateVenue />
            {error ? <p className="text-sm text-status-rose-600">{error}</p> : null}
          </div>
        )}

        <SheetFooter className="mt-auto flex-row justify-end gap-2">
          {step === "details" ? (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="button" onClick={() => draft.continueToAgreement()}>
                Continue to agreement
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                className="mr-auto"
                onClick={draft.backToDetails}
                disabled={busy}
              >
                <ArrowLeftIcon className="size-4" /> Back
              </Button>
              <Button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={busy || !draft.agreementComplete}
              >
                {busy ? "Submitting…" : "Sign and submit"}
              </Button>
            </>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
