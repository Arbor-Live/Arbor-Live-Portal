"use client";

import { useEffect, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { CopyIcon } from "@phosphor-icons/react";
import { CrewTimeChanges, crewTimeWarning } from "@/components/events/crew-time-changes";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { api, type Id } from "@/lib/convex-api";
import {
  applyWithCrewTimes,
  type ConfirmCrewTimes,
  type CrewTimeChange,
} from "@/lib/crew-time-changes";
import { groupDayNoun, type EventGroupKind } from "@/lib/event-series";

export type ApplyDaySetupArgs = {
  scope: "all" | "future";
  schedule: boolean;
  positions: boolean;
  pullList: boolean;
};

/** Applies one day's setup, asking first when it changes the times of someone's shift. */
export function useApplyDaySetup() {
  const convex = useConvex();
  const applyDaySetup = useMutation(api.eventSeries.applyDaySetup);
  return (eventId: Id<"events">, args: ApplyDaySetupArgs, confirm: ConfirmCrewTimes) =>
    applyWithCrewTimes({
      preview: async () =>
        args.schedule
          ? await convex.query(api.eventCrewTimes.forDaySetup, {
              eventId,
              scope: args.scope,
              now: Date.now(),
            })
          : [],
      confirm,
      apply: (crewTimesShown) => applyDaySetup({ eventId, ...args, crewTimesShown }),
    });
}

type CrewTimeReview = {
  changes: CrewTimeChange[];
  stale: boolean;
  answer: (goAhead: boolean) => void;
};

/**
 * "Apply this day's setup to…": the group apply model from one day. The day's
 * sections, open crew slots and positions become the group template, then land
 * on all other upcoming days or the later ones. Replaces "copy day setup".
 * When that changes someone's shift times, the same dialog lists them first.
 */
export function ApplyDaySetupDialog({
  open,
  onOpenChange,
  kind,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: EventGroupKind;
  /**
   * Resolves true on success; the dialog stays open otherwise. `confirm` shows
   * the crew time changes here and resolves to the answer.
   */
  onApply: (args: ApplyDaySetupArgs, confirm: ConfirmCrewTimes) => Promise<boolean>;
}) {
  const [scope, setScope] = useState<"all" | "future">("all");
  const [schedule, setSchedule] = useState(true);
  const [positions, setPositions] = useState(true);
  const [pullList, setPullList] = useState(true);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<CrewTimeReview | null>(null);
  // Each opening starts from the defaults, not the last run's choices.
  useEffect(() => {
    if (!open) return;
    /* eslint-disable react-hooks/set-state-in-effect -- reset the dialog when it opens */
    setScope("all");
    setSchedule(true);
    setPositions(true);
    setPullList(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [open]);
  const noun = groupDayNoun(kind);
  const nouns = groupDayNoun(kind, true);
  const nothingSelected = !schedule && !positions && !pullList;

  const confirmCrewTimes: ConfirmCrewTimes = (changes, stale) =>
    new Promise((resolve) => {
      setReview({
        changes,
        stale,
        answer: (goAhead) => {
          setReview(null);
          resolve(goAhead);
        },
      });
    });

  function handleOpenChange(next: boolean) {
    // While it checks or applies, the dialog stays: the answer may be a warning.
    if (busy && !review) return;
    if (!next) review?.answer(false);
    onOpenChange(next);
  }

  async function handleApply() {
    setBusy(true);
    try {
      const ok = await onApply({ scope, schedule, positions, pullList }, confirmCrewTimes);
      if (ok) onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  if (review) {
    const warning = crewTimeWarning(review.changes, review.stale);
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent data-testid="apply-day-setup-dialog" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{warning.title}</DialogTitle>
            <DialogDescription>{warning.description}</DialogDescription>
          </DialogHeader>
          <CrewTimeChanges changes={review.changes} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => review.answer(false)}>
              Back
            </Button>
            <Button type="button" onClick={() => review.answer(true)}>
              Apply setup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent data-testid="apply-day-setup-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CopyIcon className="size-4" aria-hidden />
            Apply this {noun}&apos;s setup
          </DialogTitle>
          <DialogDescription>
            This {noun}&apos;s setup becomes the template and replaces the sections and open slots
            on the other {nouns}. Assigned crew stay on their sections and follow the new times.
            Booked acts and past, detached or cancelled {nouns} are never changed.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label id="apply-day-setup-scope-label">Apply to</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={scope}
              onValueChange={(value) => value && setScope(value as "all" | "future")}
              aria-labelledby="apply-day-setup-scope-label"
              className="flex w-full"
            >
              <ToggleGroupItem value="all" className="flex-1">
                All other upcoming {nouns}
              </ToggleGroupItem>
              <ToggleGroupItem value="future" className="flex-1">
                Later {nouns} only
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="apply-day-setup-schedule"
                checked={schedule}
                onCheckedChange={(value) => setSchedule(value === true)}
              />
              <Label htmlFor="apply-day-setup-schedule">Run of Show sections and open crew slots</Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="apply-day-setup-positions"
                checked={positions}
                onCheckedChange={(value) => setPositions(value === true)}
              />
              <Label htmlFor="apply-day-setup-positions">Open lineup positions</Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="apply-day-setup-pull-list"
                checked={pullList}
                onCheckedChange={(value) => setPullList(value === true)}
              />
              <Label htmlFor="apply-day-setup-pull-list">Pull list (replaces each {noun}&apos;s list)</Label>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={busy || nothingSelected} onClick={() => void handleApply()}>
            {busy ? "Applying…" : "Apply setup"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
