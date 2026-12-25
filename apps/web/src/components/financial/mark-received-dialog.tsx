"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { WarningIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePacificToday } from "@/hooks/use-pacific-today";
import { api, type Id } from "@/lib/convex-api";
import { formatDate, formatUsd } from "@/lib/format";
import { isShortPayment } from "@/lib/received-amount";

export type MarkReceivedValues = {
  receivedDate: string;
  amountUsd?: number;
  reference?: string;
  recordAnyway: boolean;
};

/**
 * Record a payment as received. Only the date is needed and it starts on
 * today, so one tap confirms; the amount starts on what the client owes today
 * (late fee included) and the method or reference is optional. When payment
 * isn't open yet (still an estimate) it warns and records anyway, because
 * clients sometimes pay early.
 */
export function MarkReceivedDialog({
  invoiceId,
  busy,
  onConfirm,
  onClose,
}: {
  invoiceId: Id<"invoices"> | null;
  busy: boolean;
  onConfirm: (invoiceId: Id<"invoices">, values: MarkReceivedValues) => Promise<boolean>;
  onClose: (invoiceId?: Id<"invoices">) => void;
}) {
  return (
    <Dialog open={invoiceId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="mark-received-dialog">
        {invoiceId ? (
          <MarkReceivedForm key={invoiceId} invoiceId={invoiceId} busy={busy} onConfirm={onConfirm} onClose={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function MarkReceivedForm({
  invoiceId,
  busy,
  onConfirm,
  onClose,
}: {
  invoiceId: Id<"invoices">;
  busy: boolean;
  onConfirm: (invoiceId: Id<"invoices">, values: MarkReceivedValues) => Promise<boolean>;
  onClose: (invoiceId?: Id<"invoices">) => void;
}) {
  const live = useQuery(api.paymentProof.getByInvoiceId, { invoiceId });
  // The optimistic update flips the invoice to paid while the save runs, which would rewrite the
  // amount and warnings the person was just looking at. Keep what was on screen when it opened.
  const [seen, setSeen] = useState(live);
  if (live && !seen) setSeen(live);
  const details = seen;
  const today = usePacificToday();
  const [date, setDate] = useState(today);
  const [amountEdit, setAmountEdit] = useState<string | null>(null);
  const [reference, setReference] = useState("");

  const amountText = amountEdit ?? (details ? details.amountDueUsd.toFixed(2) : "");
  const amount = amountText.trim() === "" ? undefined : Number(amountText);
  const amountInvalid = amount !== undefined && (!Number.isFinite(amount) || amount < 0);
  const dateInvalid = !date || date > today;
  const notOpen = details ? !details.paymentOpen : false;
  const lateFee = details && details.paymentOpen ? details.lateFeeUsd : 0;
  const canConfirm = Boolean(details) && !busy && !amountInvalid && !dateInvalid;
  const short = details && amount !== undefined && !amountInvalid && isShortPayment(amount, details.totalUsd);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canConfirm) return;
        void onConfirm(invoiceId, {
          receivedDate: date,
          amountUsd: amount,
          reference: reference.trim() || undefined,
          recordAnyway: notOpen,
        }).then((ok) => ok && onClose(invoiceId));
      }}
    >
      <DialogHeader>
        <DialogTitle>Mark {details?.invoiceNumber ?? "invoice"} received</DialogTitle>
        <DialogDescription>
          {details?.eventTitle ? `${details.eventTitle}. ` : ""}Only the date is needed. Everything else is optional.
        </DialogDescription>
      </DialogHeader>

      {notOpen ? (
        <Alert data-testid="mark-received-not-open">
          <WarningIcon aria-hidden />
          <AlertTitle>Payment isn&apos;t open yet</AlertTitle>
          <AlertDescription>
            The final invoice hasn&apos;t been sent, so clients aren&apos;t asked to pay. If this client paid early, record it
            anyway.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="mark-received-date">Received on</Label>
        <Input
          id="mark-received-date"
          type="date"
          value={date}
          max={today}
          onChange={(event) => setDate(event.target.value)}
          aria-invalid={dateInvalid}
        />
        {date > today ? <p className="text-xs text-destructive">The received date can&apos;t be in the future.</p> : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="mark-received-amount">Amount received (USD)</Label>
        <Input
          id="mark-received-amount"
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          value={amountText}
          onChange={(event) => setAmountEdit(event.target.value)}
          aria-invalid={amountInvalid}
        />
        <p className="text-xs text-muted-foreground">
          {details
            ? `Owed ${formatUsd(details.amountDueUsd)}${lateFee > 0 ? `, including ${formatUsd(lateFee)} in late fees` : ""}${
                details.dueAt ? `. Due ${formatDate(details.dueAt)}.` : "."
              }`
            : "Loading what's owed…"}
        </p>
        {amountInvalid ? <p className="text-xs text-destructive">Enter an amount of $0 or more.</p> : null}
        {short && details && amount !== undefined ? (
          <p className="text-xs text-status-amber-700 dark:text-status-amber-300" data-testid="mark-received-short">
            {formatUsd(details.totalUsd - amount)} less than the {formatUsd(details.totalUsd)} invoice. It will still be
            marked fully paid, and payment reminders will stop.
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="mark-received-reference">Method or reference</Label>
        <Input
          id="mark-received-reference"
          value={reference}
          maxLength={200}
          placeholder="ASSU ePay 24278, check #118…"
          onChange={(event) => setReference(event.target.value)}
        />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onClose()}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canConfirm} data-testid="mark-received-confirm">
          {notOpen ? "Record anyway" : "Mark received"}
        </Button>
      </DialogFooter>
    </form>
  );
}
