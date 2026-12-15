import { WINDOW_ROWS } from "./clientState";

export const RANGE_LIMIT = 2000;
export function checkRange(rows: number, width = 1) {
  if (rows > RANGE_LIMIT || rows * width > 100000) throw new Error("Select at most 2,000 rows and 100,000 cells per operation.");
}

/** Positions belong to one query and revision. Operations retain their own resolved IDs across eviction. */
export class GridWindows {
  private pages = new Map<number, number[]>();
  private pending = new Map<number, Promise<number[]>>();
  private visible = new Set<number>();

  setViewport(indices: number[]) {
    this.visible = new Set(indices.map(i => i - i % WINDOW_ROWS));
  }

  constructor(first: number[], readonly snapshot: number, readonly signal: AbortSignal,
    private fetchPage: (offset: number) => Promise<number[]>, private changed: () => void) {
    this.pages.set(0, first);
  }

  peek(index?: number) {
    if (index === undefined || index < 0) return;
    return this.pages.get(index - index % WINDOW_ROWS)?.[index % WINDOW_ROWS];
  }

  indexOf(id: number) {
    for (const [start, page] of this.pages) {
      const i = page.indexOf(id);
      if (i >= 0) return start + i;
    }
    return -1;
  }

  private page(start: number) {
    const hit = this.pages.get(start);
    if (hit) {
      this.pages.delete(start);
      this.pages.set(start, hit);
      return Promise.resolve(hit);
    }
    const active = this.pending.get(start);
    if (active) return active;
    const load = this.fetchPage(start).then(ids => {
      this.signal.throwIfAborted();
      this.pages.set(start, ids);
      if (this.pages.size > 10) {
        const oldest = [...this.pages.keys()].find(key => !this.visible.has(key));
        this.pages.delete(oldest ?? this.pages.keys().next().value!);
      }
      this.changed();
      return ids;
    }).finally(() => this.pending.delete(start));
    this.pending.set(start, load);
    return load;
  }

  async resolve(indices: readonly number[]) {
    checkRange(indices.length);
    const ids: number[] = [];
    let start = -1, page: number[] = [];
    for (const index of indices) {
      this.signal.throwIfAborted();
      const base = index - index % WINDOW_ROWS;
      if (base !== start) page = await this.page(start = base);
      const id = page[index - base];
      if (id === undefined) throw new Error("Record unavailable. Refresh the view.");
      ids.push(id);
    }
    this.signal.throwIfAborted();
    return ids;
  }
}
