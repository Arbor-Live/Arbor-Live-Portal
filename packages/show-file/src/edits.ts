import type { RiderSourceFamily } from "@arbor/rider-document";
import { MAX_DESK_NAME, customRowKey } from "./allocate";
import { deskGroupLabel } from "./groups";
import { FADER_PRESET_LABEL } from "./layers";
import { SNAKE_SHORT_LABEL, portLabel } from "./slots";
import type {
  CustomInput,
  EventPatchAllocation,
  PatchEdits,
  PatchPlan,
  PatchRowEdit,
  PortAssignment,
  SnakeId,
  VocalFxChoice,
  VocalFxSetting,
  FaderPreset,
  FaderRef,
} from "./types";

/**
 * Every change the crew can make to a generated patch, as plain data. The
 * Studio, its undo stack and the AI assistant all speak this one vocabulary,
 * so an edit typed, dragged or asked for lands the same way.
 */
export type PatchEditOp =
  | { type: "rename"; key: string; name: string }
  /** Move a row to a socket; an occupant of the same width swaps into its place. */
  | { type: "move"; key: string; snake: SnakeId; port: number }
  | { type: "setStereo"; key: string; stereo: boolean }
  | { type: "setPhantom"; key: string; phantom: boolean }
  | { type: "setGroup"; key: string; group: RiderSourceFamily }
  | { type: "setColor"; key: string; color: number | null }
  /** Take a row off tonight's patch (a write-in is deleted outright). */
  | { type: "remove"; key: string }
  | { type: "restore"; key: string }
  /** Drop every hand edit on one row. */
  | { type: "reset"; key: string }
  /**
   * Add a write-in. With `at`, it goes on that socket and the rest of the
   * layout freezes where it is first, so nothing else shifts to make room. A
   * stereo one with a channel on the socket beside it runs mono there.
   */
  | { type: "addCustom"; input: CustomInput; at?: { snake: SnakeId; port: number } }
  | { type: "updateCustom"; id: string; patch: Partial<Omit<CustomInput, "id">> }
  | { type: "setSecondSnake"; on: boolean }
  | { type: "setScopeScenes"; on: boolean }
  /**
   * Switch one effect of a vocal's chain on or off (WING: pitch correction on
   * the pre insert, de-esser on the post insert). Off frees the engine when no
   * other vocal uses it.
   */
  | { type: "setVocalFx"; key: string; effect: VocalFxEffect; on: boolean }
  /** Pick a fader preset (drops any custom layout). */
  | { type: "setFaderPreset"; preset: FaderPreset }
  /** Set every fader by hand (23 entries: faders 1–11, 13–24; 12 is USB). */
  | { type: "setFaderLayout"; custom: FaderRef[] }
  /** Back to the smart fader layout. */
  | { type: "resetFaders" }
  /** Forget socket pins so the bill packs itself again. */
  | { type: "repack" }
  /** Back to exactly what the riders generate. */
  | { type: "resetAll" };

/** One switchable effect of the vocal chain. */
export type VocalFxEffect = keyof VocalFxChoice;

/** What each vocal effect is called on screen and in the undo history. */
export const VOCAL_FX_LABEL: Record<VocalFxEffect, string> = {
  pitchCorrection: "pitch correction",
  deEsser: "de-esser",
};

const CUSTOM_PREFIX = "custom:";

/** The write-in id behind a night row key, or null for a rider row. */
export function customIdFromKey(key: string): string | null {
  return key.startsWith(CUSTOM_PREFIX) ? key.slice(CUSTOM_PREFIX.length) : null;
}

/** A fresh write-in id (not cryptographic — it only has to be unique per event). */
export function newCustomInputId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** The live (left-half) port carrying a row, if it is on the patch. */
export function portForRow(
  allocation: EventPatchAllocation,
  key: string,
): PortAssignment | undefined {
  return allocation.ports.find((port) => port.used && port.strip !== null && port.rowKey === key);
}

