// Files whose content is only in iCloud, without iCloud. `evict` leaves the name, size, date and file number and takes the
// content away: the file has no blocks, and whoever reads it all the same gets NUL characters instead of waiting for ever.
// Two small programs stand for `stat` and `cat` of macOS (see desktop/cloud.mjs), so real processes do the work.
import fs from 'node:fs';
import path from 'node:path';
import { Cloud } from '../desktop/cloud.mjs';
import { tempFolder } from './helpers.mjs';

const STAT = `#!/bin/sh
here=$(dirname "$0"); shift 2; [ -e "$here/silent" ] && echo $$ >> "$here/hanging" && exec sleep 20 # Ends by itself: no test ends a process by a number from a file.
ls -dfi -- "$@" | while read -r id file; do if [ -e "$here/$id" ]; then echo 1073741856; else echo 0; fi; done
`;
const CAT = `#!/bin/sh
exec 4<"$1" || exit 1
exec 3<>"$1" # Stays the same file when it is renamed meanwhile.
here=$(dirname "$0"); id=$(ls -di -- "$1"); id=\${id%"$1"}; id=\${id%% *}; [ -n "$id" ] || id=none; kept="$here/$id"; echo "$1" >> "$here/asked"
[ -e "$kept" ] || exec /bin/cat "$1"
mode=$(/bin/cat "$kept.mode" 2>/dev/null)
case $mode in
  hang) exec sleep 600;;
  empty) exit 0;;
  slow) sleep 0.4;;
  '') ;;
  *) echo "cat: $1: $mode" >&2; exit 1;;
esac
/bin/cat "$kept" >&3; mv "$kept" "$kept.back"; [ -e "$1" ] && touch -c -r "$kept.date" "$1"; /bin/cat "$kept.back"
`;
export function iCloud(t) {
  const tools = tempFolder(t); for (const [name, text] of [['stat', STAT], ['cat', CAT]]) fs.writeFileSync(path.join(tools, name), text, { mode: 0o755 });
  const at = file => path.join(tools, String(fs.statSync(file).ino)); // By its number: a file that is renamed is still not here.
  const api = {
    tools, env: { FOLIO_CLOUD_TEST: tools }, cloud: options => new Cloud({ tools, ...options }),
    /** `mode`: how the next reads end: '' (it comes), 'slow', 'hang', 'empty' (0 bytes, no error) or the text of an error. */
    evict(file, mode = '', bytes = fs.readFileSync(file)) {
      const { atime, mtimeMs } = fs.statSync(file), kept = at(file), date = kept + '.date';
      fs.writeFileSync(kept + '.new', bytes); fs.writeFileSync(kept + '.mode', mode); fs.writeFileSync(date, ''); fs.renameSync(kept + '.new', kept);
      fs.truncateSync(file, 0); fs.truncateSync(file, bytes.length); fs.utimesSync(file, atime, mtimeMs / 1000); fs.utimesSync(date, atime, mtimeMs / 1000);
    },
    /** Another Mac wrote this, and only its name, size and date are here. */
    remote(file, text, mode = '') { fs.mkdirSync(path.dirname(file), { recursive: true }); const temp = path.join(tools, 'new'); fs.writeFileSync(temp, text); fs.renameSync(temp, file); api.evict(file, mode); },
    mode(file, mode = '') { fs.writeFileSync(at(file) + '.mode', mode); },
    /** `stat` does not answer any more, or again. */
    silent(on) { const file = path.join(tools, 'silent'); if (on) fs.writeFileSync(file, ''); else fs.rmSync(file, { force: true }); },
    /** Those of them that are still running. */
    hanging: () => { let list = []; try { list = fs.readFileSync(path.join(tools, 'hanging'), 'utf8').trim().split('\n').map(Number).filter(pid => pid > 1); } catch { /* none */ } return list.filter(pid => { try { return process.kill(pid, 0); } catch { return false; } }); },
    isAway: file => fs.existsSync(at(file)),
    asked: file => { let list = []; try { list = fs.readFileSync(path.join(tools, 'asked'), 'utf8').trim().split('\n'); } catch { /* nobody asked */ } return file ? list.filter(item => item === file).length : list.length; },
  };
  return api;
}
