import { useEffect, useState } from 'react';
import { useStore } from '../hooks';
import type { HistoryPoint } from '../store';
import type { WidgetProps } from './types';

const DASHES = ['', '6 3', '2 3', '10 3 2 3'];

/** Builds polyline segments from history, breaking the line wherever data was not good. */
export function segments(
  points: readonly HistoryPoint[],
  from: number,
  now: number,
): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  let last: HistoryPoint | undefined;
  const flush = () => {
    if (cur.length > 1) out.push(cur);
    cur = [];
  };
  for (const p of points) {
    if (p.t < from) {
      last = p; // keep the last point before the window as the starting level
      continue;
    }
    if (last && cur.length === 0 && last.v !== null) cur.push([from, last.v]);
    last = undefined;
    if (p.v === null) {
      flush();
      continue;
    }
    // step plot: hold previous level until this change
    const prev = cur[cur.length - 1];
    if (prev) cur.push([p.t, prev[1]]);
    cur.push([p.t, p.v]);
  }
  if (last && cur.length === 0 && last.v !== null) cur.push([from, last.v]);
  const tail = cur[cur.length - 1];
  if (tail) cur.push([now, tail[1]]);
  flush();
  return out;
}

export function Trend({ props, width, height }: WidgetProps) {
  const store = useStore();
  const tags = (props.tags as string[] | undefined) ?? [];
  const windowMs = ((props.windowSec as number | undefined) ?? 120) * 1000;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // Older data comes from the server historian; the live buffer covers the most recent minutes.
  const tagKey = tags.join('\u0000');
  const infoVersion = store.infoVersion;
  useEffect(() => {
    const load = () => tags.forEach((n) => void store.loadHistory(n, windowMs));
    load();
    const id = setInterval(load, Math.max(15_000, windowMs / 40));
    return () => clearInterval(id);
  }, [store, tagKey, windowMs, infoVersion]);

  const from = now - windowMs;
  const data = tags.map((n) => segments(store.history(n), from, now));
  const flatY = data.flatMap((segs) => segs.flatMap((s) => s.map((p) => p[1])));
  const lo = (props.min as number | undefined) ?? (flatY.length ? Math.min(...flatY) : 0);
  let hi = (props.max as number | undefined) ?? (flatY.length ? Math.max(...flatY) : 1);
  if (hi === lo) hi = lo + 1;

  const padL = 44,
    padR = 10,
    padT = 28,
    padB = 24;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const x = (t: number) => padL + ((t - from) / windowMs) * w;
  const y = (v: number) => padT + h - ((v - lo) / (hi - lo)) * h;
  const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));

  return (
    <svg
      className="w-trend"
      width={width}
      height={height}
      role="img"
      aria-label={(props.title as string | undefined) ?? 'Trend'}
      data-testid="trend"
    >
      <rect x={padL} y={padT} width={w} height={h} className="plot" />
      {[0, 0.25, 0.5, 0.75, 1].map((f) => (
        <g key={f}>
          <line x1={padL} x2={padL + w} y1={padT + h * f} y2={padT + h * f} className="grid" />
          <text x={padL - 6} y={padT + h * f + 4} textAnchor="end" className="axis">
            {fmt(hi - (hi - lo) * f)}
          </text>
        </g>
      ))}
      <text x={padL} y={padB - 8} className="title">
        {props.title as string | undefined}
      </text>
      <text x={padL} y={height - 6} className="axis">
        -
        {windowMs >= 3_600_000
          ? `${+(windowMs / 3_600_000).toFixed(1)} h`
          : windowMs >= 120_000
            ? `${Math.round(windowMs / 60_000)} min`
            : `${Math.round(windowMs / 1000)} s`}
      </text>
      <text x={padL + w} y={height - 6} textAnchor="end" className="axis">
        now
      </text>
      {data.map((segs, i) =>
        segs.map((s, j) => (
          <polyline
            key={`${i}-${j}`}
            className="series"
            strokeDasharray={DASHES[i % DASHES.length]}
            points={s
              .map(([t, v]) => `${x(t).toFixed(1)},${y(Math.min(hi, Math.max(lo, v))).toFixed(1)}`)
              .join(' ')}
          />
        )),
      )}
      <g className="legend">
        {tags.map((n, i) => {
          const ly = padT - 14;
          const lx = padL + w - 8 - (tags.length - i) * 150;
          return (
            <g key={n} transform={`translate(${lx},${ly})`}>
              <line
                x1={0}
                x2={22}
                y1={-4}
                y2={-4}
                className="series"
                strokeDasharray={DASHES[i % DASHES.length]}
              />
              <text x={28} y={0} className="axis">
                {n}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
