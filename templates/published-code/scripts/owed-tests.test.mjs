import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARRIED, gateDue, gatePassed as gateEnded, owedTests } from './lib/owed-tests.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const GATE = 'scripts/secret-gate.test.mjs', WAVE = 'tpl/scripts/lib/wave-run.test.mjs', OTHER = 'scripts/other.test.mjs';
const ALL = [OTHER, GATE, WAVE];
const HOOK = { OWED_TESTS_ONLY: '1' };
const gatePassed = (root, hook, word, env = {}) => gateEnded(root, hook, word, env); // never this run's own environment: a runner in CI keeps no receipt
const MADE = [];
const OWN = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-tests-own-'));
MADE.push(OWN);
// The library asks git in this process's own environment, so that environment is this suite's before the first call: no GIT_ name (a hook's GIT_DIR would send git to another repository), and a home, a config folder and a temp folder of its own.
for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: OWN, USERPROFILE: OWN, XDG_CONFIG_HOME: OWN, TEMP: OWN, TMP: OWN, TMPDIR: OWN, GIT_CONFIG_NOSYSTEM: '1' });
after(() => { for (const d of MADE.reverse()) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); });

// a clone whose whole gate passed once at its one commit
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
  git(root, 'config', 'core.hooksPath', '.git/hooks'); // the library asks git in this process's environment, where a machine may name a folder of its own
  const first = owedTests(root, ALL, HOOK);
  assert.deepEqual([first.run, first.line], [ALL, ''], 'nothing passed here yet: every test is owed');
  first.passed();
  gatePassed(root, 'pre-push', gateDue(root, 'pre-push', '', {}).due);
  return root;
}
function git(root, ...a) {
  const r = spawnSync('git', a, { cwd: root, encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const change = (root, f) => fs.appendFileSync(path.join(root, f), ' ');
const run = (root, files = ALL, env = HOOK) => owedTests(root, files, env).run;
const due = (root, refs = '', env = {}) => gateDue(root, 'pre-push', refs, env);
const commit = (root, name) => { git(root, 'add', '-A'); git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', name); return git(root, 'rev-parse', 'HEAD'); };
const ZERO = '0'.repeat(40);

test('a repository, a home, a config folder, a setting and a temp folder named by the environment this suite is started in are neither read nor written', () => {
  const [planted, home, config, temp] = ['planted', 'planted-home', 'planted-config', 'planted-temp'].map((n) => path.join(OWN, n));
  for (const d of [planted, home, path.join(config, 'git'), temp]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(config, 'git', 'config'), '[broken'); // git reads git/config of a config folder, and .gitconfig of a home
  // every folder the child makes, in its order: the first is its own, in the temp folder it was given, and the others stand in that one
  const made = path.join(OWN, 'made.txt'), note = path.join(OWN, 'note.cjs');
  fs.writeFileSync(note, "const fs = require('fs'), real = fs.mkdtempSync; fs.mkdtempSync = (...a) => { const d = real(...a); fs.appendFileSync(require('path').join(__dirname, 'made.txt'), d + String.fromCharCode(10)); return d; };");
  git(planted, 'init', '-q', '--template=', '.');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[broken');
  const files = () => fs.readdirSync(planted, { recursive: true, withFileTypes: true }).map((e) => { const p = path.join(e.parentPath, e.name); return [p, e.isFile() ? fs.readFileSync(p, 'latin1') : '']; }).sort(([a], [b]) => (a < b ? -1 : 1));
  const before = files();
  const r = spawnSync(process.execPath, ['--max-old-space-size=256', '--require', note, '--test-name-pattern=^the same tree: nothing of the gate|^a hook that appears', fileURLToPath(import.meta.url)], { cwd: OWN, encoding: 'utf8', timeout: 60000, env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_DIR: path.join(planted, '.git'), GIT_WORK_TREE: planted, GIT_INDEX_FILE: path.join(planted, '.git', 'index'),
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: path.join(planted, '.git', 'planted-hooks'), XDG_CONFIG_HOME: config, HOME: home, USERPROFILE: home, TEMP: temp, TMP: temp, TMPDIR: temp } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /pass 2\b/, 'the child ran its two rows: the second changes a hook, which a planted hooks folder would hide');
  const [own, ...rest] = fs.readFileSync(made, 'utf8').trim().split('\n');
  assert.deepEqual([path.dirname(own), rest.length > 0, rest.filter((d) => path.dirname(d) !== own)], [temp, true, []]);
  assert.deepEqual(fs.readdirSync(temp), [], 'and it leaves nothing there');
  assert.deepEqual(files(), before);
});

test('the same tree: nothing of the gate is owed, and one line says so and how to run it again', () => {
  const root = clone();
  const owed = due(root);
  assert.equal(owed.due, 'nothing');
  assert.match(owed.line, /^this very tree passed this gate here before, on a receipt that counts from \d{4}-.*CI runs it all; delete .*tests-passed to run it here again$/);
});

test('another tree owes the repository\'s own tests again, and leaves out the carried ones alone', () => {
  const root = clone();
  change(root, OTHER);
  git(root, 'add', '-A');
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual([owed.run, owed.left], [[OTHER], [GATE, WAVE]]);
  assert.match(owed.line, /^left out 2 of 3 test files: /);
  const word = due(root).due;
  assert.match(word, /^[0-9a-f]{64}$/, 'the gate is owed, and this is the word it gives back at its end');
  gatePassed(root, 'pre-push', 'another word');
  assert.equal(due(root).due, word);
  gatePassed(root, 'pre-push', word);
  assert.equal(due(root).due, 'nothing');
});

for (const [what, make] of [['an unstaged change', (r) => change(r, OTHER)], ['an unstaged change that a git setting hides', (r) => { git(r, 'config', 'diff.x.textconv', 'echo same #'); fs.mkdirSync(path.join(r, '.git', 'info'), { recursive: true }); fs.writeFileSync(path.join(r, '.git', 'info', 'attributes'), '*.mjs diff=x\n'); change(r, OTHER); }], ['a file git does not track', (r) => fs.writeFileSync(path.join(r, 'new.txt'), '')]]) {
  test(`a checkout that is not one tree has no receipt for the whole gate, and earns none: ${what}`, () => {
    const root = clone();
    make(root);
    const word = due(root).due;
    assert.match(word, /^all/);
    gatePassed(root, 'pre-push', word);
    assert.equal(due(root).due, word);
    assert.deepEqual(run(root), [OTHER], 'the carried tests go by their own bytes');
  });
}

for (const [f, back] of [[GATE, [GATE]], ['scripts/secret-gate-2.test.mjs', [GATE]], ['scripts/secret-gate.mjs', [GATE]], ['scripts/lib/secret-scan.mjs', [GATE]], [WAVE, [WAVE]], ['tpl/scripts/lib/machine-reading.mjs', [WAVE]], ['.git/hooks/pre-push', [GATE, WAVE]]]) {
  test(`one changed byte brings back the tests that answer for it: ${f}`, () => {
    const root = clone();
    change(root, f);
    assert.deepEqual(run(root), [OTHER, ...back]);
    assert.notEqual(due(root).due, 'nothing');
  });
}

test('a carried test that lies in two places with the same bytes runs in one of them; one other byte, and both run', () => {
  const root = clone();
  const twin = `tpl/${GATE}`, files = [OTHER, GATE, twin, WAVE];
  for (const f of [GATE, ...CARRIED[GATE]]) if (fs.existsSync(path.join(root, f))) { fs.mkdirSync(path.dirname(path.join(root, 'tpl', f)), { recursive: true }); fs.copyFileSync(path.join(root, f), path.join(root, 'tpl', f)); }
  assert.deepEqual(run(root, files), [OTHER], 'the bytes passed in the other place');
  change(root, 'scripts/secret-gate.mjs');
  assert.deepEqual(run(root, files), [OTHER, GATE], 'one side changed: that side runs');
  change(root, 'tpl/scripts/secret-gate.mjs');
  const owed = owedTests(root, files, HOOK);
  assert.deepEqual([owed.run, owed.left], [[OTHER, GATE], [twin, WAVE]], 'both changed alike: one runs');
  owed.passed();
  assert.deepEqual(run(root, files), [OTHER], 'and answers for both');
  change(root, `tpl/${GATE}`);
  change(root, 'scripts/lib/secret-scan.mjs');
  assert.deepEqual(run(root, files), [OTHER, GATE, twin], 'no longer the same: both run');
  for (const env of [{}, { ...HOOK, CI: '1' }]) assert.deepEqual(run(root, files, env), files, 'by hand and in CI every place runs');
});

test('a hook that appears, another node and another of the two hooks are another run', (t) => {
  const root = clone();
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  assert.notEqual(gateDue(root, 'pre-commit', '', {}).due, 'nothing', 'a commit hook of other bytes did not pass');
  fs.writeFileSync(hook, 'x');
  assert.deepEqual([run(root), due(root).due === 'nothing'], [ALL, false], 'a hook more');
  fs.rmSync(hook);
  assert.deepEqual([run(root), due(root).due], [[OTHER], 'nothing'], 'as it was');
  const real = Object.getOwnPropertyDescriptor(process, 'version');
  t.after(() => Object.defineProperty(process, 'version', real));
  Object.defineProperty(process, 'version', { ...real, value: 'v0.0.0' });
  assert.deepEqual([run(root), due(root).due === 'nothing'], [ALL, false], 'another node');
});

// what a push hands the hook: one line a ref, `<local ref> <local sha> <remote ref> <remote sha>`
test('a push is judged by the tree of each pushed ref: a receipt passes it, the checkout may be it, and any other tree is refused by name', () => {
  const root = clone();
  const one = commit(root, 'one');
  change(root, OTHER);
  const two = commit(root, 'two');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'tag.gpgsign=false', 'tag', '-a', 'v2', '-m', 'v2');
  const tag = git(root, 'rev-parse', 'v2'), tree = git(root, 'rev-parse', 'v2^{tree}');
  const line = (ref, sha) => `${ref} ${sha} ${ref} ${ZERO}\n`;
  const old = line('refs/heads/old', one), v2 = line('refs/tags/v2', tag), gone = `(delete) ${ZERO} refs/heads/x ${one}\n`;
  assert.equal(due(root, old).due, 'nothing', 'another tree than the checkout, and it passed here');
  assert.match(due(root, v2).due, /^[0-9a-f]{64}$/, 'the checkout is the tree of the tag');
  assert.match(due(root, gone).line, /only deletes/);
  git(root, 'checkout', '-q', '--detach', one);
  for (const refs of [v2, old + v2, gone + v2]) {
    const r = due(root, refs);
    assert.deepEqual([r.due, r.refused?.split('\n').length], [undefined, 2], refs);
    assert.ok(r.refused.includes(`refs/tags/v2 is tree ${tree}, which has not passed this gate here`) && r.refused.includes(`git worktree add <new folder> ${tag}`), r.refused);
  }
  assert.ok(due(root, v2, { CI: '1' }).refused, 'and in CI');
  change(root, GATE);
  const three = commit(root, 'three'), both = v2 + line('refs/heads/three', three);
  git(root, 'checkout', '-q', '--detach', one);
  const { refused } = due(root, both);
  for (const sha of [tag, three]) assert.ok(refused.includes(`push it alone from a full checkout of it: git worktree add <new folder> ${sha}`), refused);
  assert.match(due(root, old, { CI: '1' }).due, /^[0-9a-f]{64}$/, 'CI takes no receipt');
  assert.match(due(root, line('refs/heads/none', '1'.repeat(40))).refused, /^refs\/heads\/none \(1{40}\) is no commit/);
  git(root, 'checkout', '-q', '--detach', two);
  fs.writeFileSync(path.join(root, 'new.txt'), '');
  fs.rmSync(path.join(root, '.git', 'tests-passed'));
  assert.match(due(root, v2).due, /^all-[0-9a-f]{40}$/, 'a file git does not track: the gate runs, and earns no receipt');
  change(root, GATE);
  assert.match(due(root, v2).refused, /the checkout, which has changes that are not staged/);
});

for (const flag of ['--assume-unchanged', '--skip-worktree']) {
  test(`a file git is told not to look at makes the checkout no known tree: ${flag}`, () => {
    const root = clone();
    git(root, 'update-index', flag, OTHER);
    change(root, OTHER);
    assert.equal(due(root).due, 'all', 'no receipt is taken');
    gatePassed(root, 'pre-push', 'all');
    assert.equal(due(root).due, 'all', 'and none is earned');
  });
}

test('a push whose checkout changed while the gate ran is refused at the end; a commit is not, its push asks again', () => {
  const root = clone();
  change(root, OTHER);
  git(root, 'add', '-A');
  const word = due(root).due, commitWord = gateDue(root, 'pre-commit', '', {}).due;
  change(root, OTHER);
  assert.deepEqual([gatePassed(root, 'pre-push', word), gatePassed(root, 'pre-commit', commitWord), gatePassed(root, 'pre-push', word, { CI: '1' })], [false, true, false]);
  git(root, 'add', '-A');
  const again = due(root).due;
  fs.writeFileSync(path.join(root, 'new.txt'), '');
  const beside = due(root).due;
  assert.deepEqual([gatePassed(root, 'pre-push', again), gatePassed(root, 'pre-push', beside)], [true, true], 'a file git does not track changes nothing that is pushed');
  assert.equal(due(root).due, beside, 'and it earned no receipt');
  change(root, OTHER);
  assert.equal(gatePassed(root, 'pre-push', beside), false, 'a tracked file that changed beside it does');
});

test('the command a hook ends with refuses such a push itself: exit 1, the reason, and no receipt', () => {
  const root = clone();
  change(root, OTHER);
  git(root, 'add', '-A');
  const [, word] = cli(root, '', '--due', 'pre-push');
  const kept = () => fs.readFileSync(path.join(root, '.git', 'tests-passed'), 'utf8'), before = kept();
  change(root, OTHER);
  assert.deepEqual(cli(root, '', '--passed', 'pre-push', word), [1, '', 'pre-push: REFUSED, the checkout changed while this gate ran, so it did not judge what is pushed; push again']);
  assert.equal(kept(), before);
  git(root, 'checkout', '-q', '--', OTHER); // what was staged, so the tree the gate began on
  assert.deepEqual(cli(root, '', '--passed', 'pre-push', word), [0, '', '']);
  assert.notEqual(kept(), before);
});

test('a sparse checkout is refused with the way out of it, and that way works', () => {
  const root = clone();
  git(root, 'config', 'core.hooksPath', path.join(root, '.git', 'hooks')); // a linked worktree's own .git is a file
  change(root, OTHER);
  const sha = commit(root, 'two'), refs = `refs/heads/two ${sha} refs/heads/two ${ZERO}\n`, beside = path.join(root, '.git', 'beside');
  assert.match(due(root, refs).due, /^[0-9a-f]{64}$/);
  git(root, 'sparse-checkout', 'set', 'tpl');
  assert.match(due(root, refs).refused, /git worktree add <new folder> [0-9a-f]{40}, then push from that folder; if the new folder is sparse too, run git sparse-checkout disable in it first$/);
  git(root, 'worktree', 'add', '-q', '--detach', beside, sha);
  assert.ok(due(beside, refs).refused, 'a worktree made from a sparse checkout is sparse');
  git(beside, 'sparse-checkout', 'disable');
  assert.match(due(beside, refs).due, /^[0-9a-f]{64}$/);
});

test('a program beside the files is not taken for git', (t) => {
  const root = clone();
  try { fs.copyFileSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), path.join(root, 'git.exe')); } catch (e) { t.skip(`no whoami.exe here to stand in for git (${e.code}); Windows alone looks beside the files first`); return; }
  const [code, word] = cli(root, '', '--due', 'pre-push');
  assert.deepEqual([code, /^all-[0-9a-f]{40}$/.test(word)], [0, true], word);
});

test('a receipt earned in one worktree counts in every other of the same clone', () => {
  const root = clone();
  git(root, 'config', 'core.hooksPath', path.join(root, '.git', 'hooks'));
  const old = commit(root, 'one'), beside = path.join(root, '.git', 'beside');
  git(root, 'worktree', 'add', '-q', '--detach', beside, old);
  assert.equal(due(beside).due, 'nothing', 'earned in the first checkout');
  change(beside, OTHER);
  const sha = commit(beside, 'two');
  gatePassed(beside, 'pre-push', due(beside).due);
  assert.equal(due(root, `refs/heads/two ${sha} refs/heads/two ${ZERO}\n`).due, 'nothing', 'earned beside it');
});

// the command as a hook starts it
const cli = (root, input, ...a) => { const r = spawnSync(process.execPath, ['--max-old-space-size=256', path.join(SCRIPTS, 'lib', 'owed-tests.mjs'), ...a], { cwd: root, input, encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root } }); return [r.status, r.stdout.trim(), r.stderr.trim()]; };

test('the command a hook calls answers with a word on stdout, refuses with exit 1, and knows its own usage', () => {
  const root = clone();
  assert.deepEqual(cli(root, '', '--due', 'pre-push').slice(0, 2), [0, 'nothing']);
  const [code, word] = cli(root, '', '--due', 'pre-commit');
  assert.deepEqual([code, /^[0-9a-f]{64}$/.test(word)], [0, true]);
  assert.deepEqual(cli(root, '', '--passed', 'pre-commit', word), [0, '', '']);
  assert.deepEqual(cli(root, '', '--due', 'pre-commit').slice(0, 2), [0, 'nothing']);
  const no = cli(root, `refs/heads/x ${'1'.repeat(40)} refs/heads/x ${ZERO}\n`, '--due', 'pre-push');
  assert.deepEqual(no.slice(0, 2), [1, '']);
  assert.match(no[2], /^pre-push: REFUSED, the gate cannot judge what is pushed:/);
  for (const a of [[], ['--due'], ['--due', 'post-commit'], ['--due', 'pre-push', 'x'], ['--passed', 'pre-push'], ['--passed', 'pre-push', 'x', 'y']]) assert.equal(cli(root, '', ...a)[0], 64, a.join(' '));
  assert.equal(cli(root, '', '--help')[0], 0);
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
  change(root, OTHER);
  git(root, 'add', '-A');
  const { due: word } = due(root, '', { CI: '1' });
  for (const env of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) gatePassed(root, 'pre-push', word, env);
  assert.equal(fs.readFileSync(kept, 'utf8'), before, 'CI wrote nothing');
  assert.match(due(root, '', { CI: '1' }).due, /^[0-9a-f]{64}$/, 'CI owes the whole gate');
  assert.deepEqual(run(root, ALL, {}), ALL, 'by hand');
  fs.rmSync(kept);
  fs.mkdirSync(kept);
  assert.deepEqual(run(root), ALL);
  assert.throws(() => due(root), 'a gate that cannot ask does not pass');
});

test('the receipts are replaced whole, never written over in place', () => {
  const root = clone();
  const kept = path.join(root, '.git', 'tests-passed');
  const before = fs.readFileSync(kept, 'utf8');
  fs.linkSync(kept, path.join(root, '.git', 'same-file')); // a second name of the file that is there now
  change(root, GATE);
  owedTests(root, ALL, HOOK).passed();
  assert.notEqual(fs.readFileSync(kept, 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(root, '.git', 'same-file'), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.join(root, '.git')).filter((f) => f.startsWith('tests-passed')), ['tests-passed']);
});

test('a receipt counts for a week, and one from a day that has not come does not count', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-15T12:00:00Z') });
  const root = clone();
  const kept = path.join(root, '.git', 'tests-passed');
  const at = (days) => fs.writeFileSync(kept, fs.readFileSync(kept, 'utf8').replace(/ \S+$/gm, ` ${new Date(Date.now() + days * 86400000).toISOString()}`));
  for (const [days, owed] of [[-6.9, false], [-7.1, true], [0.5, true]]) {
    at(days);
    assert.deepEqual([due(root).due !== 'nothing', run(root).length === ALL.length], [owed, owed], `${days} days`);
  }
});

