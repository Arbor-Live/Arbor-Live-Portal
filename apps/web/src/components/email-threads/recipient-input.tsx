"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BoringUserAvatar } from "@/components/account/user-avatar";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  commitTyped,
  matchesRecipient,
  type ParsedRecipient,
  recipientLabel,
  splitRecipients,
} from "@/lib/email-recipients";
import { cn } from "@/lib/utils";
import { RecipientChip, type Recipient } from "./recipient-chip";

/** A pill in the field: a parsed address, valid or not. */
export type DraftRecipient = ParsedRecipient;

/** Suggestions shown at once; the thread rarely has more people than this anyway. */
const MAX_SUGGESTIONS = 6;
const HINT_MS = 2600;

type Props = {
  id: string;
  value: DraftRecipient[];
  onChange: (next: DraftRecipient[]) => void;
  /** Text typed but not yet a pill. Lifted so Send can include it. */
  draft: string;
  onDraftChange: (next: string) => void;
  /** Copied on every email whatever is typed; shown first, can't be removed. */
  locked: Recipient[];
  /** The email's To; typing it here is refused with a hint. */
  to: Recipient | null;
  /** People on the thread, offered while typing. */
  suggestions: Recipient[];
  max: number;
  /** Ids of the field's label and help text. */
  labelledBy?: string;
  describedBy?: string;
};

function sameRecipient(a: DraftRecipient, b: DraftRecipient) {
  return a.valid && b.valid ? a.email === b.email : a.raw === b.raw;
}

/**
 * The CC field. Typing an address and a space, comma, semicolon or Enter turns
 * it into a pill; pasting a list makes one pill per address; anything that
 * isn't an address becomes a red-squiggled pill that clicking puts back into
 * text. Backspace selects then removes the last pill, arrows walk them, and
 * matching people from the thread drop down as you type.
 */
