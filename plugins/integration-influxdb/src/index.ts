import { definePlugin } from '@openscada/plugin-api';
import { influxFactory } from './influx.js';

export * from './line.js';
export * from './influx.js';

export default definePlugin({
  register(host) {
    host.registerIntegration(influxFactory);
  },
});
