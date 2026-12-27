#!/usr/bin/env node
// gate-test-run: run `node --test` on a git hook's test files, in waves, and keep the whole output of a FAILING run.
//
// WHY THE LOG (UMB-412 ruling (5)(b)): a file-level failure of secret-gate.test.mjs was seen twice and never explained. The hook's output
// scrolled away, a retry overwrote what little was saved, and the failing child's own stderr (which the test runner prints into its
// output) was gone before anyone read it. A file's output goes to the hook and into a log under the git directory as the file ends: a
// green run deletes the log and prints nothing extra; a failing run keeps it and names its path on stderr. The git directory is never
// tracked, so no `git add` can publish the log. Every line of this runner that says something is wrong, `FAIL <file>: <reason>` too, goes to stderr: stdout stays the report of the tests that ran, and the log
// holds both.
//
// WHY WAVES (UMB4-181 (1)): one `node --test <all files>` starts as many files at once as Node allows (one per logical core, less one) and
// reads nothing, which held the machine at full CPU for minutes. Here each file is its own `node --test <file>`, with the same flags, and a
// further one starts only after a FRESH reading of this machine that does not say WAIT (AGENTS.md THE MACHINE BOUND): the first file always
// runs, so a run never sticks; a reading that cannot be taken is unmeasured and admits; a WAIT holds the next file until a running one ends;
// and never more run at once than Node's own default. A reading that does not answer within its clock is the last one asked for: the reader is
// unmeasured for the rest of that run, and one line says so (UMB4-188: asked again for every file, a reader that never answers cost its whole
// clock each time, and the hook's own roster passed the time limit). No count and no threshold is added here: the reading and its thresholds are the carried
// machine-reading.mjs, called through wave-run.mjs's defaultRead. wave-run.mjs's runWaves is NOT used whole: it forces each file process to
// exit, picks its own reporter, calls a file with no test VACUOUS and keeps only a red file's output, and each of those changes what this
// gate judges or shows.
//
// WHAT A READER SEES: each file's report is written whole when that file ends (completion order, not list order), and the eight summary lines
// the files each end with are summed into one block at the end. A stream of one file past HELD_MAX bytes is no longer held: it goes to the log
// as it arrives (so other files' reports can land in the middle of it), and the hook is shown its newest part and a line that says so. A run
// killed from outside by a signal nothing can catch loses what was still held for the files then running.
//
// Usage:   node scripts/gate-test-run.mjs <test file> [<test file> ...]
// Example: node scripts/gate-test-run.mjs scripts/verify-landing.test.mjs scripts/update-readme.test.mjs
// Exit:    the runner's own (0 green, 1 any failure) · 1 a missing test file · 64 usage error
// Log:     <git dir>/hook-test-last.log (one file; the latest failing run replaces the last). Each run writes its own owner-only temporary
//          <log>.<pid>.<time>.tmp and publishes it by rename only when it fails; a green run removes only a log older than itself.
// Counts:  <git dir>/tests-counted (the tests of each file at its last green run; write the smaller number there when it is meant, and every other file keeps its own)
//
// WHAT A FILE THAT EXITS 0 MUST STILL SHOW, or it fails the run by name:
//  - A test of its own that was not skipped. A file whose every test is skipped fails WITH a reason at each one too, so a file that skips all of them on one system turns
//    the gate red there. A file whose tests are all `todo` passes: they are not skipped.
//  - A reason at each skipped test. NOT SEEN: one in the part of a report past HELD_MAX (4 MiB) that was written out already and is not held.
//  - No fewer tests than at its last green run here with the same bytes. NOT SEEN: a fall in CI, where a fresh clone has no list to compare with; a fall that comes with a
//    change of the bytes of the test file or of a test file it imports; a test that turns from run to skipped with a reason, because the count is of all its tests, the skipped among them. Two runs that end
//    together each write the list from their own reading: the later one stands, and the new counts of the other are lost until the next green run (never a false finding).
//    A test file that looks through the tree makes ONE test over what it finds, never one for each file: the number would follow the tree, and a branch with one script fewer would be red.
// Report a problem: TheColliery/.github issues. Zero dependencies: node builtins and this repository's own canon.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { defaultRead } from '../templates/overlay-coal-skill/scripts/lib/wave-run.mjs';
import { owedTests } from './lib/owed-tests.mjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // a program is looked for on PATH, never beside the files

