// Files whose content is only in iCloud (docs/icloud.md). macOS lists them with name, size and dates, but the first
// read waits for the network, sometimes for ever. So nothing here reads one in this process: `cat` does, in a process
// of its own that can be ended. A read in a thread cannot be ended, and Node.js has only four threads for files.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATALESS = 0x40000000; // SF_DATALESS in st_flags, which Node.js does not show
const PATHS = 400;           // for one call of `stat`
export const SLOTS = 3, LIMIT = 60_000, PAUSES = [5000, 30_000]; // At most three tries; then only when somebody asks or the file changes.
const mark = stat => `${stat.ino}:${stat.size}:${stat.ctimeMs}:${stat.blocks}`; // Taking a content away changes the ctime.
const parse = (out, count) => { const lines = String(out ?? '').trim().split('\n'); return lines.length === count && lines.every(line => /^\d+$/.test(line)) ? lines.map(line => Boolean(Number(line) & DATALESS)) : null; };
export const isAwayError = error => error?.code === 'EAWAY';
/** Errors after which the same read can work a moment later. */
export const isPassing = error => ['EAWAY', 'ETIMEDOUT', 'EDEADLK', 'EAGAIN', 'EBUSY', 'EINTR'].includes(error?.code);
export const awayError = file => Object.assign(new Error('iCloud에서 아직 받지 못한 파일입니다.'), { code: 'EAWAY', file });

/** What the system says about these files. `FOLIO_CLOUD_TEST` is a folder with a `stat` and a `cat` for the tests. */
export class Cloud {
  constructor({ tools = process.env.FOLIO_CLOUD_TEST, on = process.platform === 'darwin' || Boolean(tools) } = {}) {
    this.on = on; this.stat = tools ? path.join(tools, 'stat') : '/usr/bin/stat'; this.cat = tools ? path.join(tools, 'cat') : '/bin/cat';
    this.seen = new Map(); this.running = new Set();
  }
  /** Without blocks a file can still be here: an empty one, or one that APFS keeps compressed. Only the flag tells. */
  isAway(full, stat) {
    if (!this.on || stat.blocks > 0 || !stat.isFile()) return false;
    const known = this.seen.get(full), now = mark(stat); if (known?.now === now) return known.away;
    const found = parse(spawnSync(this.stat, ['-f', '%f', full], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL' }).stdout, 1); // Asks only for what `stat` has just read.
    return this.note(full, now, found ? found[0] : true);
  }
  note(full, now, away) { if (this.seen.size > 50_000) this.seen.clear(); this.seen.set(full, { now, away }); return away; }
  /** The same for many files, without waiting for each. Afterwards `isAway` knows the answers. */
  async look(files) {
    if (!this.on) return;
    const open = files.filter(([full, stat]) => stat.isFile() && !(stat.blocks > 0) && this.seen.get(full)?.now !== mark(stat));
    for (let i = 0; i < open.length; i += PATHS) {
      const part = open.slice(i, i + PATHS), found = parse(await new Promise(done => execFile(this.stat, ['-f', '%f', ...part.map(([full]) => full)], { timeout: 20_000, killSignal: 'SIGKILL' }, (_error, out) => done(out))), part.length);
      if (found) part.forEach(([full, stat], at) => this.note(full, mark(stat), found[at])); // Else one of them has just gone: `isAway` asks for each.
    }
  }
  /** Read a file to its end elsewhere, which brings its content here. Resolves with '' or the reason why not. */
  fetch(full, limit = LIMIT) {
    return new Promise(resolve => {
      let size = 0, problem = '', child, timer; const end = reason => { if (!timer) return; clearTimeout(timer); timer = null; this.running.delete(stop); resolve(reason); };
      const stop = () => { child?.kill('SIGKILL'); child?.stdout?.destroy(); child?.stderr?.destroy(); child?.unref(); end('stopped'); };
      timer = setTimeout(() => { end('slow'); stop(); }, limit); this.running.add(stop);
      try { child = spawn(this.cat, [full], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { end(error.message); return; }
      child.stdout.on('data', part => { size += part.length; }); child.stderr.on('data', part => { problem = (problem + part).slice(0, 300); });
      child.on('error', error => end(error.message));
      child.on('close', code => {
        if (code !== 0) return end(problem.trim() || 'failed');
        let stat; try { stat = fs.statSync(full); } catch { return end('gone'); }
        end(size !== stat.size || this.isAway(full, stat) ? 'short' : ''); // iCloud has answered with nothing and no error.
      });
    });
  }
  stop() { for (const stop of [...this.running]) stop(); }
}

/**
 * Which files to bring here, a few at a time. `first`: somebody waits for it, so it starts at once and beside the others.
 * `done(full, reason)` after each try.
 */
export class Fetcher {
  constructor(cloud, done, { slots = SLOTS, limit = LIMIT, pauses = PAUSES } = {}) { Object.assign(this, { cloud, done, slots, limit, pauses, jobs: new Map(), busy: 0, stopped: false }); this.waiting = []; }
  /** `version` tells one state of a file from another: what failed for one is not tried again for the same. `again`: try in any case. Resolves after the next try. */
  want(full, version = '', { first = false, again = first } = {}) {
    if (this.stopped) return Promise.resolve('stopped');
    let job = this.jobs.get(full);
    if (!job || (job.version !== version && !job.run)) { clearTimeout(job?.timer); this.jobs.set(full, job = { full, version, tries: 0, reason: '', run: null, timer: null }); }
    if (job.run) return job.run;
    if (job.reason && !again) return Promise.resolve(job.reason);
    clearTimeout(job.timer); job.timer = null; if (again) job.tries = 0;
    if (first) return this.start(job, false);
    if (!job.queued) { job.queued = new Promise(resolve => { job.tell = resolve; }); this.waiting.push(job); this.next(); }
    return job.queued ?? job.run;
  }
  next() { while (this.busy < this.slots && this.waiting.length && !this.stopped) { const job = this.waiting.shift(); if (job.queued && !job.run) void this.start(job, true); } }
  start(job, counted) {
    if (counted) this.busy++; job.tries++;
    return job.run = this.cloud.fetch(job.full, this.limit).then(reason => {
      if (counted) this.busy--; job.run = null; job.reason = reason; job.tell?.(reason); job.tell = job.queued = null; if (this.stopped) return reason;
      if (!reason) this.jobs.delete(job.full);
      else if (reason === 'gone') this.jobs.delete(job.full);
      else if (job.tries <= this.pauses.length) { job.timer = setTimeout(() => { if (this.stopped || job.run || this.jobs.get(job.full) !== job) return; job.reason = ''; void this.want(job.full, job.version); }, this.pauses[job.tries - 1]); job.timer.unref?.(); }
      this.done(job.full, reason); this.next(); return reason;
    });
  }
  stop() { this.stopped = true; for (const job of this.jobs.values()) { clearTimeout(job.timer); job.tell?.('stopped'); } this.waiting = []; this.cloud.stop(); }
}
