import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './lib/sandbox-env.mjs';

// node/runtime.md section 2: `node --test` silently ignores a missing file argument, and a test file no list names never runs, with no signal at all. This repository keeps ONE list,
// scripts/test-files.txt, one path a line in sorted order; the two byte-identical git hooks and .github/workflows/verify-landing.yml read it. This file is the "a test file on the disk that is
// on no list is an error" half; the readers' own check that every listed file is there is the other, and the last test here runs it.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIST = 'scripts/test-files.txt';
const READERS = ['.github/workflows/verify-landing.yml', '.githooks/pre-commit', '.githooks/pre-push'];
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');

function testFilesUnder(rel) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = dir + '/' + e.name;
      if (e.isDirectory()) walk(p);
      else if (/\.test\.mjs$/.test(e.name)) out.push(p);
    }
  };
  walk(rel);
  return out;
}

const onDisk = [...testFilesUnder('scripts'), ...testFilesUnder('templates')].sort();

test('the roster search finds the test files it is meant to police (not vacuous)', () => {
  assert.ok(onDisk.includes('scripts/release-conform.test.mjs'), onDisk.join(', '));
  assert.ok(onDisk.includes('templates/overlay-llm-deploy/scripts/post-deploy-check.test.mjs'), onDisk.join(', '));
  assert.ok(onDisk.length >= 12, 'test files on disk: ' + onDisk.length);
});

test('the one list names every *.test.mjs under scripts/ and templates/, each once, in sorted order, and nothing else', () => {
  assert.deepEqual(read(LIST).split('\n'), [...onDisk, ''], LIST + ': the test files on the disk, one a line');
});

test('both hooks and the workflow read that list, look for every file on it, run all of it, and name no test file themselves', () => {
  for (const r of READERS) {
    const text = read(r);
    for (const part of [`tests=$(tr -d '\\r' < ${LIST})`, '[ -n "$tests" ] || {', 'case " $(echo $tests) " in *" scripts/test-roster.test.mjs "*) ;; *) ', 'for t in $tests; do\n', '[ -f "$t" ] || {']) assert.equal(text.split(part).length, 2, r + ': ' + part);
    assert.match(text, /^ *(?:node --test|OWED_TESTS_ONLY=1 node scripts\/gate-test-run\.mjs) \$tests(?: \|\| exit 1)?$/m, r);
    assert.deepEqual(text.split('\n').filter((l) => !/^\s*#/.test(l) && /\.test\.mjs\b/.test(l) && !l.includes('- name:') && !l.trim().startsWith('case " $(echo $tests) " in ')), [], r + ': a second list');
  }
});

const box = fs.mkdtempSync(path.join(os.tmpdir(), 'test-list-'));
after(() => fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
// The readers' own lines, run in a folder with one test file and a stand-in for node that writes down what it was asked to run
test('a listed file that is not there, an empty list, a missing list and a list without this file each stop the run before a test starts; a list with carriage returns is read', (t) => {
  for (const d of ['bin', 'scripts']) fs.mkdirSync(path.join(box, d));
  fs.writeFileSync(path.join(box, 'bin', 'node'), '#!/bin/sh\nprintf "%s\\n" "$@" > asked\n', { mode: 0o755 });
  for (const f of ['a', 'test-roster']) fs.writeFileSync(path.join(box, 'scripts', f + '.test.mjs'), '');
  const sh = (code) => spawnSync('sh', ['-c', code], { cwd: box, encoding: 'utf8', timeout: 60000, env: sandboxEnv(box, { PATH: path.join(box, 'bin') + path.delimiter + process.env.PATH }) });
  if (sh('[ -f scripts/a.test.mjs ]').status !== 0) { t.skip('no sh on the path of this run'); return; }
  const lines = { hook: /^tests=[\s\S]*?gate-test-run\.mjs \$tests.*$/m.exec(read('.githooks/pre-push'))[0], workflow: 'set -eu\n' + /^ *tests=[\s\S]*?node --test \$tests$/m.exec(read(READERS[0]))[0] };
  for (const [who, code] of Object.entries(lines)) {
    const run = (list) => {
      for (const f of ['asked', LIST]) fs.rmSync(path.join(box, f), { force: true });
      if (list !== null) fs.writeFileSync(path.join(box, LIST), list);
      const r = sh(code);
      return [r.status === 0, fs.existsSync(path.join(box, 'asked')) && fs.readFileSync(path.join(box, 'asked'), 'utf8').split('\n').filter((l) => /\.test\.mjs$/.test(l)).join()];
    };
    const good = 'scripts/a.test.mjs\nscripts/test-roster.test.mjs\n', asked = 'scripts/a.test.mjs,scripts/test-roster.test.mjs';
    assert.deepEqual(run(good), [true, asked], who);
    assert.deepEqual(run(good.replaceAll('\n', '\r\n')), [true, asked], who + ': carriage returns');
    // the last two: nothing would check a list that does not name this file, and a name that only holds its name is another file
    for (const list of [good + 'scripts/gone.test.mjs\n', '', '\n', null, 'scripts/a.test.mjs\n', 'scripts/a.test.mjs\nscripts/test-roster.test.mjs.old\n']) assert.deepEqual(run(list), [false, false], who + ': ' + JSON.stringify(list));
  }
});

test('the pre-commit and pre-push hooks are byte-identical (one gate, wired twice)', () => {
  assert.equal(
    fs.readFileSync(path.join(ROOT, '.githooks/pre-commit'), 'utf8'),
    fs.readFileSync(path.join(ROOT, '.githooks/pre-push'), 'utf8'),
  );
});
