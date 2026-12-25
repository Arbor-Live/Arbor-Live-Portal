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
      // A blank leftover strip on the same socket says nothing about its colour.
      ...(typeof strip.col === "number" && (name || entry.color === undefined) ? { color: strip.col } : {}),
    });
  }
  return { kind: "wing", sockets };
}

/** X32 preamps are numbered across the whole desk: 0–31 its own inputs, then AES50 A from 32. */
const X32_HEADAMP_AES50_A = 32;
/** Inputs reach the channels in banks of eight (`/config/routing/IN`). */
const X32_BANK = 8;

function readX32Scene(text: string): DeskSnapshot {
  const lines = text.split(/\r?\n/);
  const values = (path: string) =>
    lines.find((line) => line.startsWith(`${path} `))?.slice(path.length + 1).trim().split(/\s+/);
  const links = values("/config/chlink") ?? [];
  const banks = values("/config/routing/IN") ?? ["A1-8", "A9-16", "A17-24", "A25-32"];

  /** The stage-box socket an input source is fed from, or null for the desk's own jacks. */
  const socketOf = (source: number): number | null => {
    if (source < 1 || source > BOX_CAPACITY * 2) return null;
    const bank = /^A(\d+)-\d+$/.exec(banks[Math.floor((source - 1) / X32_BANK)] ?? "");
    if (!bank) return null;
    const socket = Number(bank[1]) + ((source - 1) % X32_BANK);
    return socket <= BOX_CAPACITY * 2 ? socket : null;
  };

  const sockets = new Map<number, DeskSocket>();
  for (const line of lines) {
    const config = /^\/ch\/(\d{2})\/config\s+"([^"]*)"(?:\s+\S+\s+\S+\s+(\d+))?/.exec(line);
    if (config) {
      const channel = Number(config[1]);
      const socket = socketOf(config[3] === undefined ? channel : Number(config[3]));
      if (socket === null) continue;
      // The left of a linked pair reads "Keys L"; the patch calls the pair "Keys".
      const leads = channel % 2 === 1 && links[(channel - 1) / 2] === "ON";
      const name = leads ? config[2]!.trim().replace(/ L$/, "") : config[2]!.trim();
      const entry = sockets.get(socket);
      sockets.set(socket, { ...entry, name: name || entry?.name || "" });
      continue;
    }
    const headamp = /^\/headamp\/(\d{3})\s+\S+\s+(ON|OFF)/.exec(line);
    if (headamp) {
      const socket = Number(headamp[1]) - X32_HEADAMP_AES50_A + 1;
      if (socket < 1 || socket > BOX_CAPACITY * 2) continue;
      sockets.set(socket, { ...(sockets.get(socket) ?? { name: "" }), phantom: headamp[2] === "ON" });
    }
  }
  return { kind: "x32", sockets };
}

/** A patch name as the desk shows it: an X32 has 12 characters, and a pair spends two on " L". */
function nameOnDesk(kind: DeskSnapshot["kind"], port: Pick<PortAssignment, "label" | "stereo">): string {
  if (kind !== "x32") return port.label;
  return port.label.replace(/"/g, "").slice(0, port.stereo ? 10 : 12).trim();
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
    if (name && !GENERIC_NAME.test(name) && name !== port.label && name !== nameOnDesk(desk.kind, port)) {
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
