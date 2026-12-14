import { useState, type FormEvent } from 'react';
import { apiJson } from './api';
import { t } from './i18n';
import { useSession } from './session';

export function ChangePassword({ onDone }: { onDone: () => void }) {
  const session = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setMsg({ ok: false, text: t('passwordsDiffer') });
    const r = await apiJson<{ error?: string }>('POST', '/api/v1/auth/password', { current, next });
    if (r.ok) {
      setMsg({ ok: true, text: t('passwordChanged') });
      setCurrent('');
      setNext('');
      setAgain('');
      await session.refresh();
    } else setMsg({ ok: false, text: r.data.error ?? t('loginError') });
  };

  return (
    <section className="page" aria-labelledby="pw-title">
      <h2 id="pw-title">{t('changePassword')}</h2>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <label>
          {t('currentPassword')}
          <input
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            data-testid="pw-current"
          />
        </label>
        <label>
          {t('newPassword')}
          <input
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            data-testid="pw-new"
          />
        </label>
        <label>
          {t('repeatPassword')}
          <input
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            data-testid="pw-again"
          />
        </label>
        <small>{t('passwordHint')}</small>
        {msg && (
          <p className={msg.ok ? 'ok' : 'err'} role="status" data-testid="pw-msg">
            {msg.text}
          </p>
        )}
        <div>
          <button type="submit" disabled={!current || !next}>
            {t('changePassword')}
          </button>{' '}
          <button type="button" onClick={onDone}>
            {t('back')}
          </button>
        </div>
      </form>
    </section>
  );
}
