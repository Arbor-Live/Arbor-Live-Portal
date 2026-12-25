"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { toast } from "sonner";
import { CircleNotchIcon, SparkleIcon, WarningIcon } from "@phosphor-icons/react";
import {
  assistantSuggestions,
  buildAssistantContext,
  describePatchEdit,
  newCustomInputId,
  opsFromAssistant,
  parseQuickCommand,
  type PatchEditOp,
} from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { ShowFileStudio } from "@/components/events/show-file-studio/use-show-file-studio";

type Proposal = { request: string; reply: string; ops: PatchEditOp[]; dropped: string[] };

/**
 * Ask for a change in plain words. Everyday commands ("rename kick to Kick
 * In", "keys mono", "add a host mic on 16") parse instantly and apply at once,
 * with Undo on the toast. Anything else goes to the model; its edits are
 * validated against the patch on screen and previewed before they apply.
 * Press `/` anywhere in the Studio to start typing.
 */
export function ShowFileAssistant({
  eventId,
  studio,
  canEdit,
}: {
  eventId: Id<"events">;
  studio: ShowFileStudio;
  canEdit: boolean;
}) {
  const suggest = useAction(api.showFileAssistant.suggest);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { allocation, plan, apply, undoStep, preview } = studio;

  // `/` focuses the assistant from anywhere in the Studio.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true'], [role='dialog']")) return;
      event.preventDefault();
      inputRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const suggestions = useMemo(() => (allocation ? assistantSuggestions(allocation) : []), [allocation]);

  // Describe each proposed op against the patch as the ops before it left it,
  // so a new write-in is named by its name, not its id.
  const steps = useMemo(() => {
    if (!proposal || !allocation) return [];
    return proposal.ops.map((op, index) => {
      const before = index === 0 ? allocation : preview(proposal.ops.slice(0, index)).allocation;
      return describePatchEdit(op, before ?? allocation);
    });
  }, [proposal, allocation, preview]);

  if (!allocation || !canEdit) return null;

  /** The toast's Undo takes back this change only, never a later one. */
  function confirm(message: string, step: number | null) {
    if (step === null) {
      toast.info("That's already how it is.");
      return;
    }
    toast.success(message, {
      action: {
        label: "Undo",
        onClick: () => {
          if (!undoStep(step)) toast.info("You've changed more since. Use undo in the toolbar.");
        },
      },
    });
  }

  async function submit(request: string) {
    const words = request.trim();
    if (!words || busy || !allocation) return;
    setError(null);

    const quick = parseQuickCommand(words, allocation, newCustomInputId);
    if (quick && quick.length > 0) {
      const label = quick.length === 1 ? describePatchEdit(quick[0]!, allocation) : words;
      confirm(label, apply(quick, label));
      setText("");
      setProposal(null);
      // Done: hand the keyboard back to the Studio rather than reopening tips.
      inputRef.current?.blur();
      return;
    }

    setBusy(true);
    try {
      const context = buildAssistantContext(allocation, plan);
      const result = await suggest({ eventId, request: words, context: JSON.stringify(context) });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const { ops, dropped } = opsFromAssistant(result.ops, context, newCustomInputId);
      setProposal({ request: words, reply: result.reply, ops, dropped });
    } catch (caught) {
      setError(getConvexErrorMessage(caught, "The assistant couldn't answer."));
    } finally {
      setBusy(false);
    }
  }

  function applyProposal() {
    if (!proposal || proposal.ops.length === 0) return;
    const label = proposal.ops.length === 1 ? steps[0]! : `Assistant: ${proposal.request}`;
    const step = apply(proposal.ops, label);
    confirm(proposal.ops.length === 1 ? label : `${proposal.ops.length} changes applied`, step);
    setProposal(null);
    setText("");
    inputRef.current?.blur();
  }

  const open = Boolean(proposal || error || busy || (focused && !text && suggestions.length > 0));

  return (
    <Popover open={open}>
      <PopoverAnchor asChild>
        <form
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(text);
          }}
        >
          {busy ? (
            <CircleNotchIcon
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
              aria-hidden
            />
          ) : (
            <SparkleIcon
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
          )}
          <Input
            ref={inputRef}
            value={text}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
            }}
            onFocus={() => setFocused(true)}
            // Suggestion buttons keep focus (mousedown is prevented), so any
            // real blur — a dialog opening, a click elsewhere — closes the tips.
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setProposal(null);
                setError(null);
                inputRef.current?.blur();
              }
            }}
            placeholder="Ask for a change — “add a host mic on 16”, “name vocals after the singers”"
            aria-label="Ask the show file assistant"
            data-testid="show-file-assistant"
            className="h-8 pr-10 pl-9"
          />
          <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">/</Kbd>
        </form>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-[min(32rem,calc(100vw-2rem))] p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={() => {
          setProposal(null);
          setError(null);
        }}
        data-testid="show-file-assistant-panel"
      >
        {busy ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">Working out the changes…</p>
        ) : error ? (
          <p className="flex items-start gap-2 px-4 py-3 text-sm text-destructive">
            <WarningIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            {error}
          </p>
        ) : proposal ? (
          <div>
            {proposal.reply ? <p className="border-b px-4 py-3 text-sm">{proposal.reply}</p> : null}
            {proposal.ops.length > 0 ? (
              <ol className="max-h-72 space-y-1 overflow-y-auto px-4 py-3 text-sm" data-testid="assistant-proposal">
                {steps.map((step, index) => (
                  <li key={index} className="flex gap-2">
                    <span className="w-5 shrink-0 text-right text-muted-foreground tabular-nums">{index + 1}.</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="px-4 py-3 text-sm text-muted-foreground">No changes to make.</p>
            )}
            {proposal.dropped.length > 0 ? (
              <p className="border-t px-4 py-2 text-xs text-muted-foreground">
                Skipped {proposal.dropped.length} that didn’t match this patch.
              </p>
            ) : null}
            <div className="flex justify-end gap-2 border-t px-4 py-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setProposal(null)}>
                Discard
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={proposal.ops.length === 0}
                onClick={applyProposal}
                data-testid="assistant-apply"
              >
                Apply {proposal.ops.length > 1 ? `${proposal.ops.length} changes` : ""}
              </Button>
            </div>
          </div>
        ) : (
          <div className="py-1">
            <p className="px-4 pt-2 pb-1 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
              Try
            </p>
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                className="block w-full px-4 py-1.5 text-left text-sm hover:bg-muted"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setText(suggestion);
                  void submit(suggestion);
                }}
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
