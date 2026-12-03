#!/usr/bin/env node
// gate-test-run: run `node --test` on a git hook's test files, in waves, and keep the whole output of a FAILING run.
//
// WHY THE LOG (UMB-412 ruling (5)(b)): a file-level failure of secret-gate.test.mjs was seen twice and never explained. The hook's output
// scrolled away, a retry overwrote what little was saved, and the failing child's own stderr (which the test runner prints into its
// output) was gone before anyone read it. A file's output goes to the hook and into a log under the git directory as the file ends: a
// green run deletes the log and prints nothing extra; a failing run keeps it and names its path on stderr. The git directory is never
// tracked, so no `git add` can publish the log.
//
// WHY WAVES (UMB4-181 (1)): one `node --test <all files>` starts as many files at once as Node allows (one per logical core, less one) and
// reads nothing, which held the machine at full CPU for minutes. Here each file is its own `node --test <file>`, with the same flags, and a
// further one starts only after a FRESH reading of this machine that does not say WAIT (AGENTS.md THE MACHINE BOUND): the first file always
// runs, so a run never sticks; a reading that cannot be taken is unmeasured and admits; a WAIT holds the next file until a running one ends;
// and never more run at once than Node's own default. No count and no threshold is added here: the reading and its thresholds are the carried
// machine-reading.mjs, called through wave-run.mjs's defaultRead. wave-run.mjs's runWaves is NOT used whole: it forces each file process to
// exit, picks its own reporter, calls a file with no test VACUOUS and keeps only a red file's output, and each of those changes what this
// gate judges or shows.
//
// WHAT A READER SEES: each file's report is written whole when that file ends (completion order, not list order), and the eight summary lines
// the files each end with are summed into one block at the end. A run killed from outside by a signal nothing can catch loses the output of
// the files still running.
//
// Usage:   node scripts/gate-test-run.mjs <test file> [<test file> ...]
// Example: node scripts/gate-test-run.mjs scripts/verify-landing.test.mjs scripts/update-readme.test.mjs
// Exit:    the runner's own (0 green, 1 any failure) · 1 a missing test file · 64 usage error
// Log:     <git dir>/hook-test-last.log (one file; the latest failing run replaces the last). Each run writes its own owner-only temporary
//          <log>.<pid>.<time>.tmp and publishes it by rename only when it fails; a green run removes only a log older than itself.
// Report a problem: TheColliery/.github issues. Zero dependencies: node builtins and this repository's own canon.
import fs from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { defaultRead } from '../templates/overlay-coal-skill/scripts/lib/wave-run.mjs';

// A harness child carries a heap cap and a kill-timeout (testing.md; AGENTS.md, the runaway test child): the heap cap goes to the runner and
// to every test file it starts (the runner passes its own flags on), and a run past the time limit is killed with its whole process trees.
// The limit is generous and covers the whole run, held time included; GATE_TEST_RUN_TIMEOUT_MS overrides it, for the tests of this file.
const HEAP_CAP_MB = 2048;
const PER_TEST_TIMEOUT_MS = 300000;
const RUN_TIMEOUT_MS = Number(process.env.GATE_TEST_RUN_TIMEOUT_MS) > 0 ? Number(process.env.GATE_TEST_RUN_TIMEOUT_MS) : 1200000;
const READ_TIMEOUT_MS = 30000; // the reader child's own clock; past it the reading is unmeasured
const AT_ONCE = Math.max(1, os.availableParallelism() - 1); // Node's own default for --test-concurrency: the platform's ceiling, not ours

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { timeout: 30000 });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

const USAGE = 'usage: node scripts/gate-test-run.mjs <test file> [<test file> ...] | -h\n'
  + '  runs `node --test` on each file, a further one only while this machine has room, and keeps a failing run\'s whole output at <git dir>/hook-test-last.log\n'
  + '  example: node scripts/gate-test-run.mjs scripts/verify-landing.test.mjs\n'
  + '  exit 0 green · 1 a failure or a missing file · 64 usage error';

function logPath() {
  const r = spawnSync('git', ['rev-parse', '--git-path', 'hook-test-last.log'], { encoding: 'utf8', timeout: 30000 });
  const p = r.status === 0 ? r.stdout.trim() : '';
  return p || null;
}

// Each file's own run ends in these lines, `ℹ ` from the spec reporter and `# ` from TAP; only the LAST such block of a file's output is the runner's own.
const SUMMARY = /^(ℹ|#) tests (\d+)\n\1 suites (\d+)\n\1 pass (\d+)\n\1 fail (\d+)\n\1 cancelled (\d+)\n\1 skipped (\d+)\n\1 todo (\d+)\n\1 duration_ms [\d.]+\n/gm;
const COUNTS = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];

function takeSummary(text, total) {
  const last = [...text.matchAll(SUMMARY)].pop();
  if (!last) return text; // a report in another shape is shown as it is
  total.mark = last[1];
  COUNTS.forEach((_, i) => { total.sums[i] += Number(last[i + 2]); });
  return text.slice(0, last.index) + text.slice(last.index + last[0].length);
}

const totalBlock = (total, ms) => `${COUNTS.map((k, i) => `${total.mark} ${k} ${total.sums[i]}\n`).join('')}${total.mark} duration_ms ${ms}\n`;

