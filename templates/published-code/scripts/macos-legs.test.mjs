// macos-legs.mjs: which pull requests wait for the macOS leg, and what the leg that is not waited for said. No network: the job list is handed in, to the command as a data: address.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { legSays, movedIn, readLeg } from './lib/macos-legs.mjs';

const SCRIPT = fileURLToPath(new URL('./macos-legs.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'macos-legs-'));
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const plant = {}; // what the command reads about its run; empty for every other child
const run = (exe, ...a) => spawnSync(exe, a, { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...plant, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir } });
const git = (...a) => { const r = run('git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a); assert.equal(r.status, 0, r.stderr); };
const LEG = 'gate, not waited for (macos-latest · node 24)';
const job = (o) => ({ name: LEG, status: 'completed', conclusion: 'success', runner_id: 7, steps: [{ name: 'Set up job', status: 'completed', started_at: '2026-12-24T02:09:51Z' }], ...o });
const GATE = ['.github/workflows/ci.yml', 'scripts/macos-legs.mjs', 'scripts/lib/macos-legs.mjs']; // written out here, so that a list cut short in the library is seen
const UNTAKEN = job({ conclusion: 'cancelled', runner_id: 0, steps: [] }); // as GitHub listed a leg no machine took, 2026-12-24

test('what a leg says: only a leg that never began gives no verdict, and whatever is not known is red', () => {
  const rows = [
    ['green', job({})], ['red', job({ conclusion: 'failure' })], ['red', job({ conclusion: 'timed_out' })], ['red', job({ conclusion: 'skipped' })], ['red', job({ conclusion: null })],
    ['none', UNTAKEN], ['red', job({ conclusion: 'cancelled' })], ['red', job({ conclusion: 'cancelled', steps: [] })], ['red', job({ ...UNTAKEN, conclusion: 'failure' })],
    ['none', job({ status: 'queued', conclusion: null, runner_id: 0, steps: [] })], ['none', job({ status: 'waiting', conclusion: null, runner_id: null, steps: undefined })],
    ['running', job({ status: 'in_progress', conclusion: null })], ['running', job({ status: 'queued', conclusion: null })], ['red', job({ status: 'some new word', conclusion: null, runner_id: 0, steps: [] })],
  ];
  assert.deepEqual(rows.map(([, j]) => legSays(j)), rows.map(([want]) => want));
});

test('a running leg is waited for until it says red or green, or the time is over; a list without it is red', async () => {
  const running = job({ status: 'in_progress', conclusion: null });
  const read = async (lists, time = 9) => { let i = 0, pauses = 0; const r = await readLeg(LEG, { jobs: async () => lists[Math.min(i++, lists.length - 1)], pause: async () => { pauses++; }, left: () => time-- > 0 }); return [r.says, pauses]; };
  assert.deepEqual(await read([[running], [running], [job({ conclusion: 'failure' })]]), ['red', 2]);
  assert.deepEqual(await read([[running], [job({})]]), ['green', 1]);
  assert.deepEqual(await read([[running]], 3), ['red', 3]);
  assert.deepEqual(await read([[UNTAKEN, { ...UNTAKEN, name: 'gate (ubuntu-latest · node 24)', conclusion: 'failure' }]]), ['none', 0]);
  assert.deepEqual(await read([[]]), ['red', 0]);
  assert.deepEqual(await read([[job({}), job({})]]), ['red', 0]);
});

test('--read ends the required job red for a red leg and for a list without it, and green for a green leg and for one that gave no verdict, which it names', () => {
  const ask = (...jobs) => {
    Object.assign(plant, { GITHUB_API_URL: `data:application/json,${encodeURIComponent(JSON.stringify({ total_count: jobs.length, jobs }))}#`, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1', GITHUB_TOKEN: 'none' });
    try { const r = run(process.execPath, SCRIPT, '--read', LEG); return [r.status, r.stdout.split(':').slice(0, 3).join(':')]; } finally { for (const k of Object.keys(plant)) delete plant[k]; }
  };
  const other = { ...job({}), name: 'gate (ubuntu-latest · node 24)' };
  assert.deepEqual(ask(other, job({ conclusion: 'failure' })), [1, `red: ${LEG}: completed, failure\n`]);
  assert.deepEqual(ask(other, job({})), [0, `green: ${LEG}: completed, success\n`]);
  assert.deepEqual(ask(other, UNTAKEN), [0, '::warning title=macOS did not run']);
  assert.deepEqual(ask(other), [1, `red: ${LEG}: 0 jobs of this run have that name\n`]);
});

test('a version moves with a manifest in any folder or a CHANGELOG heading, and what cannot be read counts as moved', () => {
  const file = (name, before, after) => ({ name, before, after });
  const v = (version, more = {}) => JSON.stringify({ name: 'x', version, ...more });
  const list = (version) => JSON.stringify({ metadata: { version: '1.0.0' }, plugins: [{ name: 'x', version }] });
  const plugins = (...all) => JSON.stringify({ plugins: all.map(([name, version]) => ({ name, version })) });
  const BOM = String.fromCharCode(0xfeff);
  const moves = (f) => movedIn([f]).length;
  for (const f of [file('package.json', v('1.0.0'), v('1.0.1')), file('plugin/.claude-plugin/plugin.json', v('1.0.0'), v('1.1.0')), file('.claude-plugin/marketplace.json', list('1.0.0'), list('1.0.1')),
    file('package.json', null, v('0.1.0')), file('package.json', v('1.0.0'), null), file('package.json', v('1.0.0'), '{ broken'), file('CHANGELOG.md', '## [1.0.0] - 2026-01-01\n', '## [1.1.0] - 2026-02-01\n\n## [1.0.0] - 2026-01-01\n'),
    file('package.json', '{"version":"1.0.0","metadata":{"version":"2.0.0"}}', '{"version":"2.0.0","metadata":{"version":"1.0.0"}}'),
    // a repository of two packages: the name stands before the version, and the same number under another name is another version
    file('CHANGELOG.md', '## [py 1.0.0]\n', '## [py 1.0.1]\n'), file('CHANGELOG.md', '## [py 0.0.1]\n', '## [npm 0.0.2]\n\n## [py 0.0.1]\n'), file('CHANGELOG.md', '## [py 1.0.0]\n', '## [npm 1.0.0]\n'),
    file('CHANGELOG.md', '## [my-pkg 1.0.0]\n', '## [my-pkg 1.1.0]\n'), file('CHANGELOG.md', '## my_pkg v1.0.0\n', '## my_pkg v1.1.0\n'), file('CHANGELOG.md', '## [Py 1.0.0]\n', '## [Py 1.1.0]\n'), // a hyphen, an underscore, a capital
    file('CHANGELOG.md', '## [@a/b 1.0.0]\n', '## [@a/b 1.1.0]\n'), file('CHANGELOG.md', '## [a.b 1.0.0]\n', '## [a.b 1.1.0]\n'), file('CHANGELOG.md', '## @a-1/b.c v1.0.0\n', '## @a-1/b.d v1.0.0\n'), // a dot, a scope
    file('CHANGELOG.md', '## [my-pkg 1.0.0]\n', '## [my_pkg 1.0.0]\n'), file('CHANGELOG.md', '## V1.0.0\n', '## V1.1.0\n'),
    file('CHANGELOG.md', ' ## [1.0.0]\n', ' ## [1.0.1]\n'), file('CHANGELOG.md', '', '   ## [py 1.0.0]\n'), // up to three spaces before it, and it is a heading still
    file('package.json', '{"a/b":{"version":"1.0.0"},"a":{"b":{"version":"2.0.0"}}}', '{"a/b":{"version":"2.0.0"},"a":{"b":{"version":"1.0.0"}}}'),
    // a heading as Markdown reads it: more spaces or a tab after the marks, and a byte order mark before the first line
    file('CHANGELOG.md', '##  [1.0.0]\n', '##  [1.1.0]\n'), file('CHANGELOG.md', '##\t[1.0.0]\n', '##\t[1.1.0]\n'), file('CHANGELOG.md', BOM + '## [1.0.0]\n', BOM + '## [1.1.0]\n'),
    // two plugins of one marketplace that exchange their places and their versions: each has another version
    file('.claude-plugin/marketplace.json', plugins(['a', '1.0.0'], ['b', '2.0.0']), plugins(['b', '1.0.0'], ['a', '2.0.0']))]) assert.equal(moves(f), 1, JSON.stringify(f));
  for (const f of [file('package.json', v('1.0.0'), v('1.0.0', { description: 'new' })), file('package.json', null, '{"private":true}'), file('CHANGELOG.md', '## [Unreleased]\n\n## [1.0.0]\n', '## [Unreleased]\n\n- a line\n\n## [1.0.0]\n'),
    file('package.json', '{"version":"1.0.0","metadata":{"version":"2.0.0"}}', '{"metadata":{"version":"2.0.0"},"version":"1.0.0"}'), file('CHANGELOG.md', '## [1.1.0]\n\n## [1.0.0]\n', '## [1.0.0]\n\n## [1.1.0]\n'),
    file('CHANGELOG.md', '## [py 1.0.0]\n', '## [py 1.0.0]\n\n- a line\n'), file('CHANGELOG.md', '', '    ## [1.0.0]\n'),
    // a name that begins with a digit or a mark is not read, nor one with a slash and no scope; two words are no name, and a byte order mark alone moves nothing
    ...['2py', '_py', '-py', '.py', 'a/b', '@a', '@/b'].map((n) => file('CHANGELOG.md', `## [${n} 1.0.0]\n`, `## [${n} 1.1.0]\n`)), file('CHANGELOG.md', '## since the 1.0.0\n', '## since the 1.1.0\n'), file('CHANGELOG.md', '## [1.0.0]\n', BOM + '## [1.0.0]\n'),
    // no heading: nothing between the marks and the number, or a line break
    file('CHANGELOG.md', '##1.0.0\n', '##1.1.0\n'), file('CHANGELOG.md', '##\n1.0.0\n', '##\n1.1.0\n')]) assert.equal(moves(f), 0, JSON.stringify(f));
});

test('a change to a file of the gate itself is a reason to wait, with no version in it', () => {
  for (const name of GATE) for (const [before, after] of [['a', 'b'], [null, 'a'], ['a', null], ['a', 'a']]) assert.deepEqual(movedIn([{ name, before, after }]), [`${name}: a file of the gate itself changes`]);
});

test('--moved reads two commits, says wait=yes or wait=no alone on stdout, and says neither when git cannot answer', () => {
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  git('init', '-q');
  put('plugin/plugin.json', '{"version":"1.0.0"}'); put('a.txt', 'one'); git('add', '-A'); git('commit', '-qm', 'one');
  put('a.txt', 'two'); put('odd name\u0e01/package.json', '{"private":true}'); git('add', '-A'); git('commit', '-qm', 'two');
  put('plugin/plugin.json', '{"version":"1.0.1"}'); git('add', '-A'); git('commit', '-qm', 'three');
  put('CHANGELOG.md', '## [1.0.1] - 2026-01-01\n'); git('add', '-A'); git('commit', '-qm', 'four');
  const ask = (...a) => { const r = run(process.execPath, SCRIPT, ...a); return [r.status, r.stdout]; };
  assert.deepEqual(ask('--moved', 'HEAD~3', 'HEAD~2'), [0, 'wait=no\n']);
  assert.deepEqual(ask('--moved', 'HEAD~2', 'HEAD~1'), [0, 'wait=yes\n']);
  assert.deepEqual(ask('--moved', 'HEAD~1', 'HEAD'), [0, 'wait=yes\n'], 'the CHANGELOG alone');
  assert.deepEqual(ask('--moved', 'no-such-commit', 'HEAD'), [1, '']);
  for (const [name, wait] of [['docs/scripts/macos-legs.mjs', 'no'], ...GATE.map((n) => [n, 'yes'])]) { put(name, 'x'); git('add', '-A'); git('commit', '-qm', name); assert.deepEqual(ask('--moved', 'HEAD~1', 'HEAD'), [0, `wait=${wait}\n`], name); }
  assert.deepEqual(ask('--read'), [64, '']);
  assert.match(ask('--help')[1], /^usage: /);
});