export function RecipientInput({
  id,
  value,
  onChange,
  draft,
  onDraftChange,
  locked,
  to,
  suggestions,
  max,
  labelledBy,
  describedBy,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const flashCount = useRef(0);
  const fieldRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const hintId = useId();
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [flash, setFlash] = useState<{ email: string; nonce: number } | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    if (!hint) return;
    const timer = window.setTimeout(() => setHint(null), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [hint]);

  const taken = useMemo(() => {
    const emails = new Set<string>();
    for (const recipient of [...locked, ...(to ? [to] : [])]) emails.add(recipient.email);
    for (const recipient of value) if (recipient.valid) emails.add(recipient.email);
    return emails;
  }, [locked, to, value]);

  const matches = useMemo(() => {
    const query = draft.trim();
    if (!query) return [];
    return suggestions
      .filter((person) => !taken.has(person.email) && matchesRecipient(person, query))
      .slice(0, MAX_SUGGESTIONS);
  }, [draft, suggestions, taken]);

  const open = focused && !dismissed && matches.length > 0;
  const active = open ? Math.min(highlight, matches.length - 1) : -1;
  const validCount = value.filter((recipient) => recipient.valid).length;
  const full = validCount >= max;

  function pulse(email: string, message: string) {
    flashCount.current += 1;
    setFlash({ email, nonce: flashCount.current });
    setHint(message);
  }

  /** `base` plus `incoming`, refusing duplicates, the To, the locked copies, and past the limit. */
  function withAdded(base: DraftRecipient[], incoming: DraftRecipient[]) {
    const next = [...base];
    let count = base.filter((recipient) => recipient.valid).length;
    for (const raw of incoming) {
      const known = raw.valid ? suggestions.find((person) => person.email === raw.email) : undefined;
      const recipient = known && !raw.name ? { ...raw, name: known.name } : raw;
      if (recipient.valid && to && recipient.email === to.email) {
        pulse(to.email, `${recipientLabel(to)} is already the recipient.`);
        continue;
      }
      if (recipient.valid && locked.some((copy) => copy.email === recipient.email)) {
        pulse(recipient.email, `${recipient.email} is copied on every booking email already.`);
        continue;
      }
      if (next.some((existing) => sameRecipient(existing, recipient))) {
        pulse(recipient.email, `${recipientLabel(recipient)} is already copied.`);
        continue;
      }
      if (recipient.valid && count >= max) {
        setHint(`Up to ${max} CC addresses.`);
        continue;
      }
      if (recipient.valid) count += 1;
      next.push(recipient);
    }
    return next;
  }

  function add(incoming: DraftRecipient[]) {
    if (incoming.length === 0) return;
    const next = withAdded(value, incoming);
    if (next.length !== value.length) onChange(next);
  }

  function removeAt(index: number) {
    onChange(value.filter((_, at) => at !== index));
    setSelected(null);
    inputRef.current?.focus();
  }

  function editAt(index: number) {
    const recipient = value[index];
    if (!recipient) return;
    // Whatever was mid-typing becomes a pill first (with the usual checks), so nothing is lost.
    const pending = draft.trim() ? splitRecipients(draft) : [];
    onChange(withAdded(value.filter((_, at) => at !== index), pending));
    onDraftChange(recipient.raw);
    setSelected(null);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  function commitDraft() {
    if (!draft.trim()) return;
    add(splitRecipients(draft));
    onDraftChange("");
  }

  function pick(person: Recipient) {
    add([{ raw: person.email, email: person.email, name: person.name, valid: true }]);
    onDraftChange("");
    setHighlight(0);
    inputRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter or Space confirming an IME candidate (Japanese, Chinese, dead keys) is not ours.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const input = event.currentTarget;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    switch (event.key) {
      case "ArrowDown":
        if (open) {
          event.preventDefault();
          setHighlight((at) => (at + 1) % matches.length);
        }
        return;
      case "ArrowUp":
        if (open) {
          event.preventDefault();
          setHighlight((at) => (at - 1 + matches.length) % matches.length);
        }
        return;
      case "Enter":
        event.preventDefault();
        // ⌘/Ctrl+Enter sends from here too; the composer turns the typed text into pills.
        if (event.metaKey || event.ctrlKey) {
          input.form?.requestSubmit();
          return;
        }
        // Plain Enter never submits: in a recipient field it means "this one's done".
        if (open && active >= 0) pick(matches[active]!);
        else if (selected !== null && value[selected]?.valid === false) editAt(selected);
        else commitDraft();
        return;
      case "Tab":
        if (open && active >= 0) {
          event.preventDefault();
          pick(matches[active]!);
        } else if (draft.trim()) {
          commitDraft();
        }
        return;
      case "Escape":
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          setDismissed(true);
        } else if (selected !== null) {
          event.preventDefault();
          event.stopPropagation();
          setSelected(null);
        }
        return;
      case "Backspace":
        if (!atStart || value.length === 0) return;
        event.preventDefault();
        if (selected !== null) removeAt(selected);
        else setSelected(value.length - 1);
        return;
      case "Delete":
        if (selected !== null) {
          event.preventDefault();
          removeAt(selected);
        }
        return;
      case "ArrowLeft":
        if (!atStart || value.length === 0) return;
        event.preventDefault();
        setSelected((at) => (at === null ? value.length - 1 : Math.max(0, at - 1)));
        return;
      case "ArrowRight":
        if (selected === null) return;
        event.preventDefault();
        setSelected((at) => (at === null || at >= value.length - 1 ? null : at + 1));
        return;
    }
  }

  const selectedRecipient = selected !== null ? value[selected] : undefined;
  const hintText =
    hint ??
    (full ? `That's the limit of ${max} CC addresses.` : null);
  // Screen readers hear which pill the arrow keys landed on; sighted users see it.
  const announcement =
    hintText ??
    (selectedRecipient
      ? `${recipientLabel(selectedRecipient)} selected.${selectedRecipient.valid ? "" : " Not a valid address; Enter edits it."} Backspace removes it.`
      : "");

  return (
    <Popover open={open}>
      <PopoverAnchor asChild>
        <div
          ref={fieldRef}
          data-slot="recipient-input"
          data-focused={focused || undefined}
          className="flex min-h-8 min-w-0 flex-1 cursor-text flex-wrap items-center gap-1 py-1"
          onMouseDown={(event) => {
            // Clicking the empty part of the field focuses the input.
            if (event.target === event.currentTarget) {
              event.preventDefault();
              inputRef.current?.focus();
            }
          }}
        >
          {locked.map((recipient) => (
            <RecipientChip
              key={`${recipient.email}-${flash?.email === recipient.email ? flash.nonce : 0}`}
              recipient={recipient}
              locked
              flash={flash?.email === recipient.email}
            />
          ))}
          {value.map((recipient, index) => {
            const key = recipient.valid ? recipient.email : `invalid:${recipient.raw}`;
            const flashing = recipient.valid && flash?.email === recipient.email;
            return (
              <RecipientChip
                key={`${key}-${flashing ? flash.nonce : 0}`}
                data-testid="recipient-pill"
                recipient={{ email: recipient.email, name: recipient.name, role: "other" }}
                invalid={!recipient.valid}
                selected={selected === index}
                flash={flashing}
                className="cursor-pointer"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!recipient.valid) editAt(index);
                  else {
                    setSelected(index);
                    inputRef.current?.focus();
                  }
                }}
                onDoubleClick={() => editAt(index)}
                onRemove={() => removeAt(index)}
              />
            );
          })}
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-activedescendant={active >= 0 ? `${listboxId}-${active}` : undefined}
            aria-autocomplete="list"
            aria-labelledby={labelledBy}
            aria-describedby={[describedBy, hintText ? hintId : null].filter(Boolean).join(" ") || undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="email"
            value={draft}
            placeholder={value.length === 0 ? "Add people: name@example.com" : ""}
            className={cn(
              "h-6 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground",
              // Room for the placeholder when empty; after pills, just enough to keep typing on the same line.
              value.length + locked.length === 0 ? "min-w-48" : "min-w-24",
            )}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setSelected(null);
              setDismissed(false);
              commitDraft();
            }}
            onChange={(event) => {
              setSelected(null);
              setDismissed(false);
              setHighlight(0);
              // Mid-composition text (IME, dead keys) isn't final: nothing commits until it is.
              if ((event.nativeEvent as InputEvent).isComposing) {
                onDraftChange(event.target.value);
                return;
              }
              const { committed, draft: rest } = commitTyped(event.target.value);
              add(committed);
              onDraftChange(rest);
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              // The paste lands where the cursor is, replacing any selection.
              const input = event.currentTarget;
              const start = input.selectionStart ?? draft.length;
              const end = input.selectionEnd ?? draft.length;
              const parsed = splitRecipients(`${draft.slice(0, start)}${text}${draft.slice(end)}`);
              // One plain word pastes as typing; a list becomes pills at once.
              if (parsed.length > 1 || /[,;\n<]/.test(text)) {
                event.preventDefault();
                add(parsed);
                onDraftChange("");
              }
            }}
            onKeyDown={onKeyDown}
          />
          <span id={hintId} role="status" aria-live="polite" className="sr-only">
            {announcement}
          </span>
          {hintText ? (
            <p
              className="basis-full animate-in text-xs text-muted-foreground fade-in-0"
              data-testid="recipient-hint"
              aria-hidden
            >
              {hintText}
            </p>
          ) : null}
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-(--radix-popover-trigger-width) min-w-64 gap-0 p-1"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (fieldRef.current?.contains(event.target as Node)) event.preventDefault();
          else setDismissed(true);
        }}
        onEscapeKeyDown={() => setDismissed(true)}
      >
        <p className="px-2 pt-1 pb-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          On this thread
        </p>
        <ul id={listboxId} role="listbox" aria-label="People on this thread">
          {matches.map((person, index) => (
            <li
              key={person.email}
              id={`${listboxId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex cursor-default items-center gap-2 px-2 py-1.5 text-sm",
                index === active && "bg-accent text-accent-foreground",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => pick(person)}
            >
              <BoringUserAvatar email={person.email} name={person.name} size={22} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{recipientLabel(person)}</span>
                {person.name ? (
                  <span className="block truncate text-xs text-muted-foreground">{person.email}</span>
                ) : null}
              </span>
              {person.role === "client" ? (
                <span className="text-2xs text-muted-foreground">Client</span>
              ) : null}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
