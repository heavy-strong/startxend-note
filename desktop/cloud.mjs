// Files whose content is only in iCloud (docs/icloud.md). macOS lists them with name, size and dates, but the first
// read waits for the network, sometimes for ever. So nothing here reads one in this process: `cat` does, in a process
// of its own that can be ended. A read in a thread cannot be ended, and Node.js has only four threads for files.
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATALESS = 0x40000000; // SF_DATALESS in st_flags, which Node.js does not show
const PATHS = 400;           // for one call of `stat`
const ANSWER = 2000, ANSWERS = 5000, AGAIN = 5000; // How long `stat` may take for one file and for many, and when to look whether it answers again.
export const SLOTS = 3, LIMIT = 60_000, PAUSES = [5000, 30_000]; // At most three tries; then only when somebody asks or the file changes.
const mark = stat => `${stat.ino}:${stat.size}:${stat.ctimeMs}:${stat.blocks}`; // Taking a content away changes the ctime.
const parse = (out, count) => { const lines = String(out ?? '').trim().split('\n'); return lines.length === count && lines.every(line => /^\d+$/.test(line)) ? lines.map(line => Boolean(Number(line) & DATALESS)) : null; };
export const isAwayError = error => error?.code === 'EAWAY';
/** Errors after which the same read can work a moment later. */
export const isPassing = error => ['EAWAY', 'ETIMEDOUT', 'EDEADLK', 'EAGAIN', 'EBUSY', 'EINTR'].includes(error?.code);
export const awayError = file => Object.assign(new Error('iCloud에서 아직 받지 못한 파일입니다.'), { code: 'EAWAY', file });

/** What the system says about these files. `FOLIO_CLOUD_TEST` is a folder with a `stat` and a `cat` for the tests. */
export class Cloud {
  constructor({ tools = process.env.FOLIO_CLOUD_TEST, on = process.platform === 'darwin' || Boolean(tools), answers = ANSWERS, again = AGAIN } = {}) {
    Object.assign(this, { answers, again });
    this.on = on; this.stat = tools ? path.join(tools, 'stat') : '/usr/bin/stat'; this.cat = tools ? path.join(tools, 'cat') : '/bin/cat';
    this.seen = new Map(); this.running = new Set(); this.silent = false;
  }
  /** Without blocks a file can still be here: an empty one, or one that APFS keeps compressed. Only the flag tells. */
  isAway(full, stat) {
    if (!this.on || stat.blocks > 0 || !stat.isFile()) return false;
    const known = this.seen.get(full), now = mark(stat); if (known?.now === now) return known.away;
    const answer = this.silent ? null : spawnSync(this.stat, ['-f', '%f', full], { encoding: 'utf8', timeout: ANSWER, killSignal: 'SIGKILL' }), found = parse(answer?.stdout, 1); // Asks only for what `stat` has just read.
    if (found) return this.note(full, now, found[0]);
    // No answer is none: nothing is remembered. Reading could stop the whole program, so `cat` has to read it first. An empty file has nothing to read.
    if (answer?.error?.code === 'ETIMEDOUT') this.listen(full);
    return stat.size > 0;
  }
  /** One file has stopped the program for a while. No other one does, until `stat` answers again. */
  listen(full) {
    if (this.silent) return; this.silent = true; if (this.stopped) return;
    const ask = () => {
      const child = execFile(this.stat, ['-f', '%f', full], { timeout: this.answers, killSignal: 'SIGKILL' }, error => { this.running.delete(stop); if (this.stopped) return; if (error?.killed) setTimeout(() => { if (!this.stopped) ask(); }, this.again).unref(); else this.silent = false; });
      const stop = () => { child.kill('SIGKILL'); child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); }; child.unref(); child.stdout?.unref?.(); child.stderr?.unref?.(); this.running.add(stop);
    };
    ask();
  }
  /** Is this file empty as far as anybody can say? Then it is not read: that could still wait for iCloud. */
  isBlank(full, stat) { return this.on && stat.isFile() && !stat.size && !stat.blocks && this.seen.get(full)?.now !== mark(stat); }
  /** This program has written the file or `cat` has read it to its end, so it is here. `ino`: only if it still is that file. */
  isHere(full, ino) { if (!this.on) return; const stat = fs.statSync(full, { throwIfNoEntry: false }); if (stat?.ino === ino && !(stat.blocks > 0)) this.note(full, mark(stat), false); }
  note(full, now, away) { if (this.seen.size > 50_000) this.seen.clear(); this.seen.set(full, { now, away }); return away; }
  /** The same for many files, without waiting for each. Afterwards `isAway` knows the answers. */
  async look(files) {
    if (!this.on) return;
    const open = files.filter(([full, stat]) => stat.isFile() && !(stat.blocks > 0) && this.seen.get(full)?.now !== mark(stat));
    for (let i = 0; i < open.length && !this.silent && !this.stopped; i += PATHS) {
      const part = open.slice(i, i + PATHS), found = parse(await new Promise(done => {
        const child = execFile(this.stat, ['-f', '%f', ...part.map(([full]) => full)], { timeout: this.answers, killSignal: 'SIGKILL' }, (error, out) => { this.running.delete(stop); if (error?.killed) this.listen(part[0][0]); done(out); }), stop = () => child.kill('SIGKILL'); this.running.add(stop); // Ended with the folder.
      }), part.length);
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
        if (size !== stat.size) return end('short'); // iCloud has answered with nothing and no error.
        if (this.isAway(full, stat)) { if (this.seen.get(full)?.now === mark(stat)) return end('short'); this.note(full, mark(stat), false); } // Without an answer, what was read counts.
        end('');
      });
    });
  }
  stop() { this.stopped = true; for (const stop of [...this.running]) stop(); }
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
  failed(full) { const job = this.jobs.get(full); return Boolean(job) && !job.run && !job.queued; }
  forget(full) { clearTimeout(this.jobs.get(full)?.timer); this.jobs.delete(full); }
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
