// Zero-dep tests for test-teardown.mjs beside this file. The held-cwd test is the case the helper exists for: on Windows a plain fs.rmSync of a
// directory a live child holds as its cwd raises EPERM/EBUSY, and removeTree clears it once the child lets go. On POSIX the removal succeeds either way, so
// the held-cwd leg passes there without proving the cure; the budget and the code split are proved on every platform through the injected rm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { removeTree } from './test-teardown.mjs';

const hold = (code) => Object.assign(new Error(`${code}: held`), { code });
// The containment check accepts only a target under the OS temp folder, so the injected-rm legs name a path there (the target string is the only change).
const UNUSED = path.join(os.tmpdir(), 'cb-teardown-unused');

// Every folder this file makes is removed when the file ends, even where a failed assertion skipped a test's own removal. The remover is the helper itself,
// so a folder a child still holds gets its wait.
const MADE = [];
test.after(() => {
  const errors = [];
  for (const dir of MADE) {
    try { removeTree(dir); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw new AggregateError(errors, `could not remove ${errors.length} scratch folder(s)`);
});

// Whether a live child's cwd blocks a plain removal is a property of the volume, so the leg PROBES it with one plain rmSync and skips visibly where it
// does not block (POSIX, usually). The injected-clock legs below prove the loop on every platform; this is the one skippable leg and it stands alone.
test('removeTree removes a temp project while a child process still holds it as its cwd', async (t) => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-teardown-held-'));
  MADE.push(made);
  const dir = fs.realpathSync(made);
  let child = null;
  // the child is stopped when this test ends; the folder goes with the file's list, after the child's exit lag
  t.after(() => { if (child) child.kill(); });
  child = spawn(process.execPath, ['--max-old-space-size=64', '-e', "process.stdout.write('ready\\n'); setTimeout(() => {}, 2000);"], {
    cwd: dir,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: made, USERPROFILE: made, TEMP: made, TMP: made, TMPDIR: made },
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10000,
  });
  await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', resolve); });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* blocked: the case removeTree exists for */ }
  if (!fs.existsSync(dir)) { t.skip('a live child cwd does not block a plain removal on this volume (capability probe), so the held-cwd case cannot be built here'); return; }
  removeTree(dir); // synchronous: the child's own timer lets go while this waits
  assert.equal(fs.existsSync(dir), false, 'the held directory is gone once the child exits');
});

test('removeTree retries a hold code with fresh calls and returns when one succeeds', () => {
  let calls = 0;
  const rm = () => { calls += 1; if (calls < 3) throw hold(calls === 1 ? 'EBUSY' : 'ENOTEMPTY'); };
  removeTree(UNUSED, { rm, pollMs: 1, budgetMs: 5000 });
  assert.equal(calls, 3);
});

// The budget is judged on an injected clock (now) that only the injected wait advances, so the test asserts exact retries and the deadline with no wall time.
test('removeTree gives up at the budget with the hold error, so a real leak stays loud', () => {
  let calls = 0;
  let clock = 0;
  const rm = () => { calls += 1; throw hold('EPERM'); };
  assert.throws(() => removeTree(UNUSED, { rm, pollMs: 50, budgetMs: 200, now: () => clock, wait: (ms) => { clock += ms; } }), (e) => e.code === 'EPERM');
  assert.equal(calls, 5, 'one call at each of clock 0, 50, 100, 150 and 200, then the deadline');
  assert.equal(clock, 200, 'it kept trying exactly until the budget, and did not wait past it');
});

test('removeTree before the deadline keeps retrying: one poll short of the budget it is still trying', () => {
  let calls = 0;
  let clock = 0;
  const rm = () => { calls += 1; if (clock < 150) throw hold('EBUSY'); };
  removeTree(UNUSED, { rm, pollMs: 50, budgetMs: 200, now: () => clock, wait: (ms) => { clock += ms; } });
  assert.equal(calls, 4, 'it succeeded on the call at clock 150, inside the budget');
});

