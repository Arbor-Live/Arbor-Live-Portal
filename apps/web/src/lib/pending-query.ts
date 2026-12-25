/**
 * The inbox's URL query as last asked for, which can be ahead of the one
 * React has committed: a navigation is pending until the router renders it.
 * Pane actions that finish after an await check this, so they never replace a
 * conversation someone picked meanwhile.
 */
export class PendingQuery {
  private query: string;

  constructor(initial: string) {
    this.query = initial;
  }

  /** The router committed a query (a navigation landed, or back/forward). */
  commit(query: string) {
    this.query = query;
  }

  /** Apply `next` (null deletes a key) to the latest query and return the result to navigate to. */
  apply(next: Record<string, string | null>) {
    const merged = new URLSearchParams(this.query);
    for (const [key, value] of Object.entries(next)) {
      if (value === null) merged.delete(key);
      else merged.set(key, value);
    }
    this.query = merged.toString();
    return this.query;
  }

  /** Whether `key` is still `id`, counting a navigation not yet committed. */
  isOpen(key: string, id: string) {
    return new URLSearchParams(this.query).get(key) === id;
  }
}
