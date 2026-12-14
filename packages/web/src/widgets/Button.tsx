import { useState } from 'react';
import { presentation } from '../format';
import { useStore, useTag, useTagInfo } from '../hooks';
import { t } from '../i18n';
import { useSession } from '../session';
import { sendCommand } from '../writeFlow';
import type { WidgetProps } from './types';

/** Writes a fixed value to a tag. Critical tags are confirmed by the server before executing. */
export function Button({ props }: WidgetProps) {
  const tag = props.tag as string | undefined;
  const value = props.value as boolean | number | string | undefined;
  const label = (props.label as string | undefined) ?? tag ?? '';
  const store = useStore();
  const session = useSession();
  const snap = useTag(tag);
  const info = useTagInfo(tag);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const state = presentation(snap);
  const active = state === 'ok' && snap?.value === value;
  const needed = info?.writeRole ?? 'operator';
  const allowed = session.can(needed);

  const run = async () => {
    if (!tag || value === undefined) return;
    setBusy(true);
    setError(undefined);
    const text = (props.confirmText as string | undefined) ?? `${label} → ${String(value)}`;
    const r = await sendCommand(store, tag, value, text);
    setBusy(false);
    if (!r.ok && !r.cancelled) setError(r.error ?? 'Write failed');
  };

  return (
    <div className="w-button" data-testid={`button-${tag}-${String(value)}`}>
      <button
        onClick={() => void run()}
        disabled={!tag || value === undefined || busy || !allowed || info?.access === 'read'}
        title={allowed ? undefined : t('notAllowed')}
        aria-pressed={active}
        className={active ? 'active' : undefined}
      >
        {label}
        {active ? ' ●' : ''}
      </button>
      {error && (
        <span className="err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
