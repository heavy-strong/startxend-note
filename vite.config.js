import { defineConfig } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';

/** Precache hashed assets, otherwise the first offline start has no script or styles. */
const precache = {
  name: 'folio-precache',
  apply: 'build',
  async writeBundle({ dir }, bundle) {
    const files = Object.keys(bundle).filter(name => name !== 'index.html').map(name => './' + name);
    const worker = await readFile(dir + '/sw.js', 'utf8');
    const next = worker.replace(/const ASSETS = \[.*?\];/, () => `const ASSETS = ${JSON.stringify(['./', './icon.svg', './manifest.webmanifest', ...files])};`);
    if (next === worker) throw new Error('sw.js has no ASSETS list');
    await writeFile(dir + '/sw.js', next);
  },
};

export default defineConfig({
  base: './',
  plugins: [precache],
  publicDir: 'public',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/Native/**', '**/release/**', '**/.desktop-*/**'] },
    fs: { deny: ['.env', '.env.*', '**/.git/**', '**/Native/**', '**/desktop/**'] },
  },
  build: { target: 'es2022', outDir: 'dist' },
});
