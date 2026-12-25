"use client";

import { useState, type ReactNode } from "react";
import { RadioGroup } from "radix-ui";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import type { Id } from "@/lib/convex-api";
import { isBorrowAgreementComplete } from "@/components/inventory/borrow-agreement-step";
import { Button } from "@/components/ui/button";
import { DateTimeRangePicker } from "@/components/ui/date-time-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VenuePicker } from "@/components/venues/venue-picker";
import { BORROW_AGREEMENT_VERSION, pacificDateTimeInputToMs } from "@/lib/format";

export type BorrowGearKind = "type" | "package";

const OFF_CAMPUS_REQUIRED = "Say whether the gear will be used off campus.";

type DraftLine = {
  key: string;
  lineKind: BorrowGearKind;
  typeId: string;
  packageId: string;
  quantity: string;
};

function makeDraftLine(): DraftLine {
  return {
    key: crypto.randomUUID(),
    lineKind: "type",
    typeId: "",
    packageId: "",
    quantity: "1",
  };
}

/**
 * State and validation for the two-step borrow request (details, then the loan
 * agreement). Shared by the signed-in sheet and the public one-time link page.
 */
export function useBorrowRequestDraft() {
  const [step, setStep] = useState<"details" | "agreement">("details");
  const [purpose, setPurpose] = useState("");
  const [venueId, setVenueId] = useState("");
  const [usedOffCampus, setUsedOffCampusState] = useState<boolean | null>(null);
  const [notes, setNotes] = useState("");
  const [windowStart, setWindowStart] = useState("");
  const [windowEnd, setWindowEnd] = useState("");
  const [lines, setLines] = useState<DraftLine[]>(() => [makeDraftLine()]);
  const [acceptedTerms, setAcceptedTerms] = useState<Set<string>>(() => new Set());
  const [signedName, setSignedName] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setStep("details");
    setAcceptedTerms(new Set());
    setSignedName("");
    setPurpose("");
    setVenueId("");
    setUsedOffCampusState(null);
    setNotes("");
    setWindowStart("");
    setWindowEnd("");
    setLines([makeDraftLine()]);
    setError(null);
  }

  function setUsedOffCampus(value: boolean) {
    setUsedOffCampusState(value);
    setError((current) => (current === OFF_CAMPUS_REQUIRED ? null : current));
  }

  function setWindow({ start, end }: { start: string; end: string }) {
    setWindowStart(start);
    setWindowEnd(end);
  }

  function addLine() {
    setLines((prev) => [...prev, makeDraftLine()]);
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((line) => line.key !== key));
  }

  function updateLine(key: string, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function toggleTerm(key: string, checked: boolean) {
    setAcceptedTerms((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  /** Returns the first problem with the request details, or null when they're complete. */
  function detailsError(): string | null {
    const startAt = pacificDateTimeInputToMs(windowStart);
    const endAt = pacificDateTimeInputToMs(windowEnd);
    if (!purpose.trim()) return "Add a short purpose for the borrow.";
    if (startAt == null) return "Pick a pickup date and time.";
    if (endAt == null) return "Pick a return date and time.";
    if (endAt <= startAt) return "Return time must be after the pickup time.";
    if (usedOffCampus === null) return OFF_CAMPUS_REQUIRED;
    if (lines.length === 0) return "Add at least one piece of equipment.";
    for (const line of lines) {
      if (line.lineKind === "package" && !line.packageId) {
        return "Select a package for every equipment line.";
      }
      if (line.lineKind === "type" && !line.typeId) return "Select a type for every equipment line.";
      const quantity = Math.floor(Number(line.quantity));
      if (!Number.isFinite(quantity) || quantity < 1) {
        return "Each equipment line needs a quantity of at least 1.";
      }
    }
    return null;
  }

  /** To the agreement step, or show what's missing. `problem` is the caller's own check, shown first. */
  function continueToAgreement(problem: string | null = null) {
    const firstProblem = problem ?? detailsError();
    setError(firstProblem);
    if (!firstProblem) setStep("agreement");
  }

  function backToDetails() {
    setError(null);
    setStep("details");
  }

  /** The complete request to submit, or null after showing what's missing. */
  function buildRequest() {
    const problem = detailsError();
    const startAt = pacificDateTimeInputToMs(windowStart);
    const endAt = pacificDateTimeInputToMs(windowEnd);
    if (problem || startAt == null || endAt == null || usedOffCampus === null) {
      setError(problem);
      setStep("details");
      return null;
    }
    if (!isBorrowAgreementComplete(acceptedTerms, signedName)) {
      setError("Confirm every term and type your full legal name to sign.");
      return null;
    }
    setError(null);
    return {
      purpose: purpose.trim(),
      venueId: venueId ? (venueId as Id<"venues">) : undefined,
      usedOffCampus,
      notes: notes.trim() || undefined,
      startAt,
      endAt,
      lines: lines.map((line) => {
        const quantity = Math.floor(Number(line.quantity));
        return line.lineKind === "package"
          ? {
              lineKind: "package" as const,
              packageId: line.packageId as Id<"inventoryPackages">,
              quantity,
            }
          : {
              lineKind: "type" as const,
              typeId: line.typeId as Id<"inventoryTypes">,
              quantity,
            };
      }),
      agreement: {
        version: BORROW_AGREEMENT_VERSION,
        acceptedTermKeys: [...acceptedTerms],
        signedName: signedName.trim(),
      },
    };
  }

  return {
    step,
    error,
    setError,
    reset,
    continueToAgreement,
    backToDetails,
    buildRequest,
    agreementComplete: isBorrowAgreementComplete(acceptedTerms, signedName),
    /** Spread onto `BorrowAgreementStep`. */
    agreement: {
      accepted: acceptedTerms,
      onToggle: toggleTerm,
      signedName,
      onSignedNameChange: setSignedName,
    },
    details: {
      purpose,
      setPurpose,
      venueId,
      setVenueId,
      usedOffCampus,
      setUsedOffCampus,
      notes,
      setNotes,
      windowStart,
      windowEnd,
      setWindow,
      lines,
      addLine,
      removeLine,
      updateLine,
    },
  };
}

export type BorrowRequestDraft = ReturnType<typeof useBorrowRequestDraft>;

export type GearSelectProps = {
  kind: BorrowGearKind;
  value: string;
  onChange: (value: string) => void;
};

/** Step 1: what, when and where. The gear picker is the caller's, since only signed-in viewers can read the catalog. */
export function BorrowDetailsFields({
  details,
  renderGearSelect,
  allowCreateVenue = false,
}: {
  details: BorrowRequestDraft["details"];
  renderGearSelect: (props: GearSelectProps) => ReactNode;
  allowCreateVenue?: boolean;
}) {
  const {
    purpose,
    setPurpose,
    venueId,
    setVenueId,
    usedOffCampus,
    setUsedOffCampus,
    notes,
    setNotes,
    windowStart,
    windowEnd,
    setWindow,
    lines,
    addLine,
    removeLine,
    updateLine,
  } = details;

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="borrow-purpose">Purpose</Label>
        <Input
          id="borrow-purpose"
          value={purpose}
          onChange={(event) => setPurpose(event.target.value)}
          placeholder="What is the equipment for?"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="borrow-window">Pickup and return</Label>
        <DateTimeRangePicker
          id="borrow-window"
          startValue={windowStart}
          endValue={windowEnd}
          onChange={setWindow}
          placeholder="Select pickup and return"
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="borrow-venue">Venue</Label>
        <VenuePicker
          id="borrow-venue"
          value={venueId}
          onChange={setVenueId}
          allowCreate={allowCreateVenue}
          emptyLabel="No venue"
          placeholder="Type to search venues…"
        />
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium" id="borrow-off-campus-label">
          Will the gear be used off campus?
        </p>
        <RadioGroup.Root
          className="inline-flex rounded-md border p-0.5"
          aria-labelledby="borrow-off-campus-label"
          value={usedOffCampus === null ? "" : usedOffCampus ? "yes" : "no"}
          onValueChange={(value) => setUsedOffCampus(value === "yes")}
        >
          {[
            { value: "no", label: "No, on campus" },
            { value: "yes", label: "Yes, off campus" },
          ].map((option) => (
            <RadioGroup.Item
              key={option.value}
              value={option.value}
              className="h-7 rounded-sm px-3 text-xs font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=checked]:bg-secondary data-[state=checked]:text-secondary-foreground"
            >
              {option.label}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      </div>

      <div className="space-y-2">
        <Label htmlFor="borrow-notes">Notes</Label>
        <Textarea
          id="borrow-notes"
          className="min-h-20"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="Anything else we should know?"
        />
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Equipment</p>
        <div className="space-y-2">
          {lines.map((line) => (
            <div key={line.key} className="space-y-2 rounded-md border p-3">
              <div className="flex items-center gap-2">
                <div className="flex rounded-md border p-0.5">
                  {(["type", "package"] as const).map((kind) => (
                    <Button
                      key={kind}
                      type="button"
                      size="sm"
                      variant={line.lineKind === kind ? "secondary" : "ghost"}
                      className="h-7 px-2 text-xs"
                      onClick={() => updateLine(line.key, { lineKind: kind })}
                    >
                      {kind === "type" ? "Type" : "Package"}
                    </Button>
                  ))}
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    className="w-16"
                    aria-label="Quantity"
                    value={line.quantity}
                    onChange={(event) => updateLine(line.key, { quantity: event.target.value })}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Remove line"
                    disabled={lines.length === 1}
                    onClick={() => removeLine(line.key)}
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </div>
              </div>
              {renderGearSelect({
                kind: line.lineKind,
                value: line.lineKind === "type" ? line.typeId : line.packageId,
                onChange: (value) =>
                  updateLine(line.key, line.lineKind === "type" ? { typeId: value } : { packageId: value }),
              })}
            </div>
          ))}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={addLine}>
          <PlusIcon className="size-4" /> Add equipment
        </Button>
      </div>
    </>
  );
}