// A harness child carries a heap cap and a kill-timeout (testing.md; AGENTS.md, the runaway test child): the heap cap goes to the runner and
// to every test file it starts (the runner passes its own flags on), and a run past a time limit is killed with its whole process trees.
// TWO CLOCKS, both finite (UMB4-250). FILE_TIMEOUT_MS bounds each file's own running time, from its start: it is what ends a hung file, and it
// does not move with the load that makes the waves run one at a time. RUN_TIMEOUT_MS bounds the whole run and is only the backstop. One whole-run
// clock of 1200 s did both jobs until green suites outlasted it: a WAIT leaves no idle time to discount (the next file is held only while another
// runs), it makes the run serial, and the files one at a time took 1502 s, the longest 224 s (measured 2026-12-10, 54 files).
// GATE_TEST_RUN_TIMEOUT_MS overrides the backstop, for the tests of this file; nothing removes either clock.
const HEAP_CAP_MB = 2048;
const PER_TEST_TIMEOUT_MS = 300000;
const FILE_TIMEOUT_MS = 900000; // four times the longest file measured
const RUN_TIMEOUT_MS = Number(process.env.GATE_TEST_RUN_TIMEOUT_MS) > 0 ? Number(process.env.GATE_TEST_RUN_TIMEOUT_MS) : 3600000;
const READ_TIMEOUT_MS = 30000; // the reader child's own clock; past it the reading is unmeasured
const HELD_MAX = 4 * 1024 * 1024; // bytes of one stream of one file held in memory
const AT_ONCE = Math.max(1, os.availableParallelism() - 1); // Node's own default for --test-concurrency: the platform's ceiling, not ours

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { timeout: 30000 });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
}

const USAGE = 'usage: ' + SELF + ' <test file> [<test file> ...] | -h\n'
  + '  runs `node --test` on each file, a further one only while this machine has room, and keeps a failing run\'s whole output at <git dir>/hook-test-last.log\n'
  + '  example: ' + SELF + ' ' + startOf(new URL('verify-landing.test.mjs', import.meta.url)).replace(/^node /, '') + '\n'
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

// A file that ends 0 with no test in it (emptied, or gone before its first test) is reported by the runner as one passed test under the file's own name.
// Its answer is about nothing, so it is a failure here. A report with no count in it says as little, and so does one whose every test was skipped.
function noTestOfItsOwn(text, file) {
  const last = [...text.matchAll(SUMMARY)].pop();
  if (!last || last[2] === last[7]) return true; // tests, skipped
  const own = path.resolve(file);
  return last[2] === '1' && text.split('\n').some((l) => { const m = /^(?:✔|ok \d+ -) (.+?)(?: \([\d.]+ms\))?$/.exec(l); return m !== null && [m[1], m[1].replaceAll('\\\\', '\\')].some((n) => path.resolve(n) === own); }); // TAP doubles a backslash
}