test('removeTree never retries a code that is not a hold: it throws at once', () => {
  let calls = 0;
  const rm = () => { calls += 1; throw hold('EACCES'); };
  assert.throws(() => removeTree(UNUSED, { rm, pollMs: 1, budgetMs: 5000 }), (e) => e.code === 'EACCES');
  assert.equal(calls, 1);
});

test('removeTree on a path that is already gone is a no-op (force)', () => {
  const gone = path.join(os.tmpdir(), 'cb-teardown-never-made-' + process.pid);
  assert.doesNotThrow(() => removeTree(gone));
});

// Containment comes before any delete. Every leg below either deletes a folder it owns under os.tmpdir() or uses an injected rm that must never be called.
test('removeTree refuses a folder outside its root and deletes nothing', (t) => {
  const parent = parentFolder('sibling');
  const rootA = path.join(parent, 'a');
  const folderB = path.join(parent, 'b');
  fs.mkdirSync(rootA);
  fs.mkdirSync(folderB);
  const marker = path.join(folderB, 'marker.txt');
  fs.writeFileSync(marker, 'x');
  assert.throws(() => removeTree(folderB, { root: rootA }), (e) => e instanceof Error && e.message.includes(folderB) && e.message.includes(rootA));
  assert.equal(fs.existsSync(marker), true, 'the marker in the refused folder survives');
});

test('removeTree refuses an empty target before any delete', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree('', { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree refuses the root itself as a target', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree(os.tmpdir(), { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree with no root option refuses a target outside the OS temp folder', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree(path.join(os.tmpdir(), '..', 'cb-teardown-outside'), { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree removes a folder inside its root', (t) => {
  const parent = parentFolder('inside');
  const rootA = path.join(parent, 'a');
  const inner = path.join(rootA, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, 'marker.txt'), 'x');
  removeTree(inner, { root: rootA });
  assert.equal(fs.existsSync(inner), false, 'the folder inside the root is removed as before');
});

// The path that is checked is the path that is deleted. Each cell names a spelling the teardown must judge the way the system reads it. A link is a
// Windows junction (a POSIX symlink on the other legs). A link that cannot be made skips visibly in its own test, never a bare return.
const spell = (...parts) => parts.join(path.sep); // a plain join: no normalising, so a '..' stays in the string the teardown is handed
function makeLink(target, link) {
  try { fs.symlinkSync(target, link, 'junction'); return true; } catch { return false; }
}
// The folder is made under its own name and joins the file's list; the caller gets its real path.
function parentFolder(tag) {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), `cb-teardown-${tag}-`));
  MADE.push(made);
  return fs.realpathSync(made);
}
function markedFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, 'marker.txt');
  fs.writeFileSync(marker, 'x');
  return marker;
}

// The spelling reaches the folder outside the root through a link and a '..': the teardown must refuse it, not judge the text and delete through the link.
test('removeTree refuses a link then .. spelling that reaches a folder outside the root, and keeps that folder', (t) => {
  const parent = parentFolder('dotdot-link');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'link'))) { t.skip('a link cannot be made on this account, so the link-then-.. cell cannot be built here'); return; }
  assert.throws(() => removeTree(spell(root, 'link', '..', 'outside'), { root }), (e) => e instanceof Error && e.message.includes('..'));
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder the spelling reaches outside the root survives');
});

