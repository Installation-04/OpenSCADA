import type { AlarmEvent, AlarmSnapshot, ConnectionStatus, TagSnapshot } from '@openscada/protocol';
import type { TagValue } from '@openscada/plugin-api';

export interface WriteEvent {
  tag: string;
  value: TagValue;
  actor: string;
  ok: boolean;
  error?: string;
  timestamp: number;
}

export interface EventMap {
  'tag.changed': TagSnapshot;
  'connection.state': ConnectionStatus;
  write: WriteEvent;
  'alarm.changed': AlarmSnapshot;
  'alarm.event': AlarmEvent;
}

type Handler<T> = (payload: T) => void;

/** Minimal typed in-process event bus. A failing handler never breaks the emitter. */
export class EventBus {
  private handlers = new Map<keyof EventMap, Set<Handler<never>>>();

  on<K extends keyof EventMap>(event: K, handler: Handler<EventMap[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(handler as Handler<never>);
    return () => set.delete(handler as Handler<never>);
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    for (const h of this.handlers.get(event) ?? []) {
      try {
        (h as Handler<EventMap[K]>)(payload);
      } catch {
        // handlers are isolated from each other and from the emitter
      }
    }
  }
}
