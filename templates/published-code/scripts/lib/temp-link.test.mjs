// temp-link.mjs: the test files of a push, run with the temp folder behind a link. Real git and real test files, all in a folder of this test's own.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./temp-link.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'temp-link-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const temp = path.join(dir, 'temp'), repo = path.join(dir, 'repo');
fs.mkdirSync(temp); fs.mkdirSync(repo);
const run = (input, exe, ...a) => spawnSync(exe, a, { cwd: repo, input, encoding: 'utf8', timeout: 120000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir, TEMP: temp, TMP: temp, TMPDIR: temp } });
const git = (...a) => { const r = run('', 'git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'x'); return git('rev-parse', 'HEAD'); };
const NONE = '0'.repeat(40);
const push = (sha, remote = 'to') => run(`refs/heads/main ${sha} refs/heads/main ${NONE}\n`, process.execPath, SCRIPT, `--remote=${remote}`);

// a program that prints the real name of the folder it is given, and a test of it that expects the spelling of os.tmpdir(), as a test on a one-spelling machine may
const TOOL = "import fs from 'node:fs';\nexport const nameOf = (d) => fs.realpathSync.native(d);\n";
const asks = (expected) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { nameOf } from '../tool.mjs';\nimport fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\ntest('prints the folder', () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'x-')); assert.equal(nameOf(d), ${expected}); });\n`;
const reads = (body) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\n${body}\n`;

// asked of the volume, never of the platform's name; the legs that need a link stand in tests of their own
const noLink = (() => { const l = path.join(dir, 'probe'); try { fs.symlinkSync(temp, l, 'junction'); fs.unlinkSync(l); return false; } catch (e) { return `no link can be made on this volume (${e.code})`; } })();

git('init', '-q', '-b', 'main', '.');
write('tool.mjs', TOOL); write('old.test.mjs', reads("test('old', () => { fs.writeFileSync('old-ran', ''); });"));
const first = commit();
git('update-ref', 'refs/remotes/to/main', first);

test('a test that spells the temp folder one way, where its program prints the real name, is red behind the link and green at the desk; spelled the same way on both sides it is green', { skip: noLink }, () => {
  write('scripts/a b.test.mjs', asks('d'));
  const bad = commit();
  assert.equal(run('', process.execPath, '--test', 'scripts/a b.test.mjs').status, 0, 'the premise: green without the link');
  const red = push(bad);
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stderr, /^FAIL "scripts\/a b\.test\.mjs" with the temp folder behind a link:/m); assert.match(red.stderr, /fs\.realpathSync\.native/);
  write('scripts/a b.test.mjs', asks('fs.realpathSync.native(d)'));
  const green = push(commit());
  assert.equal(green.status, 0, green.stdout + green.stderr); assert.match(green.stdout, /^temp-link: 1 changed test file\(s\) with the temp folder behind a link, 0 failed, \d+ s$/m);
  assert.deepEqual([fs.existsSync(path.join(repo, 'old-ran')), fs.readdirSync(temp).filter((f) => f.startsWith('temp-link-'))], [false, []], 'a file the remote has is not run, and nothing of the run is left');
});

test('what a push brings: nothing for a deletion, for a push with no test file and for one whose test files are gone', () => {
  git('update-ref', 'refs/remotes/to/main', 'HEAD');
  const at = git('rev-parse', 'HEAD');
  for (const r of [push(NONE), push(at), run('', process.execPath, SCRIPT, '--remote=to')]) assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  write('gone.test.mjs', reads("test('gone', () => assert.fail());")); commit(); fs.rmSync(path.join(repo, 'gone.test.mjs')); write('plain.mjs', '');
  const none = push(commit()); assert.deepEqual([none.status, none.stdout], [0, ''], none.stderr);
  assert.equal(run('', process.execPath, SCRIPT).status, 64); assert.equal(push('1'.repeat(40)).status, 1, 'a commit that is not there stops the push');
});

test('a push to an address the clone has no name for brings every test file there is', { skip: noLink }, () => {
  write('named.test.mjs', reads("test('named', () => {});")); const sha = commit();
  const names = git('ls-files', '*.test.mjs').split('\n').length, all = push(sha, 'https://example.invalid/x.git');
  assert.equal(all.status, 0, all.stdout + all.stderr); assert.match(all.stdout, new RegExp(`: ${names} changed test file`), all.stderr);
});

test('a pushed tree that brings a test file and is not the tree on the disk is refused: another checkout, a change not staged; one that brings none passes', () => {
  const sound = git('rev-parse', 'HEAD'), refused = (r) => { assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stderr, /^temp-link: REFUSED, a pushed tree is not the tree on the disk.*"scripts\/a b\.test\.mjs"/); };
  git('update-ref', 'refs/remotes/to/main', sound);
  write('scripts/a b.test.mjs', asks('d')); const bad = commit();
  write('scripts/a b.test.mjs', asks('fs.realpathSync.native(d)')); refused(push(bad)); // cured on the disk alone
  git('checkout', '-q', '--', '.'); write('tool.mjs', `${TOOL}// next\n`); refused(push(bad)); // the test is as pushed, its program is not
  git('add', '-A'); refused(push(bad)); // staged is not pushed either
  git('reset', '-q', '--hard', bad); git('update-index', '--assume-unchanged', 'tool.mjs'); write('tool.mjs', '// kept from git'); refused(push(bad)); git('update-index', '--no-assume-unchanged', 'tool.mjs');
  git('reset', '-q', '--hard', sound); refused(push(bad)); // another checkout
  write('tool.mjs', `${TOOL}// next\n`); const none = push(sound); assert.deepEqual([none.status, none.stdout, none.stderr], [0, '', '']); // nothing new to the remote
  git('checkout', '-q', '--', '.');
});

