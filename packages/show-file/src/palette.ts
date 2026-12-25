import { GROUP_STYLE } from "./groups";
import { FAMILY_STYLE } from "./slots";
import type { PortAssignment, ShowDesk, ShowTarget } from "./types";

/**
 * Console colour and icon translation.
 *
 * Windowing the same logic as the scene-converter tools: the WING, X32 and
 * X Air palettes are unrelated, so an index passed straight through lands on
 * the wrong swatch. We go from the WING `col` our `Default.snap` template
 * carries to each target’s own encoding.
 *
 * Sources: the WING palette was read back out of saved snapshots; the X32 and
 * X Air tables are the eight colours those desks expose, with the X Air sharing
 * the X32 hues under palette indexes instead of mnemonics.
 */

export const SHOW_TARGETS: ShowTarget[] = ["wing", "x32", "x32-ms", "xair", "xair-ms"];

export const SHOW_TARGET_LABEL: Record<ShowTarget, string> = {
  wing: "Behringer WING",
  x32: "X32 / M32",
  "x32-ms": "X32 / M32 · Mixing Station",
  xair: "X Air / XR18",
  "xair-ms": "X Air / XR18 · Mixing Station",
};

/** Mixing Station targets build for the same desk as their `.scn` sibling. */
export function showTargetDesk(target: ShowTarget): ShowDesk {
  return target === "x32-ms" ? "x32" : target === "xair-ms" ? "xair" : target;
}

/** WING `col` → X32 colour mnemonic. Several WING colours collapse onto one. */
export const WING_COL_TO_X32: Record<number, string> = {
  1: "BL", 2: "BL", 3: "MG", 4: "CY", 5: "GN", 6: "GN", 7: "YE", 8: "YE",
  9: "RD", 10: "RD", 11: "MG", 12: "MG", 13: "YE", 14: "CY", 15: "RD",
  16: "GN", 17: "OFF", 18: "WH",
};

/** X32 mnemonic → the X Air palette index for the same swatch. */
const X32_CODE_TO_XAIR: Record<string, number> = {
  OFF: 0, RD: 1, GN: 2, YE: 3, BL: 4, MG: 5, CY: 6, WH: 7,
};

export function wingColToX32(wingCol: number | undefined): string {
  return WING_COL_TO_X32[Number(wingCol)] ?? "OFF";
}

export function wingColToXAir(wingCol: number | undefined): number {
  return x32ColorIndex(wingColToX32(wingCol));
}

/** X32 mnemonic → palette index (Mixing Station and the X Air share it). */
export function x32ColorIndex(code: string): number {
  return X32_CODE_TO_XAIR[code] ?? 0;
}

/**
 * WING socket icon → X32 icon. Only pairs observed between the two desks are
 * mapped; anything else falls back to X32 icon 1 (blank) rather than guessing.
 */
const WING_ICON_TO_X32: Record<number, number> = {
  200: 2, 201: 3, 202: 4, 203: 5, 206: 6, 209: 8, 211: 9,
  205: 10, 213: 12, 300: 17, 101: 50, 605: 62,
};

export function wingIconToX32(wingIcon: number | undefined): number {
  return WING_ICON_TO_X32[Number(wingIcon)] ?? 1;
}

/**
 * The WING's 18 channel colours as screen swatches, for showing and picking a
 * strip colour off the desk. Hues follow the X32 collapse above (3 and 12 read
 * as violet/mauve, 17 is "off"); exact desk rendering varies with the screen.
 */
export const WING_COLOR_SWATCHES: ReadonlyArray<{ col: number; name: string; hex: string }> = [
  { col: 1, name: "Grey blue", hex: "#6b85b8" },
  { col: 2, name: "Blue", hex: "#3b82f6" },
  { col: 3, name: "Violet", hex: "#7c3aed" },
  { col: 4, name: "Turquoise", hex: "#14b8a6" },
  { col: 5, name: "Green", hex: "#22c55e" },
  { col: 6, name: "Olive", hex: "#84a33a" },
  { col: 7, name: "Yellow", hex: "#eab308" },
  { col: 8, name: "Orange", hex: "#f97316" },
  { col: 9, name: "Red", hex: "#ef4444" },
  { col: 10, name: "Coral", hex: "#fb7185" },
  { col: 11, name: "Pink", hex: "#ec4899" },
  { col: 12, name: "Mauve", hex: "#a855f7" },
  { col: 13, name: "Amber", hex: "#f59e0b" },
  { col: 14, name: "Cyan", hex: "#06b6d4" },
  { col: 15, name: "Crimson", hex: "#dc2626" },
  { col: 16, name: "Lime", hex: "#65a30d" },
  { col: 17, name: "Off", hex: "#52525b" },
  { col: 18, name: "White", hex: "#e5e7eb" },
];

/** Screen swatch for a WING colour index (falls back to grey blue). */
export function wingColorHex(col: number | undefined): string {
  return WING_COLOR_SWATCHES.find((swatch) => swatch.col === col)?.hex ?? "#6b85b8";
}

/** The WING colour a live port wears — the same rule the snap writer uses. */
export function portWingColor(
  port: Pick<PortAssignment, "color" | "family" | "groupId">,
): number {
  if (port.color !== undefined) return port.color;
  return port.family === "flex" ? GROUP_STYLE[port.groupId].col : FAMILY_STYLE[port.family].col;
}