test('a gate that left a test out counts no longer than that test\'s own receipt', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-15T12:00:00Z') });
  const root = clone();
  t.mock.timers.setTime(Date.parse('2026-01-20T12:00:00Z'));
  change(root, OTHER);
  git(root, 'add', '-A');
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual(owed.left, [GATE, WAVE]);
  assert.deepEqual(owedTests(root, ALL.map((f) => path.join(root, f)), HOOK).run, [path.join(root, OTHER)], 'a runner may name its files from the top of the disk');
  owed.passed();
  gatePassed(root, 'pre-push', due(root).due);
  t.mock.timers.setTime(Date.parse('2026-01-22T11:00:00Z'));
  assert.equal(due(root).due, 'nothing', 'the seventh day');
  const held = fs.readFileSync(path.join(root, OTHER));
  change(root, OTHER);
  git(root, 'add', '-A');
  assert.deepEqual(run(root), [OTHER]);
  const word = due(root).due;
  t.mock.timers.setTime(Date.parse('2026-01-22T13:00:00Z'));
  gatePassed(root, 'pre-push', word);
  assert.deepEqual([due(root).due, run(root).length], [word, ALL.length], 'their week ended while the gate ran');
  fs.writeFileSync(path.join(root, OTHER), held);
  git(root, 'add', '-A');
  assert.notEqual(due(root).due, 'nothing', 'and so did that of the tree that passed before it');
});

