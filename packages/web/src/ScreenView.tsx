import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Screen } from '@openscada/protocol';
import { apiFetch } from './api';
import { t } from './i18n';
import { widgets } from './widgets';

export function ScreenView({ name }: { name: string }) {
  const [screen, setScreen] = useState<Screen | 'missing' | undefined>();
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    let cancelled = false;
    setScreen(undefined);
    apiFetch(`/api/v1/screens/${encodeURIComponent(name)}`)
      .then(async (r): Promise<Screen | 'missing'> =>
        r.ok ? ((await r.json()) as Screen) : 'missing',
      )
      .then((s) => !cancelled && setScreen(s))
      .catch(() => !cancelled && setScreen('missing'));
    return () => {
      cancelled = true;
    };
  }, [name]);

  // Scale the fixed-size canvas to fit the available area (responsive + kiosk).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !screen || screen === 'missing') return;
    const fit = () =>
      setScale(Math.min(el.clientWidth / screen.width, el.clientHeight / screen.height));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [screen]);

  if (screen === undefined) return <p className="msg">{t('loading')}</p>;
  if (screen === 'missing') return <p className="msg">{t('notFound')}</p>;

  return (
    <div className="screen-box" ref={box}>
      <div
        className="screen"
        style={{ width: screen.width, height: screen.height, transform: `scale(${scale})` }}
        data-testid="screen"
      >
        {screen.widgets.map((w) => {
          const Comp = widgets[w.type];
          return (
            <div
              key={w.id}
              className="widget"
              style={{ left: w.x, top: w.y, width: w.w, height: w.h }}
            >
              {Comp ? (
                <Comp props={w.props ?? {}} width={w.w} height={w.h} />
              ) : (
                <div className="w-unknown">? {w.type}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
