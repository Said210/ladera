import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

// The top 5 and the parties live in the worker. To use them in development, run
// `npx wrangler dev --port 8790` next to `npm run dev`.
const worker = 'http://127.0.0.1:8790';

/** Writes dist/sw.js: src/sw.js, plus the list of files that the game needs to open without internet. */
const offline = (): Plugin => ({
  name: 'offline',
  apply: 'build',
  writeBundle: {
    order: 'post',
    sequential: true,
    handler({ dir }, bundle) {
      const source = readFileSync('src/sw.js', 'utf8');
      const files = (readdirSync(dir!, { recursive: true }) as string[])
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => file !== 'sw.js' && /\.(html|js|css|woff2|svg|png|webmanifest)$/.test(file)) // not what only other sites read
        .sort();
      const hash = createHash('sha256').update(source);
      for (const file of files) hash.update(file).update(readFileSync(join(dir!, file)));
      const entry = Object.values(bundle).find((chunk) => chunk.type === 'chunk' && chunk.isEntry)!.fileName;
      const facts = {
        VERSION: hash.digest('hex').slice(0, 12),
        ENTRY: entry,
        FILES: files.map((file) => (file === 'index.html' ? './' : file)),
      };
      const head = Object.entries(facts).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};\n`).join('');
      writeFileSync(join(dir!, 'sw.js'), head + source);
    },
  },
});

export default defineConfig({
  base: './', // works from a domain root or from a subfolder
  plugins: [offline()],
  server: { proxy: { '/api': { target: worker, ws: true, changeOrigin: true, headers: { origin: worker } } } },
  build: { target: 'es2021', assetsInlineLimit: 0, chunkSizeWarningLimit: 800 },
});
