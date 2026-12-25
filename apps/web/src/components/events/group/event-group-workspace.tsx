"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  BuildingsIcon,
  CalendarBlankIcon,
  CalendarDotsIcon,
  MapPinIcon,
  MicrophoneStageIcon,
  ReceiptIcon,
  RepeatIcon,
  UsersThreeIcon,
  type Icon,
} from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppDialog } from "@/components/ui/app-dialog";
import { MetaItem, PageHeader, PageTabs, StatusPill, type Tone } from "@/components/page-header";
import { EventSeriesScheduleEditor } from "@/components/events/event-series-schedule-editor";
import { EventSeriesShiftEditor } from "@/components/events/event-series-shift-editor";
import { EventSeriesPositionEditor } from "@/components/events/event-series-position-editor";
import { useSessionViewer } from "@/components/session-shell-provider";
import { EventGroupContext, useEventGroup } from "@/components/events/group/event-group-context";
import { EventGroupDaysTab } from "@/components/events/group/event-group-days-tab";
import { ReadOnlyNotice } from "@/components/events/workspace/read-only-notice";
import { EventGroupBudgetTab } from "@/components/events/group/event-group-budget-tab";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";
import { formatDate } from "@/lib/format";
import {
  EVENT_GROUP_KIND_LABELS,
  eventGroupKind,
  groupDayNoun,
} from "@/lib/event-series";
import {
  EVENT_GROUP_TABS,
  EVENT_GROUP_TAB_LABELS,
  activeGroupTabFromPathname,
  getEventGroupTabPath,
  type EventGroupTabId,
} from "@/lib/event-group-tabs";

const TAB_ICONS: Record<EventGroupTabId, Icon> = {
  days: CalendarBlankIcon,
  "run-of-show": CalendarDotsIcon,
  crew: UsersThreeIcon,
  positions: MicrophoneStageIcon,
  budget: ReceiptIcon,
};

const GROUP_STATUS_TONES: Record<"active" | "paused" | "ended", Tone> = {
  active: "emerald",
  paused: "amber",
  ended: "neutral",
};

const GROUP_STATUS_LABELS: Record<"active" | "paused" | "ended", string> = {
  active: "Active",
  paused: "Paused",
  ended: "Ended",
};

function intervalLabel(weeks: number | undefined) {
  if (!weeks || weeks === 1) return "Weekly";
  return `Every ${weeks} weeks`;
}

function EventGroupHeader() {
  const { groupId, data, kind } = useEventGroup();
  const { confirm } = useAppDialog();
  const endSeries = useMutation(api.eventSeries.endSeries);
  const viewer = useSessionViewer();
  const canOpenInvoices = viewer?.isAdmin || (viewer?.verticals.includes("Operations") ?? false);
  if (!data) return null;
  const { series, occurrences } = data;
  const multiDay = kind === "multi_day";
  const first = occurrences[0];
  const last = occurrences[occurrences.length - 1];
  const nouns = groupDayNoun(kind, true);

  async function handleEnd() {
    const shouldEnd = await confirm({
      title: `End ${series.title}?`,
      description: `The ${multiDay ? "booking" : "series"} is marked ended. Its ${nouns} stay as they are.`,
      confirmLabel: multiDay ? "End booking" : "End series",
      destructive: true,
    });
    if (!shouldEnd) return;
    try {
      await endSeries({ id: groupId });
      notify.success(multiDay ? "Booking marked as ended." : "Series marked as ended.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Failed to end."));
    }
  }

  return (
    <PageHeader
      back={{ href: "/dashboard/events", label: "Events" }}
      actions={
        canOpenInvoices && series.invoiceId ? (
          <Button type="button" size="sm" variant="outline" asChild>
            <Link href={`/dashboard/ops-center/invoices/${series.invoiceId}`}>Open invoice</Link>
          </Button>
        ) : null
      }
      menuLabel={multiDay ? "More booking actions" : "More series actions"}
      menu={
        data.canEdit && series.status !== "ended" ? (
          <DropdownMenuItem variant="destructive" onSelect={() => void handleEnd()}>
            {multiDay ? "End booking" : "End series"}
          </DropdownMenuItem>
        ) : null
      }
      pills={
        <>
          <StatusPill tone="blue" dot={false}>
            {multiDay ? (
              <CalendarDotsIcon className="size-3.5" aria-hidden />
            ) : (
              <RepeatIcon className="size-3.5" aria-hidden />
            )}
            {EVENT_GROUP_KIND_LABELS[kind]}
          </StatusPill>
          <StatusPill tone={GROUP_STATUS_TONES[series.status]}>
            {GROUP_STATUS_LABELS[series.status]}
          </StatusPill>
        </>
      }
      title={series.title}
      meta={
        <>
          <MetaItem icon={CalendarBlankIcon}>
            {first && last
              ? first === last
                ? formatDate(first.startAt)
                : `${formatDate(first.startAt)} – ${formatDate(last.startAt)} · ${occurrences.length} ${nouns}`
              : `No ${nouns} yet`}
          </MetaItem>
          {!multiDay ? <MetaItem icon={RepeatIcon}>{intervalLabel(series.intervalWeeks)}</MetaItem> : null}
          <MetaItem icon={MapPinIcon}>
            {series.venueName ?? <span className="text-muted-foreground">No venue</span>}
          </MetaItem>
          {series.host ? <MetaItem icon={BuildingsIcon}>{series.host}</MetaItem> : null}
        </>
      }
    />
  );
}

