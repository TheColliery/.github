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

git('init', '-q', '-b', 'main', '.');
write('tool.mjs', TOOL); write('old.test.mjs', reads("test('old', () => { fs.writeFileSync('old-ran', ''); });"));
const first = commit();
git('update-ref', 'refs/remotes/to/main', first);

test('a test that spells the temp folder one way, where its program prints the real name, is red behind the link and green at the desk; spelled the same way on both sides it is green', () => {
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

test('what a push brings: nothing for a deletion, for a push with no test file and for one whose test files are gone; every file where the remote has no name', () => {
  git('update-ref', 'refs/remotes/to/main', 'HEAD');
  const at = git('rev-parse', 'HEAD');
  for (const r of [push(NONE), push(at), run('', process.execPath, SCRIPT, '--remote=to')]) assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  write('gone.test.mjs', reads("test('gone', () => assert.fail());")); commit(); fs.rmSync(path.join(repo, 'gone.test.mjs')); write('plain.mjs', '');
  const none = push(commit()); assert.deepEqual([none.status, none.stdout], [0, ''], none.stderr);
  const all = push(git('rev-parse', 'HEAD'), 'https://example.invalid/x.git'); assert.equal(all.status, 0, all.stderr); assert.match(all.stdout, /: 2 changed test file/);
  assert.equal(run('', process.execPath, SCRIPT).status, 64);
});

test('a pushed tree that is not the checkout is not judged, and that is said', () => {
  write('scripts/a b.test.mjs', asks('d')); const bad = commit(); git('reset', '-q', '--hard', 'HEAD~1');
  const r = push(bad); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /a pushed tree is not the checkout/);
});

test('a test behind the link sees no git variable of the hook, and a commit that is not there stops the push', () => {
  write('env.test.mjs', reads("test('env', () => { assert.deepEqual(Object.keys(process.env).filter((k) => k.startsWith('GIT_')), []); });"));
  const r = push(commit()); assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /1 changed test file/);
  assert.equal(push('1'.repeat(40)).status, 1);
});

test('a program beside the files is not taken for git', (t) => {
  write('last.test.mjs', reads("test('last', () => {});")); const sha = commit(), git2 = path.join(repo, 'git.exe');
  try { fs.copyFileSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), git2); } catch (e) { t.skip(`no whoami.exe here to stand in for git (${e.code}); Windows alone looks beside the files first`); return; }
  t.after(() => fs.rmSync(git2, { force: true }));
  const r = push(sha); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /[1-9] changed test file\(s\).*, 0 failed/);
});
