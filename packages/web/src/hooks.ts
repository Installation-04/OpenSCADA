import { createContext, useContext, useSyncExternalStore } from 'react';
import type { TagInfo, TagSnapshot } from '@openscada/protocol';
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
