import { definePlugin } from '@openscada/plugin-api';
import { kafkaFactory } from './kafka.js';

export * from './kafka.js';

export default definePlugin({
  register(host) {
    host.registerIntegration(kafkaFactory);
  },
});