test('a gate that left out two tests with receipts of different days counts from the older one', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-15T12:00:00Z') });
  const root = clone(); // GATE and WAVE passed on the 15th
  t.mock.timers.setTime(Date.parse('2026-01-18T12:00:00Z'));
  change(root, 'tpl/scripts/lib/wave-run.mjs'); // a file WAVE answers for, so WAVE runs again
  git(root, 'add', '-A');
  const second = owedTests(root, ALL, HOOK);
  assert.deepEqual(second.left, [GATE]);
  second.passed();
  gatePassed(root, 'pre-push', due(root).due);
  t.mock.timers.setTime(Date.parse('2026-01-20T12:00:00Z'));
  change(root, OTHER);
  git(root, 'add', '-A');
  const third = owedTests(root, ALL, HOOK);
  assert.deepEqual(third.left, [GATE, WAVE], 'receipts of the 15th and of the 18th');
  third.passed();
  gatePassed(root, 'pre-push', due(root).due);
  const last = fs.readFileSync(path.join(root, '.git', 'tests-passed'), 'utf8').trim().split('\n').at(-1);
  assert.equal(last.split(' ')[1].slice(0, 10), '2026-01-15');
});

test('the day of a gate is that of the tests it left out: neither a list that lost their receipts nor a test nobody asked for changes it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-15T12:00:00Z') });
  const list = (root) => path.join(root, '.git', 'tests-passed'), last = (root) => fs.readFileSync(list(root), 'utf8').trim().split('\n').at(-1);
  const clones = [clone(), clone()];
  t.mock.timers.setTime(Date.parse('2026-01-20T12:00:00Z'));
  for (const root of clones) { change(root, OTHER); git(root, 'add', '-A'); }
  const days = clones.map((root, i) => {
    assert.deepEqual(run(root, [[OTHER, GATE], [OTHER]][i]), [OTHER]);
    if (i === 0) fs.writeFileSync(list(root), `${last(root)}\n`);
    gatePassed(root, 'pre-push', due(root).due);
    return last(root).split(' ')[1].slice(0, 10);
  });
  assert.deepEqual(days, ['2026-01-15', '2026-01-20']);
  t.mock.method(fs, 'renameSync', () => { throw new Error('no'); });
  assert.deepEqual(run(clones[1]), ALL, 'the day cannot be kept, so every test runs');
});

