import { useState } from 'react';
import { formatValue, presentation } from '../format';
import { useStore, useTag, useTagInfo } from '../hooks';
import { t } from '../i18n';
import { useSession } from '../session';
import { sendCommand } from '../writeFlow';
import type { WidgetProps } from './types';

/** Shows a value and lets an authorised operator enter a new one (range-checked by the server). */
export function Setpoint({ props }: WidgetProps) {
  const tag = props.tag as string | undefined;
  const store = useStore();
  const session = useSession();
  const snap = useTag(tag);
  const info = useTagInfo(tag);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const state = presentation(snap);
  const unit = (props.unit as string | undefined) ?? info?.unit ?? '';
  const allowed = session.can(info?.writeRole ?? 'operator') && info?.access !== 'read';

  const send = async () => {
    if (!tag) return;
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n)) return setError(t('invalidNumber'));
    setBusy(true);
    setError(undefined);
    const r = await sendCommand(
      store,
      tag,
      n,
      `${(props.label as string | undefined) ?? tag} = ${n}${unit ? ' ' + unit : ''}`,
    );
    setBusy(false);
    if (r.ok) setText('');
    else if (!r.cancelled) setError(r.error ?? 'Write failed');
  };

  return (
    <div className={`w-value w-setpoint q-${state}`}>
      <div className="w-label">{(props.label as string | undefined) ?? tag}</div>
      <div className="w-reading" data-testid={`setpoint-reading-${tag}`}>
        <span className="num">{formatValue(snap, props.decimals as number | undefined)}</span>
        {state !== 'bad' && unit ? <span className="unit"> {unit}</span> : null}
      </div>
      <form
        className="w-entry"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          type="text"
          inputMode="decimal"
          value={text}
          disabled={!allowed || busy}
          onChange={(e) => setText(e.target.value)}
          aria-label={(props.label as string | undefined) ?? tag}
          data-testid={`setpoint-input-${tag}`}
        />
        <button
          type="submit"
          disabled={!allowed || busy || text.trim() === ''}
          title={allowed ? undefined : t('notAllowed')}
          data-testid={`setpoint-write-${tag}`}
        >
          {t('writeBtn')}
        </button>
      </form>
      {error && (
        <div className="err" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
