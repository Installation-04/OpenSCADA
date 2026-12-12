import { describe, expect, it } from 'vitest';
import type { Screen } from '@openscada/protocol';
import {
  History,
  addWidget,
  alignWidgets,
  duplicateWidgets,
  moveWidgets,
  parseScreenJson,
  removeWidgets,
  renameWidget,
  resizeWidget,
  setProp,
  snap,
  updateWidget,
} from '../src/editor/model';
import { catalog } from '../src/widgets/catalog';
import { widgets } from '../src/widgets';

const base = (): Screen => ({
  schema: 'openscada/screen/v1',
  name: 's',
  width: 500,
  height: 400,
  widgets: [
    { id: 'a', type: 'value', x: 10, y: 10, w: 100, h: 50, props: { tag: 'T' } },
    { id: 'b', type: 'indicator', x: 200, y: 100, w: 100, h: 40, props: {} },
  ],
});

describe('catalog', () => {
  it('describes exactly the widget types the runtime can render', () => {
    expect(catalog.map((d) => d.type).sort()).toEqual(Object.keys(widgets).sort());
  });
});

describe('editor model', () => {
  it('snaps to the grid', () => {
    expect(snap(14, 10)).toBe(10);
    expect(snap(15, 10)).toBe(20);
    expect(snap(13.4, 1)).toBe(13);
  });

  it('adds a widget with defaults, a unique id, snapped and kept inside the canvas', () => {
    const r = addWidget(base(), 'value', { x: 487, y: 13 }, 10);
    const w = r.screen.widgets.find((x) => x.id === r.id)!;
    expect(r.id).toBe('value-1');
    expect(w.x + w.w).toBeLessThanOrEqual(500);
    expect(w.y).toBe(10);
    const r2 = addWidget(r.screen, 'value', { x: 0, y: 0 }, 10);
    expect(r2.id).toBe('value-2');
    expect(() => addWidget(base(), 'nope', { x: 0, y: 0 }, 10)).toThrow();
  });

  it('does not share default props between widgets', () => {
    const r = addWidget(base(), 'trend', { x: 0, y: 0 }, 10);
    const r2 = addWidget(r.screen, 'trend', { x: 0, y: 0 }, 10);
    const p1 = r2.screen.widgets.find((w) => w.id === r.id)!.props;
    p1.windowSec = 5;
    expect(r2.screen.widgets.find((w) => w.id === r2.id)!.props.windowSec).toBe(120);
  });

  it('moves a group keeping relative offsets and stays inside the canvas', () => {
    const s = moveWidgets(base(), ['a', 'b'], 23, 7, 10);
    expect(s.widgets[0]).toMatchObject({ x: 30, y: 20 });
    expect(s.widgets[1]).toMatchObject({ x: 220, y: 110 });
    const far = moveWidgets(base(), ['a'], -999, 9999, 10);
    expect(far.widgets[0]!.x).toBe(0);
    expect(far.widgets[0]!.y + far.widgets[0]!.h).toBeLessThanOrEqual(400);
  });

  it('moves from an origin snapshot (drag) without accumulating drift', () => {
    const o = base();
    let cur = moveWidgets(o, ['a'], 11, 0, 1, o);
    cur = moveWidgets(cur, ['a'], 15, 0, 1, o);
    expect(cur.widgets[0]!.x).toBe(25);
  });

  it('resizes from each handle, with minimum size and canvas limits', () => {
    const o = base();
    expect(resizeWidget(o, 'a', 'se', 50, 30, 10, o).widgets[0]).toMatchObject({ w: 150, h: 80 });
    const nw = resizeWidget(o, 'a', 'nw', 10, 10, 10, o).widgets[0]!;
    expect(nw).toMatchObject({ x: 20, y: 20, w: 90, h: 40 });
    const tiny = resizeWidget(o, 'a', 'e', -500, 0, 1, o).widgets[0]!;
    expect(tiny.w).toBe(12);
    const big = resizeWidget(o, 'a', 'se', 9999, 9999, 1, o).widgets[0]!;
    expect(big.x + big.w).toBe(500);
    expect(big.y + big.h).toBe(400);
    const west = resizeWidget(o, 'a', 'w', -500, 0, 1, o).widgets[0]!;
    expect(west.x).toBe(0);
    expect(west.x + west.w).toBe(110);
  });

  it('removes and duplicates widgets', () => {
    expect(removeWidgets(base(), ['a']).widgets.map((w) => w.id)).toEqual(['b']);
    const d = duplicateWidgets(base(), ['a']);
    expect(d.ids).toEqual(['value-1']);
    const copy = d.screen.widgets.find((w) => w.id === 'value-1')!;
    expect(copy).toMatchObject({ x: 30, y: 30, props: { tag: 'T' } });
    copy.props.tag = 'changed';
    expect(d.screen.widgets[0]!.props.tag).toBe('T');
  });

  it('sets, clears and renames', () => {
    let s = setProp(base(), 'a', 'label', 'Hi');
    expect(s.widgets[0]!.props).toEqual({ tag: 'T', label: 'Hi' });
    s = setProp(s, 'a', 'label', '');
    expect(s.widgets[0]!.props).toEqual({ tag: 'T' });
    s = setProp(s, 'a', 'tags', []);
    expect('tags' in s.widgets[0]!.props).toBe(false);
    expect(renameWidget(base(), 'a', 'b')).toBe(false);
    expect(renameWidget(base(), 'a', ' ')).toBe(false);
    expect((renameWidget(base(), 'a', 'z') as Screen).widgets[0]!.id).toBe('z');
    expect(updateWidget(base(), 'a', { w: 1 }).widgets[0]!.w).toBe(12);
  });

  it('aligns', () => {
    const s = base();
    expect(alignWidgets(s, ['a', 'b'], 'left').widgets[1]!.x).toBe(10);
    expect(alignWidgets(s, ['a', 'b'], 'right').widgets[0]!.x).toBe(200);
    expect(alignWidgets(s, ['a', 'b'], 'top').widgets[1]!.y).toBe(10);
    expect(alignWidgets(s, ['a'], 'left')).toBe(s);
  });

  it('keeps an undo/redo history', () => {
    const h = new History(base());
    const s1 = removeWidgets(h.present, ['a']);
    h.push(s1);
    h.push(s1); // no-op
    expect(h.canUndo).toBe(true);
    expect(h.undo().widgets).toHaveLength(2);
    expect(h.canUndo).toBe(false);
    expect(h.redo()).toBe(s1);
    h.undo();
    h.push(removeWidgets(h.present, ['b']));
    expect(h.canRedo).toBe(false);
  });

  it('parses the JSON tab', () => {
    const ok = parseScreenJson(JSON.stringify(base()));
    expect(ok.screen?.widgets).toHaveLength(2);
    expect(parseScreenJson('{').error).toBeTruthy();
    expect(parseScreenJson('{"schema":"x"}').error).toMatch(/schema/);
    const bad = base();
    (bad.widgets[0] as unknown as Record<string, unknown>).w = 'x';
    expect(parseScreenJson(JSON.stringify(bad)).error).toMatch(/widgets\[0\]/);
  });
});