/**
 * Apply one edit to a plan. Pure: returns a new plan. `allocation` is the patch
 * the edit was made against — a move needs it to freeze the layout and find
 * who it swaps with.
 */
export function applyPatchEdit(
  plan: PatchPlan,
  op: PatchEditOp,
  allocation: EventPatchAllocation,
): PatchPlan {
  const edits: Required<PatchEdits> = {
    rows: [...(plan.edits?.rows ?? [])],
    custom: [...(plan.edits?.custom ?? [])],
  };

  switch (op.type) {
    case "setSecondSnake": {
      // Pins on a box that is going away would only warn; let those rows re-pack.
      const rows = op.on
        ? edits.rows
        : edits.rows.map((edit) => (edit.snake === "B" ? unpin(edit) : edit));
      return finish({ ...plan, secondSnake: op.on }, { ...edits, rows });
    }
    case "setScopeScenes":
      return finish({ ...plan, scopeScenes: op.on }, edits);
    case "setVocalFx":
      return finish(withVocalFx(plan, op), edits);
    case "setFaderPreset": {
      const { faders: _faders, ...rest } = plan;
      return finish(op.preset === "smart" ? rest : { ...rest, faders: { preset: op.preset } }, edits);
    }
    case "setFaderLayout":
      return finish(
        { ...plan, faders: { ...plan.faders, custom: op.custom.slice(0, 23).map(cleanFaderRef) } },
        edits,
      );
    case "resetFaders": {
      const { faders: _faders, ...rest } = plan;
      return finish(rest, edits);
    }
    case "repack":
      return finish(plan, { ...edits, rows: edits.rows.map(unpin) });
    case "resetAll":
      return finish(plan, { rows: [], custom: [] });
    case "addCustom": {
      const input = sanitizeCustom(op.input);
      const custom = [...edits.custom.filter((entry) => entry.id !== input.id), input];
      if (!op.at) return finish(plan, { ...edits, custom });
      // Freeze what is on screen, then seat the write-in; a channel already on
      // that socket is unpinned and finds the next free one.
      const { snake, port: asked } = op.at;
      const rowOn = (port: number) =>
        allocation.ports.find((live) => live.used && live.snake === snake && live.port === port)?.rowKey;
      const occupant = rowOn(asked);
      let rows = freezeLayout({ ...edits, custom }, allocation);
      if (occupant) rows = patchRow(rows, occupant, unpin);
      // A pair starts on the odd socket, so an even one slides down when its
      // neighbour is free. A neighbour in use keeps its socket.
      const below = input.stereo && asked % 2 === 0 ? rowOn(asked - 1) : undefined;
      const slides = input.stereo && asked % 2 === 0 && (!below || below === occupant);
      const port = slides ? asked - 1 : asked;
      rows = patchRow(rows, customRowKey(input.id), (edit) => ({ ...edit, snake, port }));
      return finish(plan, rows);
    }
    case "updateCustom":
      return finish(plan, {
        ...edits,
        custom: edits.custom.map((entry) =>
          entry.id === op.id ? sanitizeCustom({ ...entry, ...op.patch, id: entry.id }) : entry,
        ),
      });
    case "remove": {
      const customId = customIdFromKey(op.key);
      if (customId) {
        return finish(plan, {
          rows: edits.rows.filter((edit) => edit.key !== op.key),
          custom: edits.custom.filter((entry) => entry.id !== customId),
        });
      }
      return finish(plan, patchRow(edits, op.key, (edit) => ({ ...unpin(edit), removed: true })));
    }
    case "restore":
      return finish(plan, patchRow(edits, op.key, (edit) => ({ ...edit, removed: undefined })));
    case "reset":
      return finish(plan, { ...edits, rows: edits.rows.filter((edit) => edit.key !== op.key) });
    case "rename": {
      const name = op.name.trim().slice(0, MAX_DESK_NAME);
      const customId = customIdFromKey(op.key);
      if (customId && name) {
        // A write-in's name is its own; keep it on the input, not an edit.
        return finish(plan, {
          ...edits,
          custom: edits.custom.map((entry) => (entry.id === customId ? { ...entry, name } : entry)),
        });
      }
      return finish(plan, patchRow(edits, op.key, (edit) => ({ ...edit, name: name || undefined })));
    }
    case "setStereo": {
      const customId = customIdFromKey(op.key);
      const resized: Required<PatchEdits> = customId
        ? {
            ...edits,
            custom: edits.custom.map((entry) =>
              entry.id === customId ? { ...entry, stereo: op.stereo } : entry,
            ),
          }
        : patchRow(edits, op.key, (edit) => ({ ...edit, stereo: op.stereo }));
      const port = portForRow(allocation, op.key);
      if (!port) return finish(plan, patchRow(resized, op.key, unpin));
      if (port.stereo === op.stereo) return finish(plan, resized);
      // Nothing else may move: the stage is already cabled to this layout. The
      // row keeps its socket when it can — always when narrowing to mono, and
      // when widening if it starts a pair and the socket beside it is free.
      // Otherwise it alone finds a new home.
      const stays =
        !op.stereo ||
        (port.port % 2 === 1 &&
          !allocation.ports.some(
            (live) => live.used && live.snake === port.snake && live.port === port.port + 1,
          ));
      const frozen = freezeLayout(resized, allocation);
      return finish(plan, stays ? frozen : patchRow(frozen, op.key, unpin));
    }
    case "setPhantom":
      return finish(plan, patchRow(edits, op.key, (edit) => ({ ...edit, phantom: op.phantom })));
    case "setGroup":
      return finish(plan, patchRow(edits, op.key, (edit) => ({ ...edit, group: op.group })));
    case "setColor":
      return finish(
        plan,
        patchRow(edits, op.key, (edit) => ({ ...edit, color: op.color ?? undefined })),
      );
    case "move":
      return finish(plan, moveRow(edits, op, allocation));
  }
}

