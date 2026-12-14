import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, API and WebSocket calls go to a locally running server.
const target = process.env.OPENSCADA_SERVER ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', sourcemap: true },
  server: {
    proxy: {
      '/api': target,
      '/healthz': target,
      '/ws': { target, ws: true },
    },
  },
});
