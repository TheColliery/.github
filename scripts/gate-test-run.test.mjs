// UMB-412 ruling (5)(b): a git-hook run of the suite that fails must explain itself the NEXT time. A file-level failure of
// secret-gate.test.mjs was seen twice and never explained, because the hook's output scrolled away and the retry overwrote it. The hook
// now runs the suite through scripts/gate-test-run.mjs, which streams the runner's output as before and keeps the whole of a FAILING
// run (the runner prints every child's stderr into it) in a log under the git directory, which no git add can reach. A green run leaves
// nothing behind and prints nothing extra.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxEnv } from './lib/sandbox-env.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPTS, '..');
const RUNNER = path.join(SCRIPTS, 'gate-test-run.mjs');
const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// No inherited GIT_* (a hook sets them) and no NODE_TEST_CONTEXT (set by the outer runner: a child `node --test` would refuse to run, "called recursively").
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) && k !== 'NODE_TEST_CONTEXT'));
// every child of these tests: the parent's environment without those, in the scratch repository's own sandbox
const childEnv = (dir, extra = {}) => sandboxEnv(dir, extra, gitEnv());
function scratchRepo({ git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-test-run-'));
  made.push(dir);
  if (git) spawnSync('git', ['init', '-q', dir], { env: childEnv(dir), timeout: 30000 });
  fs.writeFileSync(path.join(dir, 'bad.test.mjs'), "import test from 'node:test';\ntest('boom', () => { process.stderr.write('CHILD-STDERR-MARKER\\n'); throw new Error('planted failure'); });\n");
  fs.writeFileSync(path.join(dir, 'crash.test.mjs'), "process.stderr.write('CRASH-STDERR-MARKER\\n');\nprocess.exit(3);\n");
  fs.writeFileSync(path.join(dir, 'good.test.mjs'), "import test from 'node:test';\ntest('ok', () => { process.stderr.write('GREEN-STDERR-MARKER\\n'); });\n");
  return dir;
}
const run = (dir, files, extraEnv = {}) => spawnSync(process.execPath, ['--max-old-space-size=512', RUNNER, ...files], { cwd: dir, encoding: 'utf8', timeout: 120000, env: childEnv(dir, extraEnv) });
const LOG = (dir) => path.join(dir, '.git', 'hook-test-last.log');

test('a failing run keeps its whole output in the git directory: the child\'s stderr, the failure, and a note naming the path; the exit code is the runner\'s', () => {
  const dir = scratchRepo();
  const r = run(dir, ['bad.test.mjs', 'good.test.mjs']);
  assert.equal(r.status, 1, r.stderr);
  assert.ok(fs.existsSync(LOG(dir)), 'the log is kept');
  const log = fs.readFileSync(LOG(dir), 'utf8');
  assert.match(log, /CHILD-STDERR-MARKER/); assert.match(log, /planted failure/);
  assert.match(r.stdout, /CHILD-STDERR-MARKER/, 'the output still streams to the hook as before');
  assert.match(r.stderr, /gate-test-run: this failing run's whole output is kept at .*hook-test-last\.log/);
});

test('a child that dies at once (the shape of the unexplained failure: a file-level failure after a fraction of a second) keeps its stderr too', () => {
  const dir = scratchRepo();
  const r = run(dir, ['crash.test.mjs']);
  assert.equal(r.status, 1);
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /CRASH-STDERR-MARKER/);
});

test('a green run leaves nothing behind, prints no note, and exits 0; an older kept log is removed by a green run', () => {
  const dir = scratchRepo();
  fs.writeFileSync(LOG(dir), 'an older failing run\n');
  const r = run(dir, ['good.test.mjs']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(LOG(dir)), 'no log left after a green run');
  assert.doesNotMatch(r.stdout + r.stderr, /gate-test-run/, 'no note on a green run');
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git')).filter((n) => /hook-test/.test(n)), []);
});

test('the latest failing run replaces the previous log (one log, never a growing pile)', () => {
  const dir = scratchRepo();
  run(dir, ['bad.test.mjs']);
  const first = fs.readFileSync(LOG(dir), 'utf8');
  run(dir, ['crash.test.mjs']);
  const second = fs.readFileSync(LOG(dir), 'utf8');
  assert.notEqual(first, second); assert.match(second, /CRASH-STDERR-MARKER/); assert.doesNotMatch(second, /CHILD-STDERR-MARKER/);
});

test('outside a git repository the suite still runs and its exit code is kept; only the log is skipped, and the note says so', () => {
  const dir = scratchRepo({ git: false });
  const bad = run(dir, ['bad.test.mjs']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no git directory here, so the output was not kept/);
  assert.equal(run(dir, ['good.test.mjs']).status, 0);
});

test('usage: no test file, or a missing one, is an error that names it (the roster rule: node --test ignores a missing file)', () => {
  const dir = scratchRepo();
  assert.equal(run(dir, []).status, 64);
  const miss = run(dir, ['good.test.mjs', 'nope.test.mjs']);
  assert.equal(miss.status, 1); assert.match(miss.stderr, /missing test file: nope\.test\.mjs/);
  assert.equal(run(dir, ['--help']).status, 0);
});

test('both git hooks run the suite through the runner, and still name every test file twice (the roster)', () => {
  for (const h of ['pre-commit', 'pre-push']) {
    const t = fs.readFileSync(path.join(ROOT, '.githooks', h), 'utf8');
    assert.match(t, /^node scripts\/gate-test-run\.mjs scripts\/verify-landing\.test\.mjs/m, h);
    assert.doesNotMatch(t, /^node --test /m, h + ': no bare node --test left');
  }
});

// A-5 (pass 14): the runner is a harness child, so it carries a heap cap and a kill-timeout (testing.md's harness-child line; AGENTS.md,
// the runaway test child). A hung test file must not hold a hook forever, and its whole process tree dies with it.
test('the test children run under a heap cap (about 2 GB), not the default of this machine -- RED before the cap', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'heap.test.mjs'), "import v8 from 'node:v8';\nconsole.log('HEAP-LIMIT-MB=' + Math.round(v8.getHeapStatistics().heap_size_limit / 1048576));\n");
  const r = run(dir, ['heap.test.mjs']);
  assert.equal(r.status, 0, r.stderr);
  const mb = Number(r.stdout.match(/HEAP-LIMIT-MB=(\d+)/)[1]);
  assert.ok(mb >= 1900 && mb <= 2300, 'heap limit ' + mb + ' MB');
});

