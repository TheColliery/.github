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

test('a test file that cannot be read is named and fails the run, and every other file still runs', () => {
  const dir = scratchRepo();
  fs.mkdirSync(path.join(dir, 'folder.test.mjs')); // it is there, and reading it fails on every system
  const r = run(dir, ['folder.test.mjs', 'good.test.mjs', 'bad.test.mjs']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^FAIL folder\.test\.mjs: .*EISDIR/m);
  for (const mark of [/GREEN-STDERR-MARKER/, /CHILD-STDERR-MARKER/]) assert.match(r.stdout + r.stderr, mark);
  assert.match(r.stderr, /^gate-test-run: 2 of 3 test files failed$/m);
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /^FAIL folder\.test\.mjs: /m);
  const alone = run(dir, ['folder.test.mjs']);
  assert.deepEqual([alone.status, /^gate-test-run: 1 of 1 test files failed$/m.test(alone.stderr)], [1, true], alone.stderr);
});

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

test('a test file gets no GIT_ name of the hook: one that runs git with no environment of its own changes its own repository, never the one GIT_DIR names -- RED before 2026-12-17', () => {
  const planted = scratchRepo(); const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'inherits.test.mjs'), "import test from 'node:test';\nimport { spawnSync } from 'node:child_process';\ntest('a fixture', () => { spawnSync('git', ['config', 'planted.key', 'moved'], { timeout: 30000 }); });\n");
  const config = (d) => fs.readFileSync(path.join(d, '.git', 'config'), 'utf8');
  const before = config(planted);
  const r = run(dir, ['inherits.test.mjs'], { GIT_DIR: path.join(planted, '.git'), GIT_WORK_TREE: planted, GIT_INDEX_FILE: path.join(planted, '.git', 'index') });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(config(planted), before, 'the repository the hook named is untouched');
  assert.match(config(dir), /moved/, 'the fixture wrote in its own repository');
});

test('usage: no test file, or a missing one, is an error that names it (the roster rule: node --test ignores a missing file)', () => {
  const dir = scratchRepo();
  assert.equal(run(dir, []).status, 64);
  const miss = run(dir, ['good.test.mjs', 'nope.test.mjs']);
  assert.equal(miss.status, 1); assert.match(miss.stderr, /missing test file: nope\.test\.mjs/);
  assert.equal(run(dir, ['--help']).status, 0);
});

test('a hook\'s second run leaves a carried test out and says so; a failing run earns no receipt, and a test file never sees the hook\'s switch', () => {
  const dir = scratchRepo();
  const hook = { OWED_TESTS_ONLY: '1', CI: '', GITHUB_ACTIONS: '' };
  fs.writeFileSync(path.join(dir, 'env.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert';\ntest('no switch', () => assert.equal(process.env.OWED_TESTS_ONLY, undefined));\n");
  const carried = 'scripts/lib/wave-run.test.mjs';
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'good.test.mjs'), path.join(dir, carried));
  for (let i = 0; i < 2; i++) assert.doesNotMatch(run(dir, [carried, 'bad.test.mjs'], hook).stdout, /left out/, 'a failing list is run again each time');
  const first = run(dir, [carried, 'env.test.mjs'], hook);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /pass 2$/m);
  const second = run(dir, [carried, 'env.test.mjs'], hook);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /pass 1$/m);
  assert.match(second.stdout, /^gate-test-run: left out 1 of 2 test files: /m);
  const none = run(dir, [carried], hook);
  assert.deepEqual([none.status, /left out 1 of 1 test files/.test(none.stdout)], [0, true], none.stdout + none.stderr);
  assert.match(run(dir, [carried, 'env.test.mjs'], { ...hook, OWED_TESTS_ONLY: '' }).stdout, /pass 2$/m, 'by hand it runs');
});

