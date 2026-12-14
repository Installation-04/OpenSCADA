import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AuthMe, ServerInfo } from '@openscada/protocol';
import { App } from './App';
import { UNAUTHORIZED_EVENT, apiJson } from './api';
import { StoreContext } from './hooks';
import { t } from './i18n';
import { Login } from './Login';
import { SessionContext, roleAtLeast, type Session } from './session';
import { LiveStore } from './store';
import './styles.css';

type Phase =
  | { kind: 'loading' }
  | { kind: 'login'; notice?: string }
  | { kind: 'app'; info: ServerInfo; me: AuthMe; store: LiveStore };

const wsUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/v1`;

async function probe(): Promise<{ info: ServerInfo; me: AuthMe } | undefined> {
  try {
    const info = await apiJson<ServerInfo>('GET', '/api/v1/info');
    const me = await apiJson<AuthMe>('GET', '/api/v1/auth/me');
    return info.ok && me.ok ? { info: info.data, me: me.data } : undefined;
  } catch {
    return undefined;
  }
}

/** Without a session the server answers 401 to everything but these: the login is shown. */
const needsLogin = (info: ServerInfo, me: AuthMe) =>
  info.auth.mode === 'local' && !me.authenticated && !info.auth.allowAnonymousRead;

function Root() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const losing = useRef(false);

  const enter = useCallback(async (notice?: string) => {
    const p = await probe();
    if (!p) {
      // server unreachable: retry shortly
      setPhase({ kind: 'loading' });
      setTimeout(() => void enter(notice), 1500);
      return;
    }
    if (needsLogin(p.info, p.me)) {
      setPhase(notice ? { kind: 'login', notice } : { kind: 'login' });
      return;
    }
    const store = new LiveStore(wsUrl(), async () => {
      const q = await probe();
      if (q && needsLogin(q.info, q.me)) {
        void enter(t('sessionEnded'));
        return false;
      }
      return true;
    });
    store.start();
    setPhase({ kind: 'app', info: p.info, me: p.me, store });
  }, []);

  useEffect(() => void enter(), [enter]);

  // any 401 from the API means the session is gone
  useEffect(() => {
    const onLost = () => {
      const cur = phaseRef.current;
      if (cur.kind !== 'app' || cur.info.auth.mode !== 'local' || losing.current) return;
      losing.current = true;
      cur.store.stop();
      void enter(t('sessionEnded')).finally(() => (losing.current = false));
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onLost);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onLost);
  }, [enter]);

  const app = phase.kind === 'app' ? phase : undefined;
  const session = useMemo<Session | null>(
    () =>
      app
        ? {
            info: app.info,
            me: app.me,
            can: (role) => roleAtLeast(app.me.user?.role, role),
            async logout() {
              app.store.stop();
              await apiJson('POST', '/api/v1/auth/logout', {});
              void enter();
            },
            async refresh() {
              const p = await probe();
              if (p)
                setPhase((cur) => (cur.kind === 'app' ? { ...cur, info: p.info, me: p.me } : cur));
            },
          }
        : null,
    [app, enter],
  );

  if (phase.kind === 'loading') return <p className="msg">{t('loading')}</p>;
  if (phase.kind === 'login')
    return <Login notice={phase.notice} onLoggedIn={() => void enter()} />;
  return (
    <StoreContext.Provider value={phase.store}>
      <SessionContext.Provider value={session}>
        <App />
      </SessionContext.Provider>
    </StoreContext.Provider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