test('a clone of many files is still one tree: the list git gives is read whole', () => {
  const root = clone();
  const deep = path.join(...['a', 'b', 'c'].map((c) => c.repeat(240)));
  git(root, 'config', 'core.longpaths', 'true');
  fs.mkdirSync(path.join(root, deep), { recursive: true });
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(root, deep, `${i}`), '');
  git(root, 'add', '-A');
  assert.match(due(root).due, /^[0-9a-f]{64}$/, 'the word of a tree');
});

test('a run renews no receipt of a test it left out', () => {
  const root = clone();
  const kept = path.join(root, '.git', 'tests-passed');
  const lines = () => fs.readFileSync(kept, 'utf8').split('\n').filter(Boolean);
  fs.writeFileSync(kept, fs.readFileSync(kept, 'utf8').replace(/ \S+$/gm, ` ${new Date(Date.now() - 86400000).toISOString()}`));
  const before = lines();
  change(root, GATE);
  git(root, 'add', '-A');
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual([owed.run, owed.left], [[OTHER, GATE], [WAVE]]);
  owed.passed();
  assert.equal(lines().length, before.length + 2, 'two lines more: the carried test that ran, and the day of the receipt the other was left out on');
  assert.deepEqual(lines().slice(0, -2), before, 'every other line keeps its day');
  assert.equal(lines().at(-2).split(' ')[1], before[0].split(' ')[1]);
});

test('a run that does not end green leaves no receipt, and neither does what changed while the tests ran', () => {
  const root = clone();
  change(root, 'scripts/secret-gate.mjs');
  git(root, 'add', '-A');
  assert.deepEqual(run(root), [OTHER, GATE]); // passed() is never called: the run was stopped
  const owed = owedTests(root, ALL, HOOK);
  assert.deepEqual(owed.run, [OTHER, GATE]);
  const word = due(root).due;
  const file = path.join(root, 'scripts/secret-gate.mjs'), held = fs.readFileSync(file);
  change(root, 'scripts/secret-gate.mjs');
  owed.passed();
  gatePassed(root, 'pre-push', word);
  fs.writeFileSync(file, held); // back as the run began: those bytes were not there all through it
  fs.writeFileSync(path.join(root, 'new.txt'), '');
  gatePassed(root, 'pre-push', word);
  fs.rmSync(path.join(root, 'new.txt'));
  assert.deepEqual([run(root), due(root).due], [[OTHER, GATE], word]);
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
