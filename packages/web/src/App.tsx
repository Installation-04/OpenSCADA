import { useCallback, useEffect, useState } from 'react';
import { PRIORITY_ICON, PRIORITY_ORDER, countByPriority } from './alarms';
import { Editor } from './editor/Editor';
import { apiFetch } from './api';
import { Account, Users, Audit } from './views';
import { Diagnostics } from './Diagnostics';
import { useAlarms, useLink } from './hooks';
import { Login } from './Login';
import { useSession } from './session';
import { t, tOr } from './i18n';
import { ScreenView } from './ScreenView';

interface ScreenRef {
  name: string;
  title: string;
}

function param(name: string): string | null {
  return new URLSearchParams(location.search).get(name);
}

export function App() {
  const link = useLink();
  const alarms = useAlarms();
  const counts = countByPriority(alarms);
  const [screens, setScreens] = useState<ScreenRef[] | undefined>();
  const [current, setCurrent] = useState<string | undefined>(param('screen') ?? undefined);
  const [theme, setTheme] = useState<'light' | 'dark'>(
    (param('theme') as 'light' | 'dark' | null) ??
      (localStorage.getItem('openscada.theme') as 'light' | 'dark' | null) ??
      'light',
  );
  const kiosk = param('kiosk') === '1';
  const session = useSession();
  const canEdit = session.can('engineer');
  const [editing, setEditing] = useState(param('edit') === '1' && !kiosk && canEdit);
  const [view, setView] = useState<
    'screen' | 'password' | 'users' | 'audit' | 'diagnostics' | 'login'
  >('screen');
  const local = session.info.auth.mode === 'local';
  const user = session.me.authenticated ? session.me.user : undefined;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('openscada.theme', theme);
  }, [theme]);

  const reload = useCallback(() => {
    apiFetch('/api/v1/screens')
      .then((r) => r.json() as Promise<ScreenRef[]>)
      .then((list) => {
        setScreens(list);
        setCurrent((c) => (c && list.some((s) => s.name === c) ? c : list[0]?.name));
      })
      .catch(() => setScreens([]));
  }, []);
  useEffect(reload, [reload]);

  const linkText =
    link === 'open' ? t('connected') : link === 'connecting' ? t('connecting') : t('disconnected');

  return (
    <div className={`app${kiosk ? ' kiosk' : ''}`}>
      {!kiosk && (
        <header>
          <strong className="brand">OpenSCADA</strong>
          {!editing && screens && screens.length > 0 && (
            <label>
              {t('screen')}{' '}
              <select value={current} onChange={(e) => setCurrent(e.target.value)}>
                {screens.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span className="spacer" />
          {!editing && (
            <button onClick={() => setView('diagnostics')} data-testid="menu-diagnostics">
              {t('diagnostics')}
            </button>
          )}
          {!editing && canEdit && view === 'screen' && (
            <button onClick={() => setEditing(true)} data-testid="edit-button">
              ✎ {t('edit')}
            </button>
          )}
          {local && user && (
            <>
              <span className="whoami" data-testid="whoami">
                {user.name} · {tOr(`role_${user.role}`, user.role)}
              </span>
              {session.can('admin') && (
                <>
                  <button onClick={() => setView('users')} data-testid="menu-users">
                    {t('users')}
                  </button>
                  <button onClick={() => setView('audit')} data-testid="menu-audit">
                    {t('audit')}
                  </button>
                </>
              )}
              <button onClick={() => setView('password')} data-testid="menu-password">
                {t('changePassword')}
              </button>
              <button onClick={() => void session.logout()} data-testid="logout">
                {t('signOut')}
              </button>
            </>
          )}
          {local && !user && (
            <button onClick={() => setView('login')} data-testid="menu-login">
              {t('signIn')}
            </button>
          )}
          <span className="banner" data-testid="alarm-banner" aria-live="polite">
            {PRIORITY_ORDER.filter((p) => counts[p]).map((p) => (
              <span key={p} className={`badge p-${p}`} title={t(p)}>
                {PRIORITY_ICON[p]} {counts[p]}
              </span>
            ))}
          </span>
          <button
            onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
            aria-label={t('theme')}
          >
            {theme === 'light' ? t('dark') : t('light')}
          </button>
          <span className={`link link-${link}`} role="status" data-testid="link">
            {linkText}
          </span>
        </header>
      )}
      <main>
        {view === 'login' ? (
          <Login onLoggedIn={() => location.reload()} />
        ) : view === 'password' ? (
          <Account onDone={() => setView('screen')} />
        ) : view === 'users' ? (
          <Users me={user?.name ?? ''} onDone={() => setView('screen')} />
        ) : view === 'audit' ? (
          <Audit onDone={() => setView('screen')} />
        ) : view === 'diagnostics' ? (
          <Diagnostics onDone={() => setView('screen')} />
        ) : editing ? (
          <Editor
            initial={current}
            writesEnabled={canEdit}
            onChanged={reload}
            onExit={(name) => {
              if (name) setCurrent(name);
              setEditing(false);
              reload();
            }}
          />
        ) : (
          <>
            {screens?.length === 0 && <p className="msg">{t('noScreens')}</p>}
            {current && <ScreenView name={current} />}
          </>
        )}
      </main>
    </div>
  );
}
