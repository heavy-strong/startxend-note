import { packager } from '@electron/packager';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Ship the exact Electron version that was installed and tested.
const electronVersion = JSON.parse(await readFile('node_modules/electron/package.json', 'utf8')).version;
const staging = await mkdtemp(path.join(os.tmpdir(), 'folio-package-'));
await cp('dist', path.join(staging, 'dist'), { recursive: true });
// The main process runs these files unbundled; everything the page needs is in dist.
for (const item of ['desktop', 'shared', 'core.js', 'links.js', 'notes.js']) await cp(item, path.join(staging, item), { recursive: true, filter: file => !file.endsWith('.md') });
await writeFile(path.join(staging, 'package.json'), JSON.stringify({ name: 'folio-desktop', version: '1.0.0', type: 'module', main: 'desktop/main.cjs', productName: 'Folio Desktop' }));
// The `folio` command lies outside the archive: Folio Desktop.app/Contents/Resources/cli/folio
const extra = await mkdtemp(path.join(os.tmpdir(), 'folio-command-')), command = path.join(extra, 'cli');
await cp('cli/dist', command, { recursive: true });
const output = await packager({ dir: staging, out: process.argv[2] ?? 'release', name: 'Folio Desktop', appBundleId: 'com.startxend.folio.desktop', electronVersion, platform: process.platform, arch: process.arch, overwrite: true, asar: true, extraResource: [command] });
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
for (const dir of [staging, extra]) await rm(dir, { recursive: true, force: true });
console.log(output.join('\n'));