/** Apply edits in order, each against the patch the previous one produced. */
export function applyPatchEdits(
  plan: PatchPlan,
  ops: PatchEditOp[],
  allocate: (plan: PatchPlan) => EventPatchAllocation,
): PatchPlan {
  let next = plan;
  for (const op of ops) next = applyPatchEdit(next, op, allocate(next));
  return next;
}

/**
 * Moving one row freezes the layout first: every row on the patch pins to the
 * socket it sits on, so nothing else jumps when one input moves. A row of the
 * same width already on the target swaps into the moved row's old socket; a
 * different-width occupant is unpinned and finds the next free socket.
 */
function moveRow(
  edits: Required<PatchEdits>,
  op: Extract<PatchEditOp, { type: "move" }>,
  allocation: EventPatchAllocation,
): Required<PatchEdits> {
  const moving = portForRow(allocation, op.key);
  if (!moving) return edits;
  // A stereo pair always starts on an odd socket.
  const port = moving.stereo && op.port % 2 === 0 ? op.port - 1 : op.port;
  if (moving.snake === op.snake && moving.port === port) return edits;

  const pins = new Map<string, { snake: SnakeId; port: number } | null>(livePins(allocation));

  const width = moving.stereo ? 2 : 1;
  const target = new Set(Array.from({ length: width }, (_, i) => port + i));
  const occupants = new Map<string, PortAssignment>();
  for (const live of allocation.ports) {
    if (!live.used || live.snake !== op.snake || !target.has(live.port)) continue;
    if (live.rowKey === op.key) continue;
    const left = portForRow(allocation, live.rowKey);
    if (left) occupants.set(live.rowKey, left);
  }

  pins.set(op.key, { snake: op.snake, port });
  const [only, ...rest] = [...occupants.values()];
  if (only && rest.length === 0 && only.stereo === moving.stereo && only.port === port) {
    pins.set(only.rowKey, { snake: moving.snake, port: moving.port });
  } else {
    for (const occupant of occupants.values()) pins.set(occupant.rowKey, null);
  }

  let next = edits;
  for (const [key, pin] of pins) {
    next = patchRow(next, key, (edit) =>
      pin ? { ...edit, snake: pin.snake, port: pin.port } : unpin(edit),
    );
  }
  return next;
}

