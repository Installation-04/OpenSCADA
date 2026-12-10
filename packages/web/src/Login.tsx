import { useState, type FormEvent } from 'react';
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
      </form>
    </main>
  );
}
