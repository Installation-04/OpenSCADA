import type { WriteResponse } from '@openscada/protocol';
import { t } from './i18n';
import type { LiveStore } from './store';

/**
 * Sends a command. When the server answers that the tag is a critical command it asks the operator
 * to confirm and then repeats the request with the server-issued token; the server, not the
 * browser, decides whether confirmation is needed.
 */
export async function sendCommand(
  store: LiveStore,
  tag: string,
  value: boolean | number | string,
  describe: string,
  ask: (message: string) => boolean = (m) => window.confirm(m),
): Promise<WriteResponse & { cancelled?: boolean }> {
  const first = await store.write(tag, value);
  if (!first.confirmRequired || !first.confirmToken) return first;
  const msg = t('confirmCommand').replace('{what}', describe);
  if (!ask(msg)) return { ok: false, cancelled: true };
  return store.write(tag, value, first.confirmToken);
}
