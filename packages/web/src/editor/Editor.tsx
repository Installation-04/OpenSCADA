import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Screen, TagInfo } from '@openscada/protocol';
import { apiFetch } from '../api';
import { t, tOr } from '../i18n';
import { widgets } from '../widgets';
import { catalog, catalogByType, type FieldDef } from '../widgets/catalog';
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
  updateWidget,
  type Align,
  type Handle,
} from './model';

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const HANDLES: Array<[Handle, number, number]> = [
  ['nw', 0, 0],
  ['n', 0.5, 0],
  ['ne', 1, 0],
  ['e', 1, 0.5],
  ['se', 1, 1],
  ['s', 0.5, 1],
  ['sw', 0, 1],
  ['w', 0, 0.5],
];
const CURSOR: Record<Handle, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};
const PALETTE_MIME = 'application/x-openscada-widget';

type Drag =
  | { kind: 'move'; x: number; y: number; origin: Screen; ids: string[] }
  | { kind: 'resize'; x: number; y: number; origin: Screen; id: string; handle: Handle };

interface Message {
  kind: 'ok' | 'error';
  text: string;
  list?: string[];
}

const serialize = (s: Screen) => JSON.stringify(s);

export interface EditorProps {
  /** Screen to open first. */
  initial?: string;
  writesEnabled: boolean;
  onExit: (screenName?: string) => void;
  /** Called after a screen was created, saved or deleted so the app can refresh its list. */
  onChanged: () => void;
}

