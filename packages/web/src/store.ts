import type {
  AlarmSnapshot,
  ClientMessage,
  ServerInfo,
  ServerMessage,
  TagInfo,
  TagSnapshot,
  WriteResponse,
} from '@openscada/protocol';
import { apiFetch } from './api';
import { sortAlarms } from './alarms';
import { PROTOCOL_VERSION } from '@openscada/protocol';

export type LinkState = 'connecting' | 'open' | 'closed';
export interface HistoryPoint {
  t: number;
  v: number | null;
}

const HISTORY_MS = 15 * 60_000;

/**
 * Live tag store fed by the server WebSocket. Reconnects automatically and resynchronises
 * from a full snapshot. Keeps a short client-side history for trends; older data comes from
 * the server historian (`/api/v1/history`) for tags that are historized.
 */
export class LiveStore {
  private values = new Map<string, TagSnapshot>();
  private hist = new Map<string, HistoryPoint[]>();
  /** Older points fetched from the server historian, per tag. */
  private serverHist = new Map<string, HistoryPoint[]>();
  private listeners = new Map<string, Set<() => void>>();
  private linkListeners = new Set<() => void>();
  private ws: WebSocket | undefined;
  private attempt = 0;
  private closed = false;
  private pending = new Map<string, (r: WriteResponse) => void>();
  private infos = new Map<string, TagInfo>();
  private infoListeners = new Set<() => void>();
  infoVersion = 0;
  serverInfo: ServerInfo | undefined;
  private alarmMap = new Map<string, AlarmSnapshot>();
  private alarmListeners = new Set<() => void>();
  /** Alarms that are not normal, sorted for display. Replaced (not mutated) on every change. */
  alarmList: AlarmSnapshot[] = [];
  link: LinkState = 'connecting';

  /**
   * `sessionCheck` runs when the socket drops: return false when the session is gone (the app then
   * shows the login) so the store stops reconnecting with a dead cookie.
   */
  constructor(
    private readonly url: string,
    private readonly sessionCheck?: () => Promise<boolean>,
  ) {}

  start(): void {
    this.closed = false;
    this.open();
    void this.loadInfo();
  }

  /** Static tag metadata (units, ranges), fetched once over REST. */
  async loadInfo(): Promise<void> {
    try {
      this.serverInfo = (await (await apiFetch('/api/v1/info')).json()) as ServerInfo;
      const list = (await (await apiFetch('/api/v1/tags')).json()) as TagInfo[];
      this.infos = new Map(list.map((i) => [i.name, i]));
      this.infoVersion++;
      this.infoListeners.forEach((l) => l());
    } catch {
      /* metadata is optional; retried on reload */
    }
  }

  info(name: string): TagInfo | undefined {
    return this.infos.get(name);
  }

  subscribeInfo = (cb: () => void) => {
    this.infoListeners.add(cb);
    return () => this.infoListeners.delete(cb);
  };

  stop(): void {
    this.closed = true;
    this.ws?.close();
  }

