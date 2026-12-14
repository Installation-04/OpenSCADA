import { definePlugin } from '@openscada/plugin-api';
import { webhookFactory } from './webhook.js';

export * from './webhook.js';

export default definePlugin({
  register(host) {
    host.registerIntegration(webhookFactory);
  },
});
