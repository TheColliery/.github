// What a git hook still owes. A push repeats the commit's whole gate over the same files, every commit repeats the tests of files a repository carries byte for byte and
// never edits, and a push gate that reads the checkout judges the wrong files when another commit is pushed. Three answers, each said in one line:
//   nothing: every tree of this push (or the one tree being committed) passed this whole gate before in this clone;
//   refused: a pushed tree has no such receipt and the checkout is not that tree, so the gate would judge files that are not pushed;
//   all of it, but not a carried test (CARRIED below, a kept list, never a guess from a name) whose bytes, and those of the files it tests, passed here before; where several folders hold those same bytes, one of them runs.
// A receipt also needs the same bytes of this file and of the repository's hooks, and the same node, git and operating system. One changed byte brings the work back.
// Only a hook asks (OWED_TESTS_ONLY=1 for the tests): a run by hand runs what it was given. A CI run leaves nothing out and keeps nothing. The secret scan is not asked about: the
// hook runs it on every commit and push, over what is pushed, whatever this file answers.
// The receipts are lines in the clone's git folder (tests-passed, in the one all its worktrees share), written after a green end and only then: what did not finish leaves none. A receipt counts for a week, and the
// whole gate's no longer than those of the carried tests it left out. Delete that file, while no gate runs, to run everything again. A checkout with a file git does not track, or a change not staged, earns no receipt for its tree. NOT SEEN: a file git ignores (one that lay in any worktree of the clone vouches for all of them), a setting of the machine
// a test reads, a change that was made and taken back while the gate ran, bytes on disk that git would write as the same tree (a setting for line ends or a filter changed meanwhile), and, where a pushed tree has no receipt, a file git does not track beside the checkout of it (the gate runs with it there).
//
//   const owed = owedTests(root, files);   // a runner: run owed.run; print owed.line when it is not empty
//   if (everyTestPassed) owed.passed();
//   due=$(node scripts/lib/owed-tests.mjs --due pre-push) || exit 1    a hook, git's ref lines on stdin for a push: 'nothing', or the word to give back
//   node scripts/lib/owed-tests.mjs --passed pre-push "$due"           as its last step
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const KEEP = 500; // receipts kept, the newest: many more than all gates of one clone write while one of them runs
const COUNTS_FOR_MS = 7 * 24 * 60 * 60 * 1000; // what a receipt cannot see (the header) is asked again after a week
const SCAN = ['scripts/secret-gate.mjs', 'scripts/lib/secret-scan.mjs'];
const parts = (name, last) => { // the first part reads the others
  const [first, ...more] = [1, 2, 3, 4, 5].slice(0, last).map((n) => `scripts/${name}${n > 1 ? `-${n}` : ''}.test.mjs`);
  return { [first]: [...more, ...SCAN], ...Object.fromEntries(more.map((f) => [f, [first, ...SCAN]])) };
};
export const CARRIED = { // only a test that reads nothing else of the repository: the front-door links test reads every markdown file, so it is not here
  ...parts('secret-gate', 5),
  ...parts('secret-scan', 3),
  'scripts/lib/link-check.test.mjs': ['scripts/lib/link-check.mjs', 'scripts/front-door-links.mjs', 'scripts/lib/front-door-links.mjs', 'scripts/lib/link-hosts.mjs', 'scripts/lib/read-text.cjs'],
  'scripts/lib/wave-run.test.mjs': ['scripts/lib/wave-run.mjs', 'scripts/lib/machine-reading.mjs', 'scripts/lib/stdout-sync.mjs'],
};

