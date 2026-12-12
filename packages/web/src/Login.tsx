import { useEffect, useState, type FormEvent } from 'react';
import { apiJson } from './api';
import { t } from './i18n';

export function Login({
  onLoggedIn,
  notice,
}: {
  onLoggedIn: () => void;
  notice?: string | undefined;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [redirects, setRedirects] = useState<Array<{ name: string; label: string }>>([]);

  // Buttons for identity providers that log in at the provider (OpenID Connect).
  useEffect(() => {
    void apiJson<Array<{ name: string; kind: string; label: string }>>(
      'GET',
      '/api/v1/auth/providers',
    )
      .then((r) => {
        if (r.ok && Array.isArray(r.data))
          setRedirects(r.data.filter((p) => p.kind === 'redirect'));
      })
      .catch(() => undefined);
    // the provider sends the browser back here with ?login=failed|noaccess|unavailable
    const q = new URLSearchParams(location.search).get('login');
    if (q) {
      setError(
        q === 'noaccess'
          ? t('loginNoAccess')
          : q === 'unavailable'
            ? t('loginUnavailable')
            : t('loginError'),
      );
      history.replaceState(null, '', location.pathname);
    }
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await apiJson<{ error?: string }>('POST', '/api/v1/auth/login', {
        username,
        password,
      });
      if (r.ok) {
        setPassword('');
        onLoggedIn();
      } else
        setError(
          r.status === 429
            ? t('loginLocked')
            : r.status === 401
              ? t('loginFailed')
              : r.status === 403
                ? t('loginNoAccess')
                : r.status === 503
                  ? t('loginUnavailable')
                  : t('loginError'),
        );
    } catch {
      setError(t('loginError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form onSubmit={(e) => void submit(e)} aria-labelledby="login-title">
        <h1 id="login-title">OpenSCADA</h1>
        {notice && <p className="notice">{notice}</p>}
        <label>
          {t('username')}
          <input
            autoFocus
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            maxLength={64}
            data-testid="login-user"
          />
        </label>
        <label>
          {t('password')}
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            maxLength={256}
            data-testid="login-password"
          />
        </label>
        {error && (
          <p className="err" role="alert" data-testid="login-error">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy || !username || !password} data-testid="login-submit">
          {t('signIn')}
        </button>
        {redirects.map((r) => (
          <a
            key={r.name}
            className="button"
            href={`/api/v1/auth/oidc/${encodeURIComponent(r.name)}/login`}
            data-testid={`login-provider-${r.name}`}
          >
            {t('signInWith')} {r.label}
          </a>
        ))}
      </form>
    </main>
  );
}
