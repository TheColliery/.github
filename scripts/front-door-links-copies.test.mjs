// UMB3-035 row C9 (order 16i): the front-door link check has two carriers in this repository, the org repo itself and the published-code template, and a
// room copies the template's five files by blob (the list of hosts and the text decoder among them). Nothing here may drift from itself. The two workflows differ only in the front doors they name (the
// org repo's are README.md, the landing and the org-default community files under .github/), so they are compared by shape, not by byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './lib/sandbox-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['scripts/front-door-links.mjs', 'scripts/lib/front-door-links.mjs', 'scripts/lib/link-hosts.mjs', 'scripts/front-door-links.test.mjs', 'scripts/lib/read-text.cjs'];
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const WORKFLOW = '.github/workflows/front-door-links.yml';

test('the engine, the CLI and the test are byte-equal in the org repo and in the published-code template', () => {
  for (const f of FILES) {
    const want = read(f);
    assert.ok(want.length > 500, f + ' is not an empty stub');
    assert.equal(read('templates/published-code/' + f), want, `templates/published-code/${f} differs from ${f}`);
  }
});

const shape = (text) => {
  const paths = [...text.matchAll(/^\s+- '([^']+)'$/gm)].map((m) => m[1]);
  const loop = /for f in ([^;]+); do/.exec(text);
  return { paths: new Set(paths), listed: loop ? loop[1].trim().split(/\s+/) : [], cron: (/cron: '([^']+)'/.exec(text) || [])[1], dispatch: /^\s+workflow_dispatch:\s*$/m.test(text), call: text.includes('node scripts/front-door-links.mjs "${files[@]}" || exit 1'), guard: text.includes('if [ "${#files[@]}" -eq 0 ]') }; // a bash array, never a space-joined string expanded unquoted (CoalHearth t154, 17c)
};

test('both workflows run the same engine over the front doors they name, on change and on the same weekly clock, and refuse an empty list', () => {
  const canon = shape(read('templates/published-code/' + WORKFLOW));
  const org = shape(read(WORKFLOW));
  for (const [name, w] of [['canon', canon], ['org', org]]) {
    assert.ok(w.listed.length >= 7, name + ': the step lists the front doors');
    for (const f of w.listed) assert.ok(w.paths.has(f), `${name}: ${f} is run but a change to it would not trigger the workflow`);
    assert.ok(w.call && w.guard && w.dispatch, name + ': the call, the empty-list guard and the dispatch trigger');
  }
  assert.equal(org.cron, canon.cron, 'one clock');
  assert.ok(canon.listed.includes('README.md') && canon.listed.includes('SECURITY.md'), 'the canon names the room front doors');
  assert.ok(org.listed.includes('profile/README.md') && org.listed.includes('.github/SECURITY.md'), 'the org copy names the landing and the org-default community files');
});

// A pull request that adds a host to the list is checked with the list of the branch it goes into, so it cannot open a host for itself; only while that branch holds no list yet is the pull request's own used. The step is run here as the runner runs it.
test('on a pull request the step before the check puts the base branch\'s list in place, says so when the base has none, and refuses a commit that is no merge', (t) => {
  const steps = [WORKFLOW, 'templates/published-code/' + WORKFLOW].map((f) => /\n {6}- name: A pull request is checked with the list of its base\n(?: {8}#[^\n]*\n)* {8}if: github\.event_name == 'pull_request'\n {8}run: \|\n((?: {10}[^\n]*\n)+)/.exec(read(f)));
  assert.ok(steps[0] && steps[1], 'both workflows carry the step'); assert.equal(steps[0][1], steps[1][1]);
  for (const f of [WORKFLOW, 'templates/published-code/' + WORKFLOW]) { const y = read(f); assert.match(y, /\n {10}fetch-depth: 2 [^\n]*\n/, f); assert.ok(y.indexOf('checked with the list of its base') < y.indexOf('node scripts/front-door-links.mjs "'), f + ': before the check'); }
  const bash = process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'].find((b) => fs.existsSync(b)) : 'bash';
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'fdl-base-'));
  try {
    if (!bash || spawnSync(bash, ['-c', 'git --version'], { env: sandboxEnv(box), timeout: 20000 }).status !== 0) { t.skip('no bash with git on this machine'); return; }
    const who = { RUNNER_TEMP: box, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
    const L = 'scripts/lib/link-hosts.mjs';
    const step = (base, mine, merge = true) => {
      const d = fs.mkdtempSync(path.join(box, 'r-')); const git = (...a) => { const r = spawnSync('git', [...a], { cwd: d, env: sandboxEnv(box, who), encoding: 'utf8', timeout: 20000 }); assert.equal(r.status, 0, a.join(' ') + r.stderr); };
      const put = (v) => { fs.mkdirSync(path.join(d, 'scripts/lib'), { recursive: true }); if (v !== null) fs.writeFileSync(path.join(d, L), v); fs.writeFileSync(path.join(d, 'f' + String(v).length), 'x'); git('add', '-A'); };
      git('init', '-q', '-b', 'main', '--template=', '.'); put(base); git('commit', '-q', '-m', 'base'); git('switch', '-q', '-c', 'pr'); put(mine); git('commit', '-q', '-m', 'pr');
      if (merge) { git('switch', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'merge', 'pr'); }
      const r = spawnSync(bash, ['-e', '-c', steps[0][1].replace(/^ {10}/gm, '')], { cwd: d, env: sandboxEnv(box, who), encoding: 'utf8', timeout: 20000 });
      return [r.status, fs.readFileSync(path.join(d, L), 'utf8').trim(), r.stdout + r.stderr];
    };
    assert.deepEqual(step('base list\n', 'own list, longer\n').slice(0, 2), [0, 'base list'], 'the base\'s list is the one in place');
    const first = step(null, 'own list\n'); assert.deepEqual(first.slice(0, 2), [0, 'own list']); assert.match(first[2], /^::notice title=front-door-links::the base branch holds no list of hosts/m);
    const alone = step('base list\n', 'own list, longer\n', false); assert.equal(alone[0], 1); assert.match(alone[2], /^::error::/m);
  } finally { fs.rmSync(box, { recursive: true, force: true }); }
});

// 2026-11-12a (CoalLedger t330 #2, its CW-054 row): the pipe leg skipped by platform NAME. A skip is decided by PROBING the capability (a FIFO that mkfifo really made), never by process.platform:
// the name is a bad proxy (a Windows box with an emulation layer's mkfifo, a Linux volume that cannot hold a FIFO). One skippable leg per test, and the skip is a visible t.skip with its reason.
test('the pipe leg of the front-door link test decides its skip by probing for a real FIFO, never by process.platform, and skips visibly -- RED before 2026-11-12a', () => {
  const text = read('scripts/front-door-links.test.mjs');
  const at = text.indexOf("test('CLI: a named file that is a pipe is refused at once");
  assert.ok(at > 0, 'the pipe leg exists');
  const leg = text.slice(at, text.indexOf('\n});\n', at));
  assert.doesNotMatch(leg, /process\.platform/, 'no skip by platform name');
  assert.match(leg, /isFIFO\(\)/, 'the probe asks Node whether what mkfifo made is a FIFO');
  assert.equal((leg.match(/t\.skip\(/g) || []).length, 1, 'one skippable leg, one visible t.skip');
  assert.equal(read('templates/published-code/scripts/front-door-links.test.mjs'), text, 'the template copy is the same');
});