/** Every live row at the socket it sits on now. */
function livePins(allocation: EventPatchAllocation): Array<[string, { snake: SnakeId; port: number }]> {
  return allocation.ports
    .filter((live) => live.used && live.strip !== null && live.rowKey)
    .map((live) => [live.rowKey, { snake: live.snake, port: live.port }]);
}

/** Pin every live row where it sits, so the next change moves nothing else. */
function freezeLayout(
  edits: Required<PatchEdits>,
  allocation: EventPatchAllocation,
): Required<PatchEdits> {
  let next = edits;
  for (const [key, pin] of livePins(allocation)) {
    next = patchRow(next, key, (edit) => ({ ...edit, snake: pin.snake, port: pin.port }));
  }
  return next;
}

function patchRow(
  edits: Required<PatchEdits>,
  key: string,
  update: (edit: PatchRowEdit) => PatchRowEdit,
): Required<PatchEdits> {
  const index = edits.rows.findIndex((edit) => edit.key === key);
  const rows = [...edits.rows];
  if (index === -1) rows.push(update({ key }));
  else rows[index] = update(rows[index]!);
  return { ...edits, rows };
}

function unpin(edit: PatchRowEdit): PatchRowEdit {
  const { snake: _snake, port: _port, ...rest } = edit;
  return rest;
}

function sanitizeCustom(input: CustomInput): CustomInput {
  const bands = input.bands?.filter(Boolean);
  return {
    id: input.id,
    name: input.name.trim().slice(0, MAX_DESK_NAME) || "Write-in",
    ...(input.sourceKey ? { sourceKey: input.sourceKey } : {}),
    ...(input.stereo ? { stereo: true } : {}),
    ...(input.phantom !== undefined ? { phantom: input.phantom } : {}),
    ...(input.di ? { di: true } : {}),
    ...(bands && bands.length > 0 ? { bands } : {}),
  };
}

/**
 * Record one vocal effect switch. Only a switch away from the default (on) is
 * kept, so turning an effect back on removes the entry and an untouched plan
 * stores no `fx` at all.
 */
function withVocalFx(
  plan: PatchPlan,
  op: Extract<PatchEditOp, { type: "setVocalFx" }>,
): PatchPlan {
  const vocals = [...(plan.fx?.vocals ?? [])];
  const index = vocals.findIndex((entry) => entry.key === op.key);
  const current: VocalFxSetting = index === -1 ? { key: op.key } : vocals[index]!;
  const next: VocalFxSetting = { ...current, [op.effect]: op.on ? undefined : false };
  const kept = Object.fromEntries(
    Object.entries(next).filter(([, value]) => value !== undefined),
  ) as VocalFxSetting;
  if (index === -1) vocals.push(kept);
  else vocals[index] = kept;
  const remaining = vocals.filter((entry) => Object.keys(entry).length > 1);
  const { fx: _fx, ...rest } = plan;
  if (remaining.length === 0) return rest;
  return { ...rest, fx: { ...plan.fx, vocals: remaining } };
}

function cleanFaderRef(ref: FaderRef): FaderRef {
  if (ref.kind === "channel") return { kind: "channel", key: ref.key };
  if (ref.kind === "dca") return { kind: "dca", group: ref.group };
  return { kind: "empty" };
}

/** Drop empty row edits (only a key left) so the stored plan stays small. */
function finish(plan: PatchPlan, edits: Required<PatchEdits>): PatchPlan {
  const rows = edits.rows
    .map((edit) =>
      Object.fromEntries(
        Object.entries(edit).filter(([, value]) => value !== undefined),
      ) as PatchRowEdit,
    )
    .filter((edit) => Object.keys(edit).length > 1);
  const { edits: _old, ...rest } = plan;
  if (rows.length === 0 && edits.custom.length === 0) return rest;
  return {
    ...rest,
    edits: {
      ...(rows.length > 0 ? { rows } : {}),
      ...(edits.custom.length > 0 ? { custom: edits.custom } : {}),
    },
  };
}

