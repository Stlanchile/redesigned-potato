import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const roadwatchServer = process.env.ROADWATCH_SERVER_URL ?? 'http://127.0.0.1:8765';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': roadwatchServer,
      '/assets': roadwatchServer,
      '/index.html': roadwatchServer,
    },
  },
  build: {
    assetsDir: 'swarm-assets',
    rolldownOptions: {
      input: fileURLToPath(new URL('./swarm.html', import.meta.url)),
    },
  },
});
