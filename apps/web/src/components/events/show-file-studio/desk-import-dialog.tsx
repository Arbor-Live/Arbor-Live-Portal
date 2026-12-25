"use client";

import { useEffect, useMemo, useState } from "react";
import { useAction } from "convex/react";
import { FileArrowUpIcon, WarningIcon } from "@phosphor-icons/react";
import {
  deskChanges,
  newCustomInputId,
  readDeskFile,
  type DeskChange,
  type DeskSnapshot,
  type EventPatchAllocation,
  type PatchEditOp,
} from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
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
import { FileDropzone } from "@/components/file-dropzone";

type UploadedDeskFile = { artifactId: Id<"eventArtifacts">; title: string; fileName: string; createdAt: number };
type Read = { source: string; changes: DeskChange[] } | { source: string; error: string };
/** A desk file already read into memory (dropped on the Studio). */
export type DeskFileText = { name: string; text: string };

const compare = (source: string, desk: DeskSnapshot, allocation: EventPatchAllocation): Read => ({
  source,
  changes: deskChanges(desk, allocation, newCustomInputId),
});

/** What a desk file would change, or why it can't be read. */
function readDesk({ name, text }: DeskFileText, allocation: EventPatchAllocation): Read {
  try {
    return compare(name, readDeskFile(text), allocation);
  } catch (error) {
    return { source: name, error: error instanceof Error ? error.message : "Couldn't read that file." };
  }
}

const KIND_ORDER: DeskChange["kind"][] = ["name", "color", "phantom", "stereo", "add"];
const KIND_LABEL: Record<DeskChange["kind"], string> = {
  name: "Names",
  color: "Colours",
  phantom: "48V",
  stereo: "Width",
  add: "On the desk, not in the riders",
};

/**
 * Read a console save (WING .snap or X32 .scn) — dropped in, or already on the
 * event's Files — and pick which of its differences the patch should adopt.
 */
export function DeskImportDialog({
  open,
  onOpenChange,
  eventId,
  allocation,
  apply,
  initialFile,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: Id<"events">;
  allocation: EventPatchAllocation;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  /** A file dropped straight onto the Studio. */
  initialFile: DeskFileText | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl" data-testid="desk-import-dialog">
        {open ? (
          <DeskImportBody
            eventId={eventId}
            allocation={allocation}
            apply={apply}
            initialFile={initialFile}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DeskImportBody({
  eventId,
  allocation,
  apply,
  initialFile,
  onDone,
}: {
  eventId: Id<"events">;
  allocation: EventPatchAllocation;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  initialFile: DeskFileText | null;
  onDone: () => void;
}) {
  const listFiles = useAction(api.eventDeskFiles.list);
  const readUploaded = useAction(api.eventDeskFiles.read);
  const [uploaded, setUploaded] = useState<UploadedDeskFile[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Read | null>(() =>
    initialFile ? readDesk(initialFile, allocation) : null,
  );
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    listFiles({ eventId })
      .then((files) => {
        if (!cancelled) setUploaded(files);
      })
      .catch(() => {
        if (!cancelled) setUploaded([]);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, listFiles]);

  function show(next: Read) {
    setResult(next);
    setSkipped(new Set());
  }

  async function choose(next: File | null) {
    setFile(next);
    if (next) show(readDesk({ name: next.name, text: await next.text() }, allocation));
  }

  async function readFromFiles(entry: UploadedDeskFile) {
    setBusy(true);
    try {
      const { fileName, kind, sockets } = await readUploaded({ eventId, artifactId: entry.artifactId });
      const desk = { kind, sockets: new Map(sockets.map(({ socket, ...rest }) => [socket, rest])) };
      show(compare(entry.title || fileName, desk, allocation));
    } catch (error) {
      setResult({ source: entry.title, error: getConvexErrorMessage(error, "Couldn't read that file.") });
    } finally {
      setBusy(false);
    }
  }

  const changes = useMemo(() => (result && "changes" in result ? result.changes : []), [result]);
  const chosen = changes.filter((_, index) => !skipped.has(index));
  const grouped = useMemo(
    () =>
      KIND_ORDER.map((kind) => ({
        kind,
        rows: changes.map((change, index) => ({ change, index })).filter(({ change }) => change.kind === kind),
      })).filter((group) => group.rows.length > 0),
    [changes],
  );

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Import from the desk</DialogTitle>
        <DialogDescription>
          Read a console save and adopt what changed on the desk — names, colours, 48V — so the
          brief, the faceplate and the next show file match it.
        </DialogDescription>
      </DialogHeader>

      {!result ? (
        <div className="space-y-4">
          <FileDropzone
            id="desk-import-file"
            label="Desk file"
            description="A WING .snap saved on the console, or an X32 / M32 .scn."
            accept=".snap,.scn"
            file={file}
            onFileChange={(next) => void choose(next)}
            icon={FileArrowUpIcon}
            testId="desk-import-dropzone"
          />
          {uploaded && uploaded.length > 0 ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">Or one on this event’s Files</p>
              <ul className="divide-y border">
                {uploaded.map((entry) => (
                  <li key={entry.artifactId} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{entry.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {entry.fileName} · {formatDate(entry.createdAt)}
                      </span>
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void readFromFiles(entry)}
                    >
                      Read
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : "error" in result ? (
        <p className="flex items-start gap-2 border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <WarningIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {result.source}: {result.error}
        </p>
      ) : changes.length === 0 ? (
        <p className="border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
          {result.source} matches the patch already. Nothing to adopt.
        </p>
      ) : (
        <div className="max-h-[50vh] space-y-3 overflow-y-auto" data-testid="desk-import-changes">
          <p className="text-sm">
            {result.source}: {changes.length} difference{changes.length === 1 ? "" : "s"} from the patch.
          </p>
          {grouped.map((group) => (
            <div key={group.kind} className="space-y-1.5">
              <p className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
                {KIND_LABEL[group.kind]}
              </p>
              {group.rows.map(({ change, index }) => (
                <div key={index} className="flex items-center gap-2">
                  <Checkbox
                    id={`desk-change-${index}`}
                    checked={!skipped.has(index)}
                    onCheckedChange={(value) =>
                      setSkipped((current) => {
                        const next = new Set(current);
                        if (value) next.delete(index);
                        else next.add(index);
                        return next;
                      })
                    }
                  />
                  <label htmlFor={`desk-change-${index}`} className="text-sm">
                    {change.label}
                  </label>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      <DialogFooter>
        {result ? (
          <Button type="button" variant="ghost" onClick={() => {
              setResult(null);
              setFile(null);
            }}>
            Pick another file
          </Button>
        ) : (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
        {changes.length > 0 ? (
          <Button
            type="button"
            disabled={chosen.length === 0}
            data-testid="desk-import-apply"
            onClick={() => {
              apply(
                chosen.map((change) => change.op),
                `Adopt ${chosen.length} change${chosen.length === 1 ? "" : "s"} from ${result?.source ?? "the desk"}`,
              );
              onDone();
            }}
          >
            Adopt {chosen.length} change{chosen.length === 1 ? "" : "s"}
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
}
