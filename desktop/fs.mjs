// `node:fs` with a copy that always ends. For every file that another program may be writing at the same time.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const TRIES = 5;
/** Not every disk has permissions. */
function sameMode(file, mode) { try { fs.chmodSync(file, mode & 0o7777); } catch (error) { if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(error.code)) throw error; } }
const stamp = stat => `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
/**
 * The one of Node.js waits for ever when the file becomes shorter after its size was read, and the app stands still.
 * This one brings the same, content and permissions, and never a text that changed while it was read.
 */
function copyFileSync(from, to, mode = 0) {
  for (let i = 1; ; i++) {
    const stat = fs.statSync(from), bytes = fs.readFileSync(from);
    if (stamp(fs.statSync(from)) !== stamp(stat) || bytes.length !== stat.size) {
      if (i === TRIES) throw Object.assign(new Error('다른 앱이 파일을 바꾸고 있어서 복사하지 못했습니다.'), { code: 'EBUSY' });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); continue;
    }
    fs.writeFileSync(to, bytes, { flag: mode & fs.constants.COPYFILE_EXCL ? 'wx' : 'w', mode: stat.mode });
    sameMode(to, stat.mode);
    return;
  }
}
/**
 * A copy that will take the place of `from`. On a Mac it also has what Node.js cannot copy: Finder tags and other
 * extended attributes, the hidden mark, the creation date. `cp -c` makes it in one step without copying the text.
 * If that is not possible or takes too long, it is a plain copy and the answer is false.
 */
export function copyToReplace(from, to, { cp = '/bin/cp', limit = 2000 } = {}) {
  if (process.platform !== 'darwin') { copyFileSync(from, to); return true; }
  try {
    fs.closeSync(fs.openSync(from, 'r+')); // The copy of a locked file would be locked, too, and could not be removed any more.
    if (spawnSync(cp, ['-c', from, to], { stdio: 'ignore', timeout: limit, killSignal: 'SIGKILL' }).status === 0) { sameMode(to, fs.statSync(from).mode); return true; } // Without a clone, `cp` leaves out what the umask does.
  } catch { /* a plain copy, or its error */ }
  copyFileSync(from, to); return false;
}
export default Object.assign(Object.create(fs), { copyFileSync });