/**
 * How many rows and write-ins the crew has changed. A socket pin alone does
 * not count: one drag pins the whole layout, which is one decision, not
 * thirty edits (see `isLayoutPinned`).
 */
export function countPatchEdits(plan: PatchPlan | null | undefined): number {
  const rows = (plan?.edits?.rows ?? []).filter((edit) =>
    Object.keys(edit).some((field) => field !== "key" && field !== "snake" && field !== "port"),
  );
  return rows.length + (plan?.edits?.custom?.length ?? 0);
}

/** Whether any row is pinned to a socket (the layout was arranged by hand). */
export function isLayoutPinned(plan: PatchPlan | null | undefined): boolean {
  return (plan?.edits?.rows ?? []).some((edit) => edit.snake !== undefined);
}

const isOverhead = (sourceKey: string | undefined) => Boolean(sourceKey?.startsWith("drum.oh"));

const listNames = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** One line for the undo history and the assistant's preview ("Rename Vox 1 → Maya"). */
export function describePatchEdit(op: PatchEditOp, allocation?: EventPatchAllocation): string {
  const name = (key: string) =>
    (allocation && portForRow(allocation, key)?.label) ||
    allocation?.removed.find((row) => row.key === key)?.name ||
    key.replace(/^custom:/, "").replace(/#\d+$/, "");
  const bandName = (stem: string) =>
    allocation?.bandOrder.find((band) => band.fileStem === stem)?.bandName ?? stem;
  switch (op.type) {
    case "rename":
      return `Rename ${name(op.key)} → ${op.name.trim() || "its rider name"}`;
    case "move":
      return `Move ${name(op.key)} to ${SNAKE_SHORT_LABEL[op.snake]} socket ${portLabel(op.snake, op.port)}`;
    case "setStereo":
      return `${name(op.key)}: ${op.stereo ? "stereo pair" : "mono"}`;
    case "setPhantom":
      return `${name(op.key)}: 48V ${op.phantom ? "on" : "off"}`;
    case "setGroup":
      return `${name(op.key)} → ${deskGroupLabel(op.group)} DCA`;
    case "setColor":
      return op.color === null ? `${name(op.key)}: default colour` : `${name(op.key)}: new colour`;
    case "remove":
      return op.key.startsWith(CUSTOM_PREFIX) ? `Delete ${name(op.key)}` : `Leave ${name(op.key)} off the patch`;
    case "restore":
      return `Put ${name(op.key)} back`;
    case "reset":
      return `Reset ${name(op.key)} to the rider`;
    case "addCustom":
      return [
        `Add ${op.input.name.trim() || "a write-in"}`,
        op.input.stereo ? " (stereo)" : "",
        op.at ? ` on ${SNAKE_SHORT_LABEL[op.at.snake]} socket ${portLabel(op.at.snake, op.at.port)}` : "",
        // Overheads take 48V unless told otherwise, so say it either way.
        op.input.phantom ?? isOverhead(op.input.sourceKey) ? ", 48V on" : "",
        op.input.bands?.length ? `, only for ${listNames(op.input.bands.map(bandName))}` : "",
      ].join("");
    case "updateCustom":
      return `Edit ${name(customRowKey(op.id))}`;
    case "setSecondSnake":
      return op.on ? "Run the second snake" : "One snake only";
    case "setScopeScenes":
      return op.on ? "Scope band scenes" : "Full recall on every scene";
    case "setVocalFx":
      return `${name(op.key)}: ${VOCAL_FX_LABEL[op.effect]} ${op.on ? "on" : "off"}`;
    case "setFaderPreset":
      return `Faders: ${FADER_PRESET_LABEL[op.preset]}`;
    case "setFaderLayout":
      return "Rearrange the faders";
    case "resetFaders":
      return "Faders back to smart";
    case "repack":
      return "Re-pack the patch automatically";
    case "resetAll":
      return "Reset everything to the riders";
  }
}
