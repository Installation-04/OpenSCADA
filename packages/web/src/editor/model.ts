import type { Screen, ScreenWidget } from '@openscada/protocol';
import { catalogByType } from '../widgets/catalog';

/** Pure editing operations on a screen. Every function returns a new object. */

export const MIN_SIZE = 12;

export function snap(v: number, grid: number): number {
  return grid > 1 ? Math.round(v / grid) * grid : Math.round(v);
}

export function uniqueId(screen: Screen, type: string): string {
  const used = new Set(screen.widgets.map((w) => w.id));
  for (let n = 1; ; n++) {
    const id = `${type}-${n}`;
    if (!used.has(id)) return id;
  }
}

function inside(w: ScreenWidget, screen: Screen): ScreenWidget {
  // Keep at least part of the widget inside the canvas, and never negative.
  const x = Math.min(Math.max(0, w.x), Math.max(0, screen.width - Math.min(w.w, screen.width)));
  const y = Math.min(Math.max(0, w.y), Math.max(0, screen.height - Math.min(w.h, screen.height)));
  return { ...w, x, y };
}

export function addWidget(
  screen: Screen,
  type: string,
  at: { x: number; y: number },
  grid: number,
): { screen: Screen; id: string } {
  const def = catalogByType.get(type);
  if (!def) throw new Error(`unknown widget type ${type}`);
  const id = uniqueId(screen, type);
  const w = inside(
    {
      id,
      type,
      x: snap(at.x, grid),
      y: snap(at.y, grid),
      w: def.w,
      h: def.h,
      props: structuredClone(def.props),
    },
    screen,
  );
  return { screen: { ...screen, widgets: [...screen.widgets, w] }, id };
}

export function moveWidgets(
  screen: Screen,
  ids: readonly string[],
  dx: number,
  dy: number,
  grid: number,
  origin: Screen = screen,
): Screen {
  const set = new Set(ids);
  // Snap the group by its first member so relative positions stay intact.
  const first = origin.widgets.find((w) => set.has(w.id));
  if (!first) return screen;
  const sx = snap(first.x + dx, grid) - first.x;
  const sy = snap(first.y + dy, grid) - first.y;
  return {
    ...screen,
    widgets: origin.widgets.map((w) =>
      set.has(w.id) ? inside({ ...w, x: w.x + sx, y: w.y + sy }, origin) : w,
    ),
  };
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export function resizeWidget(
  screen: Screen,
  id: string,
  handle: Handle,
  dx: number,
  dy: number,
  grid: number,
  origin: Screen = screen,
): Screen {
  const o = origin.widgets.find((w) => w.id === id);
  if (!o) return screen;
  let left = o.x;
  let top = o.y;
  let right = o.x + o.w;
  let bottom = o.y + o.h;
  if (handle.includes('w')) left = Math.min(snap(o.x + dx, grid), right - MIN_SIZE);
  if (handle.includes('e')) right = Math.max(snap(o.x + o.w + dx, grid), left + MIN_SIZE);
  if (handle.includes('n')) top = Math.min(snap(o.y + dy, grid), bottom - MIN_SIZE);
  if (handle.includes('s')) bottom = Math.max(snap(o.y + o.h + dy, grid), top + MIN_SIZE);
  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(origin.width, Math.max(right, left + MIN_SIZE));
  bottom = Math.min(origin.height, Math.max(bottom, top + MIN_SIZE));
  return {
    ...screen,
    widgets: origin.widgets.map((w) =>
      w.id === id ? { ...w, x: left, y: top, w: right - left, h: bottom - top } : w,
    ),
  };
}

export function removeWidgets(screen: Screen, ids: readonly string[]): Screen {
  const set = new Set(ids);
  return { ...screen, widgets: screen.widgets.filter((w) => !set.has(w.id)) };
}

export function duplicateWidgets(
  screen: Screen,
  ids: readonly string[],
  offset = 20,
): { screen: Screen; ids: string[] } {
  let cur = screen;
  const out: string[] = [];
  for (const w of screen.widgets.filter((x) => ids.includes(x.id))) {
    const id = uniqueId(cur, w.type);
    out.push(id);
    const copy = inside({ ...structuredClone(w), id, x: w.x + offset, y: w.y + offset }, cur);
    cur = { ...cur, widgets: [...cur.widgets, copy] };
  }
  return { screen: cur, ids: out };
}

export function updateWidget(
  screen: Screen,
  id: string,
  patch: Partial<Omit<ScreenWidget, 'id' | 'props'>>,
): Screen {
  return {
    ...screen,
    widgets: screen.widgets.map((w) => {
      if (w.id !== id) return w;
      const next = { ...w, ...patch };
      next.w = Math.max(MIN_SIZE, next.w);
      next.h = Math.max(MIN_SIZE, next.h);
      return next;
    }),
  };
}

/** Sets or (with `undefined`/`''`) removes a property. */
export function setProp(screen: Screen, id: string, key: string, value: unknown): Screen {
  return {
    ...screen,
    widgets: screen.widgets.map((w) => {
      if (w.id !== id) return w;
      const props = { ...w.props };
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0))
        delete props[key];
      else props[key] = value;
      return { ...w, props };
    }),
  };
}