test('removeTree refuses a link then .. spelling to a folder that does not exist yet, and deletes nothing', (t) => {
  const parent = parentFolder('dotdot-missing');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'link'))) { t.skip('a link cannot be made on this account, so the link-then-.. missing cell cannot be built here'); return; }
  assert.throws(() => removeTree(spell(root, 'link', '..', 'missing'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder outside the root survives');
});

test('removeTree refuses a .. after a folder that does not exist, and keeps the folder the spelling names', (t) => {
  const parent = parentFolder('missing-dotdot');
  const root = path.join(parent, 'root');
  const kept = markedFolder(path.join(root, 'kept'));
  assert.throws(() => removeTree(spell(root, 'missing', '..', 'kept'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(kept), true, 'the folder kept inside the root survives');
});

test('removeTree refuses a link inside the root that points outside it, and keeps the folder it points to', (t) => {
  const parent = parentFolder('escape-link');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'escape'))) { t.skip('a link cannot be made on this account, so the escaping-link cell cannot be built here'); return; }
  assert.throws(() => removeTree(path.join(root, 'escape'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder the link points to outside the root survives');
});

// A trailing separator names a folder. Windows reads the spelling as the file, and macOS's realpath accepts it, so the teardown must refuse it on every platform
// whatever the system's stat says; the stat result is only a diagnostic here.
test('removeTree refuses a file spelled with a trailing separator on every platform, and deletes nothing', (t) => {
  const parent = parentFolder('trailing-sep');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const file = path.join(root, 'file.txt');
  fs.writeFileSync(file, 'x');
  const spelled = file + path.sep;
  let reading = 'file';
  try { fs.statSync(spelled); } catch (e) { reading = e.code; }
  t.diagnostic(`the system's own reading (stat) of the trailing-separator spelling: ${reading}`);
  // On every platform the spelling names a folder, so the teardown refuses it before rm is reached, whatever the system reads.
  let calls = 0;
  assert.throws(() => removeTree(spelled, { root, rm: () => { calls += 1; } }), (e) => e instanceof Error);
  assert.equal(calls, 0, 'rm was never called for a file spelled as a folder');
  assert.equal(fs.existsSync(file), true, 'the file survives');
});

// A final '.' segment names a folder as a trailing separator does, but it ends in no separator, so the trailing-separator check never sees it. The teardown
// refuses the segment before anything resolves, on every platform, and the spy is never called.
test('removeTree refuses a file spelled with a final . segment on every platform, and deletes nothing', (t) => {
  const parent = parentFolder('dot-segment');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const file = path.join(root, 'file.txt');
  fs.writeFileSync(file, 'x');
  let calls = 0;
  const rm = () => { calls += 1; };
  for (const spelled of [file + path.sep + '.', file + '/.', file + '\\.']) {
    assert.throws(() => removeTree(spelled, { root, rm }), (e) => e instanceof Error, `refused: ${JSON.stringify(spelled)}`);
  }
  assert.equal(calls, 0, 'rm was never called for a file spelled with a . segment');
  assert.equal(fs.existsSync(file), true, 'the file survives');
});

// The real path is the one rm receives. The spy never deletes, so this cell is safe on every platform. It is the cell that fails a teardown which judges
// the link spelling instead of the real path.
test('removeTree hands rm the real path of a link inside the root that points to a folder inside the root', (t) => {
  const parent = parentFolder('real-path');
  const root = path.join(parent, 'root');
  const inner = path.join(root, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  if (!makeLink(inner, path.join(root, 'alias'))) { t.skip('a link cannot be made on this account, so the real-path cell cannot be built here'); return; }
  const seen = [];
  removeTree(path.join(root, 'alias'), { root, rm: (p) => { seen.push(p); } });
  assert.deepEqual(seen, [fs.realpathSync.native(inner)], 'rm received the real path, not the link spelling');
});

test('removeTree hands rm the real path when the target is spelled relative to the working folder', (t) => {
  const parent = parentFolder('relative-real');
  const root = path.join(parent, 'root');
  const inner = path.join(root, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  const before = process.cwd();
  const seen = [];
  process.chdir(root);
  try {
    removeTree('inner', { root, rm: (p) => { seen.push(p); } });
  } finally {
    process.chdir(before); // restored before the parent folder is removed in t.after, so no live cwd blocks it
  }
  assert.deepEqual(seen, [fs.realpathSync.native(inner)], 'rm received the real path of the relative target');
});

// Without the empty-target refusal, the working folder (inside the root) would be judged and handed to rm. The spy must never be called.
test('removeTree refuses an empty target even when the working folder sits inside the root', (t) => {
  const parent = parentFolder('empty-cwd');
  const work = path.join(parent, 'work');
  fs.mkdirSync(work);
  const before = process.cwd();
  let calls = 0;
  process.chdir(work);
  try {
    assert.throws(() => removeTree('', { root: parent, rm: () => { calls += 1; } }), (e) => e instanceof Error);
  } finally {
    process.chdir(before);
  }
  assert.equal(calls, 0, 'rm was never called for the empty target');
});
