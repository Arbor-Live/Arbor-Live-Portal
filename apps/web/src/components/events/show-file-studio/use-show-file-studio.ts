"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdits,
  buildPatchDiffPlan,
  describePatchEdit,
  type EventPatchAllocation,
  type PatchDiffPlan,
  type PatchEditOp,
  type PatchPlan,
  type ShowBandInput,
} from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { showBandsFromRows } from "@/lib/night-rider-plan";
import { notify } from "@/lib/notify";

type HistoryEntry = { plan: PatchPlan; label: string };
type History = { past: HistoryEntry[]; present: PatchPlan; future: HistoryEntry[] };

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

/** Long enough to fold a burst of keystrokes into one write. */
const SAVE_DEBOUNCE_MS = 450;
const HISTORY_LIMIT = 100;

/**
 * A plan as a comparable string. Fields are sorted, because Convex hands them
 * back in its own order. No saved plan means the default one, so merely opening
 * the Studio never writes.
 */
const planKey = (plan: PatchPlan | null | undefined) =>
  JSON.stringify(plan ?? DEFAULT_PATCH_PLAN, (_field, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );

export type ShowFileStudio = {
  status: "loading" | "ready";
  bands: ShowBandInput[];
  /** Bands in show order, as the allocator orders them. */
  bandOrder: EventPatchAllocation["bandOrder"];
  plan: PatchPlan;
  allocation: EventPatchAllocation | null;
  diffs: PatchDiffPlan | null;
  /** Apply edits as one undoable step. */
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  undo: () => void;
  redo: () => void;
  undoLabel: string | null;
  redoLabel: string | null;
  saveStatus: SaveStatus;
  /** Resolve once every local change is on the server (before a download). */
  flush: () => Promise<boolean>;
  /** What the plan would become — for previewing an edit without applying it. */
  preview: (ops: PatchEditOp[]) => { plan: PatchPlan; allocation: EventPatchAllocation | null };
};

/**
 * The Studio's working copy of the patch plan. The patch itself is never
 * stored: it is re-allocated from the riders plus the plan on every change, in
 * the browser, so an edit shows up instantly. The plan autosaves (debounced),
 * and every change is one step on an undo stack.
 */
export function useShowFileStudio(eventId: Id<"events">): ShowFileStudio {
  const rows = useQuery(api.bandRiders.listForEvent, { eventId });
  const saved = useQuery(api.eventPatchPlan.get, { eventId });
  const savePlan = useMutation(api.eventPatchPlan.set);

  const bands = useMemo(() => (rows ? showBandsFromRows(rows) : []), [rows]);
  const [history, setHistory] = useState<History | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  // What the server last confirmed, and the write in flight (if any).
  const confirmedRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflightRef = useRef<Promise<boolean> | null>(null);
  const latestRef = useRef<PatchPlan | null>(null);

  // Hydrate once, then adopt server changes (another tab, a teammate) only
  // while nothing local is waiting to save — never over an unsaved edit.
  useEffect(() => {
    if (saved === undefined) return;
    const serverKey = planKey(saved);
    const quiet = timerRef.current === null && inflightRef.current === null;
    if (!quiet || serverKey === confirmedRef.current) return;
    confirmedRef.current = serverKey;
    const present = saved ?? DEFAULT_PATCH_PLAN;
    setHistory((current) => {
      if (!current) return { past: [], present, future: [] };
      return serverKey === planKey(current.present) ? current : { ...current, present };
    });
  }, [saved]);

  const present = history?.present ?? null;
  useEffect(() => {
    latestRef.current = present;
  }, [present]);

  const allocate = useCallback(
    (plan: PatchPlan) => allocateEventPatch(bands, plan),
    [bands],
  );

  const allocation = useMemo(
    () => (present && bands.length > 0 ? allocate(present) : null),
    [present, bands, allocate],
  );
  const diffs = useMemo(() => (allocation ? buildPatchDiffPlan(allocation) : null), [allocation]);

  const write = useCallback(async (): Promise<boolean> => {
    // Loop rather than recurse: an edit made while a write is in flight is
    // sent straight after it lands.
    for (;;) {
      const plan = latestRef.current;
      if (!plan) return true;
      const key = planKey(plan);
      if (key === confirmedRef.current) {
        setSaveStatus("saved");
        return true;
      }
      setSaveStatus("saving");
      const run = savePlan({ eventId, plan })
        .then(() => {
          confirmedRef.current = key;
          return true;
        })
        .catch((error: unknown) => {
          notify.error(getConvexErrorMessage(error, "Could not save the show file."));
          return false;
        });
      inflightRef.current = run;
      const ok = await run;
      inflightRef.current = null;
      if (!ok) {
        setSaveStatus("error");
        return false;
      }
      // A newer edit already has its own debounced save coming.
      if (timerRef.current !== null) return true;
    }
  }, [eventId, savePlan]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveStatus("pending");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void write();
    }, SAVE_DEBOUNCE_MS);
  }, [write]);

  const flush = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inflightRef.current) await inflightRef.current;
    return write();
  }, [write]);

  // Don't lose a pending edit: send it as soon as the tab is hidden (the last
  // moment a closing tab reliably runs code) or the Studio unmounts.
  useEffect(() => {
    const sendPending = () => {
      if (!timerRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      void write();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") sendPending();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      sendPending();
    };
  }, [write]);

  const apply = useCallback(
    (ops: PatchEditOp | PatchEditOp[], label?: string) => {
      const list = Array.isArray(ops) ? ops : [ops];
      if (list.length === 0) return;
      setHistory((current) => {
        if (!current) return current;
        const next = applyPatchEdits(current.present, list, allocate);
        if (planKey(next) === planKey(current.present)) return current;
        const description =
          label ??
          (list.length === 1
            ? describePatchEdit(list[0]!, allocate(current.present))
            : `${list.length} changes`);
        return {
          past: [...current.past, { plan: current.present, label: description }].slice(-HISTORY_LIMIT),
          present: next,
          future: [],
        };
      });
      scheduleSave();
    },
    [allocate, scheduleSave],
  );

  const undo = useCallback(() => {
    setHistory((current) => {
      const last = current?.past.at(-1);
      if (!current || !last) return current;
      return {
        past: current.past.slice(0, -1),
        present: last.plan,
        future: [{ plan: current.present, label: last.label }, ...current.future],
      };
    });
    scheduleSave();
  }, [scheduleSave]);

  const redo = useCallback(() => {
    setHistory((current) => {
      const next = current?.future[0];
      if (!current || !next) return current;
      return {
        past: [...current.past, { plan: current.present, label: next.label }],
        present: next.plan,
        future: current.future.slice(1),
      };
    });
    scheduleSave();
  }, [scheduleSave]);

  const preview = useCallback(
    (ops: PatchEditOp[]) => {
      const base = latestRef.current ?? DEFAULT_PATCH_PLAN;
      const plan = applyPatchEdits(base, ops, allocate);
      return { plan, allocation: bands.length > 0 ? allocate(plan) : null };
    },
    [allocate, bands.length],
  );

  return {
    status: rows === undefined || history === null ? "loading" : "ready",
    bands,
    bandOrder: allocation?.bandOrder ?? [],
    plan: present ?? DEFAULT_PATCH_PLAN,
    allocation,
    diffs,
    apply,
    undo,
    redo,
    undoLabel: history?.past.at(-1)?.label ?? null,
    redoLabel: history?.future[0]?.label ?? null,
    saveStatus,
    flush,
    preview,
  };
}
