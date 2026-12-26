import { builtinModules } from 'node:module';
import { readFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = name => fileURLToPath(new URL(name, import.meta.url));
const license = readFileSync(here('../node_modules/node-diff3/LICENSE.md'), 'utf8').trim();
// Obsidian loads one CommonJS file and provides its own CodeMirror, which must not be there twice.
export default defineConfig({
  root: here('.'), publicDir: false,
  plugins: [{ name: 'obsidian-files', async writeBundle() { for (const name of ['manifest.json', 'styles.css']) await copyFile(here(name), here('dist/' + name)); } }],
  build: {
    target: 'es2022', outDir: here('dist'), emptyOutDir: true, minify: false, codeSplitting: false,
    lib: { entry: here('src/main.js'), formats: ['cjs'], fileName: () => 'main.js' },
    rolldownOptions: { external: ['obsidian', 'electron', /^@codemirror\//, /^@lezer\//, ...builtinModules, /^node:/], output: { exports: 'default', banner: `/*! Contains node-diff3.\n${license}\n*/` } },
  },
});
