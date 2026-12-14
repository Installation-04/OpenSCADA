/** Describes each widget type for the screen editor: palette entry, defaults and property fields. */
export type FieldKind = 'tag' | 'tags' | 'text' | 'number' | 'scalar';

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  /** Only for `kind: 'number'`. */
  integer?: boolean;
}

export interface WidgetDef {
  type: string;
  label: string;
  w: number;
  h: number;
  props: Record<string, unknown>;
  fields: FieldDef[];
}

export const catalog: WidgetDef[] = [
  {
    type: 'value',
    label: 'Value',
    w: 220,
    h: 64,
    props: {},
    fields: [
      { key: 'tag', label: 'Tag', kind: 'tag' },
      { key: 'label', label: 'Label', kind: 'text' },
      { key: 'unit', label: 'Unit (overrides tag)', kind: 'text' },
      { key: 'decimals', label: 'Decimals', kind: 'number', integer: true },
    ],
  },
  {
    type: 'indicator',
    label: 'Indicator',
    w: 220,
    h: 44,
    props: {},
    fields: [
      { key: 'tag', label: 'Tag', kind: 'tag' },
      { key: 'label', label: 'Label', kind: 'text' },
      { key: 'onText', label: 'Text when on', kind: 'text' },
      { key: 'offText', label: 'Text when off', kind: 'text' },
    ],
  },
  {
    type: 'trend',
    label: 'Trend',
    w: 520,
    h: 240,
    props: { windowSec: 120 },
    fields: [
      { key: 'tags', label: 'Tags', kind: 'tags' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'min', label: 'Axis min', kind: 'number' },
      { key: 'max', label: 'Axis max', kind: 'number' },
      { key: 'windowSec', label: 'Window (s)', kind: 'number', integer: true },
    ],
  },
  {
    type: 'button',
    label: 'Command button',
    w: 180,
    h: 44,
    props: {},
    fields: [
      { key: 'tag', label: 'Tag', kind: 'tag' },
      { key: 'value', label: 'Value to write', kind: 'scalar' },
      { key: 'label', label: 'Label', kind: 'text' },
      { key: 'confirmText', label: 'Confirmation text', kind: 'text' },
    ],
  },
  {
    type: 'setpoint',
    label: 'Setpoint',
    w: 220,
    h: 104,
    props: {},
    fields: [
      { key: 'tag', label: 'Tag', kind: 'tag' },
      { key: 'label', label: 'Label', kind: 'text' },
      { key: 'unit', label: 'Unit (overrides tag)', kind: 'text' },
      { key: 'decimals', label: 'Decimals', kind: 'number', integer: true },
    ],
  },
  {
    type: 'alarmTable',
    label: 'Alarm table',
    w: 640,
    h: 260,
    props: {},
    fields: [],
  },
];

export const catalogByType = new Map(catalog.map((d) => [d.type, d]));
