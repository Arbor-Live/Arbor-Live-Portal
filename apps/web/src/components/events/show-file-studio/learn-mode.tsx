"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { GraduationCapIcon } from "@phosphor-icons/react";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { GLOSSARY, type GlossaryKey } from "@/components/events/show-file-studio/glossary";

const STORAGE_KEY = "arbor.showFileStudio.learnMode";

type LearnMode = { on: boolean; setOn: (on: boolean) => void };

const LearnModeContext = createContext<LearnMode>({ on: false, setOn: () => {} });

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStored(on: boolean) {
  try {
    if (on) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private window or blocked storage: learn mode still works for this visit.
  }
}

/**
 * Learn mode for the Studio: when on, every `<Term>` on screen is underlined
 * and explains itself. Remembered per viewer in this browser when storage is
 * available; off by default.
 */
export function LearnModeProvider({
  children,
  defaultOn = false,
}: {
  children: ReactNode;
  /** Start on before storage is read (tests, previews). */
  defaultOn?: boolean;
}) {
  const [on, setOnState] = useState(defaultOn);
  useEffect(() => {
    // Read after mount so the server render and first client render agree.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time hydrate from storage
    if (readStored()) setOnState(true);
  }, []);
  const setOn = useCallback((next: boolean) => {
    setOnState(next);
    writeStored(next);
  }, []);
  return <LearnModeContext.Provider value={{ on, setOn }}>{children}</LearnModeContext.Provider>;
}

export function useLearnMode(): LearnMode {
  return useContext(LearnModeContext);
}

/** The toolbar switch. */
export function LearnModeToggle() {
  const { on, setOn } = useLearnMode();
  return (
    <Toggle
      size="sm"
      pressed={on}
      onPressedChange={setOn}
      aria-label="Learn mode"
      title={on ? "Learn mode on: click an underlined word to see what it means" : "Learn mode: explain the words on screen"}
      data-testid="learn-mode-toggle"
    >
      <GraduationCapIcon />
      <span className="hidden sm:inline">Learn</span>
    </Toggle>
  );
}

/**
 * A rig word that explains itself in learn mode: dotted underline, click for a
 * one-line definition. Off (or outside the Studio) it is plain text. Never put
 * it inside another button.
 */
export function Term({ id, children }: { id: GlossaryKey; children?: ReactNode }) {
  const { on } = useLearnMode();
  const entry = GLOSSARY[id];
  const label = children ?? entry.term;
  if (!on) return <>{label}</>;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="cursor-help underline decoration-muted-foreground decoration-dotted underline-offset-2 hover:decoration-foreground"
          data-term={id}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <p className="text-xs font-semibold">{entry.term}</p>
        <p className="text-sm text-muted-foreground">{entry.definition}</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * A field label whose words are in the glossary. In learn mode the visible words
 * become a button, which may not sit inside a `<label>`, so the real label
 * stays in place for the field and is only hidden from view.
 */
export function TermLabel({
  htmlFor,
  term,
  children,
}: {
  htmlFor: string;
  term: GlossaryKey;
  children: string;
}) {
  const { on } = useLearnMode();
  if (!on) return <Label htmlFor={htmlFor}>{children}</Label>;
  return (
    <div className="relative flex text-sm leading-none">
      <Label htmlFor={htmlFor} className="sr-only">
        {children}
      </Label>
      <Term id={term}>{children}</Term>
    </div>
  );
}
