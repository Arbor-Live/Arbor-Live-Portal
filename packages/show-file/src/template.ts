import { fileURLToPath } from "node:url";
import { blueprintFromStartingFile } from "./starting-file";
import type { WingSnap } from "./types";
import DEFAULT_SNAP from "./default-snap-data";

let cached: WingSnap | null = null;

/**
 * Deep-clone Arbor’s Wing Default.snap template.
 * Embedded in the package so Convex `"use node"` actions can load it after bundling.
 */
export function loadDefaultTemplate(): WingSnap {
  if (!cached) {
    cached = DEFAULT_SNAP;
  }
  return structuredClone(cached);
}

/** The blueprint a crew's own snapshot becomes: its rig, on Arbor's clean channels. */
export function loadStartingBlueprint(house: WingSnap): WingSnap {
  return blueprintFromStartingFile(house, loadDefaultTemplate());
}

/** On-disk JSON path for tooling/tests that want the raw Wing file. */
export function resolveTemplatePath(): string {
  return fileURLToPath(new URL("../templates/Default.snap", import.meta.url));
}
