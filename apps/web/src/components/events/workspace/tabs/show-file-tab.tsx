"use client";

import { ArborOnlyGuard } from "@/components/org-context-guard";
import { ShowFileAssistant } from "@/components/events/show-file-studio/show-file-assistant";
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
        slots={{
          assistant: (studio) => <ShowFileAssistant eventId={eventId} studio={studio} canEdit={canEdit} />,
        }}
      />
    </ArborOnlyGuard>
  );
}
