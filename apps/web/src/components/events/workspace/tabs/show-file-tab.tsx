"use client";

import { ArborOnlyGuard } from "@/components/org-context-guard";
import { ShowFileStudio } from "@/components/events/show-file-studio/show-file-studio";
import { useEventWorkspace } from "@/components/events/workspace/event-workspace-provider";

export function ShowFileTab() {
  const { eventId, eventData, canEdit } = useEventWorkspace();
  return (
    <ArborOnlyGuard>
      <ShowFileStudio
        eventId={eventId}
        eventTitle={eventData?.event.title ?? "This event"}
        canEdit={canEdit}
      />
    </ArborOnlyGuard>
  );
}
