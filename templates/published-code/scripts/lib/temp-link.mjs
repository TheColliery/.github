// The test files a push brings, run once more with the temp folder reached through a link, so that its two spellings differ: what os.tmpdir() says and what the file system calls it.
// A macOS and a Windows runner have two such spellings and a developer's machine often has one, so a test that writes a path the first way, where the program prints it the second, is
// green at the desk and red on the runner. The cure is in the test: spell both sides with fs.realpathSync.native.
//
//   printf '%s\n' "$refs" | node scripts/lib/temp-link.mjs "--remote=$1"     as pre-push has them
//
// Which files: those named *.test.js, *.test.mjs or *.test.cjs that a pushed commit adds or changes and the remote does not have yet, as the clone last heard from it. A push to an address with no name asks about
// every commit there is. A deletion brings none. A file a merge takes as one of its parents has it is asked at the commit that made it, or the remote has it already.
// The files run are those on the disk, so a pushed tree that brings a test file and is not the tree on the disk is refused: another checkout, or a change that is not staged. So is a disk that is another
// at the end; a change made and undone while they run is not seen.
// NOT SEEN: a file git does not track, beside the tests; a test file that the address a remote is fetched from has and its own push address lacks; a test that did not change and whose program did, a merge that brings the two together included; a path a program shortens in another way than a link does.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // as in secret-gate.mjs: git is looked for on PATH, never beside the files

const TEST_FILE = /\.test\.[cm]?js$/;
const FILE_LIMIT_MS = 15 * 60 * 1000; // one file; ours, and long: a test that hangs ends here
const HEAP_MB = 2048;

/** The test files a push brings: those to be run, and those of a pushed tree that is not the one on the disk. */
export function changedTests(root, refLines, remote) {
  const git = (...a) => execFileSync('git', ['-c', 'core.useReplaceRefs=false', '-c', 'log.showSignature=false', '-c', 'log.showRoot=true', ...a], { cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  const tips = refLines.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/)[1]).filter((sha) => !/^0+$/.test(sha));
  const tree = (of) => git('rev-parse', '--verify', `${of}^{tree}`).trim();
  // the tree the tracked files on the disk are, or '' when they are not one tree, as owed-tests.mjs asks it
  const onDisk = () => { try { if (/^[a-zS] /m.test(git('ls-files', '-v'))) return ''; git('diff', '--quiet', '--no-ext-diff', '--no-textconv'); return git('write-tree').trim(); } catch { return ''; } };
  const brings = (tip) => {
    const names = git('log', '-c', '--name-only', '--format=', '-z', tip, '--not', `--remotes=${remote || '*'}`, '--').split('\0').flatMap((f) => [f, f.replace(/^\n+/, '')]).filter((f) => TEST_FILE.test(f)); // a name can begin with a line break, and git may put one before a commit's first name: the tree says which it is
    const has = names.length ? new Set(git('ls-tree', '-r', '-z', '--name-only', tip).split('\0')) : names;
    return names.filter((f) => has.has(f));
  };
  const disk = tips.length ? onDisk() : '', all = tips.map((t) => [tree(t) === disk, brings(t)]);
  const of = (here) => [...new Set(all.filter(([h]) => h === here).flatMap(([, f]) => f))].sort();
  return { files: of(true), elsewhere: of(false), disk };
}

/** Each file by itself, started as a program (`node --test` reads a name as a pattern, and one that fits no file passes), its temp folder behind a link: [{ file, ok, out }]. The folder is this call's own and goes with it. */
export function runBehindLink(root, files) {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-link-'));
  const link = path.join(box, 'link');
  try {
    fs.mkdirSync(path.join(box, 'real'));
    fs.symlinkSync(path.join(box, 'real'), link, 'junction');
    // a hook's git variables would point a test's own git at this repository, and node hides the tests of a runner started inside another one
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:TEMP|TMP|TMPDIR|NODE_OPTIONS|NODE_TEST_CONTEXT|GIT_.*)$/i.test(k)));
    Object.assign(env, { TEMP: link, TMP: link, TMPDIR: link, NODE_OPTIONS: `--max-old-space-size=${HEAP_MB}` });
    return files.map((file) => {
      const r = spawnSync(process.execPath, [`./${file}`], { cwd: root, encoding: 'utf8', timeout: FILE_LIMIT_MS, maxBuffer: 256 << 20, env });
      return { file, ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
    });
  } finally {
    try { fs.unlinkSync(link); } catch { /* it was never made */ }
    fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function main(argv) {
  const remote = argv.find((a) => a.startsWith('--remote='))?.slice('--remote='.length);
  if (remote === undefined || argv.length !== 1) { console.error('usage: ' + SELF + ' --remote=<name>, with the lines git hands a pre-push hook on stdin'); return 64; }
  const root = process.cwd();
  const refs = fs.readFileSync(0, 'utf8');
  const { files, elsewhere, disk } = changedTests(root, refs, remote);
  if (elsewhere.length) {
    console.error(`temp-link: REFUSED, a pushed tree is not the tree on the disk and brings test files, which run from the disk: ${elsewhere.map((f) => JSON.stringify(f)).join(', ')}\n  commit or put aside what is changed here, or push from a full checkout of the pushed commit: git worktree add <new folder> <commit>, then push from that folder`);
    return 1;
  }
  if (!files.length) return 0;
  const began = Date.now();
  const red = runBehindLink(root, files).filter((r) => !r.ok);
  for (const r of red) console.error(`FAIL ${JSON.stringify(r.file)} with the temp folder behind a link:\n${r.out}`);
  console.log(`temp-link: ${files.length} changed test file(s) with the temp folder behind a link, ${red.length} failed, ${Math.round((Date.now() - began) / 1000)} s`);
  if (red.length) console.error('A test that spells the temp folder one way, where the program prints its real name, fails like this on macOS and Windows runners: spell both sides with fs.realpathSync.native.');
  if (!red.length && changedTests(root, refs, remote).disk !== disk) { console.error('temp-link: REFUSED, the checkout changed while these tests ran, so they did not judge what is pushed; push again'); return 1; }
  return red.length ? 1 : 0;
}

const isMain = () => { try { return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(new URL(import.meta.url)); } catch { return false; } };
if (isMain()) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`temp-link: ${e && e.message ? e.message.split('\n')[0] : e}`); process.exitCode = 1; } }
