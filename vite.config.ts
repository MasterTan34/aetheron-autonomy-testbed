import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

// Standalone build for the Aetheron adaptive test-environment & UAV autonomy suite.
// No router, no API server and no Tailwind, so it can be built and hosted on its own.
// Serve testbed.html at / so the standalone tool does not load the FlightGrid index.html.
function testbedEntry() {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url === '/') req.url = '/testbed.html';
    next();
  };
  return {
    name: 'testbed-entry',
    configureServer(server: { middlewares: { use: (fn: typeof rewrite) => void } }) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server: { middlewares: { use: (fn: typeof rewrite) => void } }) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  plugins: [testbedEntry(), react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5198,
  },
  preview: {
    host: '127.0.0.1',
    port: 5198,
  },
  build: {
    outDir: 'dist-testbed',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        testbed: fileURLToPath(new URL('./testbed.html', import.meta.url)),
      },
    },
  },
});