test('a run past its time limit is killed with its whole tree, says so, keeps its output, and exits 1 -- RED before the timeout', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'hang.test.mjs'), "process.stderr.write('HANG-STARTED\\n');\nsetInterval(() => {}, 1000);\n");
  const t0 = Date.now();
  const r = run(dir, ['hang.test.mjs'], { GATE_TEST_RUN_TIMEOUT_MS: '4000' });
  assert.ok(Date.now() - t0 < 60000, 'it did not hang');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gate-test-run: killed after 4 seconds \(the time limit\)/);
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /HANG-STARTED/);
});

// 14h, UMB3-006 (CodeRabbit on gate-test-run.mjs): on POSIX the test children run in a process group of their own (detached), which Ctrl-C and a hook's terminate do NOT reach, so an interrupted
// hook left the whole suite running. The runner now kills the tree on SIGINT, SIGTERM and SIGHUP and exits 128 + the signal number. A signal cannot be caught on Windows (a terminate is
// abrupt), so this leg skips visibly there and the ubuntu and macOS runners clear it.
async function interrupt(signal, timeoutLimitMs = '600000') {
  const dir = scratchRepo();
  const pidFile = path.join(dir, 'child.pid');
  fs.writeFileSync(path.join(dir, 'hang.test.mjs'), "import fs from 'node:fs';\nfs.writeFileSync(process.env.PID_FILE, String(process.pid));\nprocess.stderr.write('HANG-STARTED\\n');\nsetInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, ['--max-old-space-size=512', RUNNER, 'hang.test.mjs'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(dir, { PID_FILE: pidFile, GATE_TEST_RUN_TIMEOUT_MS: timeoutLimitMs }) });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const closed = new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, sig })));
  for (let i = 0; i < 400 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(fs.existsSync(pidFile), 'the hung test file started');
  await new Promise((r) => setTimeout(r, 200));
  const testPid = Number(fs.readFileSync(pidFile, 'utf8'));
  child.kill(signal);
  const done = await Promise.race([closed, new Promise((r) => setTimeout(() => r('hung'), 30000))]);
  if (done === 'hung') { child.kill('SIGKILL'); }
  let alive = true;
  for (let i = 0; i < 100 && alive; i++) { try { process.kill(testPid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; } }
  if (alive) { try { process.kill(testPid, 'SIGKILL'); } catch { /* gone */ } }
  return { done, err, alive, log: fs.existsSync(LOG(dir)) ? fs.readFileSync(LOG(dir), 'utf8') : '' };
}

for (const [signal, number] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) {
  test(`an interrupt (${signal}) kills the whole test tree, says so, keeps the output, and exits ${128 + number} -- RED before 14h`, async (t) => {
    if (process.platform === 'win32') { t.skip('a signal is not caught on Windows (a terminate is abrupt): the ubuntu and macOS runners clear this'); return; }
    const r = await interrupt(signal);
    assert.notEqual(r.done, 'hung', 'the runner ended');
    assert.equal(r.done.code, 128 + number, r.err);
    assert.match(r.err, new RegExp(`gate-test-run: interrupted by ${signal}; the test tree was killed`));
    assert.equal(r.alive, false, 'the test file process is gone with its tree');
    assert.match(r.log, /HANG-STARTED/);
  });
}

// UMB3-032 (CodeRabbit Lfdb546b18086 concurrent runs, Lb4d1ac71f502 permissions): a hook run writes its own temporary log and publishes it only when it fails
const GATED_FAIL = `import test from 'node:test';
import fs from 'node:fs';
test('gated boom', async () => {
  const until = Date.now() + 60000;
  while (!fs.existsSync(process.env.GO_FILE) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  process.stderr.write('GATED-STDERR-MARKER');
  throw new Error('gated failure');
});
`;
const waitFor = async (fn, ms = 20000) => { const until = Date.now() + ms; while (!fn()) { if (Date.now() > until) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 50)); } };

test('a failing run that is still going keeps its log when a green run starts and ends beside it: the green run removes only a log older than itself -- RED before UMB3-032', async () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'gated.test.mjs'), GATED_FAIL);
  const go = path.join(dir, 'go');
  const failing = spawn(process.execPath, ['--max-old-space-size=512', RUNNER, 'gated.test.mjs'], { cwd: dir, env: childEnv(dir, { GO_FILE: go }), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  const exited = new Promise((resolve) => failing.on('close', resolve));
  failing.stdout.resume(); failing.stderr.resume();
  try {
    await waitFor(() => fs.readdirSync(path.join(dir, '.git')).some((n) => /hook-test-last\.log/.test(n)));
    const green = run(dir, ['good.test.mjs']);
    assert.equal(green.status, 0, green.stderr);
    fs.writeFileSync(go, 'go');
    assert.equal(await exited, 1);
  } finally { fs.writeFileSync(go, 'go'); failing.kill(); }
  assert.ok(fs.existsSync(LOG(dir)), 'the failing run\'s log survived the green run');
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /GATED-STDERR-MARKER/);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git')).filter((n) => /hook-test-last\.log\./.test(n)), [], 'no temporary log is left behind');
});

