import { useState } from 'react';
import { PRIORITY_ICON, needsAck } from '../alarms';
import { useAlarms, useLink, useStore, useWritesEnabled } from '../hooks';
import { t } from '../i18n';
import type { WidgetProps } from './types';

const time = (ms: number | undefined) =>
  ms === undefined ? '' : new Date(ms).toLocaleTimeString();

/** Alarm summary: unacknowledged first, then by priority. Colour is paired with shape and text. */
export function AlarmTable({ width, height }: WidgetProps) {
  const store = useStore();
  const alarms = useAlarms();
  const link = useLink();
  const canAck = useWritesEnabled();
  const [error, setError] = useState<string | undefined>();

  const ack = async (name?: string) => {
    setError(undefined);
    if (name) {
      const r = await store.ackAlarm(name);
      if (!r.ok) setError(`${t('ackFailed')}: ${r.error ?? ''}`);
    } else {
      for (const a of alarms.filter((x) => needsAck(x.state))) await store.ackAlarm(a.name);
    }
  };

  return (
    <div className="w-alarms" style={{ width, height }} data-testid="alarm-table">
      <div className="toolbar">
        <strong>{t('alarms')}</strong>
        {link !== 'open' && <span className="warn">{t('alarmsOutdated')}</span>}
        {error && <span className="warn">{error}</span>}
        <span className="spacer" />
        {canAck && (
          <button
            onClick={() => ack()}
            disabled={!alarms.some((a) => needsAck(a.state))}
            data-testid="ack-all"
          >
            {t('ackAll')}
          </button>
        )}
        <a href="/api/v1/alarms/journal?format=csv" download>
          {t('exportCsv')}
        </a>
      </div>
      <div className="scroll">
        {alarms.length === 0 ? (
          <p className="msg">{t('noAlarms')}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>{t('time')}</th>
                <th>{t('alarm')}</th>
                <th>{t('value')}</th>
                <th>{t('state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {alarms.map((a) => (
                <tr
                  key={a.name}
                  className={`state-${a.state}`}
                  data-testid={`alarm-${a.name}`}
                  data-state={a.state}
                >
                  <td>{time(a.activatedAt)}</td>
                  <td>
                    <span className={`badge p-${a.priority}`} title={t(a.priority)}>
                      {PRIORITY_ICON[a.priority]} {t(a.priority)}
                    </span>{' '}
                    {a.firstOut && <span className="first-out">{t('firstOut')}</span>}{' '}
                    <span className="name">{a.description ?? a.name}</span>
                  </td>
                  <td>
                    {a.value === undefined
                      ? ''
                      : typeof a.value === 'number'
                        ? Number(a.value.toFixed(2))
                        : String(a.value)}
                    {a.limit !== undefined ? ` / ${a.limit}` : ''}
                  </td>
                  <td>{t(a.state)}</td>
                  <td>
                    {canAck && needsAck(a.state) && (
                      <button onClick={() => ack(a.name)} data-testid={`ack-${a.name}`}>
                        {t('ack')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
