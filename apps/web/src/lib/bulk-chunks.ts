/** The backend moves at most this many units per call. */
export const CALL_SIZE = 100;

export function chunk<T>(rows: T[], size = CALL_SIZE): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < rows.length; index += size) out.push(rows.slice(index, index + size));
  return out;
}

/**
 * Split a selection into calls without parting a selected case from its
 * selected contents, since the server keeps contents in a case only when both
 * travel in the same call.
 */
export function chunkKeepingCasesTogether<T extends string>(
  ids: T[],
  parentOf: (id: T) => T | undefined,
  size = CALL_SIZE,
): T[][] {
  const selected = new Set(ids);
  const rootOf = (id: T): T => {
    let root = id;
    for (let hops = 0; hops < 50; hops += 1) {
      const parent = parentOf(root);
      if (!parent || !selected.has(parent)) break;
      root = parent;
    }
    return root;
  };
  const groups = new Map<T, T[]>();
  for (const id of ids) {
    const root = rootOf(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  const calls: T[][] = [];
  let current: T[] = [];
  for (const group of groups.values()) {
    if (current.length && current.length + group.length > size) {
      calls.push(current);
      current = [];
    }
    current.push(...group);
    while (current.length > size) calls.push(current.splice(0, size));
  }
  if (current.length) calls.push(current);
  return calls;
}
