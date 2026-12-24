import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const server = await createServer({ server: { port: Number(process.env.FOLIO_DEV_PORT) || 5174, strictPort: false, host: '127.0.0.1' } });
await server.listen();
server.printUrls();
let child;
let shuttingDown = false;
let restarting = false;
let timer;
const electronEnv = { ...process.env, FOLIO_DEV_URL: `http://127.0.0.1:${server.httpServer.address().port}/` };
delete electronEnv.ELECTRON_RUN_AS_NODE;
const launch = () => {
  child = spawn(electron, [root], {
    cwd: root,
    env: electronEnv,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  child.once('exit', () => { if (!restarting && !shuttingDown) void stop(); });
  child.once('error', error => { console.error(error); void stop(); });
};
async function restart() {
  if (restarting || shuttingDown) return;
  restarting = true;
  console.log('[Folio] Electron 코드 변경: 저장 완료 후 재시작합니다.');
  if (child && child.exitCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.send('folio:quit');
    await exited;
  }
  if (!shuttingDown) launch();
  restarting = false;
}
const watchers = ['../desktop/', '../shared/'].map(folder => watch(new URL(folder, import.meta.url), (_event, filename) => {
  if (!/\.[cm]?js$/.test(filename ?? '')) return;
  clearTimeout(timer); timer = setTimeout(() => void restart(), 250);
}));
async function stop() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(timer); watchers.forEach(watcher => watcher.close());
  if (child && child.exitCode === null && child.connected) child.send('folio:quit');
  await server.close();
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
launch();
