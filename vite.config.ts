import { defineConfig } from 'vite';

// The top 5 and the parties live in the worker. To use them in development, run
// `npx wrangler dev --port 8790` next to `npm run dev`.
const worker = 'http://127.0.0.1:8790';

export default defineConfig({
  base: './', // works from a domain root or from a subfolder
  server: { proxy: { '/api': { target: worker, ws: true, changeOrigin: true, headers: { origin: worker } } } },
  build: { target: 'es2021', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
