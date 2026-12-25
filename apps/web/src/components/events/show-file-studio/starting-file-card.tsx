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

type Target = (
  | { kind: "event"; eventId: Id<"events"> }
  | { kind: "venue"; venueId: Id<"venues"> }
) & { name: string };

/**
 * Which WING snapshot the show file is built on: this event's own, the
 * venue's (a room inherits its building's), or Arbor's built-in one. Says in
 * plain words what the file brings and what starts clean.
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

  const { active, venues } = state;
  const eventTarget: Target = { kind: "event", eventId, name: "this event" };
  /** `name` is only for the screen; the server takes the ids. */
  const idsOf = (target: Target) =>
    target.kind === "event"
      ? { kind: target.kind, eventId: target.eventId }
      : { kind: target.kind, venueId: target.venueId };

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
      const url = await generateUploadUrl({ target: idsOf(target) });
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: file,
      });
      if (!response.ok) throw new Error("Upload failed.");
      const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
      const result = await attach({ target: idsOf(target), storageId, fileName: file.name });
      if (!result.ok) {
        notify.error(result.error);
        return;
      }
      notify.success(
        target.kind === "event"
          ? `${file.name} is this event's starting file.`
          : `${file.name} is now ${target.name}'s starting file.`,
      );
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Couldn't save the starting file."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(target: Target) {
    const ok = await confirm({
      title: target.kind === "event" ? "Stop using this event's starting file?" : `Remove ${target.name}'s starting file?`,
      description:
        target.kind === "event"
          ? "The show file goes back to the venue's starting file, or Arbor's default."
          : "Every show here, and in the rooms inside it, goes back to the place above it or Arbor's default. Events with their own file keep it.",
      destructive: true,
      confirmLabel: "Remove file",
    });
    if (!ok) return;
    try {
      await clear({ target: idsOf(target) });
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
              This event’s own <span className="font-medium">{active?.fileName}</span>
            </>
          ) : state.source === "venue" ? (
            <>
              <span className="font-medium">{state.activeVenueName}</span>’s house file,{" "}
              <span className="font-medium">{active?.fileName}</span>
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
          <span className="font-medium text-foreground">From the file:</span> effects and their settings, desk
          setup (solo, talkback, meters), the EQ on the wedges, and the mains and matrices with their levels.
        </p>
        <p>
          <span className="font-medium text-foreground">Starts clean every time:</span> every channel’s gain,
          fader, sends and mute. The house’s own spare channels stay patched but start muted.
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
        <div className="divide-y border-t text-sm">
          <FileRow
            label="This event only"
            fileName={state.source === "event" ? (active?.fileName ?? null) : null}
            empty={venues.length > 0 ? "Uses the venue’s" : "Uses Arbor’s default"}
            busy={busy}
            onPick={() => pick(eventTarget)}
            onRemove={() => void remove(eventTarget)}
          />
          {state.canSetVenue
            ? venues.map((venue, index) => {
                const target: Target = { kind: "venue", venueId: venue.venueId, name: venue.name };
                return (
                  <FileRow
                    key={venue.venueId}
                    label={venue.name}
                    hint={index === 0 ? "Every show here" : "Every show in the building"}
                    fileName={venue.fileName}
                    empty={index < venues.length - 1 ? "Uses the building’s" : "Uses Arbor’s default"}
                    busy={busy}
                    onPick={() => pick(target)}
                    onRemove={() => void remove(target)}
                  />
                );
              })
            : null}
          {venues.length > 0 && !state.canSetVenue ? (
            <p className="px-4 py-2.5 text-xs text-muted-foreground">
              Operations or an admin sets a venue’s house file.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One place a starting file can live, with what is there now. */
function FileRow({
  label,
  hint,
  fileName,
  empty,
  busy,
  onPick,
  onRemove,
}: {
  label: string;
  hint?: string;
  fileName: string | null;
  /** What applies when this place has no file of its own. */
  empty: string;
  busy: boolean;
  onPick: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-4 py-2.5" data-testid="starting-file-row">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium" title={hint}>
          {label}
        </p>
        <p className="truncate text-xs text-muted-foreground">{fileName ?? empty}</p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        aria-label={`${fileName ? "Replace" : "Upload"} the starting file for ${label}`}
        onClick={onPick}
      >
        {fileName ? "Replace" : "Upload"}
      </Button>
      {fileName ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-label={`Remove the starting file for ${label}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      ) : null}
    </div>
  );
}
