// `node:fs` with a copy that always ends. For every file that another program may be writing at the same time.
import fs from 'node:fs';

const TRIES = 5;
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
    try { fs.chmodSync(to, stat.mode & 0o7777); } catch (error) { if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(error.code)) throw error; } // Not every disk has permissions.
    return;
  }
}
export default Object.assign(Object.create(fs), { copyFileSync });