test('a runner child that ends on a code of its own is answered as 1, never handed on: a hook\'s reader may keep only a part of a larger code', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'nine.cjs'), "if (process.execArgv.includes('--test')) process.exit(9);\n");
  const r = run(dir, ['good.test.mjs'], { NODE_OPTIONS: '--require ./nine.cjs' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('a test file with no test in it fails the run by name; so does one whose tests are all skipped', () => {
  const dir = scratchRepo();
  const files = { 'empty.test.mjs': '', 'quits.test.mjs': "import test from 'node:test';\nprocess.exit(0);\ntest('never', () => {});\n", 'hollow.test.mjs': "import { describe } from 'node:test';\ndescribe('nothing in it', () => {});\n",
    'skipped.test.mjs': "import test from 'node:test';\ntest('not here', { skip: 'no such thing here' }, () => {});\n" };
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  const r = run(dir, ['good.test.mjs', ...Object.keys(files)]);
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual([...r.stderr.matchAll(/^gate-test-run: (\S+) ended with no test of its own/gm)].map((m) => m[1]).sort(), ['empty.test.mjs', 'hollow.test.mjs', 'quits.test.mjs', 'skipped.test.mjs']);
  assert.deepEqual([/^. pass (\d+)$/m.exec(r.stdout)[1], /^gate-test-run: 4 of 5 test files failed$/m.test(r.stderr)], ['1', true], 'a refused file adds nothing to what passed');
  assert.equal(run(dir, ['good.test.mjs'], { FORCE_COLOR: '1' }).status, 0, 'colour asked for by the caller hides no count');
});

test('a skipped test with no reason fails the run by name, in either report; one with a reason does not', () => {
  const dir = scratchRepo();
  const head = "import test from 'node:test';\ntest('runs', () => {});\n";
  fs.writeFileSync(path.join(dir, 'why.test.mjs'), `${head}test('ends in # SKIP', () => {});\ntest('a', { skip: 'no zip here' }, () => {});\ntest('b', (t) => t.skip('no link here'));\n`);
  fs.writeFileSync(path.join(dir, 'bare.test.mjs'), `${head}test('one # SKIP', { skip: true }, () => {});\ntest('two', async (t) => { await t.test('inner', (u) => u.skip()); });\n`);
  for (const env of [{}, { NODE_OPTIONS: '--test-reporter=tap' }]) {
    assert.equal(run(dir, ['why.test.mjs'], env).status, 0);
    const r = run(dir, ['why.test.mjs', 'bare.test.mjs'], env);
    assert.equal(r.status, 1, r.stdout);
    assert.deepEqual([...r.stderr.matchAll(/^gate-test-run: (\S+) skips a test and gives no reason: (.*)$/gm)].map((m) => [m[1], m[2].replaceAll('\\', '')]), [['bare.test.mjs', 'one # SKIP'], ['bare.test.mjs', 'inner']]);
    assert.match(r.stderr, /^gate-test-run: 1 of 2 test files failed$/m);
  }
});

test('a file that fails for a skip with no reason leaves no count: the count of before stays, or none is kept', () => {
  const dir = scratchRepo();
  const counts = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.git', 'tests-counted'), 'utf8')); } catch { return {}; } };
  const write = (skip) => fs.writeFileSync(path.join(dir, 'skips.test.mjs'), `import test from 'node:test';\ntest('runs', () => {});\ntest('left out', { skip: ${skip} }, () => {});\n`);
  write('true');
  assert.equal(run(dir, ['skips.test.mjs', 'good.test.mjs']).status, 1);
  assert.deepEqual(Object.keys(counts()), ['good.test.mjs'], 'the green file of the run is counted, the failed one is not');
  write("'not on this system'");
  assert.equal(run(dir, ['skips.test.mjs']).status, 0);
  assert.equal(counts()['skips.test.mjs'][1], 2);
});

test('both git hooks run the suite through the runner, and still name every test file twice (the roster)', () => {
  for (const h of ['pre-commit', 'pre-push']) {
    const t = fs.readFileSync(path.join(ROOT, '.githooks', h), 'utf8');
    assert.match(t, /^OWED_TESTS_ONLY=1 node scripts\/gate-test-run\.mjs scripts\/verify-landing\.test\.mjs/m, h);
    assert.doesNotMatch(t, /^node --test /m, h + ': no bare node --test left');
  }
});

// A-5 (pass 14): the runner is a harness child, so it carries a heap cap and a kill-timeout (testing.md's harness-child line; AGENTS.md,
// the runaway test child). A hung test file must not hold a hook forever, and its whole process tree dies with it.
test('the test children run under a heap cap (about 2 GB), not the default of this machine -- RED before the cap', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'heap.test.mjs'), "import v8 from 'node:v8';\nimport test from 'node:test';\ntest('heap', () => console.log('HEAP-LIMIT-MB=' + Math.round(v8.getHeapStatistics().heap_size_limit / 1048576)));\n");
  const r = run(dir, ['heap.test.mjs']);
  assert.equal(r.status, 0, r.stderr);
  const mb = Number(r.stdout.match(/HEAP-LIMIT-MB=(\d+)/)[1]);
  assert.ok(mb >= 1900 && mb <= 2300, 'heap limit ' + mb + ' MB');
});