/** Fails (returns false) when the new id is empty or already used. */
export function renameWidget(screen: Screen, id: string, next: string): Screen | false {
  if (!next.trim() || (next !== id && screen.widgets.some((w) => w.id === next))) return false;
  return { ...screen, widgets: screen.widgets.map((w) => (w.id === id ? { ...w, id: next } : w)) };
}

export type Align = 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter';

export function alignWidgets(screen: Screen, ids: readonly string[], how: Align): Screen {
  const sel = screen.widgets.filter((w) => ids.includes(w.id));
  if (sel.length < 2) return screen;
  const minX = Math.min(...sel.map((w) => w.x));
  const maxX = Math.max(...sel.map((w) => w.x + w.w));
  const minY = Math.min(...sel.map((w) => w.y));
  const maxY = Math.max(...sel.map((w) => w.y + w.h));
  return {
    ...screen,
    widgets: screen.widgets.map((w) => {
      if (!ids.includes(w.id)) return w;
      switch (how) {
        case 'left':
          return { ...w, x: minX };
        case 'right':
          return { ...w, x: maxX - w.w };
        case 'top':
          return { ...w, y: minY };
        case 'bottom':
          return { ...w, y: maxY - w.h };
        case 'hcenter':
          return { ...w, x: Math.round((minX + maxX - w.w) / 2) };
        case 'vcenter':
          return { ...w, y: Math.round((minY + maxY - w.h) / 2) };
      }
    }),
  };
}

/** Undo/redo history. `push` ignores states equal (by reference) to the current one. */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  constructor(
    public present: T,
    private readonly limit = 100,
  ) {}
  push(next: T): void {
    if (next === this.present) return;
    this.past.push(this.present);
    if (this.past.length > this.limit) this.past.shift();
    this.present = next;
    this.future = [];
  }
  /** Replaces the present without recording history (live drag preview). */
  replace(next: T): void {
    this.present = next;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  undo(): T {
    const prev = this.past.pop();
    if (prev !== undefined) {
      this.future.push(this.present);
      this.present = prev;
    }
    return this.present;
  }
  redo(): T {
    const next = this.future.pop();
    if (next !== undefined) {
      this.past.push(this.present);
      this.present = next;
    }
    return this.present;
  }
}

/** Light client-side shape check used for the JSON tab; the server remains the authority. */
export function parseScreenJson(text: string): { screen?: Screen; error?: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { error: (e as Error).message };
  }
  const s = v as Partial<Screen> | null;
  if (!s || typeof s !== 'object' || s.schema !== 'openscada/screen/v1')
    return { error: 'schema must be "openscada/screen/v1"' };
  if (typeof s.name !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(s.name))
    return { error: 'invalid name' };
  if (!Number.isFinite(s.width) || !Number.isFinite(s.height)) return { error: 'width/height' };
  if (!Array.isArray(s.widgets)) return { error: 'widgets must be an array' };
  for (const [i, w] of s.widgets.entries()) {
    if (
      !w ||
      typeof w.id !== 'string' ||
      typeof w.type !== 'string' ||
      ![w.x, w.y, w.w, w.h].every((n) => typeof n === 'number' && Number.isFinite(n))
    )
      return { error: `widgets[${i}]: id, type, x, y, w, h required` };
  }
  return {
    screen: { ...(s as Screen), widgets: s.widgets.map((w) => ({ ...w, props: w.props ?? {} })) },
  };
}