// the files a carried test answers for, by their names from the folder that holds `scripts/` (a template has its own), or null for any other test
function subjects(file) {
  const f = file.replaceAll('\\', '/').replace(/^\.\//, '');
  const at = f.lastIndexOf('scripts/');
  const of = at === 0 || f[at - 1] === '/' ? CARRIED[f.slice(at)] : undefined;
  return of ? { folder: f.slice(0, at), names: [f.slice(at), ...of] } : null;
}
const bytesOf = (f) => { try { return fs.readFileSync(f); } catch (e) { if (e.code === 'ENOENT') return Buffer.from('no such file'); throw e; } };
const digest = (...of) => of.reduce((h, b) => h.update(`${b.length}\n`).update(b), createHash('sha256')).digest('hex');
const inCi = (env) => Boolean(env.CI || env.GITHUB_ACTIONS);

// this clone: its git, its kept receipts, and what every receipt needs the same
function clone(root) {
  const git = (...a) => execFileSync('git', ['-c', 'core.useReplaceRefs=false', ...a], { cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); // the bound of secret-gate.mjs
  const [hooks, shared] = git('rev-parse', '--git-path', 'hooks', '--git-common-dir').split(/\r?\n/).map((p) => path.resolve(root, p));
  const kept = path.join(shared, 'tests-passed'); // one list for every worktree of the clone
  const lines = () => String(bytesOf(kept)).split('\n').filter((l) => /^[0-9a-f]{64} \S+$/.test(l));
  return {
    git, kept,
    when: (ms = COUNTS_FOR_MS) => new Map(lines().map((l) => l.split(' ')).filter(([, at]) => { const age = Date.now() - Date.parse(at); return age >= 0 && age < ms; })),
    keep(keys, at = new Date().toISOString()) {
      const rest = lines().filter((l) => !keys.includes(l.slice(0, 64)));
      const next = `${kept}.${process.pid}.tmp`; // renamed over the old one, so no reader sees half of it
      fs.writeFileSync(next, [...rest, ...keys.map((k) => `${k} ${at}`)].slice(-KEEP).map((l) => `${l}\n`).join(''));
      try { fs.renameSync(next, kept); } catch (e) { fs.rmSync(next, { force: true }); throw e; }
    },
    base: () => digest(...[process.version, git('--version'), os.platform(), os.release(), os.arch()].map((s) => Buffer.from(s)),
      bytesOf(import.meta.filename), ...['pre-commit', 'pre-push'].map((h) => bytesOf(path.join(hooks, h)))),
    // the carried tests among these files, each with its key, the same one in every folder that holds the same bytes
    carried(files) {
      const b = this.base();
      return new Map(files.map((f) => [f, subjects(path.relative(root, path.resolve(root, f)))]).filter(([, s]) => s).map(([f, s]) => [f, digest(b, 'carried', ...s.names.flatMap((x) => [Buffer.from(x), bytesOf(path.resolve(root, s.folder + x))]))]));
    },
    leftKey(tree) { return digest(this.base(), 'left out', tree); }, // its line holds the day of the oldest receipt a gate over this tree relied on
    gateKey(hook, tree) { return digest(this.base(), 'gate', bytesOf(path.join(hooks, hook)), tree); },
    // the tree the tracked files on disk are, or '' when they are not one tree: a change that is not staged, or a file git is told not to look at
    checkout() { try { if (/^[a-zS] /m.test(git('ls-files', '-v'))) return ''; git('diff', '--quiet', '--no-ext-diff', '--no-textconv'); return git('write-tree'); } catch { return ''; } },
    alone: () => git('ls-files', '-o', '--exclude-standard') === '',
  };
}

export function owedTests(root, files, env = process.env) {
  const all = { run: files, left: [], line: '', passed() {} };
  if (inCi(env)) return all;
  try {
    const here = clone(root);
    const now = here.carried(files);
    // asked again after the run: what changed while the tests ran is not what passed
    let ran = files;
    all.passed = () => { try { const then = here.carried(files); here.keep([...now].filter(([f, k]) => ran.includes(f) && then.get(f) === k).map(([, k]) => k)); } catch { /* no receipt: the tests run again next time */ } };
    if (env.OWED_TESTS_ONLY !== '1') return all;
    const when = here.when();
    const once = new Set();
    const left = files.filter((f) => { const k = now.get(f); if (!k) return false; if (when.has(k) || once.has(k)) return true; once.add(k); return false; });
    if (!left.length) return all;
    ran = files.filter((f) => !left.includes(f)); // what was left out keeps the day it last ran
    const oldest = left.map((f) => when.get(now.get(f))).filter(Boolean).sort()[0];
    const tree = oldest && here.checkout(), key = tree && here.leftKey(tree);
    if (key) here.keep([key], [oldest, when.get(key) ?? oldest].sort()[0]); // before the run: when this cannot be kept, every test runs
    return { run: ran, left, passed: all.passed,
      line: `left out ${left.length} of ${files.length} test files: they test files this repository only carries, and passed here with the same bytes, hooks, node and git, or run in this gate in another folder that holds the same bytes; CI runs them; delete ${here.kept} to run them here again` };
  } catch { return all; } // what cannot be read is no reason to leave a test out
}

// Asked by a hook before the long part of its gate: { due: 'nothing' } or { due: <word for gatePassed> }, with one line to print, or { refused: <why> }.
export function gateDue(root, hook, refLines = '', env = process.env) {
  const here = clone(root);
  const tree = here.checkout();
  const own = tree && here.alone() ? here.gateKey(hook, tree) : tree ? `all-${tree}` : 'all'; // all: the gate runs and earns no receipt
  const when = inCi(env) ? new Map() : here.when();
  const again = `with the same hooks, node and git; nothing of it runs again here, and CI runs it all; delete ${here.kept} to run it here again`;
  const pushed = refLines.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/));
  if (!pushed.length) return when.has(own) ? { due: 'nothing', line: `this very tree passed this gate here before, on a receipt that counts from ${when.get(own)}, ${again}` } : { due: own };
  const trees = pushed.filter(([, sha]) => !/^0+$/.test(sha)).map(([ref, sha]) => {
    const name = ref.replace(/[^\x21-\x7e]/g, '?');
    try { return { name, sha, tree: here.git('rev-parse', '--verify', '--end-of-options', `${sha}^{tree}`) }; } catch { return { name, sha, tree: null }; }
  });
  if (!trees.length) return { due: 'nothing', line: 'this push only deletes, so there is nothing to judge' };
  const owed = trees.filter((t) => t.tree === null || !when.has(here.gateKey(hook, t.tree)));
  if (!owed.length) return { due: 'nothing', line: `what is pushed passed this gate here before, ${again}` };
  const other = owed.filter((t) => t.tree === null || t.tree !== tree);
  if (!other.length) return { due: own };
  return { refused: other.map((t) => (t.tree === null ? `${t.name} (${t.sha}) is no commit this clone can read a tree of`
    : `${t.name} is tree ${t.tree}, which has not passed this gate here, and this gate would judge the checkout, ${tree ? `tree ${tree}` : 'which has changes that are not staged, or files git is told not to look at'}`)).join('\n  ')
    + [...new Set(other.filter((t) => t.tree !== null).map((t) => t.sha))].map((sha) => `\n  push it alone from a full checkout of it: git worktree add <new folder> ${sha}, then push from that folder${tree ? '' : '; if the new folder is sparse too, run git sparse-checkout disable in it first'}`).join('') };
}
// The last step of a push, and of a commit the step before its last secret scan: the word gateDue gave is kept as a receipt when the checkout still is what it was then. false: a push was judged by files that changed meanwhile.
export function gatePassed(root, hook, due, env = process.env) {
  let same = false;
  try {
    const here = clone(root);
    const tree = here.checkout();
    const earned = tree !== '' && here.gateKey(hook, tree) === due;
    same = earned || (tree !== '' && due === `all-${tree}`);
    if (earned && !inCi(env) && here.alone()) here.keep([due], here.when(Infinity).get(here.leftKey(tree))); // that day, or now when no test was left out on a receipt
  } catch { /* no receipt: the gate runs again next time */ }
  return same || due === 'all' || hook !== 'pre-push';
}

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // as in secret-gate.mjs: git is looked for on PATH, never beside the files

