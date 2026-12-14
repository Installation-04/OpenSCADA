import { useCallback, useEffect, useState } from 'react';
import type { AuditEntry, Role, UserInfo } from '@openscada/protocol';
import { apiJson } from './api';
import { tOr, t } from './i18n';
import { ROLE_LIST } from './session';

const roleName = (r: Role) => tOr(`role_${r}`, r);

export function Users({ onDone, me }: { onDone: () => void; me: string }) {
  const [users, setUsers] = useState<UserInfo[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [form, setForm] = useState({ name: '', password: '', role: 'operator' as Role });

  const load = useCallback(async () => {
    const r = await apiJson<UserInfo[]>('GET', '/api/v1/users');
    if (r.ok) setUsers(r.data);
  }, []);
  useEffect(() => void load(), [load]);

  const act = async (p: Promise<{ ok: boolean; data: { error?: string } }>) => {
    const r = await p;
    setError(r.ok ? undefined : (r.data.error ?? 'Error'));
    await load();
    return r.ok;
  };

  return (
    <section className="page" aria-labelledby="users-title">
      <h2 id="users-title">{t('users')}</h2>
      {error && (
        <p className="err" role="alert" data-testid="users-error">
          {error}
        </p>
      )}
      <table data-testid="users-table">
        <thead>
          <tr>
            <th>{t('username')}</th>
            <th>{t('role')}</th>
            <th>{t('state')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.name} data-testid={`user-${u.name}`}>
              <td>{u.name}</td>
              <td>
                <select
                  value={u.role}
                  aria-label={`${t('role')} ${u.name}`}
                  onChange={(e) =>
                    void act(
                      apiJson('PATCH', `/api/v1/users/${encodeURIComponent(u.name)}`, {
                        role: e.target.value,
                      }),
                    )
                  }
                >
                  {ROLE_LIST.map((r) => (
                    <option key={r} value={r}>
                      {roleName(r)}
                    </option>
                  ))}
                </select>
              </td>
              <td>{u.disabled ? t('disabledLabel') : t('resultOk')}</td>
              <td>
                <button
                  onClick={() => {
                    const pw = window.prompt(
                      `${t('resetPassword')}: ${u.name}\n${t('passwordHint')}`,
                    );
                    if (pw)
                      void act(
                        apiJson('PATCH', `/api/v1/users/${encodeURIComponent(u.name)}`, {
                          password: pw,
                        }),
                      );
                  }}
                >
                  {t('resetPassword')}
                </button>{' '}
                <button
                  onClick={() =>
                    void act(
                      apiJson('PATCH', `/api/v1/users/${encodeURIComponent(u.name)}`, {
                        disabled: !u.disabled,
                      }),
                    )
                  }
                >
                  {u.disabled ? t('enableUser') : t('disableUser')}
                </button>{' '}
                <button
                  disabled={u.name === me}
                  onClick={() =>
                    window.confirm(t('confirmRemoveUser')) &&
                    void act(apiJson('DELETE', `/api/v1/users/${encodeURIComponent(u.name)}`))
                  }
                >
                  {t('remove')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>{t('addUser')}</h3>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void act(apiJson('POST', '/api/v1/users', form)).then(
            (ok) => ok && setForm({ ...form, name: '', password: '' }),
          );
        }}
      >
        <input
          placeholder={t('username')}
          aria-label={t('username')}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          data-testid="new-user-name"
        />
        <input
          type="password"
          autoComplete="new-password"
          placeholder={t('password')}
          aria-label={t('password')}
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
          data-testid="new-user-password"
        />
        <select
          value={form.role}
          aria-label={t('role')}
          onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
          data-testid="new-user-role"
        >
          {ROLE_LIST.map((r) => (
            <option key={r} value={r}>
              {roleName(r)}
            </option>
          ))}
        </select>
        <button type="submit" disabled={!form.name || !form.password} data-testid="new-user-add">
          {t('addUser')}
        </button>
      </form>
      <p>
        <button onClick={onDone}>{t('back')}</button>
      </p>
    </section>
  );
}

export function Audit({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const load = useCallback(async () => {
    const r = await apiJson<AuditEntry[]>('GET', '/api/v1/audit?limit=300');
    if (r.ok) setRows(r.data);
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <section className="page" aria-labelledby="audit-title">
      <h2 id="audit-title">{t('audit')}</h2>
      <p>
        <button onClick={() => void load()}>{t('refresh')}</button>{' '}
        <a href="/api/v1/audit?format=csv">{t('exportAudit')}</a>{' '}
        <button onClick={onDone}>{t('back')}</button>
      </p>
      <table data-testid="audit-table">
        <thead>
          <tr>
            <th>{t('auditTime')}</th>
            <th>{t('auditUser')}</th>
            <th>{t('auditAction')}</th>
            <th>{t('auditTarget')}</th>
            <th>{t('auditResult')}</th>
            <th>{t('auditDetail')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-action={r.action}>
              <td>{new Date(r.time).toLocaleString()}</td>
              <td>{r.user}</td>
              <td>{r.action}</td>
              <td>{r.target ?? ''}</td>
              <td>{r.ok ? t('resultOk') : t('resultFailed')}</td>
              <td>{r.detail ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
