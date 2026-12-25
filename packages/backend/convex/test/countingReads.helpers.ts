/** `ctx` with every row its queries return counted into `tally` (bytes as JSON). */
export function countingReads<C extends { db: object }>(ctx: C, tally: { bytes: number }): C {
  const count = (value: unknown) => {
    for (const row of Array.isArray(value) ? value : [value]) {
      if (row && typeof row === "object" && "_id" in row) tally.bytes += JSON.stringify(row).length;
    }
  };
  const wrap = (value: unknown): unknown => {
    if (value instanceof Promise) return value.then((result) => (count(result), result));
    if (!value || typeof value !== "object") return value;
    return new Proxy(value, {
      get(target, prop) {
        const member = Reflect.get(target, prop, target) as unknown;
        if (prop === Symbol.asyncIterator && typeof member === "function") {
          return () => {
            const iterator = (member as () => AsyncIterator<unknown>).call(target);
            return {
              next: async () => {
                const step = await iterator.next();
                if (!step.done) count(step.value);
                return step;
              },
              return: async () => (await iterator.return?.()) ?? { done: true, value: undefined },
            };
          };
        }
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => wrap((member as (...a: unknown[]) => unknown).apply(target, args));
      },
    });
  };
  const db = new Proxy(ctx.db, {
    get(target, prop) {
      const member = Reflect.get(target, prop, target) as unknown;
      if (prop === "query" && typeof member === "function") {
        return (table: string) => wrap((member as (t: string) => unknown).call(target, table));
      }
      return typeof member === "function" ? (member as (...a: unknown[]) => unknown).bind(target) : member;
    },
  });
  return { ...ctx, db };
}