const USAGE = 'usage: ' + SELF + ' --due <pre-commit|pre-push> | --passed <pre-commit|pre-push> <word>\n  a git hook asks what it still owes (a push hands git\'s ref lines on stdin) and says when it finished\n'
  + '  example: due=$(' + SELF + ' --due pre-commit)\n  exit 0 answered (nothing, or a word to give back) · 1 the push is refused, or changed files were judged, or the question could not be answered · 64 usage error';
function main([ask, hook, word, ...more]) {
  if (ask === '-h' || ask === '--help') { console.log(USAGE); return 0; }
  if (!['pre-commit', 'pre-push'].includes(hook) || more.length || (ask === '--due' ? word !== undefined : ask !== '--passed' || !word)) { console.error(USAGE); return 64; }
  if (ask === '--passed') {
    if (gatePassed('.', hook, word)) return 0;
    console.error(`${hook}: REFUSED, the checkout changed while this gate ran, so it did not judge what is pushed; push again`);
    return 1;
  }
  const r = gateDue('.', hook, hook === 'pre-push' ? fs.readFileSync(0, 'utf8') : '');
  if (r.refused) { console.error(`${hook}: REFUSED, the gate cannot judge what is pushed:\n  ${r.refused}`); return 1; }
  if (r.line) console.error(`${hook}: ${r.line}`);
  console.log(r.due);
  return 0;
}
const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(import.meta.filename); } catch { return false; } };
if (isMain()) { try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`owed-tests: ${e && e.message ? e.message.split('\n')[0] : e}`); process.exitCode = 1; } }