export function Editor({ initial, writesEnabled, onExit, onChanged }: EditorProps) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const hist = useRef<History<Screen> | null>(null);
  const savedRef = useRef<string>('');
  const [screens, setScreens] = useState<Array<{ name: string; title: string }>>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [grid, setGrid] = useState(10);
  const [tab, setTab] = useState<'design' | 'json'>('design');
  const [jsonText, setJsonText] = useState('');
  const [msg, setMsg] = useState<Message | undefined>();
  const [creating, setCreating] = useState<string | undefined>();
  const [loadError, setLoadError] = useState(false);
  const drag = useRef<Drag | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  const screen = hist.current?.present;
  const dirty = screen !== undefined && serialize(screen) !== savedRef.current;

  const commit = useCallback((next: Screen) => {
    hist.current?.push(next);
    redraw();
  }, []);

  // ---- loading ----
  const refreshList = useCallback(async () => {
    const list = (await (await apiFetch('/api/v1/screens')).json()) as Array<{
      name: string;
      title: string;
    }>;
    setScreens(list);
    return list;
  }, []);

  const open = useCallback(async (name: string) => {
    setLoadError(false);
    setMsg(undefined);
    const r = await apiFetch(`/api/v1/screens/${encodeURIComponent(name)}`);
    if (!r.ok) {
      setLoadError(true);
      return;
    }
    const s = (await r.json()) as Screen;
    s.widgets = s.widgets.map((w) => ({ ...w, props: w.props ?? {} }));
    hist.current = new History(s);
    savedRef.current = serialize(s);
    setSelected([]);
    setTab('design');
    redraw();
  }, []);

  useEffect(() => {
    void (async () => {
      const list = await refreshList();
      const first = initial && list.some((s) => s.name === initial) ? initial : list[0]?.name;
      if (first) await open(first);
    })().catch(() => setLoadError(true));
    apiFetch('/api/v1/tags')
      .then((r) => r.json() as Promise<TagInfo[]>)
      .then((l) => setTags(l.map((x) => x.name).sort()))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // ---- canvas scale ----
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !screen) return;
    const fit = () =>
      setScale(
        Math.max(
          0.1,
          Math.min((el.clientWidth - 2) / screen.width, (el.clientHeight - 2) / screen.height),
        ),
      );
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [screen?.width, screen?.height, tab, !!screen]);

  // ---- pointer drags ----
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      const h = hist.current;
      if (!d || !h) return;
      const dx = (e.clientX - d.x) / scale;
      const dy = (e.clientY - d.y) / scale;
      h.replace(
        d.kind === 'move'
          ? moveWidgets(d.origin, d.ids, dx, dy, grid, d.origin)
          : resizeWidget(d.origin, d.id, d.handle, dx, dy, grid, d.origin),
      );
      redraw();
    };
    const onUp = () => {
      const d = drag.current;
      const h = hist.current;
      drag.current = null;
      if (!d || !h) return;
      const final = h.present;
      h.replace(d.origin);
      h.push(final);
      redraw();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [scale, grid]);

  const startMove = (e: ReactPointerEvent, id: string) => {
    if (!screen) return;
    e.stopPropagation();
    let ids = selected;
    if (e.shiftKey) {
      ids = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
      setSelected(ids);
      return;
    }
    if (!selected.includes(id)) {
      ids = [id];
      setSelected(ids);
    }
    drag.current = { kind: 'move', x: e.clientX, y: e.clientY, origin: screen, ids };
  };
  const startResize = (e: ReactPointerEvent, id: string, handle: Handle) => {
    if (!screen) return;
    e.stopPropagation();
    e.preventDefault();
    drag.current = { kind: 'resize', x: e.clientX, y: e.clientY, origin: screen, id, handle };
  };

  // ---- actions ----
  const confirmLeave = () => !dirty || window.confirm(t('confirmDiscard'));

  const save = useCallback(async () => {
    const s = hist.current?.present;
    if (!s) return;
    setMsg(undefined);
    try {
      const r = await apiFetch(`/api/v1/screens/${encodeURIComponent(s.name)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(s),
      });
      const body = (await r.json().catch(() => ({}))) as { errors?: string[]; error?: string };
      if (!r.ok) {
        setMsg({
          kind: 'error',
          text: t('saveFailed'),
          list: body.errors ?? (body.error ? [body.error] : [`HTTP ${r.status}`]),
        });
        return;
      }
      savedRef.current = serialize(s);
      setMsg({ kind: 'ok', text: t('saved') });
      onChanged();
      void refreshList();
      redraw();
    } catch (e) {
      setMsg({ kind: 'error', text: t('saveFailed'), list: [(e as Error).message] });
    }
  }, [onChanged, refreshList]);

  const keepExisting = (present: Screen) =>
    setSelected((prev) => prev.filter((id) => present.widgets.some((w) => w.id === id)));
  const undo = () => {
    if (hist.current) keepExisting(hist.current.undo());
    redraw();
  };
  const redo = () => {
    if (hist.current) keepExisting(hist.current.redo());
    redraw();
  };
  const remove = () => {
    if (!screen || !selected.length) return;
    commit(removeWidgets(screen, selected));
    setSelected([]);
  };
  const duplicate = () => {
    if (!screen || !selected.length) return;
    const r = duplicateWidgets(screen, selected);
    commit(r.screen);
    setSelected(r.ids);
  };
  const nudge = (dx: number, dy: number) => {
    if (!screen || !selected.length) return;
    commit(moveWidgets(screen, selected, dx, dy, 1));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
      return;
    }
    if (typing || tab !== 'design') return;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    } else if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicate();
    } else if (mod && e.key.toLowerCase() === 'a' && screen) {
      e.preventDefault();
      setSelected(screen.widgets.map((w) => w.id));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove();
    } else if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      const n = e.shiftKey ? 10 : 1;
      nudge(
        e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0,
        e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0,
      );
    } else if (e.key === 'Escape') {
      setSelected([]);
    }
  };

  const canvasPoint = (clientX: number, clientY: number) => {
    const r = canvas.current?.getBoundingClientRect();
    return r ? { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale } : { x: 0, y: 0 };
  };
  const addAt = (type: string, at: { x: number; y: number }) => {
    if (!screen) return;
    const r = addWidget(screen, type, at, grid);
    commit(r.screen);
    setSelected([r.id]);
  };
  const onDrop = (e: DragEvent) => {
    const type = e.dataTransfer.getData(PALETTE_MIME);
    if (!type || !catalogByType.has(type)) return;
    e.preventDefault();
    addAt(type, canvasPoint(e.clientX, e.clientY));
  };

  const switchScreen = async (name: string) => {
    if (!confirmLeave()) return;
    await open(name);
  };
  const createScreen = () => {
    const name = (creating ?? '').trim();
    if (!NAME_RE.test(name)) return setMsg({ kind: 'error', text: t('invalidName') });
    if (screens.some((s) => s.name === name))
      return setMsg({ kind: 'error', text: t('nameTaken') });
    if (!confirmLeave()) return;
    const s: Screen = {
      schema: 'openscada/screen/v1',
      name,
      title: name,
      width: 1000,
      height: 700,
      widgets: [],
    };
    hist.current = new History(s);
    savedRef.current = ''; // not on disk yet
    setSelected([]);
    setCreating(undefined);
    setMsg(undefined);
    redraw();
  };
  const deleteScreen = async () => {
    if (!screen || !window.confirm(t('confirmDeleteScreen'))) return;
    const r = await apiFetch(`/api/v1/screens/${encodeURIComponent(screen.name)}`, {
      method: 'DELETE',
    });
    // A screen that was never saved is simply dropped.
    if (!r.ok && r.status !== 404) {
      setMsg({ kind: 'error', text: t('saveFailed'), list: [`HTTP ${r.status}`] });
      return;
    }
    onChanged();
    const list = await refreshList();
    hist.current = null;
    savedRef.current = '';
    if (list[0]) await open(list[0].name);
    else redraw();
  };
  const applyJson = () => {
    const r = parseScreenJson(jsonText);
    if (!r.screen) return setMsg({ kind: 'error', text: r.error ?? 'invalid' });
    commit(r.screen);
    setSelected([]);
    setMsg(undefined);
    setTab('design');
  };

  if (loadError) return <p className="msg">{t('notFound')}</p>;

  const sel = screen?.widgets.filter((w) => selected.includes(w.id)) ?? [];
  const single = sel.length === 1 ? sel[0] : undefined;
  const h = hist.current;

  return (
    <div className="editor" ref={root} tabIndex={0} onKeyDown={onKeyDown} data-testid="editor">
      <div className="toolbar">
        <select
          aria-label={t('screen')}
          value={screen && screens.some((s) => s.name === screen.name) ? screen.name : ''}
          onChange={(e) => void switchScreen(e.target.value)}
          data-testid="editor-screen-select"
        >
          {screen && !screens.some((s) => s.name === screen.name) && (
            <option value="">{screen.name} *</option>
          )}
          {screens.map((s) => (
            <option key={s.name} value={s.name}>
              {s.title}
            </option>
          ))}
        </select>
        {creating === undefined ? (
          <button onClick={() => setCreating('')} data-testid="new-screen">
            {t('newScreen')}
          </button>
        ) : (
          <>
            <input
              autoFocus
              value={creating}
              placeholder="name"
              aria-label={t('newScreen')}
              onChange={(e) => setCreating(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') createScreen();
                if (e.key === 'Escape') setCreating(undefined);
              }}
              data-testid="new-screen-name"
            />
            <button onClick={createScreen} data-testid="new-screen-create">
              {t('create')}
            </button>
          </>
        )}
        <button onClick={undo} disabled={!h?.canUndo} data-testid="undo">
          ↶ {t('undo')}
        </button>
        <button onClick={redo} disabled={!h?.canRedo} data-testid="redo">
          ↷ {t('redo')}
        </button>
        <label>
          {t('grid')}{' '}
          <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
            <option value={1}>{t('gridOff')}</option>
            <option value={5}>5</option>
            <option value={10}>10</option>
            <option value={20}>20</option>
          </select>
        </label>
        <button
          onClick={() => {
            if (tab === 'design' && screen) setJsonText(JSON.stringify(screen, null, 2));
            setTab(tab === 'design' ? 'json' : 'design');
          }}
          data-testid="tab-toggle"
        >
          {tab === 'design' ? t('json') : t('design')}
        </button>
        <span className="spacer" />
        {dirty && <em data-testid="dirty">{t('unsavedChanges')}</em>}
        <button
          className="primary"
          onClick={() => void save()}
          disabled={!screen || !dirty || !writesEnabled}
          data-testid="save"
        >
          {t('save')}
        </button>
        <button
          onClick={() => screen && confirmLeave() && void open(screen.name)}
          disabled={!dirty}
          data-testid="revert"
        >
          {t('revert')}
        </button>
        <button onClick={() => void deleteScreen()} disabled={!screen || !writesEnabled}>
          {t('deleteScreen')}
        </button>
        <button onClick={() => confirmLeave() && onExit(screen?.name)} data-testid="exit-editor">
          {t('exitEdit')}
        </button>
      </div>

      <div className="panel" aria-label={t('palette')}>
        <h3>{t('palette')}</h3>
        {catalog.map((d) => (
          <button
            key={d.type}
            className="palette-item"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(PALETTE_MIME, d.type);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() =>
              addAt(d.type, {
                x: 20 + (screen?.widgets.length ?? 0) * 10,
                y: 20 + (screen?.widgets.length ?? 0) * 10,
              })
            }
            data-testid={`palette-${d.type}`}
          >
            + {tOr(`w_${d.type}`, d.label)}
          </button>
        ))}
      </div>

      {tab === 'design' ? (
        <div
          className="editor-canvas"
          ref={box}
          onDragOver={(e) => e.preventDefault()}
          onDrop={onDrop}
          onPointerDown={() => {
            setSelected([]);
            root.current?.focus();
          }}
        >
          {screen && (
            <div
              ref={canvas}
              className="editor-screen"
              data-testid="editor-screen"
              style={{
                width: screen.width,
                height: screen.height,
                transform: `scale(${scale})`,
                backgroundImage:
                  grid > 1
                    ? 'linear-gradient(to right, rgba(128,128,128,.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(128,128,128,.18) 1px, transparent 1px)'
                    : undefined,
                backgroundSize: grid > 1 ? `${grid}px ${grid}px` : undefined,
              }}
            >
              {screen.widgets.map((w) => {
                const Comp = widgets[w.type];
                const isSel = selected.includes(w.id);
                return (
                  <div
                    key={w.id}
                    className={`ew${isSel ? ' sel' : ''}`}
                    style={{ left: w.x, top: w.y, width: w.w, height: w.h }}
                    onPointerDown={(e) => startMove(e, w.id)}
                    data-testid={`ew-${w.id}`}
                    data-selected={isSel}
                  >
                    <div className="inner">
                      {Comp ? (
                        <Comp props={w.props ?? {}} width={w.w} height={w.h} />
                      ) : (
                        <div className="w-unknown">? {w.type}</div>
                      )}
                    </div>
                    {isSel &&
                      sel.length === 1 &&
                      HANDLES.map(([hd, fx, fy]) => (
                        <span
                          key={hd}
                          className="handle"
                          style={{
                            left: `calc(${fx * 100}% - 5px)`,
                            top: `calc(${fy * 100}% - 5px)`,
                            cursor: CURSOR[hd],
                          }}
                          onPointerDown={(e) => startResize(e, w.id, hd)}
                          data-testid={`handle-${hd}`}
                        />
                      ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <textarea
          className="json-editor"
          value={jsonText}
          spellCheck={false}
          onChange={(e) => setJsonText(e.target.value)}
          data-testid="json-text"
        />
      )}

      <div className="panel" aria-label={t('properties')}>
        <h3>{t('properties')}</h3>
        {tab === 'json' ? (
          <button onClick={applyJson} data-testid="apply-json">
            {t('applyJson')}
          </button>
        ) : single && screen ? (
          <WidgetProps
            key={single.id}
            screen={screen}
            id={single.id}
            tags={tags}
            commit={commit}
            onRenamed={(id) => setSelected([id])}
          />
        ) : sel.length > 1 && screen ? (
          <MultiProps
            count={sel.length}
            onAlign={(a) => commit(alignWidgets(screen, selected, a))}
            onDuplicate={duplicate}
            onRemove={remove}
          />
        ) : screen ? (
          <>
            <p className="msg" style={{ padding: 0 }}>
              {t('nothingSelected')}
            </p>
            <h3>{t('screenProps')}</h3>
            <Field label={t('titleField')}>
              <CommitInput
                value={screen.title ?? ''}
                onCommit={(v) => commit({ ...screen, title: v || undefined })}
              />
            </Field>
            <div className="xy">
              <Field label={t('widthPx')}>
                <CommitInput
                  type="number"
                  value={String(screen.width)}
                  onCommit={(v) =>
                    Number(v) >= 100 && commit({ ...screen, width: Math.round(Number(v)) })
                  }
                />
              </Field>
              <Field label={t('heightPx')}>
                <CommitInput
                  type="number"
                  value={String(screen.height)}
                  onCommit={(v) =>
                    Number(v) >= 100 && commit({ ...screen, height: Math.round(Number(v)) })
                  }
                />
              </Field>
            </div>
          </>
        ) : null}
      </div>

      <div
        className={`status${msg?.kind === 'error' ? ' error' : ''}`}
        role="status"
        data-testid="editor-status"
      >
        {!writesEnabled && <div>{t('writesOff')}</div>}
        {msg && (
          <div>
            {msg.text}
            {msg.list && (
              <ul data-testid="editor-errors">
                {msg.list.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div>{t('editHelp')}</div>
      </div>
      <datalist id="editor-tags">
        {tags.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Text input that commits on blur / Enter, so typing does not flood the undo history. */
function CommitInput({
  value,
  onCommit,
  type = 'text',
  invalid,
  list,
  testId,
}: {
  value: string;
  onCommit: (v: string) => void;
  type?: 'text' | 'number';
  invalid?: boolean;
  list?: string;
  testId?: string;
}) {
  return (
    <input
      key={value}
      type={type}
      defaultValue={value}
      list={list}
      className={invalid ? 'invalid' : undefined}
      data-testid={testId}
      onBlur={(e) => e.target.value !== value && onCommit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function MultiProps(p: {
  count: number;
  onAlign: (a: Align) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const aligns: Array<[Align, string, string]> = [
    ['left', 'alignLeft', '⇤'],
    ['hcenter', 'alignHCenter', '↔'],
    ['right', 'alignRight', '⇥'],
    ['top', 'alignTop', '⤒'],
    ['vcenter', 'alignVCenter', '↕'],
    ['bottom', 'alignBottom', '⤓'],
  ];
  return (
    <>
      <p>
        {p.count} {t('selectedCount')}
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
        {aligns.map(([a, key, icon]) => (
          <button
            key={a}
            title={tOr(key, a)}
            aria-label={tOr(key, a)}
            onClick={() => p.onAlign(a)}
            data-testid={`align-${a}`}
          >
            {icon}
          </button>
        ))}
      </div>
      <p>
        <button onClick={p.onDuplicate}>{t('duplicate')}</button>{' '}
        <button onClick={p.onRemove}>{t('remove')}</button>
      </p>
    </>
  );
}

function WidgetProps({
  screen,
  id,
  tags,
  commit,
  onRenamed,
}: {
  screen: Screen;
  id: string;
  tags: string[];
  commit: (s: Screen) => void;
  onRenamed: (id: string) => void;
}) {
  const w = screen.widgets.find((x) => x.id === id);
  if (!w) return null;
  const def = catalogByType.get(w.type);
  const known = new Set(tags);
  const geom = (key: 'x' | 'y' | 'w' | 'h', v: string) => {
    const n = Number(v);
    if (v.trim() === '' || !Number.isFinite(n)) return;
    commit(updateWidget(screen, id, { [key]: Math.round(n) }));
  };
  const field = (f: FieldDef) => {
    const label = tOr(`f_${f.key}`, f.label);
    const raw = w.props[f.key];
    if (f.kind === 'tags') {
      const list = Array.isArray(raw) ? (raw as string[]) : [];
      const unknown = list.filter((n) => tags.length > 0 && !known.has(n));
      return (
        <Field key={f.key} label={`${label} (${t('tagsOnePerLine')})`}>
          <textarea
            key={list.join('\n')}
            rows={4}
            defaultValue={list.join('\n')}
            onBlur={(e) => {
              const next = e.target.value
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean);
              if (next.join('\n') !== list.join('\n')) commit(setProp(screen, id, f.key, next));
            }}
            data-testid={`prop-${f.key}`}
          />
          {unknown.map((n) => (
            <span className="err" key={n}>
              {t('unknownTag')}: {n}
            </span>
          ))}
        </Field>
      );
    }
    if (f.kind === 'number') {
      return (
        <Field key={f.key} label={label}>
          <CommitInput
            type="number"
            testId={`prop-${f.key}`}
            value={typeof raw === 'number' ? String(raw) : ''}
            onCommit={(v) => {
              const n = Number(v);
              commit(
                setProp(
                  screen,
                  id,
                  f.key,
                  v.trim() === '' || !Number.isFinite(n)
                    ? undefined
                    : f.integer
                      ? Math.round(n)
                      : n,
                ),
              );
            }}
          />
        </Field>
      );
    }
    if (f.kind === 'scalar') {
      const shown = raw === undefined ? '' : String(raw);
      return (
        <Field key={f.key} label={label}>
          <CommitInput
            testId={`prop-${f.key}`}
            value={shown}
            onCommit={(v) => {
              const x = v.trim();
              const parsed: unknown =
                x === ''
                  ? undefined
                  : x === 'true'
                    ? true
                    : x === 'false'
                      ? false
                      : /^-?\d+(\.\d+)?$/.test(x)
                        ? Number(x)
                        : v;
              commit(setProp(screen, id, f.key, parsed));
            }}
          />
        </Field>
      );
    }
    const text = typeof raw === 'string' ? raw : '';
    const bad = f.kind === 'tag' && text !== '' && tags.length > 0 && !known.has(text);
    return (
      <Field key={f.key} label={label}>
        <CommitInput
          testId={`prop-${f.key}`}
          value={text}
          list={f.kind === 'tag' ? 'editor-tags' : undefined}
          invalid={bad}
          onCommit={(v) => commit(setProp(screen, id, f.key, v))}
        />
        {bad && (
          <span className="err">
            {t('unknownTag')}: {text}
          </span>
        )}
      </Field>
    );
  };
  return (
    <>
      <Field label={`${t('id')} — ${tOr(`w_${w.type}`, w.type)}`}>
        <CommitInput
          testId="prop-id"
          value={w.id}
          onCommit={(v) => {
            const next = renameWidget(screen, id, v.trim());
            if (next) {
              commit(next);
              onRenamed(v.trim());
            }
          }}
        />
      </Field>
      <div className="xy">
        {(['x', 'y', 'w', 'h'] as const).map((k) => (
          <Field key={k} label={k}>
            <CommitInput
              type="number"
              testId={`geom-${k}`}
              value={String(Math.round(w[k]))}
              onCommit={(v) => geom(k, v)}
            />
          </Field>
        ))}
      </div>
      {def?.fields.map(field)}
    </>
  );
}
