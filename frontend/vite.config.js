import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { development } from './dev/site.mjs';

export default defineConfig(({ command, mode }) => {
  const mock = ['mock', 'mock-session', 'mock-retry'].includes(mode);
  const target = process.env.ROADWATCH_SERVER_URL;
  if (command === 'serve' && !mock && !/^http:\/\/(127\.0\.0\.1|localhost):[1-9]\d{0,4}$/.test(target)) {
    throw Error('Set ROADWATCH_SERVER_URL to an explicit http://127.0.0.1:PORT session backend');
  }
  return {
    envDir: false,
    envPrefix: [],
    plugins: [development(mock && mode), react(), tailwindcss()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    server: {
      host: '127.0.0.1',
      cors: false,
      fs: {allow: [fileURLToPath(new URL('.', import.meta.url))]},
      strictPort: true,
      proxy: mock ? undefined : {
        '^/(api|auth)(/|$)': { target, changeOrigin: false, followRedirects: false },
      },
    },
    build: {
      assetsDir: 'swarm-assets',
      rolldownOptions: {
        input: fileURLToPath(new URL('./swarm.html', import.meta.url)),
      },
    },
  };
});
