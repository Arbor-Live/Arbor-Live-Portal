"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useBeforeUnload } from "@/hooks/use-before-unload";

export type AutosaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

/**
 * Debounced autosave for edits keyed by row id (a quantity per pull-list line).
 * Edits show instantly through `draft`, go to `save` once the user pauses, and
 * are flushed on unmount so leaving the tab never drops them. An entry leaves
 * the draft only when the saved value is still the latest one typed.
 */
export function useDebouncedAutosave<V>({
  save,
  delayMs = 800,
  unloadMessage = "You have unsaved changes.",
}: {
  save: (updates: { id: string; value: V }[]) => Promise<void>;
  delayMs?: number;
  unloadMessage?: string;
}) {
  const [draft, setDraft] = useState<Record<string, V>>({});
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const draftRef = useRef<Record<string, V>>({});
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  const run = useCallback(async (): Promise<void> => {
    // Waiting on a save that fails rethrows its failure here, so the caller doesn't retry it at once.
    while (inFlightRef.current) await inFlightRef.current;
    const snapshot = Object.entries(draftRef.current);
    if (snapshot.length === 0) return;
    setStatus("saving");
    const attempt = (async () => {
      try {
        await saveRef.current(snapshot.map(([id, value]) => ({ id, value })));
        const next = { ...draftRef.current };
        for (const [id, value] of snapshot) {
          if (Object.is(next[id], value)) delete next[id];
        }
        draftRef.current = next;
        setDraft(next);
        setStatus(Object.keys(next).length ? "pending" : "saved");
      } catch (error) {
        setStatus("error");
        throw error;
      }
    })();
    inFlightRef.current = attempt;
    const settled = () => {
      if (inFlightRef.current === attempt) inFlightRef.current = null;
    };
    attempt.then(settled, settled);
    await attempt;
  }, []);

  const schedule = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void run().catch(() => undefined);
    }, delayMs);
  }, [delayMs, run]);

  const setValue = useCallback(
    (id: string, value: V) => {
      draftRef.current = { ...draftRef.current, [id]: value };
      setDraft(draftRef.current);
      setStatus("pending");
      schedule();
    },
    [schedule],
  );

  const discard = useCallback((id: string) => {
    if (!(id in draftRef.current)) return;
    const next = { ...draftRef.current };
    delete next[id];
    draftRef.current = next;
    setDraft(next);
    if (Object.keys(next).length === 0) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setStatus("idle");
    }
  }, []);

  /** Save until nothing is waiting, so a value typed during a save still goes out. Rejects with the failure of a save it waited on. */
  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    do {
      await run();
    } while (Object.keys(draftRef.current).length > 0 || inFlightRef.current);
  }, [run]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (Object.keys(draftRef.current).length) void run().catch(() => undefined);
    },
    [run],
  );

  const dirty = status === "pending" || status === "saving" || status === "error";
  useBeforeUnload(dirty, unloadMessage);

  return { draft, status, setValue, discard, flush };
}
