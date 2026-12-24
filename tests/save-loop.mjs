// Saves one note without pause until it is killed. Used by the forced-quit test.
import { FolderVault } from '../desktop/folder-vault.mjs';
const vault = new FolderVault(process.argv[2]); let { hash } = vault.read('가.md');
for (let i = 1; ; i++) { ({ hash } = vault.save('가.md', `시작 ${i}\n${'가나다라'.repeat(20_000)}\n끝 ${i}`, hash)); if (i === 2) process.stdout.write('ready'); }
