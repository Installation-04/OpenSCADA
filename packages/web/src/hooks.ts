import { createContext, useContext, useSyncExternalStore } from 'react';
import type { AlarmSnapshot, TagInfo, TagSnapshot } from '@openscada/protocol';
import { worstAlarm } from './alarms';
import { useSession } from './session';
import type { LiveStore, LinkState } from './store';

export const StoreContext = createContext<LiveStore | null>(null);

export function useStore(): LiveStore {
  const s = useContext(StoreContext);
  if (!s) throw new Error('LiveStore missing');
  return s;
}

export function useTag(name: string | undefined): TagSnapshot | undefined {
  const store = useStore();
  return useSyncExternalStore(name ? store.subscribeTag(name) : () => () => {}, () =>
    name ? store.get(name) : undefined,
  );
}

export function useLink(): LinkState {
  const store = useStore();
  return useSyncExternalStore(store.subscribeLink, () => store.link);
}

export function useTagInfo(name: string | undefined): TagInfo | undefined {
  const store = useStore();
  useSyncExternalStore(store.subscribeInfo, () => store.infoVersion);
  return name ? store.info(name) : undefined;
}

export function useAlarms(): AlarmSnapshot[] {
  const store = useStore();
  return useSyncExternalStore(store.subscribeAlarms, () => store.alarmList);
}

export function useTagAlarm(tag: string | undefined): AlarmSnapshot | undefined {
  const alarms = useAlarms();
  return tag ? worstAlarm(alarms, tag) : undefined;
}

/** True when the current user may acknowledge alarms and write (operator or above). */
export function useWritesEnabled(): boolean {
  return useSession().can('operator');
}
