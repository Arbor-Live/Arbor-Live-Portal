"use client";

import { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowSquareOutIcon,
  CalendarDotsIcon,
  RepeatIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import type { Id } from "@/lib/convex-api";
import { activeTabFromPathname, type EventEditorTabId } from "@/lib/event-editor-tabs";
import { getEventGroupTabPath } from "@/lib/event-group-tabs";
import { eventGroupKind, groupScopeLabels, type SeriesEditScope } from "@/lib/event-series";
import { ApplyDaySetupDialog } from "@/components/events/apply-day-setup-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { FormSaveBar } from "@/components/forms";
import { DRAFT_SECTION_LABELS } from "@/components/events/workspace/event-draft";
import {
  EventWorkspaceProvider,
  useEventWorkspace,
} from "@/components/events/workspace/event-workspace-provider";
import { EventWorkspaceHeader } from "@/components/events/workspace/event-workspace-header";
import { EventRainWarning } from "@/components/events/rain-forecast";
import { useRainForecast } from "@/lib/rain-forecast";
import { eventRainRisk } from "@arbor/format";
import { EventWorkspaceNav } from "@/components/events/workspace/event-workspace-nav";
import { ReadOnlyNotice } from "@/components/events/workspace/read-only-notice";
import { OverviewTab } from "@/components/events/workspace/tabs/overview-tab";
import { ScheduleCrewTab } from "@/components/events/workspace/tabs/schedule-crew-tab";
import { EquipmentTab } from "@/components/events/workspace/tabs/equipment-tab";
import { LineupTab } from "@/components/events/workspace/tabs/lineup-tab";
import { ShowFileTab } from "@/components/events/workspace/tabs/show-file-tab";
import { BillingTab } from "@/components/events/workspace/tabs/billing-tab";
import { PromoTab } from "@/components/events/workspace/tabs/promo-tab";

const TAB_PANELS: Record<EventEditorTabId, () => React.ReactNode> = {
  overview: OverviewTab,
  schedule: ScheduleCrewTab,
  equipment: EquipmentTab,
  artists: LineupTab,
  "show-file": ShowFileTab,
  billing: BillingTab,
  promo: PromoTab,
};

const DIRTY_LABELS = { ...DRAFT_SECTION_LABELS, schedule: "Schedule" } as const;

function SeriesEditScopeDialog() {
  const { editScopeRequest, seriesMeta } = useEventWorkspace();
  const kind = eventGroupKind(seriesMeta);
  const labels = groupScopeLabels(kind);
  const multiDay = kind === "multi_day";
  const { fields, resolve } = editScopeRequest;
  return (
    <Dialog
      open={resolve !== null}
      onOpenChange={(open) => {
        if (!open) resolve?.(null);
      }}
    >
      <DialogContent data-testid="series-edit-scope-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {multiDay ? (
              <CalendarDotsIcon className="size-4" aria-hidden />
            ) : (
              <RepeatIcon className="size-4" aria-hidden />
            )}
            {multiDay ? "Apply changes to other days?" : "Apply changes to series?"}
          </DialogTitle>
          <DialogDescription>
            {multiDay
              ? "This day is part of a multi-day booking. The days you choose take these changes:"
              : "This event is part of a recurring series. The occurrences you choose take these changes:"}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-wrap gap-1.5" data-testid="series-edit-scope-fields">
          {fields.map((field) => (
            <li key={field}>
              <Badge variant="outline">{field}</Badge>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-2">
          {(["this", "future", "all"] as SeriesEditScope[]).map((scope) => (
            <Button key={scope} type="button" variant="outline" onClick={() => resolve?.(scope)}>
              {labels[scope]}
            </Button>
          ))}
        </div>
        {seriesMeta ? (
          <p className="text-xs text-muted-foreground">
            Crew is set per day here. To change crew for many days, use the{" "}
            <Link
              href={getEventGroupTabPath(seriesMeta._id, "crew")}
              target="_blank"
              className="inline-flex items-center gap-0.5 text-link hover:underline"
            >
              Crew template
              <ArrowSquareOutIcon className="size-3" aria-hidden />
            </Link>{" "}
            on the {multiDay ? "booking" : "series"} page.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function WorkspaceApplySetupDialog() {
  const { applySetupOpen, setApplySetupOpen, applySetupToOtherDays, seriesMeta } =
    useEventWorkspace();
  // Ungrouped linked days (booked before groups) are grouped on first apply.
  const kind = seriesMeta ? eventGroupKind(seriesMeta) : "multi_day";
  return (
    <ApplyDaySetupDialog
      open={applySetupOpen}
      onOpenChange={setApplySetupOpen}
      kind={kind}
      onApply={applySetupToOtherDays}
    />
  );
}

function WorkspaceSaveBar() {
  const { dirty, saveStatus, saveError, saveAll, discardChanges, canEdit, clearSavedStatus } =
    useEventWorkspace();
  const isDirty = dirty.size > 0;

  useEffect(() => {
    if (saveStatus !== "saved") return;
    const id = window.setTimeout(clearSavedStatus, 2500);
    return () => window.clearTimeout(id);
  }, [saveStatus, clearSavedStatus]);

  if (!canEdit) return null;
  // Editing again after a save means the page is unsaved, not "Saved".
  const displayStatus = saveStatus === "saved" && isDirty ? "idle" : saveStatus;
  return (
    <FormSaveBar
      tier="C"
      saveStatus={displayStatus}
      saveError={saveError}
      isDirty={isDirty}
      saveLabel="Save changes"
      onSave={() => void saveAll()}
      onRetry={() => void saveAll()}
      onDiscard={discardChanges}
      summary={
        isDirty && displayStatus === "idle" ? (
          <span className="text-xs text-muted-foreground">
            Unsaved: {[...dirty].map((section) => DIRTY_LABELS[section]).join(" · ")}
          </span>
        ) : null
      }
    />
  );
}

function WorkspaceRainWarning() {
  const { eventData } = useEventWorkspace();
  const { hours, now } = useRainForecast();
  if (!eventData) return null;
  return (
    <EventRainWarning
      risk={eventRainRisk(
        { ...eventData.event, venueKind: eventData.venueKind, blocks: eventData.blocks },
        hours,
        now,
      )}
    />
  );
}

function WorkspaceBody() {
  const { eventData, baseline, readOnly, activeTab, myShift, myShiftLoading } = useEventWorkspace();

  // The form fills in just after the event arrives; until then its fields would read as empty ("No venue").
  if (eventData === undefined || (eventData && !baseline)) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (eventData === null) {
    return (
      <Alert variant="destructive">
        <WarningCircleIcon className="size-4" />
        <AlertTitle>Event not found</AlertTitle>
        <AlertDescription>It may have been deleted.</AlertDescription>
      </Alert>
    );
  }

  const Panel = TAB_PANELS[activeTab];
  return (
    <div className="space-y-4 pb-24" data-testid="event-workspace">
      <EventWorkspaceHeader />
      <WorkspaceRainWarning />
      {readOnly && !(activeTab === "overview" && (myShift || myShiftLoading)) ? <ReadOnlyNotice /> : null}
      <EventWorkspaceNav />
      <Panel />
      <WorkspaceSaveBar />
      <SeriesEditScopeDialog />
      <WorkspaceApplySetupDialog />
    </div>
  );
}

export function EventWorkspace({ eventId }: { eventId: Id<"events"> }) {
  const pathname = usePathname();
  const activeTab = activeTabFromPathname(pathname, eventId);
  return (
    <EventWorkspaceProvider eventId={eventId} activeTab={activeTab}>
      <WorkspaceBody />
    </EventWorkspaceProvider>
  );
}
