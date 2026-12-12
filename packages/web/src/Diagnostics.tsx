import { useEffect, useState } from 'react';
import type { ConnectionStatus, StorageStatus } from '@openscada/protocol';
import { apiFetch } from './api';
import { t } from './i18n';

interface IntegrationRow {
  name: string;
  type: string;
  state: string;
  error?: string;
  details?: Record<string, string | number | boolean>;
}

async function getJson<T>(url: string): Promise<T | undefined> {
  try {
    const r = await apiFetch(url);
    return r.ok ? ((await r.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

function details(d?: Record<string, string | number | boolean>): string {
  return d
    ? Object.entries(d)
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join(', ')
    : '';
}

/** Read-only health of connections, integrations and storage; refreshed every 2 seconds. */
export function Diagnostics({ onDone }: { onDone: () => void }) {
  const [connections, setConnections] = useState<ConnectionStatus[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([]);
  const [storage, setStorage] = useState<StorageStatus | undefined>();

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [c, i, s] = await Promise.all([
        getJson<ConnectionStatus[]>('/api/v1/connections'),
        getJson<IntegrationRow[]>('/api/v1/integrations'),
        getJson<StorageStatus>('/api/v1/storage'), // engineers only: absent for other roles
      ]);
      if (!alive) return;
      if (c) setConnections(c);
      if (i) setIntegrations(i);
      setStorage(s);
    };
    void load();
    const id = setInterval(() => void load(), 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return (
    <section className="page" aria-labelledby="diag-title">
      <h2 id="diag-title">{t('diagnostics')}</h2>
      <p>
        <button onClick={onDone}>{t('back')}</button>
      </p>

      <h3>{t('diagConnections')}</h3>
      <table data-testid="diag-connections">
        <thead>
          <tr>
            <th>{t('diagName')}</th>
            <th>{t('diagProtocol')}</th>
            <th>{t('diagState')}</th>
            <th>{t('diagLatency')}</th>
            <th>{t('diagReads')}</th>
            <th>{t('diagErrors')}</th>
            <th>{t('diagReconnects')}</th>
            <th>{t('auditDetail')}</th>
          </tr>
        </thead>
        <tbody>
          {connections.map((c) => (
            <tr key={c.name} data-state={c.state}>
              <td>{c.name}</td>
              <td>{c.protocol}</td>
              <td>{c.state}</td>
              <td>{c.lastLatencyMs !== undefined ? `${c.lastLatencyMs} ms` : ''}</td>
              <td>{c.reads}</td>
              <td>{c.errors}</td>
              <td>{c.reconnects}</td>
              <td>{[c.lastError, details(c.details)].filter(Boolean).join(' · ')}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>{t('diagIntegrations')}</h3>
      <table data-testid="diag-integrations">
        <thead>
          <tr>
            <th>{t('diagName')}</th>
            <th>{t('diagType')}</th>
            <th>{t('diagState')}</th>
            <th>{t('auditDetail')}</th>
          </tr>
        </thead>
        <tbody>
          {integrations.length === 0 && (
            <tr>
              <td colSpan={4}>{t('diagNone')}</td>
            </tr>
          )}
          {integrations.map((i) => (
            <tr key={i.name} data-state={i.state}>
              <td>{i.name}</td>
              <td>{i.type}</td>
              <td>{i.state}</td>
              <td>{[i.error, details(i.details)].filter(Boolean).join(' · ')}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {storage && (
        <>
          <h3>{t('diagStorage')}</h3>
          <table data-testid="diag-storage">
            <tbody>
              <tr>
                <th>{t('diagDriver')}</th>
                <td>{storage.driver}</td>
              </tr>
              {storage.sizeBytes !== undefined && (
                <tr>
                  <th>{t('diagSize')}</th>
                  <td>{(storage.sizeBytes / 1024 / 1024).toFixed(1)} MiB</td>
                </tr>
              )}
              {storage.historyRows !== undefined && (
                <tr>
                  <th>{t('diagHistoryRows')}</th>
                  <td>{storage.historyRows}</td>
                </tr>
              )}
              {storage.journalRows !== undefined && (
                <tr>
                  <th>{t('diagJournalRows')}</th>
                  <td>{storage.journalRows}</td>
                </tr>
              )}
              <tr>
                <th>{t('diagQueued')}</th>
                <td>{storage.queued}</td>
              </tr>
              <tr>
                <th>{t('diagDropped')}</th>
                <td>{storage.dropped}</td>
              </tr>
              {storage.lastError && (
                <tr>
                  <th>{t('diagLastError')}</th>
                  <td>{storage.lastError}</td>
                </tr>
              )}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