test('a merge brings no test file that it takes as the remote has it', () => {
  const base = git('rev-parse', 'HEAD'); write('side.test.mjs', reads("test('side', () => {});")); const side = commit();
  git('reset', '-q', '--hard', base); write('plain.mjs', '// main'); const main = commit(); git('update-ref', 'refs/remotes/to/main', main); git('update-ref', 'refs/remotes/to/side', side);
  git('merge', '-q', '--no-ff', '-m', 'm', side); const r = push(git('rev-parse', 'HEAD')); assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
});

test('a checkout that changes while the tests run is refused', { skip: noLink }, () => {
  write('moves.test.mjs', reads("test('moves', () => { fs.appendFileSync('tool.mjs', '// moved'); });"));
  const r = push(commit()); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, /REFUSED, the checkout changed while these tests ran/);
  git('checkout', '-q', '--', '.'); fs.rmSync(path.join(repo, 'moves.test.mjs')); commit();
});

test('a checkout that changes while a fetch brings the pushed commit is refused too', { skip: noLink }, () => {
  write('moves.test.mjs', reads("import { execFileSync } from 'node:child_process';\ntest('moves', () => { fs.appendFileSync('tool.mjs', '// moved'); execFileSync('git', ['update-ref', 'refs/remotes/to/main', 'HEAD'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, timeout: 60000 }); });"));
  const r = push(commit()); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, /REFUSED, the checkout changed while these tests ran/);
  git('checkout', '-q', '--', '.'); fs.rmSync(path.join(repo, 'moves.test.mjs')); commit();
});

for (const name of ['[a].test.mjs', '{a,b}.test.mjs', 'a+(b).test.mjs', '-a.test.mjs']) {
  test(`a name that reads as a pattern or an option is run as the file it is: ${JSON.stringify(name)}`, { skip: noLink }, (t) => {
    write('a.test.mjs', reads(`test('a', () => {}); // beside ${JSON.stringify(name)}`)); commit(); git('update-ref', 'refs/remotes/to/main', 'HEAD');
    try { write(name, reads("test('it', () => assert.fail('it ran'));")); } catch (e) { t.skip(`this disk takes no such name (${e.code})`); return; }
    const red = push(commit()); assert.equal(red.status, 1, red.stdout + red.stderr); assert.match(red.stderr, /it ran/);
    write(name, reads("test('it', () => {});")); const green = push(commit()); assert.equal(green.status, 0, green.stdout + green.stderr); assert.match(green.stdout, /: 1 changed test file/);
    fs.rmSync(path.join(repo, name)); commit();
  });
}

test('a test file whose name begins with a line break is asked like any other', () => { // made of git objects: not every disk takes the name
  const blob = run('x', 'git', 'hash-object', '-w', '--stdin').stdout.trim(), name = '\nline.test.mjs';
  const tree = run('100644 blob ' + blob + '\t' + name + '\0', 'git', 'mktree', '-z').stdout.trim();
  const r = push(git('commit-tree', tree, '-p', 'HEAD', '-m', 'x')); assert.equal(r.status, 1, r.stdout); assert.ok(r.stderr.includes(JSON.stringify(name)), r.stderr);
});

test('a test behind the link sees no git variable of the hook', { skip: noLink }, () => {
  write('env.test.mjs', reads("test('env', () => { assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith('GIT_')), []); });"));
  const r = push(commit()); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /1 changed test file/);
});

test('what a push brings does not hang on a git setting of the person who pushes', { skip: noLink }, () => {
  const set = (on) => { for (const [k, v] of [['log.showSignature', 'true'], ['log.showRoot', 'false'], ['diff.x.textconv', 'echo same #']]) git('config', ...(on ? [k, v] : ['--unset', k])); };
  git('update-ref', 'refs/remotes/to/main', 'HEAD'); write('set.test.mjs', reads("test('set', () => {});")); write('.git/info/attributes', '*.mjs diff=x\n'); commit();
  const signed = run(git('cat-file', 'commit', 'HEAD').replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n') + '\n', 'git', 'hash-object', '-t', 'commit', '-w', '--stdin').stdout.trim();
  git('update-ref', 'refs/heads/main', signed); set(true);
  try {
    const r = push(signed); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /: 1 changed test file/, 'a signed commit: ' + r.stderr);
    const root = push(first, 'https://example.invalid/x.git'); assert.equal(root.status, 1); assert.match(root.stderr, /REFUSED.*"old\.test\.mjs"/, 'a first commit');
    write('set.test.mjs', reads("test('set', () => assert.fail());"));
    const other = push(signed); assert.equal(other.status, 1); assert.match(other.stderr, /REFUSED.*"set\.test\.mjs"/, 'a file on the disk that is not the pushed one');
  } finally { set(false); fs.rmSync(path.join(repo, '.git', 'info', 'attributes')); git('checkout', '-q', '--', '.'); }
});

test('a program beside the files is not taken for git', { skip: noLink }, (t) => {
  write('last.test.mjs', reads("test('last', () => {});")); const sha = commit(), git2 = path.join(repo, 'git.exe');
  try { fs.copyFileSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), git2); } catch (e) { t.skip(`no whoami.exe here to stand in for git (${e.code}); Windows alone looks beside the files first`); return; }
  t.after(() => fs.rmSync(git2, { force: true }));
  const r = push(sha); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /[1-9] changed test file\(s\).*, 0 failed/);
});