test('a run past its time limit is killed with its whole tree, says so, keeps its output, and exits 1 -- RED before the timeout', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'hang.test.mjs'), "process.stderr.write('HANG-STARTED\\n');\nsetInterval(() => {}, 1000);\n");
  const r = run(dir, ['hang.test.mjs'], { GATE_TEST_RUN_TIMEOUT_MS: '4000' });
  assert.equal(r.status, 1); // a runner that hung is killed by run()'s own clock and has no status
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

// UMB4-181 (1): the gate released the whole suite at once after one reading. It now starts each further file only on a fresh reading of this machine (the carried
// wave-run.mjs / machine-reading.mjs reading), so these legs lay the runner out in a scratch tree beside a FAKE reader that answers what the test says: the machine
// of the day decides nothing here. Every expected test is looked for by NAME.
// `ceiling` rewrites the copy's own ceiling line, so a leg about the ceiling meets it on a machine of any size; the line is pinned: a changed formula fails here
const CEILING_LINE = 'const AT_ONCE = Math.max(1, os.availableParallelism() - 1);';
// `readMs` rewrites the copy's own clock of one reading (the test's scaled clock); `reader` is the whole fake reader, where an exit code alone is not enough
const READ_LINE = 'const READ_TIMEOUT_MS = 30000;';
function laidOut(verdictExit, { ceiling, readMs, reader = ["process.stdout.write('{}');", `process.exitCode = ${verdictExit};`] } = {}) {
  const dir = scratchRepo();
  const lib = path.join(dir, 'gate', 'templates', 'overlay-coal-skill', 'scripts', 'lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.mkdirSync(path.join(dir, 'gate', 'scripts'));
  const runner = path.join(dir, 'gate', 'scripts', 'gate-test-run.mjs');
  const source = fs.readFileSync(RUNNER, 'utf8');
  assert.equal(source.split(CEILING_LINE).length, 2, 'the ceiling is Node\'s own default for files at once');
  assert.equal(source.split(READ_LINE).length, 2, 'one reading has a clock of 30 seconds');
  const scaled = readMs === undefined ? source : source.replace(READ_LINE, `const READ_TIMEOUT_MS = ${readMs};`);
  fs.writeFileSync(runner, ceiling === undefined ? scaled : scaled.replace(CEILING_LINE, `const AT_ONCE = ${ceiling};`));
  fs.copyFileSync(path.join(ROOT, 'templates', 'overlay-coal-skill', 'scripts', 'lib', 'wave-run.mjs'), path.join(lib, 'wave-run.mjs'));
  fs.mkdirSync(path.join(path.dirname(runner), 'lib'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'lib', 'owed-tests.mjs'), path.join(path.dirname(runner), 'lib', 'owed-tests.mjs'));
  fs.writeFileSync(path.join(lib, 'machine-reading.mjs'), [...reader, ''].join('\n'));
  // each file marks its start and its end in one trace file and stays up long enough for a second one to start beside it
  for (const n of WAVE_NAMES) fs.writeFileSync(path.join(dir, `${n}.test.mjs`), [
    "import test from 'node:test';",
    "import fs from 'node:fs';",
    `test('wave leg ${n}', async () => {`,
    "  fs.appendFileSync(process.env.TRACE, 'start;');",
    '  await new Promise((r) => setTimeout(r, 1500));',
    "  fs.appendFileSync(process.env.TRACE, 'end;');",
    '});',
    '',
  ].join('\n'));
  return { dir, runner, trace: path.join(dir, 'trace') };
}
const WAVE_NAMES = ['one', 'two', 'three'];
const WAVE_FILES = WAVE_NAMES.map((n) => `${n}.test.mjs`);
const runLaid = (w, files = WAVE_FILES, extra = {}) => spawnSync(process.execPath, ['--max-old-space-size=512', w.runner, ...files], { cwd: w.dir, encoding: 'utf8', timeout: 120000, env: childEnv(w.dir, { TRACE: w.trace, ...extra }) });
// the most files that were up at one moment
const peak = (trace) => fs.readFileSync(trace, 'utf8').split(';').filter(Boolean).reduce((a, mark) => { const now = a.now + (mark === 'start' ? 1 : -1); return { now, max: Math.max(a.max, now) }; }, { now: 0, max: 0 }).max;
// a line of the summary block, in either reporter's spelling (spec on Node 23 and later, TAP on Node 22 when piped)
const summaryLines = (stdout, line) => (stdout.match(new RegExp(`^(?:ℹ|#) ${line}$`, 'gm')) ?? []).length;

test('while the machine reads WAIT the files run one at a time, every one of them runs, and the output ends in ONE summary of the whole run -- RED before UMB4-181 (1)', () => {
  const w = laidOut(1);
  const r = runLaid(w);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(peak(w.trace), 1, 'a WAIT holds the next file until a running one ends');
  for (const n of WAVE_NAMES) assert.match(r.stdout, new RegExp(`wave leg ${n}`));
  for (const line of ['tests 3', 'pass 3', 'fail 0']) assert.equal(summaryLines(r.stdout, line), 1, `${line}: ${r.stdout}`);
  assert.equal(summaryLines(r.stdout, 'tests 1'), 0, 'no per-file summary beside the total');
});

for (const [name, verdictExit] of [['BREATHE', 0], ['a reading it cannot take (unmeasured never blocks)', 2]]) {
  test(`on ${name} files start beside each other, up to the ceiling and no further`, () => {
    const w = laidOut(verdictExit, { ceiling: 2 });
    const r = runLaid(w);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(peak(w.trace), 2, 'two are up together, and with three listed a third never joins them');
  });
}

test('a failure in a held run is the failure of the run: exit 1, the later files still run, the total counts them all, and the log keeps it', () => {
  const w = laidOut(1);
  const r = runLaid(w, ['bad.test.mjs', 'one.test.mjs']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /wave leg one/);
  assert.match(r.stdout, /planted failure/);
  assert.equal(summaryLines(r.stdout, 'tests 2'), 1, r.stdout);
  assert.equal(summaryLines(r.stdout, 'fail 1'), 1, r.stdout);
  assert.match(fs.readFileSync(LOG(w.dir), 'utf8'), /planted failure/);
});

test('a reader that refuses its arguments (a defect of ours) fails the gate at once, by name, with its log kept and named: no file is released unread and the hook is not held to the time limit', (t) => {
  if (os.availableParallelism() < 3) { t.skip('with two CPUs or fewer the ceiling is one file at a time, so no reading is ever taken for the reader to refuse'); return; }
  const w = laidOut(64);
  const r = runLaid(w);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /machine-reading refused its arguments/);
  assert.doesNotMatch(r.stderr, /killed after/, 'it ended by the refusal, not by a clock');
  assert.match(r.stderr, /gate-test-run: this failing run's whole output is kept at .*hook-test-last\.log/);
  assert.match(fs.readFileSync(LOG(w.dir), 'utf8'), /machine-reading refused its arguments/, 'the reason is in the kept log');
  assert.deepEqual(fs.readdirSync(path.join(w.dir, '.git')).filter((n) => /hook-test-last\.log\./.test(n)), [], 'no unfinished log is left behind');
});

test('the time limit ends a held run too: the running file is killed with its output kept, and the held file never starts', () => {
  const w = laidOut(1);
  fs.writeFileSync(path.join(w.dir, 'hang.test.mjs'), ["process.stderr.write('HANG-STARTED' + String.fromCharCode(10));", 'setInterval(() => {}, 1000);', ''].join('\n'));
  const r = runLaid(w, ['hang.test.mjs', 'one.test.mjs'], { GATE_TEST_RUN_TIMEOUT_MS: '4000' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /killed after 4 seconds \(the time limit\)/);
  assert.match(fs.readFileSync(LOG(w.dir), 'utf8'), /HANG-STARTED/);
  assert.ok(!fs.existsSync(w.trace), 'the held file never started');
});

// UMB4-188, 1.A: a reader that never answers cost its whole clock again for every file after the first, so the hook's own roster passed the whole-run limit.
test('a reader that does not answer within its clock is asked once and not again: the whole roster still runs inside the run limit -- RED before UMB4-188', () => {
  const w = laidOut(null, { ceiling: 2, readMs: 4000, reader: ["import fs from 'node:fs';", "fs.appendFileSync(process.env.ASKED, 'asked;');", 'setInterval(() => {}, 1000);'] });
  // eight files: asked before each of the seven further ones, the readings alone are 28 seconds against a 20 second limit
  const names = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `quick${n}`);
  for (const n of names) fs.writeFileSync(path.join(w.dir, `${n}.test.mjs`), `import test from 'node:test';\ntest('silent leg ${n}', () => {});\n`);
  const asked = path.join(w.dir, 'asked');
  const r = runLaid(w, names.map((n) => `${n}.test.mjs`), { ASKED: asked, GATE_TEST_RUN_TIMEOUT_MS: '20000' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const n of names) assert.match(r.stdout, new RegExp(`silent leg ${n}`));
  assert.equal(summaryLines(r.stdout, 'tests 8'), 1, r.stdout);
  assert.equal(fs.readFileSync(asked, 'utf8'), 'asked;', 'one reading was asked for, not one per file');
  assert.match(r.stderr, /gate-test-run: a machine reading did not answer within 4 seconds; none is taken for the rest of this run/);
});

test('a reading that is unmeasured at once is asked for again before the next file: only a reading that outlives its clock is the last', () => {
  const w = laidOut(null, { ceiling: 2, reader: ["import fs from 'node:fs';", "fs.appendFileSync(process.env.ASKED, 'asked;');", 'process.exitCode = 2;'] });
  const asked = path.join(w.dir, 'asked');
  const r = runLaid(w, WAVE_FILES, { ASKED: asked });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.readFileSync(asked, 'utf8').split('asked;').length - 1 > 1, 'asked more than once');
  assert.doesNotMatch(r.stderr, /did not answer within/);
});

// 1.B: the file that was running ends while the runner is still waiting for the reading, and the reading then says WAIT. Nothing is left to wake the runner.
test('a WAIT that arrives after the last running file has ended starts the next file at once: the runner does not wait for an end that already happened', () => {
  const w = laidOut(null, { ceiling: 2, reader: [
    "import fs from 'node:fs';",
    'const until = Date.now() + 20000;',
    "const ended = () => fs.existsSync(process.env.TRACE) && fs.readFileSync(process.env.TRACE, 'utf8').includes('end;');",
    'while (!ended() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));',
    'await new Promise((r) => setTimeout(r, 3000)); // time for the runner to see that file close',
    "process.stdout.write('{}');",
    'process.exitCode = 1;',
  ] });
  const r = runLaid(w, ['one.test.mjs', 'two.test.mjs'], { GATE_TEST_RUN_TIMEOUT_MS: '30000' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const n of ['one', 'two']) assert.match(r.stdout, new RegExp(`wave leg ${n}`));
  assert.equal(summaryLines(r.stdout, 'tests 2'), 1, r.stdout);
});

// 1.C: a `node --test` process that dies by a signal has no exit code, and no code is not a pass. A fixture that kills only ITSELF never gets there: it runs in a
// child of that process, which reports its death as exit 1. So the second fixture kills its parent, the process the runner started, and the last assertion
// runs the same fixture against the line turned to 0, so that a fixture which stops reaching the line fails here instead of passing for nothing.
const NO_CODE_LINE = 'if (c !== 0) code = 1;';
test('a test run that dies by a signal fails the gate: exit 1 -- venue-only: a death by signal is observable on POSIX, so it skips visibly where it is not', (t) => {
  const w = laidOut(0);
  const { dir } = w;
  const source = fs.readFileSync(w.runner, 'utf8');
  assert.equal(source.split(NO_CODE_LINE).length, 2, 'the line that reads a missing exit code as a failure, held on every platform');
  const probe = spawnSync(process.execPath, ['--max-old-space-size=64', '-e', "process.kill(process.pid, 'SIGKILL'); setTimeout(() => {}, 5000)"], { timeout: 30000, env: sandboxEnv(dir) });
  if (probe.signal !== 'SIGKILL') { t.skip(`a self-kill is not reported as a signal here (status ${probe.status}, signal ${probe.signal}): the ubuntu and macOS runners clear this`); return; }
  fs.writeFileSync(path.join(w.dir, 'selfkill.test.mjs'), "process.kill(process.pid, 'SIGKILL');\n");
  fs.writeFileSync(path.join(w.dir, 'runkill.test.mjs'), "process.kill(process.ppid, 'SIGKILL');\nprocess.kill(process.pid, 'SIGKILL');\n");
  for (const f of ['selfkill.test.mjs', 'runkill.test.mjs']) {
    const r = runLaid(w, [f]);
    assert.equal(r.status, 1, `${f}: ${r.stdout}${r.stderr}`);
  }
  fs.writeFileSync(w.runner, source.replace(NO_CODE_LINE, 'if (c) code = 1;'));
  assert.equal(runLaid(w, ['runkill.test.mjs']).status, 0, 'the second fixture reaches that line');
});

// A test that prints in a loop: the runner holds a bounded part of one file's output; past the bound it goes to the log as it arrives.
const LOUD_BYTES = 96 * 65536;
const loudFile = (dir) => fs.writeFileSync(path.join(dir, 'loud.test.mjs'), [
  "import test from 'node:test';",
  "import fs from 'node:fs';",
  "test('loud leg', async () => {",
  "  const say = (text) => process.stdout.write(text + String.fromCharCode(10));",
  "  say('LOUD-FIRST');",
  "  for (let i = 0; i < 96; i++) say('x'.repeat(65535));",
  "  say('LOUD-LAST');",
  '  const until = Date.now() + 60000;',
  "  while (!fs.existsSync(process.env.GO_FILE) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));",
  '});',
  '',
].join('\n'));

test('a file that prints past the bound is in the log while it still runs, and the hook is shown only its newest part, with a line that says so', async () => {
  const dir = scratchRepo();
  loudFile(dir);
  const go = path.join(dir, 'go');
  const child = spawn(process.execPath, ['--max-old-space-size=512', RUNNER, 'loud.test.mjs'], { cwd: dir, env: childEnv(dir, { GO_FILE: go }), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
  const out = [];
  let err = '';
  child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((resolve) => child.on('close', resolve));
  const logged = () => fs.readdirSync(path.join(dir, '.git')).filter((n) => /^hook-test-last\.log/.test(n)).reduce((n, f) => Math.max(n, fs.statSync(path.join(dir, '.git', f), { throwIfNoEntry: false })?.size ?? 0), 0);
  try {
    await waitFor(() => logged() > LOUD_BYTES - 1024 * 1024, 40000);
    fs.writeFileSync(go, 'go');
    assert.equal(await exited, 0, err);
  } finally { fs.writeFileSync(go, 'go'); child.kill(); }
  const shown = Buffer.concat(out).toString('utf8');
  // `assert.ok` on `includes`: a failing `assert.match` would print megabytes
  assert.ok(shown.includes('LOUD-LAST'), 'the newest part is shown');
  assert.ok(!shown.includes('LOUD-FIRST'), 'the oldest part is not');
  assert.ok(shown.length < LOUD_BYTES - 1024 * 1024, `the hook was shown ${shown.length} characters`);
  assert.match(err, /gate-test-run: loud\.test\.mjs printed [0-9]+ bytes; only the newest [0-9]+ are shown here/);
  assert.ok(shown.includes('loud leg'));
  assert.equal(summaryLines(shown, 'tests 1'), 1, 'its counts are in the total');
});

test('at the whole-run limit nothing a loud file printed is lost: the kept log holds its first line and its last', () => {
  const dir = scratchRepo();
  loudFile(dir);
  const r = spawnSync(process.execPath, ['--max-old-space-size=512', RUNNER, 'loud.test.mjs'], { cwd: dir, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024, env: childEnv(dir, { GO_FILE: path.join(dir, 'never'), GATE_TEST_RUN_TIMEOUT_MS: '20000' }) });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /killed after 20 seconds/);
  const log = fs.readFileSync(LOG(dir), 'utf8');
  assert.ok(log.includes('LOUD-FIRST') && log.includes('LOUD-LAST'), 'the kept log holds both ends');
  assert.equal(log.split('LOUD-LAST').length - 1, 1, 'and nothing is written to it twice');
  assert.ok(!r.stdout.includes('LOUD-FIRST'), 'the runner did not hold it all to the end');
});

// UMB4-250: one whole-run clock of 1200 seconds served every load. A WAIT turns the waves into one file at a time (never into idle: the first file always runs and a WAIT
// only holds the next), so on a busy machine a green suite outlasted the clock and was killed with nothing failed. Each running file now has a clock of its own, which is what
// ends a hang, and the whole-run clock is only the backstop. These legs divide every clock of a laid-out copy by one factor, so the old limit of 1200 seconds is 20 seconds
// here and no test waits for a real one.
const SCALE = 60;
const OLD_RUN_LIMIT_MS = 1200000;
function scaleClocks(w) {
  const source = fs.readFileSync(w.runner, 'utf8');
  const out = source.replace(/^(const (?:FILE|RUN)_TIMEOUT_MS = .*?)(\d{5,});/gm, (_, head, ms) => `${head}${Number(ms) / SCALE};`);
  assert.notEqual(out, source, 'a clock of the runner was scaled');
  fs.writeFileSync(w.runner, out);
}

test('a run that a WAIT holds past the old whole-run limit still passes: the files run one at a time, each inside its own clock -- RED before UMB4-250', () => {
  const w = laidOut(1);
  scaleClocks(w);
  const names = [1, 2, 3, 4, 5, 6, 7].map((n) => `held${n}`);
  const HELD_MS = 3000;
  assert.ok(names.length * HELD_MS > OLD_RUN_LIMIT_MS / SCALE, 'one after another, these files last longer than the old limit, scaled');
  for (const n of names) fs.writeFileSync(path.join(w.dir, `${n}.test.mjs`), `import test from 'node:test';\nimport fs from 'node:fs';\ntest('held leg ${n}', async () => { fs.appendFileSync(process.env.TRACE, 'start;'); await new Promise((r) => setTimeout(r, ${HELD_MS})); fs.appendFileSync(process.env.TRACE, 'end;'); });\n`);
  const r = runLaid(w, names.map((n) => `${n}.test.mjs`));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(w.trace, 'utf8').split('end;').length - 1, names.length, 'every file ran to its end');
  assert.equal(peak(w.trace), 1, 'never two up, so the run did last past the old limit');
  assert.equal(summaryLines(r.stdout, 'tests 7'), 1, r.stdout);
  assert.equal(summaryLines(r.stdout, 'fail 0'), 1, r.stdout);
});

test('a hung test file is still killed, at its own clock and long before the whole-run backstop: its output is kept and the held file never starts -- RED before UMB4-250', () => {
  const w = laidOut(1);
  scaleClocks(w);
  fs.writeFileSync(path.join(w.dir, 'hang.test.mjs'), ["process.stderr.write('HANG-STARTED' + String.fromCharCode(10));", 'setInterval(() => {}, 1000);', ''].join('\n'));
  const r = runLaid(w, ['hang.test.mjs', 'one.test.mjs']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /gate-test-run: hang\.test\.mjs was killed after 15 seconds \(the time limit of one file\)/);
  assert.match(r.stderr, /gate-test-run: 1 of 2 test files had not started/);
  assert.match(fs.readFileSync(LOG(w.dir), 'utf8'), /HANG-STARTED/);
  assert.ok(!fs.existsSync(w.trace), 'the held file never started');
});

// The two legs above lay out a WAIT, one file at a time, so a clock that only a lone file got would pass them both. Here the hang starts third, beside two running files.
test('a hung file that starts beside running files, three at once, is killed at its own clock, not at the whole-run backstop', () => {
  const w = laidOut(0, { ceiling: 3 });
  scaleClocks(w);
  // each healthy file stays up until the hang has started (a bounded wait), so "beside" does not depend on the machine
  for (const n of ['first', 'second']) fs.writeFileSync(path.join(w.dir, `${n}.test.mjs`), [
    "import test from 'node:test';",
    "import fs from 'node:fs';",
    `test('beside leg ${n}', async () => {`,
    "  fs.appendFileSync(process.env.TRACE, 'start;');",
    "  for (let i = 0; i < 600 && !fs.readFileSync(process.env.TRACE, 'utf8').includes('hang;'); i++) await new Promise((r) => setTimeout(r, 50));",
    "  fs.appendFileSync(process.env.TRACE, 'end;');",
    '});',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(w.dir, 'hang.test.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(process.env.TRACE, 'hang;');\nsetInterval(() => {}, 1000);\n");
  const r = runLaid(w, ['first.test.mjs', 'second.test.mjs', 'hang.test.mjs']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const trace = fs.readFileSync(w.trace, 'utf8');
  assert.ok(trace.indexOf('hang;') >= 0 && trace.indexOf('hang;') < trace.indexOf('end;'), 'the hang started while both others were up: ' + trace);
  assert.match(r.stderr, /gate-test-run: hang\.test\.mjs was killed after 15 seconds \(the time limit of one file\)/);
});

// Two clocks can both fire before a killed tree closes. The copy below makes the second reason follow the first at once, so the order does not depend on timing.
const FILE_CLOCK_LINE = 'const clock = setTimeout(() => stop.halt({ hung: file }), FILE_TIMEOUT_MS);';
test('the first stop reason is the one reported: a later one does not replace it', () => {
  const w = laidOut(1);
  scaleClocks(w);
  const source = fs.readFileSync(w.runner, 'utf8');
  assert.equal(source.split(FILE_CLOCK_LINE).length, 2, 'the clock of one file');
  fs.writeFileSync(w.runner, source.replace(FILE_CLOCK_LINE, 'const clock = setTimeout(() => { stop.halt({ hung: file }); stop.halt({ timedOut: true }); }, FILE_TIMEOUT_MS);'));
  fs.writeFileSync(path.join(w.dir, 'hang.test.mjs'), 'setInterval(() => {}, 1000);\n');
  const r = runLaid(w, ['hang.test.mjs']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /hang\.test\.mjs was killed after 15 seconds \(the time limit of one file\)/);
  assert.doesNotMatch(r.stderr, /\(the time limit\)/, 'the second reason is not printed in its place');
});

test('a file that ran fewer tests than at its last green run, with the same bytes, fails the run by name', () => {
  const dir = scratchRepo();
  fs.writeFileSync(path.join(dir, 'list.txt'), 'a b c');
  const text = "import test from 'node:test';\nimport fs from 'node:fs';\nfor (const n of fs.readFileSync('list.txt', 'utf8').split(' ')) test(n, () => {});\n";
  fs.writeFileSync(path.join(dir, 'list.test.mjs'), text);
  const kept = path.join(dir, '.git', 'tests-counted');
  const go = (list, files = ['list.test.mjs', 'good.test.mjs']) => { fs.writeFileSync(path.join(dir, 'list.txt'), list); return run(dir, files); };
  assert.equal(go('a b c').status, 0, 'nothing is known of it yet');
  for (let i = 0; i < 2; i++) {
    const r = go('a b');
    assert.deepEqual([r.status, /^gate-test-run: list\.test\.mjs ran 2 tests, and 3 at its last green run with the same bytes; when that is meant, write 2 in place of 3 beside its name in .*tests-counted$/m.test(r.stderr), /^gate-test-run: 1 of 2 test files failed$/m.test(r.stderr)], [1, true, true], `and it is said again until the count is back: ${r.stderr}`);
  }
  assert.match(fs.readFileSync(LOG(dir), 'utf8'), /ran 2 tests, and 3 at/);
  // two files that fell short in one run are two
  fs.writeFileSync(path.join(dir, 'list-b.test.mjs'), text); const both = ['list.test.mjs', 'list-b.test.mjs', 'good.test.mjs'];
  assert.equal(go('a b c', both).status, 0);
  const two = go('a b', both);
  assert.deepEqual([two.status, [...two.stderr.matchAll(/^gate-test-run: (\S+) ran 2 tests, and 3 at/gm)].map((m) => m[1]).sort(), /^gate-test-run: 2 of 3 test files failed$/m.test(two.stderr)], [1, ['list-b.test.mjs', 'list.test.mjs'], true], two.stderr);
  assert.equal(go('a b', ['good.test.mjs']).status, 0, 'a run that leaves it out says nothing of it');
  assert.equal(go('a b').status, 1, 'and does not forget it');
  assert.equal(go('a b c d', ['list.test.mjs', 'bad.test.mjs']).status, 1);
  assert.match(go('a b c').stderr, /ran 3 tests, and 4 at/, 'a green file of a failing run counts');
  fs.writeFileSync(path.join(dir, 'list.test.mjs'), `${text}// changed\n`);
  assert.equal(go('a').status, 0, 'other bytes, another count');
  // a part of a test file that is shared out imports its tests: another branch changes them, and never a byte of the part
  fs.writeFileSync(path.join(dir, 'list-2.test.mjs'), "await import('./list.test.mjs?part=2');\n");
  assert.equal(go('a b', ['list-2.test.mjs']).status, 0);
  assert.match(go('a', ['list-2.test.mjs']).stderr, /list-2\.test\.mjs ran 1 tests, and 2 at/);
  fs.writeFileSync(path.join(dir, 'list.test.mjs'), `${text}// changed again\n`);
  assert.equal(go('a', ['list-2.test.mjs']).status, 0, 'the tests it imports have other bytes, so another count');
  fs.writeFileSync(kept, '{"list.test.mjs":');
  assert.equal(go('a').status, 0, 'a list that cannot be read is no list');
  fs.writeFileSync(kept, 'null');
  assert.equal(go('a b').status, 0);
  assert.equal(go('a').status, 1);
  const others = () => JSON.parse(fs.readFileSync(kept, 'utf8'))['good.test.mjs'];
  const good = others();
  fs.writeFileSync(kept, fs.readFileSync(kept, 'utf8').replace(/("list\.test\.mjs":\["[0-9a-f]{64}",)2\]/, '$11]'));
  assert.equal(go('a').status, 0, 'the way out the line names');
  assert.deepEqual(others(), good, 'and the count of every other file stays');
  fs.rmSync(kept);
  assert.equal(go('a').status, 0, 'no list, no count of before');
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git')).filter((n) => /tests-counted./.test(n)), []);
});