// The skipped tests of a report that give no reason: a reader cannot tell what was not tested, or when it will be.
const bareSkips = (text) => [...text.matchAll(/^ *(?:﹣ (.+) \([\d.]+ms\)|ok \d+ - (.+)) # SKIP$/gm)].map((m) => m[1] ?? m[2]);

const totalBlock = (total, ms) => `${COUNTS.map((k, i) => `${total.mark} ${k} ${total.sums[i]}\n`).join('')}${total.mark} duration_ms ${ms}\n`;

// How many tests each file ran at its last green run here, with its bytes then: { <file>: [<sha256>, <count>] } beside the log. A file that ends early, or whose tests
// are made from a list that lost an entry, still ends green. Same bytes and fewer tests is a finding, and the count of before stays. True when a file fell short.
// The bytes are the file's own and those of each test file it names by a relative path: a part of a test file that is shared out holds no test itself.
const bytesOf = (file) => {
  const own = fs.readFileSync(file);
  const all = createHash('sha256').update(own);
  for (const [, to] of String(own).matchAll(/['"](\.{1,2}\/[^'"?]+\.test\.mjs)/g)) { try { all.update(fs.readFileSync(path.resolve(path.dirname(file), to))); } catch { /* a name in a string, no file */ } }
  return all.digest('hex');
};
function fellShort(counts, bytes, log, emit) {
  if (!log) return 0;
  const at = path.join(path.dirname(log), 'tests-counted');
  let before = null;
  try { before = JSON.parse(fs.readFileSync(at, 'utf8')); } catch { /* none is kept yet, or it cannot be read: this run's counts are the first */ }
  const now = { ...before };
  let short = 0;
  for (const [file, n] of counts) {
    const was = now[file];
    if (Array.isArray(was) && was[0] === bytes.get(file) && n < was[1]) {
      short++;
      emit(process.stderr, `gate-test-run: ${file} ran ${n} tests, and ${was[1]} at its last green run with the same bytes; when that is meant, write ${n} in place of ${was[1]} beside its name in ${path.resolve(at)}\n`);
    } else now[file] = [bytes.get(file), n];
  }
  const tmp = `${at}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(now), { mode: 0o600 }); fs.renameSync(tmp, at); } catch { fs.rmSync(tmp, { force: true }); } // not kept: the next run compares with the older counts
  return short;
}

// The temporary log, created exclusively and owner-only, and written synchronously so that no queue of it grows in memory. A write that fails ends the log, never the run.
function openLog(file) {
  let fd = null;
  let whole = false;
  try { if (file) { fd = fs.openSync(file, 'wx', 0o600); whole = true; } } catch { whole = false; }
  return {
    write(data) { if (!whole) return; try { fs.writeFileSync(fd, data); } catch { whole = false; } },
    whole: () => whole,
    close() { if (fd !== null) { try { fs.closeSync(fd); } catch { whole = false; } fd = null; } return whole; },
  };
}

// One stream of one file's output. Up to HELD_MAX it is held and written whole when the file ends. Past it, what is held and each further chunk go to the log
// as they arrive and only the newest stay here, for the hook: a test that prints in a loop cannot grow this process.
function heldStream(file, log) {
  const chunks = [];
  let held = 0;
  let printed = 0;
  let over = false;
  return {
    add(d) {
      printed += d.length;
      if (!over && held + d.length > HELD_MAX) {
        over = true;
        log.write(`gate-test-run: ${file} printed more than ${HELD_MAX} bytes; from here on its output is written as it arrives\n`);
        for (const c of chunks) log.write(c);
      }
      if (over) log.write(d);
      chunks.push(d);
      held += d.length;
      while (over && chunks.length > 1 && held > HELD_MAX) held -= chunks.shift().length;
    },
    take: () => ({ text: Buffer.concat(chunks).toString('utf8'), over, printed, shown: held }),
  };
}

// This run's readings, each answered with a verdict. A reading that outlives its own clock is the last: every later answer is UNMEASURED at once.
function readings(emit) {
  const read = defaultRead({ timeoutMs: READ_TIMEOUT_MS });
  let silent = false;
  return async (running) => {
    if (silent) return 'UNMEASURED';
    let late = false;
    const clock = setTimeout(() => { late = true; }, READ_TIMEOUT_MS); // armed before the reading's own clock of the same length, so it has fired when that one ends the reader
    try {
      const { verdict } = await read({ running });
      if (late && verdict === 'UNMEASURED') {
        silent = true;
        emit(process.stderr, `gate-test-run: a machine reading did not answer within ${READ_TIMEOUT_MS / 1000} seconds; none is taken for the rest of this run, and files start unread\n`);
      }
      return verdict;
    } finally { clearTimeout(clock); }
  };
}

// The wave loop. `stop.why` is set by a time limit or a signal: nothing starts after it and every running tree is killed.
// A throw (a reading refused by name) comes back as `broke`, so the run still ends through the failing path: trees killed, their output written, the log kept.
// ponytail: 55 lines at declaration — one loop and the state only it holds (queue, running trees, counts)
async function runInWaves(files, stop, emit, log) {
  const ask = readings(emit);
  const queue = [...files];
  const running = new Set();
  const closes = [];
  const total = { mark: null, sums: COUNTS.map(() => 0), bad: 0, counts: new Map() };
  let code = 0;
  let broke = null;
  let ended = 0;
  let wake = () => {};
  stop.kill = () => { for (const child of running) killTree(child); };
  // A hook of a commit made from a linked worktree gets GIT_DIR and GIT_INDEX_FILE: no test file gets a GIT_ name, or a fixture's git would work in the repository being committed to
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) && k !== 'OWED_TESTS_ONLY' && k !== 'FORCE_COLOR')); // the counts are read from plain lines
  const start = (file) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_CAP_MB}`, '--test', `--test-timeout=${PER_TEST_TIMEOUT_MS}`, file], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    running.add(child);
    const clock = setTimeout(() => stop.halt({ hung: file }), FILE_TIMEOUT_MS);
    const out = heldStream(file, log);
    const err = heldStream(file, log);
    child.stdout.on('data', out.add);
    child.stderr.on('data', err.add);
    closes.push(new Promise((resolve) => {
      let done = false;
      const finish = (c) => {
        if (done) return;
        done = true;
        clearTimeout(clock);
        running.delete(child);
        const o = out.take();
        const e = err.take();
        const hollow = c === 0 && noTestOfItsOwn(o.text, file);
        const bare = bareSkips(o.text);
        if (c === 0 && !hollow && !bare.length) total.counts.set(file, Number([...o.text.matchAll(SUMMARY)].pop()[2]));
        emit(process.stdout, takeSummary(o.text, hollow ? { sums: [] } : total), o.over); // a stream past the bound is in the log already
        emit(process.stderr, e.text, e.over);
        const rest = log.whole() ? 'all of it is in the log a failing run keeps' : 'there is no log to hold the rest';
        for (const s of [o, e]) if (s.over) emit(process.stderr, `gate-test-run: ${file} printed ${s.printed} bytes; only the newest ${s.shown} are shown here (${rest})\n`);
        if (hollow) { code = 1; emit(process.stderr, `gate-test-run: ${file} ended with no test of its own, so nothing in it passed\n`); }
        for (const name of bare) { code = 1; emit(process.stderr, `gate-test-run: ${file} skips a test and gives no reason: ${name}\n`); }
        if (c !== 0 || hollow || bare.length) total.bad++;
        if (c !== 0) code = 1; // one failing answer of our own, never a child's raw code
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
        if (running.size > 0 && (await ask(running.size)) === 'WAIT') break;
        if (!stop.why) start(queue.shift());
      }
      if (stop.why || (!queue.length && !running.size)) break;
      if (ended === seen) await new Promise((resolve) => { wake = resolve; }); // a file that ended while this pass was reading is looked at again at once
    }
  } catch (e) { broke = e; stop.kill(); }
  await Promise.all(closes);
  return { code: broke ? 1 : code, total, unstarted: queue.length, broke };
}

// ponytail: 55 lines at declaration — one run's life in order: the checks, the log, the stops, the verdict
async function main(args) {
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return 0; }
  const flag = args.find((a) => a.startsWith('-'));
  if (flag || !args.length) { console.error(`gate-test-run: ${flag ? `unknown flag ${JSON.stringify(flag)}` : 'no test file given'}\n${USAGE}`); return 64; }
  // `node --test` silently ignores a missing file argument (node/runtime.md section 2): a renamed test would drop out of the gate green.
  for (const f of args) if (!fs.existsSync(f)) { console.error(`gate-test-run: missing test file: ${f}`); return 1; }

  const owed = owedTests('.', args); // asked by a hook: what passed here before, over the same bytes, is left out
  const bytes = new Map(), unread = [];
  for (const f of owed.run) { try { bytes.set(f, bytesOf(f)); } catch (e) { unread.push(`FAIL ${f}: ${String(e?.message ?? e).split('\n')[0]}\n`); } } // one file that cannot be read does not keep the others from running
  const log = logPath();
  // Each run writes its OWN temporary log, created exclusively and owner-only, and publishes it over the kept log only when it fails, so two hook runs
  // beside each other never share a file: a green run's cleanup cannot delete a failing run's log (UMB3-032, the rename is the node/runtime.md section 5 shape).
  const startedAt = Date.now();
  const tmpLog = log ? `${log}.${process.pid}.${startedAt}.tmp` : null;
  const kept = openLog(tmpLog);
  const emit = (sink, text, logged = false) => { if (text) { sink.write(text); if (!logged) kept.write(text); } };

  for (const line of unread) emit(process.stderr, line);

  const stop = { why: null, kill: () => {}, halt(why) { if (!this.why) { this.why = why; this.kill(); } } };
  const timer = setTimeout(() => stop.halt({ timedOut: true }), RUN_TIMEOUT_MS);
  // the children sit in process groups of their own (detached, POSIX), which Ctrl-C and a hook's terminate do not reach: the runner kills the trees itself on an interrupt and exits 128 + the signal number (UMB3-006)
  const handlers = [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]].map(([sig, num]) => [sig, () => stop.halt({ sig, num })]);
  for (const [sig, h] of handlers) process.on(sig, h);
  let ran;
  // a run that throws must still end: a live timer would hold the hook until the time limit
  try { ran = await runInWaves([...bytes.keys()], stop, emit, kept); } finally {
    clearTimeout(timer);
    for (const [sig, h] of handlers) process.off(sig, h);
  }
  const { total, unstarted, broke } = ran;
  const short = fellShort(total.counts, bytes, log, emit);
  total.bad += unread.length + short;
  const code = unread.length || short ? 1 : ran.code;
  if (total.mark) emit(process.stdout, totalBlock(total, Date.now() - startedAt));
  if (total.bad) emit(process.stderr, `gate-test-run: ${total.bad} of ${owed.run.length} test files failed\n`);
  if (owed.line) emit(process.stdout, `gate-test-run: ${owed.line}\n`);
  const why = stop.why;
  if (broke) emit(process.stderr, `gate-test-run: ${broke.message || broke}\n`);
  if (why) {
    emit(process.stderr, why.timedOut ? `gate-test-run: killed after ${Math.round(RUN_TIMEOUT_MS / 1000)} seconds (the time limit)\n`
      : why.hung ? `gate-test-run: ${why.hung} was killed after ${Math.round(FILE_TIMEOUT_MS / 1000)} seconds (the time limit of one file)\n`
        : `gate-test-run: interrupted by ${why.sig}; the test tree was killed\n`);
  }
  if ((why || broke) && unstarted) emit(process.stderr, `gate-test-run: ${unstarted} of ${owed.run.length} test files had not started\n`);
  const whole = kept.close();

  if (code === 0 && !why) {
    owed.passed();
    if (tmpLog) fs.rmSync(tmpLog, { force: true });
    // an older kept log goes; a newer one belongs to a failing run that finished beside this one
    const older = log ? fs.statSync(log, { throwIfNoEntry: false }) : undefined;
    if (older && older.mtimeMs < startedAt) fs.rmSync(log, { force: true });
    return 0;
  }
  // publish: the temporary log replaces the kept one in one rename; where the rename is refused (a reader holds the target open on Windows) the temporary log itself is the kept one
  let keptAt = null;
  if (whole) { try { fs.renameSync(tmpLog, log); keptAt = log; } catch { keptAt = tmpLog; } }
  console.error(keptAt
    ? `gate-test-run: this failing run's whole output is kept at ${keptAt}`
    : 'gate-test-run: there is no git directory here, so the output was not kept');
  if (why && why.sig) return 128 + why.num;
  return 1; // a killed run too
}

try { process.exitCode = await main(process.argv.slice(2)); } catch (e) { console.error(`gate-test-run: ${e && e.message ? e.message : e}`); process.exitCode = 1; }