test('a green run still removes an OLDER kept log, and the failing run replaces it whole (the one-log contract holds with the temporary file)', () => {
  const dir = scratchRepo();
  fs.writeFileSync(LOG(dir), 'an older failing run\n');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(LOG(dir), old, old);
  assert.equal(run(dir, ['good.test.mjs']).status, 0);
  assert.ok(!fs.existsSync(LOG(dir)));
  fs.writeFileSync(LOG(dir), 'an older failing run\n');
  fs.utimesSync(LOG(dir), old, old);
  run(dir, ['crash.test.mjs']);
  const log = fs.readFileSync(LOG(dir), 'utf8');
  assert.match(log, /CRASH-STDERR-MARKER/); assert.doesNotMatch(log, /an older failing run/);
});

test('a kept log is readable by its owner only (0600) even when an older log was wider -- venue-only: permission bits are observable on POSIX volumes, so it skips visibly where they are not', (t) => {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtr-mode-'));
  made.push(probeDir);
  const probe = path.join(probeDir, 'p');
  fs.writeFileSync(probe, 'x'); fs.chmodSync(probe, 0o600);
  const narrow = fs.statSync(probe).mode & 0o777; fs.chmodSync(probe, 0o644);
  const wide = fs.statSync(probe).mode & 0o777;
  if (narrow === wide || (narrow & 0o077) !== 0) { t.skip('this volume does not report permission bits'); return; }
  const dir = scratchRepo();
  fs.writeFileSync(LOG(dir), 'an older wide log\n', { mode: 0o644 }); fs.chmodSync(LOG(dir), 0o644);
  run(dir, ['bad.test.mjs']);
  assert.equal(fs.statSync(LOG(dir)).mode & 0o077, 0, 'no group or other bits on the kept log');
});

test('a green run that is still going when a failing run finishes and publishes does not delete that log on its own way out (the log is newer than the green run) -- RED before UMB3-032', async () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'gated-good.test.mjs'), `import test from 'node:test';
import fs from 'node:fs';
test('gated ok', async () => {
  const until = Date.now() + 60000;
  while (!fs.existsSync(process.env.GO_FILE) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
});
`);
  const go = path.join(dir, 'go');
  const green = spawn(process.execPath, ['--max-old-space-size=512', RUNNER, 'gated-good.test.mjs'], { cwd: dir, env: childEnv(dir, { GO_FILE: go }), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  const exited = new Promise((resolve) => green.on('close', resolve));
  green.stdout.resume(); green.stderr.resume();
  try {
    await waitFor(() => fs.readdirSync(path.join(dir, '.git')).some((n) => /hook-test-last\.log/.test(n)));
    const failing = run(dir, ['crash.test.mjs']);
    assert.equal(failing.status, 1);
    assert.ok(fs.existsSync(LOG(dir)), 'the failing run published its log');
    fs.writeFileSync(go, 'go');
    assert.equal(await exited, 0);
  } finally { fs.writeFileSync(go, 'go'); green.kill(); }
  assert.ok(fs.existsSync(LOG(dir)), 'the green run\'s cleanup left the newer failing log alone');
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /CRASH-STDERR-MARKER/);
});