/** The Budget tab is costs only, so it is for people who can edit the group. */
function visibleGroupTabs(canEdit: boolean) {
  return EVENT_GROUP_TABS.filter((tab) => canEdit || tab !== "budget");
}

function EventGroupNav({ activeTab }: { activeTab: EventGroupTabId }) {
  const { groupId, data, dirtyTabs } = useEventGroup();
  const dayCount = data?.occurrences.length ?? 0;
  const positionCount = data?.series.positionTemplates?.length ?? 0;
  function badgeFor(tab: EventGroupTabId) {
    const count = tab === "days" ? dayCount : tab === "positions" ? positionCount : 0;
    if (count === 0) return null;
    return <span className="bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{count}</span>;
  }
  return (
    <PageTabs
      label="Group sections"
      tabs={visibleGroupTabs(data?.canEdit ?? false).map((tab) => ({
        href: getEventGroupTabPath(groupId, tab),
        label: EVENT_GROUP_TAB_LABELS[tab],
        icon: TAB_ICONS[tab],
        active: tab === activeTab,
        badge: badgeFor(tab),
        dirty: dirtyTabs.has(tab),
      }))}
    />
  );
}

function EventGroupPanels({ activeTab }: { activeTab: EventGroupTabId }) {
  const { groupId, data, kind, setTabDirty } = useEventGroup();
  const dirtyHandlers = useMemo(
    () =>
      Object.fromEntries(
        EVENT_GROUP_TABS.map((tab) => [tab, (dirty: boolean) => setTabDirty(tab, dirty)]),
      ) as Record<EventGroupTabId, (dirty: boolean) => void>,
    [setTabDirty],
  );
  if (!data) return null;
  const { series, occurrences, canEdit } = data;
  const panels: Record<EventGroupTabId, React.ReactNode> = {
    days: <EventGroupDaysTab />,
    "run-of-show": (
      <EventSeriesScheduleEditor
        seriesId={groupId}
        kind={kind}
        anchorStartAt={series.anchorStartAt}
        anchorEndAt={series.anchorEndAt}
        eventType={series.eventType}
        rentalFulfillmentMode={series.rentalFulfillmentMode}
        blockTemplates={series.blockTemplates}
        readOnly={!canEdit}
        occurrences={occurrences}
        onMessage={notify.success}
        onDirtyChange={dirtyHandlers["run-of-show"]}
      />
    ),
    crew: (
      <EventSeriesShiftEditor
        seriesId={groupId}
        kind={kind}
        anchorStartAt={series.anchorStartAt}
        anchorEndAt={series.anchorEndAt}
        eventType={series.eventType}
        rentalFulfillmentMode={series.rentalFulfillmentMode}
        blockTemplates={series.blockTemplates}
        shiftTemplates={series.shiftTemplates}
        occurrences={occurrences}
        readOnly={!canEdit}
        onMessage={notify.success}
        onDirtyChange={dirtyHandlers.crew}
      />
    ),
    positions: (
      <EventSeriesPositionEditor
        seriesId={groupId}
        kind={kind}
        positionTemplates={series.positionTemplates}
        readOnly={!canEdit}
        occurrences={occurrences}
        onMessage={notify.success}
        onDirtyChange={dirtyHandlers.positions}
      />
    ),
    budget: <EventGroupBudgetTab onDirtyChange={dirtyHandlers.budget} />,
  };
  // Every tab stays mounted (inactive ones hidden, save bars included), so
  // switching tabs never throws away a half-edited template.
  return (
    <fieldset disabled={!canEdit} className="min-w-0 space-y-4">
      {visibleGroupTabs(canEdit).map((tab) => (
        <div key={tab} hidden={tab !== activeTab} data-testid={`event-group-panel-${tab}`}>
          {panels[tab]}
        </div>
      ))}
    </fieldset>
  );
}

/**
 * The event group page: a recurring series or a multi-day booking. Tabs are
 * routes under `/dashboard/events/series/<id>`; the layout renders this and the
 * route pages render nothing (same as the event page).
 */
export function EventGroupWorkspace({ groupId }: { groupId: Id<"eventSeries"> }) {
  const pathname = usePathname();
  const data = useQuery(api.eventSeries.get, { id: groupId, allowLimited: true });
  const pathTab = activeGroupTabFromPathname(pathname, groupId);
  const [dirtyTabs, setDirtyTabs] = useState<ReadonlySet<EventGroupTabId>>(() => new Set());
  const setTabDirty = useCallback((tab: EventGroupTabId, dirty: boolean) => {
    setDirtyTabs((current) => {
      if (current.has(tab) === dirty) return current;
      const next = new Set(current);
      if (dirty) next.add(tab);
      else next.delete(tab);
      return next;
    });
  }, []);

  if (data === undefined) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-6 w-24" />
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (data === null) {
    return <p className="text-sm text-status-rose-700">Event group not found.</p>;
  }
  const activeTab = visibleGroupTabs(data.canEdit).includes(pathTab) ? pathTab : "days";

  return (
    <EventGroupContext.Provider
      value={{ groupId, data, kind: eventGroupKind(data.series), dirtyTabs, setTabDirty }}
    >
      <div className="space-y-4 pb-24" data-testid="event-group-workspace">
        <EventGroupHeader />
        {data.canEdit ? null : <ReadOnlyNotice />}
        <EventGroupNav activeTab={activeTab} />
        <EventGroupPanels activeTab={activeTab} />
      </div>
    </EventGroupContext.Provider>
  );
}
