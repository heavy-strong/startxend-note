import { builtinModules } from 'node:module';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = name => fileURLToPath(new URL(name, import.meta.url));
// Obsidian loads one CommonJS file and provides its own CodeMirror, which must not be there twice.
export default defineConfig({
  root: here('.'), publicDir: false,
  plugins: [{ name: 'obsidian-files', async writeBundle() { for (const name of ['manifest.json', 'styles.css']) await copyFile(here(name), here('dist/' + name)); } }],
  build: {
    target: 'es2022', outDir: here('dist'), emptyOutDir: true, minify: false, codeSplitting: false,
    lib: { entry: here('src/main.js'), formats: ['cjs'], fileName: () => 'main.js' },
    rolldownOptions: { external: ['obsidian', 'electron', /^@codemirror\//, /^@lezer\//, ...builtinModules, /^node:/], output: { exports: 'default' } },
  },
});
