"use client";

import { useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { FileArrowUpIcon, WarningIcon } from "@phosphor-icons/react";
import { checkStartingFile } from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
import { notify } from "@/lib/notify";
import { Button } from "@/components/ui/button";
import { useAppDialog } from "@/components/ui/app-dialog";

type Target = { kind: "event"; eventId: Id<"events"> } | { kind: "venue"; venueId: Id<"venues"> };

/**
 * Which WING snapshot the show file is built on: this event's own, the
 * venue's (a room inherits its building's), or Arbor's built-in one. Says in
 * plain words what the file brings and what the riders still rebuild.
 */
export function StartingFileCard({ eventId, canEdit }: { eventId: Id<"events">; canEdit: boolean }) {
  const state = useQuery(api.showTemplates.forEvent, { eventId });
  const generateUploadUrl = useMutation(api.showTemplates.generateUploadUrl);
  const attach = useAction(api.showTemplates.attach);
  const clear = useMutation(api.showTemplates.clear);
  const { confirm } = useAppDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);

  if (state === undefined) {
    return <div className="border bg-card p-4 text-sm text-muted-foreground">Reading the starting file…</div>;
  }

  const active =
    state.source === "event" ? state.event : state.source === "venue" ? (state.venue?.template ?? null) : null;
  const venue = state.venue;
  const eventTarget: Target = { kind: "event", eventId };
  const venueTarget: Target | null = venue ? { kind: "venue", venueId: venue.venueId } : null;
  const venueOwnsFile = venue?.from?.venueId === venue?.venueId;

  function pick(target: Target) {
    setPending(target);
    inputRef.current?.click();
  }

  async function upload(file: File, target: Target) {
    setBusy(true);
    try {
      // Read it here first, so a wrong file is refused before it uploads.
      const check = checkStartingFile(await file.text());
      if (!check.ok) {
        notify.error(check.error);
        return;
      }
      const url = await generateUploadUrl({ target });
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: file,
      });
      if (!response.ok) throw new Error("Upload failed.");
      const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
      const result = await attach({ target, storageId, fileName: file.name });
      if (!result.ok) {
        notify.error(result.error);
        return;
      }
      notify.success(
        target.kind === "event"
          ? `${file.name} is this event's starting file.`
          : `${file.name} is now ${venue?.venueName ?? "the venue"}'s starting file.`,
      );
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Couldn't save the starting file."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(target: Target) {
    const ok = await confirm({
      title: target.kind === "event" ? "Stop using this event's starting file?" : `Remove ${venue?.venueName}'s starting file?`,
      description:
        target.kind === "event"
          ? "The show file goes back to the venue's starting file, or Arbor's default."
          : "Every show at this venue (and rooms inside it) goes back to Arbor's default, unless the event has its own.",
      destructive: true,
      confirmLabel: "Remove file",
    });
    if (!ok) return;
    try {
      await clear({ target });
      notify.success("Starting file removed.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Couldn't remove the starting file."));
    }
  }

  return (
    <div className="border bg-card" data-testid="starting-file-card">
      <input
        ref={inputRef}
        type="file"
        accept=".snap"
        className="sr-only"
        data-testid="starting-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && pending) void upload(file, pending);
        }}
      />
      <div className="space-y-1 border-b px-4 py-3">
        <p className="flex items-center gap-2 text-sm font-medium">
          <FileArrowUpIcon className="size-4 text-muted-foreground" aria-hidden />
          Starting file
        </p>
        <p className="text-sm" data-testid="starting-file-source">
          {state.source === "event" ? (
            <>
              This event’s own <span className="font-medium">{state.event?.fileName}</span>
            </>
          ) : state.source === "venue" ? (
            <>
              <span className="font-medium">{venue?.from?.venueName}</span>’s house file,{" "}
              <span className="font-medium">{venue?.template?.fileName}</span>
            </>
          ) : (
            "Arbor’s default WING setup"
          )}
        </p>
        {active ? (
          <p className="text-xs text-muted-foreground">
            Uploaded {formatDate(active.uploadedAt)}
            {active.uploadedByName ? ` by ${active.uploadedByName}` : ""}
          </p>
        ) : null}
      </div>

      <div className="space-y-2 px-4 py-3 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">From the file:</span> FX engines and their settings,
          desk setup (solo, talkback, meters), bus and main processing.
        </p>
        <p>
          <span className="font-medium text-foreground">Rebuilt from the riders:</span> the patch, channel
          names, DCAs, monitor mixes, faders and vocal inserts.
        </p>
        {active && active.summary.fxEngines.length > 0 ? (
          <div className="flex flex-wrap gap-1 pt-1" aria-label="FX engines in the starting file">
            {active.summary.fxEngines.map((engine) => (
              <span key={engine.slot} className="rounded-md bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
                FX{engine.slot} {engine.model}
              </span>
            ))}
          </div>
        ) : null}
        {active?.notes.map((note) => (
          <p key={note} className="flex items-start gap-1.5 text-status-amber-700 dark:text-status-amber-500">
            <WarningIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {note}
          </p>
        ))}
      </div>

      {canEdit ? (
        <div className="flex flex-wrap gap-2 border-t px-4 py-3">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => pick(eventTarget)}>
            {state.event ? "Replace event file" : "Use a file for this event"}
          </Button>
          {state.event ? (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void remove(eventTarget)}>
              Remove
            </Button>
          ) : null}
          {venueTarget && state.canSetVenue ? (
            <>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => pick(venueTarget)}>
                {venueOwnsFile ? `Replace ${venue?.venueName}’s file` : `Set for ${venue?.venueName}`}
              </Button>
              {venueOwnsFile ? (
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void remove(venueTarget)}>
                  Remove venue file
                </Button>
              ) : null}
            </>
          ) : null}
          {venue && !state.canSetVenue ? (
            <p className="w-full text-xs text-muted-foreground">Operations or an admin sets a venue’s house file.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
