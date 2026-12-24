import { MAX_DESK_NAME } from "./allocate";
import type { PatchEditOp } from "./edits";
import { portWingColor } from "./palette";
import { BOX_CAPACITY, SNAKE_PORT_OFFSET, portLabel } from "./slots";
import type { EventPatchAllocation, PortAssignment, SnakeId } from "./types";

/**
 * Bring a console save back into the patch. Crews rename and recolour on the
 * desk during soundcheck; reading that save and turning the differences into
 * patch edits means the portal's show file, brief and faceplate learn what the
 * desk already knows — and the next show with this bill starts from it.
 *
 * Everything is matched by stage-box socket (AES50 A.1–32), which is the one
 * thing the patch and the desk share.
 */

/** What a desk file says lives on each socket. */
export type DeskSocket = {
  /** The channel name an engineer reads on the desk (strip name, else IO name). */
  name: string;
  /** WING colour of the strip, when the file carries one. */
  color?: number;
  phantom?: boolean;
  stereo?: boolean;
};

export type DeskSnapshot = {
  kind: "wing" | "x32";
  /** Absolute AES50 A socket (1–32) → what the desk has there. */
  sockets: Map<number, DeskSocket>;
};

/** Desk defaults that carry no information ("Ch 12", "A.5", "In 3"). */
const GENERIC_NAME = /^(?:ch|chan|channel|in|input|aes|a|local|l)\s*[.:-]?\s*\d+$/i;

/**
 * Parse a WING `.snap` (JSON) or an X32 / M32 `.scn` (text). Throws with a
 * readable message for anything else.
 */
export function readDeskFile(text: string): DeskSnapshot {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) return readWingSnap(trimmed);
  if (/^#\d/.test(trimmed) || /^\/ch\/\d+\/config/m.test(trimmed)) return readX32Scene(trimmed);
  throw new Error("That isn't a WING .snap or an X32 .scn scene.");
}

function readWingSnap(text: string): DeskSnapshot {
  let snap: {
    ae_data?: {
      io?: { in?: { A?: Record<string, { name?: unknown; mode?: unknown; vph?: unknown }> } };
      ch?: Record<
        string,
        { name?: unknown; col?: unknown; in?: { conn?: { grp?: unknown; in?: unknown } } }
      >;
    };
  };
  try {
    snap = JSON.parse(text);
  } catch {
    throw new Error("The .snap file isn't valid JSON.");
  }
  if (!snap.ae_data) throw new Error("That file has no WING desk data (ae_data). Is it a .show index?");
  const sockets = new Map<number, DeskSocket>();
  const ioIn = snap.ae_data.io?.in?.A ?? {};
  for (const [key, socket] of Object.entries(ioIn)) {
    const n = Number(key);
    if (!Number.isInteger(n) || n < 1 || n > BOX_CAPACITY * 2) continue;
    sockets.set(n, {
      name: typeof socket.name === "string" ? socket.name.trim() : "",
      ...(typeof socket.vph === "boolean" ? { phantom: socket.vph } : {}),
      ...(socket.mode === "ST" ? { stereo: true } : socket.mode === "M" ? { stereo: false } : {}),
    });
  }
  // A strip's name and colour belong to the socket it is patched from — so a
  // re-patch on the desk still lands on the right input.
  for (const strip of Object.values(snap.ae_data.ch ?? {})) {
    const conn = strip.in?.conn;
    if (conn?.grp !== "A" || typeof conn.in !== "number") continue;
    const entry = sockets.get(conn.in) ?? { name: "" };
    const name = typeof strip.name === "string" ? strip.name.trim() : "";
    sockets.set(conn.in, {
      ...entry,
      name: name || entry.name,
      ...(typeof strip.col === "number" ? { color: strip.col } : {}),
    });
  }
  return { kind: "wing", sockets };
}

