import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARRIED, owedTests } from './lib/owed-tests.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const GATE = 'scripts/secret-gate.test.mjs', WAVE = 'tpl/scripts/lib/wave-run.test.mjs', OTHER = 'scripts/other.test.mjs';
const ALL = [OTHER, GATE, WAVE];
const HOOK = { OWED_TESTS_ONLY: '1' };
const MADE = [];
after(() => { for (const d of MADE) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); });

// a clone whose whole list passed once at its one commit
function clone() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-tests-'));
  MADE.push(root);
  for (const f of [...ALL, 'scripts/secret-gate.mjs', 'scripts/lib/secret-scan.mjs', ...['wave-run', 'machine-reading', 'stdout-sync'].map((n) => `tpl/scripts/lib/${n}.mjs`)]) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), `${f}\n`);
  }
  for (const a of [['init', '-q', '--template=', '.'], ['add', '-A']]) git(root, ...a);
  fs.mkdirSync(path.join(root, '.git', 'hooks'));
  fs.writeFileSync(path.join(root, '.git', 'hooks', 'pre-push'), 'x');
  const first = owedTests(root, ALL, HOOK);
  assert.deepEqual([first.run, first.line], [ALL, ''], 'nothing passed here yet: every test is owed');
  first.passed();
  return root;
}
function git(root, ...a) {
  const r = spawnSync('git', a, { cwd: root, encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(r.status, 0, r.stderr);
}
const change = (root, f) => fs.appendFileSync(path.join(root, f), ' ');
const run = (root, files = ALL, env = HOOK) => owedTests(root, files, env).run;

test('the same tree and the same list: nothing is owed, and one line says so and how to run them again', () => {
  const root = clone();
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual([owed.run, owed.left], [[], ALL]);
  assert.match(owed.line, /^left out all 3 test files: the same list passed on this very tree at \d{4}-.*CI runs them; delete .*tests-passed to run them here again$/);
});

test('another tree owes the repository\'s own tests again, and leaves out the carried ones alone', () => {
  const root = clone();
  change(root, OTHER);
  git(root, 'add', '-A');
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual([owed.run, owed.left], [[OTHER], [GATE, WAVE]]);
  assert.match(owed.line, /^left out 2 of 3 test files: /);
});

for (const [what, make] of [['an unstaged change', (r) => change(r, OTHER)], ['a file git does not track', (r) => fs.writeFileSync(path.join(r, 'new.txt'), '')]]) {
  test(`a checkout that is not one tree has no receipt for the whole list, and earns none: ${what}`, () => {
    const root = clone();
    make(root);
    const owed = owedTests(root, ALL, HOOK);
    assert.deepEqual(owed.run, [OTHER]);
    owed.passed();
    assert.deepEqual(run(root), [OTHER]);
  });
}

for (const [f, back] of [[GATE, [GATE]], ['scripts/secret-gate.mjs', [GATE]], ['scripts/lib/secret-scan.mjs', [GATE]], [WAVE, [WAVE]], ['tpl/scripts/lib/machine-reading.mjs', [WAVE]], ['.git/hooks/pre-push', [GATE, WAVE]]]) {
  test(`one changed byte brings back the tests that answer for it: ${f}`, () => {
    const root = clone();
    change(root, f);
    assert.deepEqual(run(root), [OTHER, ...back]);
  });
}

test('a hook that appears, another node and another list are another run', (t) => {
  const root = clone();
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, 'x');
  assert.deepEqual(run(root), ALL, 'a hook more');
  fs.rmSync(hook);
  assert.deepEqual(run(root), [], 'as it was');
  assert.deepEqual(run(root, [OTHER]), [OTHER], 'another list');
  const real = Object.getOwnPropertyDescriptor(process, 'version');
  t.after(() => Object.defineProperty(process, 'version', real));
  Object.defineProperty(process, 'version', { ...real, value: 'v0.0.0' });
  assert.deepEqual(run(root), ALL, 'another node');
});

test('CI leaves nothing out and keeps nothing; a run by hand leaves nothing out; a receipt that cannot be read leaves nothing out', () => {
  const root = clone();
  const kept = path.join(root, '.git', 'tests-passed');
  const before = fs.readFileSync(kept, 'utf8');
  for (const env of [{ ...HOOK, CI: 'true' }, { ...HOOK, GITHUB_ACTIONS: 'true' }]) {
    const owed = owedTests(root, ALL, env);
    assert.deepEqual(owed.run, ALL);
    owed.passed();
  }
  assert.equal(fs.readFileSync(kept, 'utf8'), before, 'CI wrote nothing');
  assert.deepEqual(run(root, ALL, {}), ALL, 'by hand');
  fs.rmSync(kept);
  fs.mkdirSync(kept);
  assert.deepEqual(run(root), ALL);
});

test('a run that does not end green leaves no receipt, and neither does what changed while the tests ran', () => {
  const root = clone();
  change(root, 'scripts/secret-gate.mjs');
  git(root, 'add', '-A');
  assert.deepEqual(run(root), [OTHER, GATE]); // passed() is never called: the run was stopped
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual(owed.run, [OTHER, GATE]);
  const file = path.join(root, 'scripts/secret-gate.mjs'), held = fs.readFileSync(file);
  change(root, 'scripts/secret-gate.mjs');
  owed.passed();
  fs.writeFileSync(file, held); // back as the run began: those bytes were not there all through it
  assert.deepEqual(run(root), [OTHER, GATE]);
});

test('the kept list names every file a carried test reaches by an import', () => {
  let read = 0;
  for (const [file, of] of Object.entries(CARRIED)) {
    const seen = new Set(), queue = [file];
    while (queue.length) {
      const f = queue.pop();
      const at = path.join(SCRIPTS, '..', f);
      if (seen.has(f) || !fs.existsSync(at)) continue; // a repository carries some of them, not all
      seen.add(f);
      for (const m of fs.readFileSync(at, 'utf8').matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)'(\.{1,2}\/[^'?]+)/g)) queue.push(path.posix.join(path.posix.dirname(f), m[1]));
    }
    read += seen.size;
    assert.deepEqual([...seen].filter((f) => f !== file && !of.includes(f)), [], file);
  }
  assert.ok(read > 0, 'the list matches nothing here');
});