// The wave loop. `stop.why` is set by the time limit or a signal: nothing starts after it and every running tree is killed.
async function runInWaves(files, stop, emit) {
  const read = defaultRead({ timeoutMs: READ_TIMEOUT_MS });
  const queue = [...files];
  const running = new Set();
  const closes = [];
  const total = { mark: null, sums: COUNTS.map(() => 0) };
  let code = 0;
  let ended = 0;
  let wake = () => {};
  stop.kill = () => { for (const child of running) killTree(child); };
  const start = (file) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_CAP_MB}`, '--test', `--test-timeout=${PER_TEST_TIMEOUT_MS}`, file], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    running.add(child);
    const out = [];
    const err = [];
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    closes.push(new Promise((resolve) => {
      let done = false;
      const finish = (c) => {
        if (done) return;
        done = true;
        running.delete(child);
        emit(process.stdout, takeSummary(Buffer.concat(out).toString('utf8'), total));
        emit(process.stderr, Buffer.concat(err).toString('utf8'));
        if (code === 0 && c !== 0) code = c === null ? 1 : c;
        ended++;
        wake();
        resolve();
      };
      child.on('error', () => finish(1));
      child.on('close', finish);
    }));
  };
  try {
    for (;;) {
      const seen = ended;
      while (queue.length && !stop.why && running.size < AT_ONCE) {
        if (running.size > 0 && (await read({ running: running.size })).verdict === 'WAIT') break;
        if (!stop.why) start(queue.shift());
      }
      if (stop.why || (!queue.length && !running.size)) break;
      if (ended === seen) await new Promise((resolve) => { wake = resolve; }); // a file that ended while this pass was reading is looked at again at once
    }
    await Promise.all(closes);
  } finally { stop.kill(); } // a reading that threw leaves no tree behind
  return { code, total, unstarted: queue.length };
}

async function main(args) {
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return 0; }
  const flag = args.find((a) => a.startsWith('-'));
  if (flag || !args.length) { console.error(`gate-test-run: ${flag ? `unknown flag ${JSON.stringify(flag)}` : 'no test file given'}\n${USAGE}`); return 64; }
  // `node --test` silently ignores a missing file argument (node/runtime.md section 2): a renamed test would drop out of the gate green.
  for (const f of args) if (!fs.existsSync(f)) { console.error(`gate-test-run: missing test file: ${f}`); return 1; }

  const log = logPath();
  // Each run writes its OWN temporary log, created exclusively and owner-only, and publishes it over the kept log only when it fails, so two hook runs
  // beside each other never share a file: a green run's cleanup cannot delete a failing run's log (UMB3-032, the rename is the node/runtime.md section 5 shape).
  const startedAt = Date.now();
  const tmpLog = log ? `${log}.${process.pid}.${startedAt}.tmp` : null;
  let out = null;
  if (tmpLog) { try { out = fs.createWriteStream(tmpLog, { flags: 'wx', mode: 0o600 }); out.on('error', () => { out = null; }); } catch { out = null; } }
  const emit = (sink, text) => { if (text) { sink.write(text); if (out) out.write(text); } };

  const stop = { why: null, kill: () => {} };
  const halt = (why) => { if (!stop.why) { stop.why = why; stop.kill(); } };
  const timer = setTimeout(() => halt({ timedOut: true }), RUN_TIMEOUT_MS);
  // the children sit in process groups of their own (detached, POSIX), which Ctrl-C and a hook's terminate do not reach: the runner kills the trees itself on an interrupt and exits 128 + the signal number (UMB3-006)
  const handlers = [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]].map(([sig, num]) => [sig, () => halt({ sig, num })]);
  for (const [sig, h] of handlers) process.on(sig, h);
  let ran;
  // a run that throws must still end: a live timer would hold the hook until the time limit
  try { ran = await runInWaves(args, stop, emit); } finally {
    clearTimeout(timer);
    for (const [sig, h] of handlers) process.off(sig, h);
  }
  const { code, total, unstarted } = ran;
  if (total.mark) emit(process.stdout, totalBlock(total, Date.now() - startedAt));
  const why = stop.why;
  if (why) {
    emit(process.stderr, why.timedOut
      ? `gate-test-run: killed after ${Math.round(RUN_TIMEOUT_MS / 1000)} seconds (the time limit)\n`
      : `gate-test-run: interrupted by ${why.sig}; the test tree was killed\n`);
    if (unstarted) emit(process.stderr, `gate-test-run: ${unstarted} of ${args.length} test files had not started\n`);
  }
  if (out) await new Promise((resolve) => out.end(resolve));

  if (code === 0 && !why) {
    if (tmpLog) fs.rmSync(tmpLog, { force: true });
    // an older kept log goes; a newer one belongs to a failing run that finished beside this one
    const kept = log ? fs.statSync(log, { throwIfNoEntry: false }) : undefined;
    if (kept && kept.mtimeMs < startedAt) fs.rmSync(log, { force: true });
    return 0;
  }
  // publish: the temporary log replaces the kept one in one rename; where the rename is refused (a reader holds the target open on Windows) the temporary log itself is the kept one
  let keptAt = null;
  if (tmpLog && out !== null) { try { fs.renameSync(tmpLog, log); keptAt = log; } catch { keptAt = tmpLog; } }
  console.error(keptAt
    ? `gate-test-run: this failing run's whole output is kept at ${keptAt}`
    : 'gate-test-run: there is no git directory here, so the output was not kept');
  if (why && why.sig) return 128 + why.num;
  return code === 0 ? 1 : code; // a killed run exits non-zero too
}

try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(`gate-test-run: ${e && e.message ? e.message : e}`); process.exitCode = 1; }
