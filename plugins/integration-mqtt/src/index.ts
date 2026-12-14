import { definePlugin } from '@openscada/plugin-api';
import { homeAssistantFactory } from './homeassistant.js';
import { publishFactory } from './publish.js';

export * from './link.js';
export * from './util.js';
export * from './publish.js';
export * from './homeassistant.js';

export default definePlugin({
  register(host) {
    host.registerIntegration(publishFactory);
    host.registerIntegration(homeAssistantFactory);
  },
});
