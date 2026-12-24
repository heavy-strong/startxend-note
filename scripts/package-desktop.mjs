import { packager } from '@electron/packager';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Ship the exact Electron version that was installed and tested.
const electronVersion = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')).version;
const staging = await mkdtemp(path.join(os.tmpdir(), 'folio-package-'));
await cp('dist', path.join(staging, 'dist'), { recursive: true });
await mkdir(path.join(staging, 'desktop'));
for (const file of ['main.cjs', 'preload.cjs', 'vault.cjs']) await cp(`desktop/${file}`, path.join(staging, 'desktop', file));
await writeFile(path.join(staging, 'package.json'), JSON.stringify({ name: 'folio-desktop', version: '1.0.0', main: 'desktop/main.cjs', productName: 'Folio Desktop' }));
const output = await packager({ dir: staging, out: 'release', name: 'Folio Desktop', appBundleId: 'com.startxend.folio.desktop', electronVersion, platform: process.platform, arch: process.arch, overwrite: true, asar: true });
if (process.platform === 'darwin') {
  const exec = promisify(execFile);
  for (const directory of output) {
    const bundle = path.join(directory, 'Folio Desktop.app');
    // Package changes invalidate the upstream Electron signature. Re-sign this
    // local development bundle while retaining Electron's JIT entitlements.
    await exec('codesign', ['--force', '--deep', '--sign', '-', '--preserve-metadata=entitlements', bundle]);
    await exec('codesign', ['--verify', '--deep', '--strict', bundle]);
  }
}
await rm(staging, { recursive: true, force: true });
console.log(output.join('\n'));
