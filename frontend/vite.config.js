import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { development } from './dev/site.mjs';

async function checkSessionBackend(target) {
  const address = /^http:\/\/(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(target);
  if (!address || Number(address[2]) > 65535) {
    throw Error('Set ROADWATCH_SERVER_URL to an explicit http://127.0.0.1:PORT session backend');
  }
  let capabilities;
  try {
    const response = await fetch(target + '/api/runtime/capabilities', {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) capabilities = await response.json();
  } catch (error) {
    throw Error('Cannot read development backend capabilities from ROADWATCH_SERVER_URL', {cause: error});
  }
  if (capabilities?.authentication?.mode !== 'session') {
    throw Error('ROADWATCH_SERVER_URL must point to a RoadWatch backend using session authentication');
  }
}

export default defineConfig(async ({ command, mode }) => {
  const mock = ['mock', 'mock-session', 'mock-retry'].includes(mode);
  const target = process.env.ROADWATCH_SERVER_URL;
  if (command === 'serve' && !mock) await checkSessionBackend(target);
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