function readX32Scene(text: string): DeskSnapshot {
  const sockets = new Map<number, DeskSocket>();
  for (const line of text.split(/\r?\n/)) {
    const config = /^\/ch\/(\d{2})\/config\s+"([^"]*)"/.exec(line);
    if (config) {
      const n = Number(config[1]);
      sockets.set(n, { ...(sockets.get(n) ?? {}), name: config[2]!.trim() });
      continue;
    }
    // Headamps 0–31 are the AES50 A sockets 1–32 on our rig.
    const headamp = /^\/headamp\/(\d{3})\s+\S+\s+(ON|OFF)/.exec(line);
    if (headamp) {
      const index = Number(headamp[1]);
      if (index > 31) continue;
      const n = index + 1;
      sockets.set(n, { ...(sockets.get(n) ?? { name: "" }), phantom: headamp[2] === "ON" });
    }
  }
  return { kind: "x32", sockets };
}

export type DeskChange = {
  op: PatchEditOp;
  /** "A.5 · Gtr → Strat" */
  label: string;
  kind: "name" | "color" | "phantom" | "stereo" | "add";
};

const live = (allocation: EventPatchAllocation) =>
  allocation.ports.filter((port) => port.used && port.strip !== null);

const absSocket = (port: Pick<PortAssignment, "snake" | "port">) =>
  port.port + SNAKE_PORT_OFFSET[port.snake];

/**
 * The edits that make the patch match the desk file: names, colours, 48V and
 * width for channels both sides have, and a write-in for any named socket the
 * patch leaves empty. Kick and snare never take 48V from a desk file either.
 */
export function deskChanges(
  desk: DeskSnapshot,
  allocation: EventPatchAllocation,
  newId: () => string,
): DeskChange[] {
  const changes: DeskChange[] = [];
  const seen = new Set<number>();
  for (const port of live(allocation)) {
    const socket = absSocket(port);
    const where = portLabel(port.snake, port.port);
    seen.add(socket);
    if (port.stereo) seen.add(socket + 1);
    const entry = desk.sockets.get(socket);
    if (!entry) continue;
    const name = entry.name.slice(0, MAX_DESK_NAME);
    if (name && !GENERIC_NAME.test(name) && name !== port.label) {
      changes.push({
        op: { type: "rename", key: port.rowKey, name },
        label: `${where} · ${port.label} → ${name}`,
        kind: "name",
      });
    }
    if (entry.color !== undefined && entry.color >= 1 && entry.color <= 18 && entry.color !== portWingColor(port)) {
      changes.push({
        op: { type: "setColor", key: port.rowKey, color: entry.color },
        label: `${where} · ${name || port.label}: desk colour`,
        kind: "color",
      });
    }
    if (
      entry.phantom !== undefined &&
      entry.phantom !== port.phantom &&
      !(entry.phantom && (port.family === "kick" || port.family === "snare"))
    ) {
      changes.push({
        op: { type: "setPhantom", key: port.rowKey, phantom: entry.phantom },
        label: `${where} · ${name || port.label}: 48V ${entry.phantom ? "on" : "off"}`,
        kind: "phantom",
      });
    }
    if (desk.kind === "wing" && entry.stereo !== undefined && entry.stereo !== port.stereo) {
      changes.push({
        op: { type: "setStereo", key: port.rowKey, stereo: entry.stereo },
        label: `${where} · ${name || port.label}: ${entry.stereo ? "stereo" : "mono"}`,
        kind: "stereo",
      });
    }
  }

  // Named sockets the patch leaves empty: the desk has something we don't.
  const boxes = allocation.snakes.length;
  for (const [socket, entry] of [...desk.sockets].sort(([a], [b]) => a - b)) {
    if (seen.has(socket) || socket > BOX_CAPACITY * boxes) continue;
    const name = entry.name.slice(0, MAX_DESK_NAME);
    if (!name || GENERIC_NAME.test(name)) continue;
    const snake: SnakeId = socket > BOX_CAPACITY ? "B" : "A";
    const port = socket - SNAKE_PORT_OFFSET[snake];
    if (entry.stereo) seen.add(socket + 1);
    changes.push({
      op: {
        type: "addCustom",
        input: {
          id: newId(),
          name,
          ...(entry.stereo ? { stereo: true } : {}),
          ...(entry.phantom ? { phantom: true } : {}),
        },
        at: { snake, port },
      },
      label: `${portLabel(snake, port)} · add ${name} (on the desk, not in the riders)`,
      kind: "add",
    });
  }
  return changes;
}
