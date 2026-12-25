// The test files a push brings, run once more with the temp folder reached through a link, so that its two spellings differ: what os.tmpdir() says and what the file system calls it.
// A macOS and a Windows runner have two such spellings and a developer's machine often has one, so a test that writes a path the first way, where the program prints it the second, is
// green at the desk and red on the runner. The cure is in the test: spell both sides with fs.realpathSync.native.
//
//   printf '%s\n' "$refs" | node scripts/lib/temp-link.mjs "--remote=$1"     as pre-push has them
//
// Which files: those named *.test.js, *.test.mjs or *.test.cjs that a pushed commit adds or changes and the remote does not have yet, as the clone last heard from it. A push to an address with no name asks about
// every commit there is. A deletion brings none. A pushed tree that is not the checkout is not judged here, and that is said: its files are not on the disk.
// NOT SEEN: a test that did not change and whose program did; a path a program shortens in another way than a link does.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // as in secret-gate.mjs: git is looked for on PATH, never beside the files

const TEST_FILE = /\.test\.[cm]?js$/;
const FILE_LIMIT_MS = 15 * 60 * 1000; // one file; ours, and long: a test that hangs ends here
const HEAP_MB = 2048;

/** The test files of a push that are to be run, and whether a pushed tree was left out because the checkout is another one. */
export function changedTests(root, refLines, remote) {
  const git = (...a) => execFileSync('git', ['-c', 'core.useReplaceRefs=false', ...a], { cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  const tips = refLines.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/)[1]).filter((sha) => !/^0+$/.test(sha));
  if (!tips.length) return { files: [], elsewhere: false };
  const tree = (of) => git('rev-parse', '--verify', `${of}^{tree}`).trim();
  const checkout = tree('HEAD');
  const here = tips.filter((t) => tree(t) === checkout);
  const files = here.length ? git('log', '-c', '--name-only', '--format=', '-z', ...here, '--not', `--remotes=${remote || '*'}`, '--').split('\0').map((f) => f.replace(/^\n+/, '')) : [];
  return { files: [...new Set(files)].filter((f) => TEST_FILE.test(f) && fs.existsSync(path.join(root, f))).sort(), elsewhere: here.length < tips.length };
}

/** Each file by itself under `node --test`, its temp folder behind a link: [{ file, ok, out }]. The folder is this call's own and goes with it. */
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
      const r = spawnSync(process.execPath, ['--test', file], { cwd: root, encoding: 'utf8', timeout: FILE_LIMIT_MS, maxBuffer: 256 << 20, env });
      return { file, ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
    });
  } finally {
    try { fs.unlinkSync(link); } catch { /* it was never made */ }
    fs.rmSync(box, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function main(argv) {
  const remote = argv.find((a) => a.startsWith('--remote='))?.slice('--remote='.length);
  if (remote === undefined || argv.length !== 1) { console.error('usage: node scripts/lib/temp-link.mjs --remote=<name>, with the lines git hands a pre-push hook on stdin'); return 64; }
  const root = process.cwd();
  const { files, elsewhere } = changedTests(root, fs.readFileSync(0, 'utf8'), remote);
  if (elsewhere) console.log('temp-link: a pushed tree is not the checkout, so its test files were not run behind a link');
  if (!files.length) return 0;
  const began = Date.now();
  const red = runBehindLink(root, files).filter((r) => !r.ok);
  for (const r of red) console.error(`FAIL ${JSON.stringify(r.file)} with the temp folder behind a link:\n${r.out}`);
  console.log(`temp-link: ${files.length} changed test file(s) with the temp folder behind a link, ${red.length} failed, ${Math.round((Date.now() - began) / 1000)} s`);
  if (red.length) console.error('A test that spells the temp folder one way, where the program prints its real name, fails like this on macOS and Windows runners: spell both sides with fs.realpathSync.native.');
  return red.length ? 1 : 0;
}

const isMain = () => { try { return fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(new URL(import.meta.url)); } catch { return false; } };
if (isMain()) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`temp-link: ${e && e.message ? e.message.split('\n')[0] : e}`); process.exitCode = 1; } }
