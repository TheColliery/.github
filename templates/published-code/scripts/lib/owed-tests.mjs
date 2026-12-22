// Which of its tests a git hook still owes. A push repeats the commit's whole list over the same files, and every commit repeats the tests of files a repository
// carries byte for byte and never edits. Both are left out, and one line says so, when these very tests passed before in this clone and nothing they answer for changed:
//   the whole list: the checkout is one tree with nothing beside it, and that tree passed the same list;
//   a carried test: the bytes of that test and of the files it tests (CARRIED below, a kept list, never a guess from a name) passed.
// Both also need the same bytes of this file and of the repository's hooks, and the same node, git and operating system. One changed byte brings the tests back.
// Only a hook asks (OWED_TESTS_ONLY=1): a run by hand runs what it was given. A CI run leaves nothing out and keeps nothing. The secret scan is not a test: the hook runs
// it on every commit and push, whatever this file answers.
// The receipts are lines in the clone's git folder (`git rev-parse --git-path tests-passed`), written after a green run and only then: a run that did not finish leaves none. Delete that file to run everything again. NOT SEEN: a file git ignores, and a setting of the machine a test reads.
//
//   const owed = owedTests(root, files);   // run owed.run; print owed.line when it is not empty
//   if (everyTestPassed) owed.passed();
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEEP = 100; // receipts kept, the newest
const SCAN = ['scripts/secret-gate.mjs', 'scripts/lib/secret-scan.mjs'];
const parts = (name, last) => Object.fromEntries([1, 2, 3, 4, 5].slice(0, last).map((n) => [`scripts/${name}${n > 1 ? `-${n}` : ''}.test.mjs`, [`scripts/${name}.test.mjs`, ...SCAN]]));
export const CARRIED = {
  ...parts('secret-gate', 5),
  ...parts('secret-scan', 3),
  'scripts/front-door-links.test.mjs': ['scripts/front-door-links.mjs', 'scripts/lib/front-door-links.mjs'],
  'scripts/lib/wave-run.test.mjs': ['scripts/lib/wave-run.mjs', 'scripts/lib/machine-reading.mjs', 'scripts/lib/stdout-sync.mjs'],
};

// the files a carried test answers for, or null for any other test; a folder before `scripts/` is the folder of a template
function subjects(file) {
  const f = file.replaceAll('\\', '/').replace(/^\.\//, '');
  const at = f.lastIndexOf('scripts/');
  const of = at === 0 || f[at - 1] === '/' ? CARRIED[f.slice(at)] : undefined;
  return of ? [f, ...of.map((s) => f.slice(0, at) + s)] : null;
}
const bytesOf = (f) => { try { return fs.readFileSync(f); } catch (e) { if (e.code === 'ENOENT') return Buffer.from('no such file'); throw e; } };

export function owedTests(root, files, env = process.env) {
  const all = { run: files, left: [], line: '', passed() {} };
  if (env.CI || env.GITHUB_ACTIONS) return all;
  try {
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const [hooks, kept] = git('rev-parse', '--git-path', 'hooks', '--git-path', 'tests-passed').split(/\r?\n/).map((p) => path.resolve(root, p));
    const digest = (...of) => of.reduce((h, b) => h.update(`${b.length}\n`).update(b), createHash('sha256')).digest('hex');
    const base = () => digest(...[process.version, git('--version'), os.platform(), os.release(), os.arch()].map((s) => Buffer.from(s)),
      bytesOf(import.meta.filename), ...['pre-commit', 'pre-push'].map((h) => bytesOf(path.join(hooks, h))));
    // the tree of the whole checkout, or '' when the files on disk are not one tree: an unstaged change, or a file git does not track
    const tree = () => { try { git('diff', '--quiet'); } catch { return ''; } return git('ls-files', '-o', '--exclude-standard') ? '' : git('write-tree'); };
    const keys = () => {
      const b = base(), t = tree();
      return { whole: t && digest(b, 'whole', t, files.join('\n')),
        of: new Map(files.map((f) => [f, subjects(f)]).filter(([, s]) => s).map(([f, s]) => [f, digest(b, 'carried', ...s.flatMap((x) => [x, bytesOf(path.resolve(root, x))]))])) };
    };
    const now = keys();
    const lines = () => String(bytesOf(kept)).split('\n').filter((l) => /^[0-9a-f]{64} \S+$/.test(l));
    // asked again after the run: what changed while the tests ran is not what passed
    all.passed = () => {
      try {
        const then = keys();
        const good = [now.whole && now.whole === then.whole ? now.whole : '', ...[...now.of].map(([f, k]) => (then.of.get(f) === k ? k : ''))].filter(Boolean);
        const rest = lines().filter((l) => !good.includes(l.slice(0, 64)));
        fs.writeFileSync(kept, [...rest, ...good.map((k) => `${k} ${new Date().toISOString()}`)].slice(-KEEP).map((l) => `${l}\n`).join(''));
      } catch { /* no receipt: the tests run again next time */ }
    };
    if (env.OWED_TESTS_ONLY !== '1') return all;
    const when = new Map(lines().map((l) => l.split(' ')));
    if (when.has(now.whole)) return { run: [], left: files, passed() {}, line: `left out all ${files.length} test files: the same list passed on this very tree at ${when.get(now.whole)}, with the same hooks, node and git; CI runs them; delete ${kept} to run them here again` };
    const left = files.filter((f) => when.has(now.of.get(f)));
    if (!left.length) return all;
    return { run: files.filter((f) => !left.includes(f)), left, passed: all.passed,
      line: `left out ${left.length} of ${files.length} test files: they test files this repository only carries, and passed here with the same bytes, hooks, node and git; CI runs them; delete ${kept} to run them here again` };
  } catch { return all; } // what cannot be read is no reason to leave a test out
}
