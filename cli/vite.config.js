import { builtinModules } from 'node:module';
import { copyFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = name => fileURLToPath(new URL(name, import.meta.url));
// One file, so that the command starts fast and needs no node_modules.
export default defineConfig({
  root: here('.'), publicDir: false,
  plugins: [{ name: 'folio-launcher', async writeBundle() { await copyFile(here('folio.sh'), here('dist/folio')); await chmod(here('dist/folio'), 0o755); } }],
  build: {
    target: 'node22', outDir: here('dist'), emptyOutDir: true, minify: false, codeSplitting: false,
    lib: { entry: here('folio.js'), formats: ['es'], fileName: () => 'folio.mjs' },
    rolldownOptions: { external: [...builtinModules, /^node:/] },
  },
});
