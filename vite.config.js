import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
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
