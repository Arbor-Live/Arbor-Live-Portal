"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  DEFAULT_PATCH_PLAN,
  allocateEventPatch,
  applyPatchEdits,
  buildPatchDiffPlan,
  describePatchEdit,
  mergePatchPlans,
  patchPlanKey,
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

type HistoryEntry = { id: number; plan: PatchPlan; label: string };
type History = { past: HistoryEntry[]; present: PatchPlan; future: HistoryEntry[] };

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

/** Long enough to fold a burst of keystrokes into one write. */
const SAVE_DEBOUNCE_MS = 450;
const HISTORY_LIMIT = 100;

export type ShowFileStudio = {
  status: "loading" | "ready";
  bands: ShowBandInput[];
  /** Bands in show order, as the allocator orders them. */
  bandOrder: EventPatchAllocation["bandOrder"];
  plan: PatchPlan;
  allocation: EventPatchAllocation | null;
  diffs: PatchDiffPlan | null;
  /** Apply edits as one undoable step, and say which (null when nothing changed). */
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => number | null;
  undo: () => void;
  /** Undo the step `apply` returned, if it is still the latest one. */
  undoStep: (step: number) => boolean;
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

  // The working copy lives in a ref, mirrored to state for rendering, so a save
  // or a second edit in the same tick always reads the newest one.
  const historyRef = useRef<History | null>(null);
  const stepRef = useRef(0);
  /** The plan the server last confirmed. */
  const confirmedRef = useRef<PatchPlan>(DEFAULT_PATCH_PLAN);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The one save running, if any. */
  const writerRef = useRef<Promise<boolean> | null>(null);
  /** Set while a plan is on its way to the server: the newest one it showed meanwhile. */
  const sendingRef = useRef<{ arrived: PatchPlan | null } | null>(null);

  const commit = useCallback((next: History) => {
    historyRef.current = next;
    setHistory(next);
  }, []);

  /**
   * Take in the server's plan (another tab, a teammate). Unsaved edits and every
   * undo step are merged onto it, so neither side's work is lost. An undo step
   * is an older copy, so a teammate's newer value wins over it: an undo never
   * takes their change away.
   */
  const adopt = useCallback(
    (server: PatchPlan) => {
      const base = confirmedRef.current;
      confirmedRef.current = server;
      const current = historyRef.current;
      if (!current) {
        commit({ past: [], present: server, future: [] });
        return;
      }
      if (patchPlanKey(base) === patchPlanKey(server)) return;
      const onto = (entry: HistoryEntry) => ({
        ...entry,
        plan: mergePatchPlans(base, entry.plan, server, "theirs"),
      });
      commit({
        past: current.past.map(onto),
        present: mergePatchPlans(base, current.present, server),
        future: current.future.map(onto),
      });
    },
    [commit],
  );

  useEffect(() => {
    if (saved === undefined) return;
    const server = saved ?? DEFAULT_PATCH_PLAN;
    const sending = sendingRef.current;
    if (!sending) {
      adopt(server);
      return;
    }
    // Our own save can show up here before its reply does. Taken for a
    // teammate's change it would be merged into the undo steps and leave
    // nothing to undo, so hold it until the reply says whose it was.
    if (sending.arrived || patchPlanKey(server) !== patchPlanKey(confirmedRef.current)) {
      sending.arrived = server;
    }
  }, [saved, adopt]);

  const present = history?.present ?? null;

  const allocate = useCallback(
    (plan: PatchPlan) => allocateEventPatch(bands, plan),
    [bands],
  );

  const allocation = useMemo(
    () => (present && bands.length > 0 ? allocate(present) : null),
    [present, bands, allocate],
  );
  const diffs = useMemo(() => (allocation ? buildPatchDiffPlan(allocation) : null), [allocation]);

  /** Save until the server has the working copy. Joins a save already running. */
  const write = useCallback((): Promise<boolean> => {
    if (writerRef.current) return writerRef.current;
    const save = async (): Promise<boolean> => {
      for (;;) {
        const plan = historyRef.current?.present;
        if (!plan) return true;
        if (patchPlanKey(plan) === patchPlanKey(confirmedRef.current)) {
          setSaveStatus("saved");
          return true;
        }
        setSaveStatus("saving");
        const sending: { arrived: PatchPlan | null } = { arrived: null };
        sendingRef.current = sending;
        try {
          const result = await savePlan({ eventId, plan, expected: confirmedRef.current });
          sendingRef.current = null;
          if (result.saved) {
            // It was based on the newest plan, so anything else that arrived
            // came after it.
            confirmedRef.current = plan;
            if (sending.arrived) adopt(sending.arrived);
          } else {
            // Someone saved first: merge onto theirs and go round again.
            adopt(sending.arrived ?? result.current ?? DEFAULT_PATCH_PLAN);
          }
        } catch (error) {
          sendingRef.current = null;
          if (sending.arrived) adopt(sending.arrived);
          notify.error(getConvexErrorMessage(error, "Could not save the show file."));
          setSaveStatus("error");
          return false;
        }
        // A newer edit already has its own debounced save coming.
        if (timerRef.current !== null) return true;
      }
    };
    const run = save().finally(() => {
      writerRef.current = null;
    });
    writerRef.current = run;
    return run;
  }, [adopt, eventId, savePlan]);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveStatus("pending");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void write();
    }, SAVE_DEBOUNCE_MS);
  }, [write]);

  const flush = useCallback(async () => {
    for (;;) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (!(await write())) return false;
      const plan = historyRef.current?.present;
      if (!plan || patchPlanKey(plan) === patchPlanKey(confirmedRef.current)) return true;
    }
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
      const current = historyRef.current;
      if (!current || list.length === 0) return null;
      const next = applyPatchEdits(current.present, list, allocate);
      if (patchPlanKey(next) === patchPlanKey(current.present)) return null;
      const description =
        label ??
        (list.length === 1
          ? describePatchEdit(list[0]!, allocate(current.present))
          : `${list.length} changes`);
      const id = ++stepRef.current;
      commit({
        past: [...current.past, { id, plan: current.present, label: description }].slice(-HISTORY_LIMIT),
        present: next,
        future: [],
      });
      scheduleSave();
      return id;
    },
    [allocate, commit, scheduleSave],
  );

  const undo = useCallback(() => {
    const current = historyRef.current;
    const last = current?.past.at(-1);
    if (!current || !last) return;
    commit({
      past: current.past.slice(0, -1),
      present: last.plan,
      future: [{ ...last, plan: current.present }, ...current.future],
    });
    scheduleSave();
  }, [commit, scheduleSave]);

  const undoStep = useCallback(
    (step: number) => {
      if (historyRef.current?.past.at(-1)?.id !== step) return false;
      undo();
      return true;
    },
    [undo],
  );

  const redo = useCallback(() => {
    const current = historyRef.current;
    const next = current?.future[0];
    if (!current || !next) return;
    commit({
      past: [...current.past, { ...next, plan: current.present }],
      present: next.plan,
      future: current.future.slice(1),
    });
    scheduleSave();
  }, [commit, scheduleSave]);

  const preview = useCallback(
    (ops: PatchEditOp[]) => {
      const base = historyRef.current?.present ?? DEFAULT_PATCH_PLAN;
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
    undoStep,
    redo,
    undoLabel: history?.past.at(-1)?.label ?? null,
    redoLabel: history?.future[0]?.label ?? null,
    saveStatus,
    flush,
    preview,
  };
}