  private open(): void {
    this.setLink('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setLink('open');
      this.send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
      this.send({ type: 'subscribe', tags: '*' });
      this.send({ type: 'subscribeAlarms' });
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)) as ServerMessage);
    ws.onclose = () => {
      this.setLink('closed');
      this.markAllBad();
      for (const [, res] of this.pending) res({ ok: false, error: 'Disconnected' });
      this.pending.clear();
      if (!this.closed) {
        const delay = Math.min(10_000, 500 * 2 ** this.attempt++);
        const reconnect = () => setTimeout(() => !this.closed && this.open(), delay);
        if (this.sessionCheck) {
          void this.sessionCheck().then(
            (ok) => (ok ? reconnect() : this.stop()),
            () => reconnect(),
          );
        } else reconnect();
      }
    };
  }

  private send(m: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private onMessage(m: ServerMessage): void {
    if (m.type === 'snapshot' || m.type === 'update') this.apply(m.tags);
    else if (m.type === 'alarmSnapshot') {
      this.alarmMap = new Map(m.alarms.map((a) => [a.name, a]));
      this.alarmsChanged();
    } else if (m.type === 'alarmUpdate') {
      this.alarmMap.set(m.alarm.name, m.alarm);
      this.alarmsChanged();
    } else if (m.type === 'writeResult' || m.type === 'ackResult') {
      const res: WriteResponse = { ok: m.ok };
      if (m.error) res.error = m.error;
      if (m.type === 'writeResult') {
        if (m.confirmRequired) res.confirmRequired = true;
        if (m.confirmToken) res.confirmToken = m.confirmToken;
        if (m.expiresInSec !== undefined) res.expiresInSec = m.expiresInSec;
      }
      this.pending.get(m.id)?.(res);
      this.pending.delete(m.id);
    }
  }

  private apply(tags: TagSnapshot[]): void {
    const now = Date.now();
    for (const s of tags) {
      this.values.set(s.name, s);
      let h = this.hist.get(s.name);
      if (!h) this.hist.set(s.name, (h = []));
      h.push({
        t: now,
        v:
          s.quality === 'good' && typeof s.value === 'number'
            ? s.value
            : s.quality === 'good' && typeof s.value === 'boolean'
              ? Number(s.value)
              : null,
      });
      while (h.length && (h[0] as HistoryPoint).t < now - HISTORY_MS) h.shift();
      this.listeners.get(s.name)?.forEach((l) => l());
    }
  }

  /** On link loss, nothing can be trusted: show bad quality until resynchronised. */
  private markAllBad(): void {
    for (const [name, s] of this.values) {
      this.values.set(name, { ...s, quality: 'bad', subQuality: 'comm_failure' });
      this.listeners.get(name)?.forEach((l) => l());
    }
  }

  private alarmsChanged(): void {
    this.alarmList = sortAlarms(this.alarmMap.values());
    this.alarmListeners.forEach((l) => l());
  }

  subscribeAlarms = (cb: () => void) => {
    this.alarmListeners.add(cb);
    return () => this.alarmListeners.delete(cb);
  };

  ackAlarm(alarm: string, comment?: string): Promise<WriteResponse> {
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.send({ type: 'ackAlarm', id, alarm, ...(comment ? { comment } : {}) });
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false, error: 'Timeout' });
      }, 10_000);
    });
  }

  private setLink(l: LinkState): void {
    this.link = l;
    this.linkListeners.forEach((f) => f());
  }

  get(name: string): TagSnapshot | undefined {
    return this.values.get(name);
  }

  /** Live points, preceded by whatever the server historian knows from before the first live point. */
  history(name: string): readonly HistoryPoint[] {
    const live = this.hist.get(name) ?? [];
    const old = this.serverHist.get(name);
    if (!old || old.length === 0) return live;
    const first = live[0]?.t ?? Infinity;
    return [...old.filter((p) => p.t < first), ...live];
  }

  /** Fetches `windowMs` of history for a historized tag; failures are ignored (live data remains). */
  async loadHistory(name: string, windowMs: number): Promise<void> {
    if (this.infos.get(name)?.history !== true) return;
    try {
      const to = Date.now() + 1;
      const url = `/api/v1/history?tag=${encodeURIComponent(name)}&from=${to - windowMs}&to=${to}&maxPoints=800`;
      const res = await apiFetch(url);
      if (!res.ok) return;
      const body = (await res.json()) as { points: Array<{ t: number; v: number | null }> };
      this.serverHist.set(
        name,
        body.points.map((p) => ({ t: p.t, v: p.v })),
      );
    } catch {
      /* optional */
    }
  }

  subscribeTag = (name: string) => (cb: () => void) => {
    let set = this.listeners.get(name);
    if (!set) this.listeners.set(name, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  };

  subscribeLink = (cb: () => void) => {
    this.linkListeners.add(cb);
    return () => this.linkListeners.delete(cb);
  };

  write(
    tag: string,
    value: boolean | number | string,
    confirmToken?: string,
  ): Promise<WriteResponse> {
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.send({ type: 'write', id, tag, value, ...(confirmToken ? { confirmToken } : {}) });
      setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false, error: 'Timeout' });
      }, 10_000);
    });
  }
}
