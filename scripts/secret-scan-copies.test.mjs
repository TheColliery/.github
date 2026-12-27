// UMB-282 (a): the secret scan has four carriers in this repository (the org repo itself and the two public templates)
// and the scanner contract is "a sibling copies it byte for byte". Nothing here may drift from itself, and each template
// must wire the scan into its hook pair and list it in its skeleton row. The copy in the source room (the umbrella's
// scripts/scanner-parity.mjs) is checked there, never read from this repository's tests: a clean clone has no sibling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './lib/sandbox-env.mjs';

// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'copies-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
// every folder this file makes is removed when the file ends, even where a failed assertion skipped the test's own removal; each removal is attempted and a failed one is thrown, never swallowed
const MADE = [];
test.after(() => {
  const errors = [];
  for (const dir of MADE) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw new AggregateError(errors, `could not remove ${errors.length} scratch folder(s)`);
});
import { scanBytes } from './lib/secret-scan.mjs';
import { FORMS, KEYS, QUIET } from './secret-scan-forms.mjs';
import { SKELETON_FILES } from './lib/skeleton-check-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['scripts/lib/secret-scan.mjs', 'scripts/secret-scan.test.mjs', 'scripts/secret-gate.mjs', 'scripts/secret-gate.test.mjs',
  'scripts/secret-gate-2.test.mjs', 'scripts/secret-gate-3.test.mjs', 'scripts/secret-gate-4.test.mjs', 'scripts/secret-gate-5.test.mjs', 'scripts/secret-scan-2.test.mjs', 'scripts/secret-scan-3.test.mjs'];
const CARRIERS = ['', 'templates/published-code/', 'templates/article/'];
// LF-normalized, as git commits it under autocrlf
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

test('a part of a shared-out test file that is asked for one test by name says that the first file is the one to ask, and stays green', () => {
  for (const c of CARRIERS) for (const [name, part] of [...[2, 3, 4, 5].map((n) => ['secret-gate', n]), ...[2, 3].map((n) => ['secret-scan', n])]) {
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--test-name-pattern=no test has this name', path.join(ROOT, c, 'scripts', `${name}-${part}.test.mjs`)], { cwd: BOX, encoding: 'utf8', timeout: 60000, env: sandboxEnv(BOX) });
    assert.equal(r.status, 0, c + name + r.stdout + r.stderr);
    assert.ok(r.stderr.includes(`no test was looked for here: ask ${name}.test.mjs, the first file, for a test by name (this is part ${part} of it)`), c + name + r.stdout + r.stderr);
  }
});

test('the scanner, its test, the caller and the caller\'s test are byte-equal in the org repo and in both public templates', () => {
  for (const f of FILES) {
    const want = read(f);
    assert.ok(want.length > 1000 || /-\d+\.test\.mjs$/.test(f), f + ' is not an empty stub');
    for (const c of CARRIERS.slice(1)) assert.equal(read(c + f), want, `${c}${f} differs from ${f}`);
  }
});

test('each carrier\'s hook pair is identical bytes and runs the scan: tree on pre-commit, --pre-push with the remote and the address of this push on pre-push', () => {
  for (const c of ['', 'templates/published-code/', 'templates/article/']) {
    const hooks = ['pre-commit', 'pre-push'].map((h) => read(c + '.githooks/' + h));
    assert.equal(hooks[0], hooks[1], c + '.githooks: one file wired twice');
    assert.ok(hooks[0].includes('node scripts/secret-gate.mjs --pre-push "--remote=$1" "--url=$2" || exit 1'), c + ': the pre-push branch');
    const before = c.includes('article') ? ' --commit' : ''; // the article hook has nothing else to run, so its one scan is the last one too
    assert.ok(hooks[0].includes(`else\n  node scripts/secret-gate.mjs${before} || exit 1\nfi`), c + ': the pre-commit branch fails the commit');
    if (!before) assert.match(hooks[0], /\n\[ "\$\(basename "\$0"\)" = "pre-push" \] \|\| node scripts\/secret-gate\.mjs --commit \|\| exit 1[^\n]*\necho "[^\n]*\n$/, c + ': the last act of a commit gate is the scan of the tree to be committed');
    const scan = hooks[0].indexOf('secret-gate.mjs');
    for (const later of ['node scripts/verify.mjs', 'node --test']) {
      const i = hooks[0].indexOf(later);
      assert.ok(i < 0 || scan < i, `${c}: the secret scan runs before "${later}"`);
    }
  }
});

test('the two public skeleton rows list the files of the scan, and the article row lists its hook pair', () => {
  for (const kind of ['published-code', 'article']) for (const f of FILES) assert.ok(SKELETON_FILES[kind].includes(f), `${kind} row lacks ${f}`);
  for (const h of ['.githooks/pre-commit', '.githooks/pre-push']) assert.ok(SKELETON_FILES.article.includes(h), 'article row lacks ' + h);
  for (const kind of ['private-working', 'article (private)', 'article (change-request)']) {
    for (const f of FILES) assert.ok(!SKELETON_FILES[kind].includes(f), `${kind} is not a public git-pushed repository, so ${f} is not its skeleton`);
  }
});

test('the org repo\'s own CI scans the tracked tree, and its acknowledged fingerprints are 16 hex characters', () => {
  assert.ok(read('.github/workflows/verify-landing.yml').includes('run: node scripts/secret-gate.mjs'));
  for (const l of read('secret-scan.acks').split('\n').map((x) => x.replace(/#.*$/, '').trim()).filter(Boolean)) assert.match(l, /^[0-9a-f]{16}$/);
});

// The gate, its test and the template hooks are copied byte for byte into public repositories, so they carry no house pointer (a queue-row or
// order id means nothing outside this house), and the hook says what the gate scans in commit mode: the staged tree, the index.
const HOUSE_ID = /\b(?:UMB\d*|CWK|LWK\d*|ARK|BB|AR|AT|AV|AW|TG|CW|K)-\d+|\border \d{4}-\d\d-\d\d[a-z]?\b|\b\d{1,2}[a-z] \(item \d+|\bCoal[A-Z][a-z]+ (?:e\d+|N\d+|LOW|MEDIUM|HIGH)\b|\bruling \d+ \(/;
const SHIPPED = ['scripts/secret-gate.mjs', 'scripts/secret-gate.test.mjs',
  ...['published-code', 'article'].flatMap((k) => ['pre-commit', 'pre-push'].map((h) => `templates/${k}/.githooks/${h}`))];
test('the shipped gate, its test and the template hooks carry no house ticket or order id', () => {
  for (const f of SHIPPED) read(f).split('\n').forEach((l, i) => assert.doesNotMatch(l, HOUSE_ID, `${f}:${i + 1}`));
});
test('each template hook says commit mode scans the staged tree, not the tracked tree', () => {
  for (const k of ['published-code', 'article']) {
    const hook = read(`templates/${k}/.githooks/pre-commit`);
    assert.ok(!/scans the tracked tree/.test(hook), `${k}: the hook says "tracked tree"`);
    assert.match(hook, /pre-commit scans the staged tree/, k);
  }
});

// 2026-11-17 (c179): the two sites CodeQL js/incomplete-sanitization reported in the canon scanner were the trailing-TAB replace of a `+++` path. The behaviour is unchanged (a name with a space ends in one TAB
// that is not part of the name, and a name that ends in a real TAB is written \\t by git), so the red is the static class: no regular-expression replace of a trailing TAB is left, and the helper that replaced it
// still drops exactly one. The positive control shows the check reads the shape it forbids.
test('the scanner drops the trailing TAB of a +++ path without a regular-expression replace, and drops exactly one -- RED before 2026-11-17', async () => {
  const text = read('scripts/lib/secret-scan.mjs');
  const SHAPE = /\.replace\(\/\\t\$\/,/;
  assert.ok(SHAPE.test("l.slice(4).replace(/\\t$/, '')"), 'positive control');
  assert.ok(!SHAPE.test(text), 'a regular-expression replace of a trailing TAB is back in the scanner');
  const { scanPatch } = await import(new URL('./lib/secret-scan.mjs', import.meta.url).href);
  const key = 'gh' + 'p_' + 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cD1fG3hJ5';
  const patch = ['diff --git a/my file.txt b/my file.txt', '--- a/my file.txt\t', '+++ b/my file.txt\t', '@@ -0,0 +1 @@', `+token ${key}`, ''].join('\n');
  const hits = scanPatch(patch);
  assert.deepStrictEqual(hits.map((h) => h.file), ['my file.txt'], 'the one TAB git writes after a name with a space is not part of the name');
});

// 19c (the CI gate proposed at 19a): the gate restates the scanner's wide-text count rule (WIDE_MIN_NULS, WIDE_SKEW) to judge a dropped binary-named blob by its NUL totals. If the two
// declarations ever differ, the gate re-reads (or drops) by a rule the scanner does not apply, and the oracle test in secret-gate.test.mjs sees it only on the inputs it happens to build.
// This compares the declarations themselves, in every carrier; it runs in verify-landing, which already lists this file.
test('the secret gate\'s wide-text constants equal the scanner\'s, in the org repo and in both public templates', () => {
  const constOf = (rel, name) => {
    const m = new RegExp('^const ' + name + ' = (\\d+);', 'm').exec(read(rel));
    assert.ok(m, rel + ' declares ' + name + ' as a plain integer');
    return Number(m[1]);
  };
  for (const c of CARRIERS) {
    for (const name of ['WIDE_MIN_NULS', 'WIDE_SKEW']) assert.equal(constOf(c + 'scripts/secret-gate.mjs', name), constOf(c + 'scripts/lib/secret-scan.mjs', name), `${c || '(org repo) '}${name}: the gate and the scanner disagree`);
  }
});

// The pusher's own git configuration changes what `git show` prints, and the scan parses what it prints. A reviewer's run (the CoalMine room, finding 8) showed log.showRoot=false hides a root commit's added lines, and a diff.dstPrefix of /dev/
// makes a file called null read as /dev/null. The scan pins the shape with options, which beat the configuration. Each plant below is written AFTER the commits into the global file git reads, so a scan that trusts the configuration is blind.
// The message half: i18n.logOutputEncoding re-encodes a commit message on its way out. No real secret: the key is the scanner test's own fixture, built from char codes.
const GIT_OK = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore', env: sandboxEnv(BOX), timeout: 20000 }); return true; } catch { return false; } })();
test('the pushed range scan reads git\'s patch and messages in one shape whatever the pusher\'s own configuration says: a root commit, a file named null and a message are still found -- RED before 2026-12-02 (C4)', { skip: !GIT_OK && 'no git on this machine' }, async () => {
  const { scanPushed } = await import(new URL('./lib/secret-scan.mjs', import.meta.url).href);
  const key = String.fromCharCode(65, 75, 73, 65) + 'TESTFAKEKEY00000';
  const PLANTS = {
    'no plant (the control)': '',
    'log.showRoot=false': '[log]\n\tshowRoot = false\n',
    'diff.dstPrefix=/dev/': '[diff]\n\tdstPrefix = /dev/\n',
    'diff.srcPrefix=/dev/': '[diff]\n\tsrcPrefix = /dev/\n',
    'diff.noprefix': '[diff]\n\tnoprefix = true\n',
    'diff.mnemonicPrefix': '[diff]\n\tmnemonicPrefix = true\n',
    'showRoot=false with dstPrefix=/dev/ (the reviewer\'s run)': '[log]\n\tshowRoot = false\n[diff]\n\tdstPrefix = /dev/\n',
    'i18n.logOutputEncoding=UTF-16': '[i18n]\n\tlogOutputEncoding = UTF-16\n',
  };
  const WANT = ['diff:a.txt:aws-access-key-id', 'diff:null:aws-access-key-id', 'message:null:aws-access-key-id'];
  const where = (hits) => hits.map((h) => h.kind + ':' + h.file + ':' + h.pattern).sort();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-scan-cfg-'));
  MADE.push(base);
  try {
    for (const [name, plant] of Object.entries(PLANTS)) {
      const home = fs.mkdtempSync(path.join(base, 'h-'));
      const repo = path.join(home, 'r'); fs.mkdirSync(repo);
      const gc = path.join(home, 'gc'); fs.writeFileSync(gc, '');
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, TEMP: home, TMP: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gc };
      const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env });
      git(['init', '-q']);
      const commit = (file, msg) => { fs.writeFileSync(path.join(repo, file), 'aws = ' + key + '\n'); git(['add', '--', file]); git(['-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg]); return git(['rev-parse', 'HEAD']).trim(); };
      commit('a.txt', 'root');
      const head = commit('null', 'later ' + key);
      fs.writeFileSync(gc, plant);
      const stdin = 'refs/heads/main ' + head + ' refs/heads/main ' + '0'.repeat(40) + '\n';
      assert.deepStrictEqual(where(scanPushed(stdin, git).hits), WANT, name);
    }
  } finally {
    assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())) && path.basename(base).startsWith('secret-scan-cfg-'), 'refusing to delete outside the temp dir');
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
  }
});

const HOOKS = ['', 'templates/published-code/', 'templates/article/', 'templates/private-working/'].flatMap((c) => (c.includes('private') ? ['pre-push'] : ['pre-commit', 'pre-push']).map((h) => c + '.githooks/' + h));
test('every hook starts with the trap, ends with the line only a finished gate prints, and lets no check pass by its place', () => {
  for (const rel of HOOKS) {
    const code = read(rel).trimEnd().split('\n').filter((l) => !l.startsWith('#') || l.startsWith('#!'));
    assert.deepEqual(code.slice(0, 2), ['#!/bin/sh', `trap 'echo "\$(basename "\$0"): stopped from outside before the gate finished; this is refused" >&2; exit 1' HUP INT PIPE ALRM TERM USR1 USR2`], rel);
    assert.equal(code.at(-1), 'echo "$(basename "$0"): the gate finished, every check passed"', rel);
    const joined = code.join('\n').replace(/\\\n/g, ' ').split('\n').filter((l) => /(?:^|[|&;(])\s*(?:[A-Z_]+=1 )?node /.test(l) && !/^\s*#/.test(l)).map((l) => l.replace(/ # .*$/, ''));
    assert.ok(joined.length > 0 && joined.every((l) => /\|\| (exit 1|\{)$/.test(l)), rel + ': a check that fails stops the hook before its last line');
    assert.ok(!code.some((l) => /\bexec\b|\bexit 0\b/.test(l)), rel + ': the shell stays to the end, and no way out passes by the last line');
  }
});

// The hook is stopped while its first check runs: the first `node` it calls is a stand-in that sends the signal and then ends well.
for (const [rel, signal] of [...HOOKS.map((r) => [r, 'TERM']), ...['HUP', 'ALRM', 'USR1', 'USR2'].map((s) => ['.githooks/pre-push', s])]) {
  test(`a gate that is stopped from outside refuses: ${rel}${signal === 'TERM' ? '' : `, ${signal}`}`, (t) => {
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-stopped-'));
    MADE.push(box);
    const env = { ...sandboxEnv(box), PATH: path.join(box, 'bin') + path.delimiter + process.env.PATH, BOX: box.replaceAll('\\', '/') };
    const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: path.join(box, 'w'), encoding: 'utf8', timeout: 60000, env });
    for (const d of ['bin', 'hooks', 'w/scripts']) fs.mkdirSync(path.join(box, d), { recursive: true });
    fs.writeFileSync(path.join(box, 'bin', 'node'), `#!/bin/sh\n: > "$BOX/ran"\nkill -${signal} "$PPID" && : > "$BOX/sent"\nsleep 0.3\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(box, 'w', 'scripts', 'gate.mjs'), '');
    for (const a of [['init', '-q', '-b', 'main', '.'], ['init', '-q', '--bare', '../to.git'], ['add', '-A'], ['commit', '-q', '-m', 'one']]) assert.equal(git(...a).status, 0, a.join(' '));
    const hook = path.basename(rel);
    fs.writeFileSync(path.join(box, 'hooks', hook), read(rel), { mode: 0o755 });
    git('config', 'core.hooksPath', '../hooks');
    const r = hook === 'pre-push' ? git('push', '../to.git', 'main') : git('commit', '-q', '--allow-empty', '-m', 'two');
    assert.ok(fs.existsSync(path.join(box, 'ran')), 'the hook called its first check: ' + r.stdout + r.stderr);
    if (!fs.existsSync(path.join(box, 'sent'))) { t.skip(`the signal could not be sent here: ${r.stderr.slice(0, 200)}`); return; }
    const landed = hook === 'pre-push' ? git('--git-dir=../to.git', 'for-each-ref').stdout : git('log', '--format=%s').stdout.replace('one', '').trim();
    assert.equal(landed, '', 'nothing landed: ' + r.stdout + r.stderr);
    assert.notEqual(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /the gate finished,/);
    assert.match(r.stderr, new RegExp(`${hook}: stopped from outside before the gate finished; this is refused`));
  });
}

// git's ref lines say what is pushed. A hook that cannot read them has not seen an empty list, so it stops before any check
test('a push hook whose list of pushed refs cannot be read refuses; an empty list is an answer', (t) => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-reads-'));
  MADE.push(box);
  fs.mkdirSync(path.join(box, 'bin'));
  fs.writeFileSync(path.join(box, 'bin', 'node'), '#!/bin/sh\nwhile read -r line; do :; done\necho nothing\n', { mode: 0o755 });
  fs.mkdirSync(path.join(box, 'broken')); // a cat that cannot read, the same on every system; a closed stdin is not: some shells give its number to the pipe of $(cat)
  fs.writeFileSync(path.join(box, 'broken', 'cat'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { ...sandboxEnv(box), PATH: path.join(box, 'bin') + path.delimiter + process.env.PATH };
  const sh = (cmd) => spawnSync('sh', ['-c', cmd], { cwd: box, encoding: 'utf8', timeout: 60000, env });
  if (sh('exit 0').status !== 0) { t.skip('no sh on the path of this run'); return; }
  for (const rel of ['.githooks/pre-commit', '.githooks/pre-push', 'templates/published-code/.githooks/pre-commit', 'templates/published-code/.githooks/pre-push']) {
    fs.writeFileSync(path.join(box, 'pre-push'), read(rel), { mode: 0o755 });
    const [unread, empty] = ['PATH="$PWD/broken:$PATH" ', ''].map((before) => sh(`${before}sh ./pre-push to ../to.git </dev/null`));
    assert.deepEqual([unread.status, /the gate finished/.test(unread.stdout)], [1, false], rel + unread.stdout + unread.stderr);
    assert.deepEqual([empty.status, /the gate finished/.test(empty.stdout)], [0, true], rel + empty.stdout + empty.stderr);
  }
});

// The published hook pair with the real gate; the suite stood in for stages one more file while it runs, as another program could
test('a commit holds what its gate scanned: a file staged while the tests run is scanned too, and a push reads a commit no hook saw', { skip: !GIT_OK && 'no git on this machine' }, () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-late-'));
  MADE.push(box);
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: path.join(box, 'w'), encoding: 'utf8', timeout: 120000, env: { ...sandboxEnv(box), CI: '', GITHUB_ACTIONS: '', HOME: box, USERPROFILE: box, TEMP: box, TMP: box, TMPDIR: box } }); return { code: r.status, out: r.stdout + r.stderr }; };
  const write = (f, text, o) => { fs.mkdirSync(path.dirname(path.join(box, 'w', f)), { recursive: true }); fs.writeFileSync(path.join(box, 'w', f), text, o); };
  for (const f of ['scripts/secret-gate.mjs', 'scripts/lib/secret-scan.mjs', 'scripts/lib/owed-tests.mjs', 'scripts/lib/temp-link.mjs']) write(f, read(`templates/published-code/${f}`));
  write('scripts/verify.mjs', '');
  write('scripts/test.mjs', "import { execFileSync } from 'node:child_process';\nimport fs from 'node:fs';\nif (fs.existsSync('late.txt')) execFileSync('git', ['add', 'late.txt'], { timeout: 60000 });\n");
  for (const h of ['pre-commit', 'pre-push']) write(`.githooks/${h}`, read(`templates/published-code/.githooks/${h}`), { mode: 0o755 });
  for (const a of [['init', '-q', '-b', 'main', '.'], ['init', '-q', '--bare', '../to.git'], ['config', 'core.hooksPath', '.githooks'], ['config', 'core.autocrlf', 'false'], ['add', '-A'], ['commit', '-q', '-m', 'one']]) assert.equal(git(...a).code, 0, a.join(' '));
  const last = () => git('log', '-1', '--format=%s').out.trim();
  const value = `${'AK'}${'IA'}ABCDEFGHIJKLMNOP`; // made up, and never whole in this file
  write('late.txt', `id ${value}\n`);
  write('mine.txt', '1');
  git('add', 'mine.txt');
  const late = git('commit', '-q', '-m', 'late');
  assert.deepEqual([late.code, last(), /tree "late\.txt":1 /.test(late.out), late.out.includes(value)], [1, 'one', true, false], late.out);
  git('reset', '-q', '--', 'late.txt'); // it stays staged after the refusal, and is taken out here to come late again
  write('late.txt', 'nothing in it');
  const clean = git('commit', '-q', '-m', 'clean');
  assert.deepEqual([clean.code, last(), git('show', 'HEAD:late.txt').out], [0, 'clean', 'nothing in it'], clean.out);
  fs.rmSync(path.join(box, 'w', 'late.txt'));
  for (const how of [['-a'], ['mine.txt']]) { // git hands these two an index of their own
    const before = last();
    write('mine.txt', `${how[0]} ${value}\n`);
    const bad = git('commit', '-q', '-m', 'own index', ...how);
    assert.deepEqual([bad.code, last(), /tree "mine\.txt":1 /.test(bad.out)], [1, before, true], how[0] + bad.out);
    write('mine.txt', how[0]);
    const ok = git('commit', '-q', '-m', how[0], ...how);
    assert.deepEqual([ok.code, last()], [0, how[0]], ok.out);
  }
  write('mine.txt', `id ${value}\n`); git('add', '-A'); git('commit', '-q', '--no-verify', '-m', 'unseen');
  write('mine.txt', '2'); git('add', '-A'); git('commit', '-q', '-m', 'taken out again');
  const pushed = git('push', '../to.git', 'main');
  assert.deepEqual([pushed.code, /pushed [0-9a-f]{12} "mine\.txt":1 /.test(pushed.out), git('--git-dir=../to.git', 'for-each-ref').out], [1, true, ''], pushed.out);
});

// Real commits and pushes through the published hook pair, its checks stood in for: `verify` leaves a mark each time it runs
test('a push hook judges what is pushed: a tree that passed is not judged again, the checkout is judged when it is that tree, and another tree is refused', { skip: !GIT_OK && 'no git on this machine' }, () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-judges-'));
  MADE.push(box);
  const env = { ...sandboxEnv(box), BOX: box.replaceAll('\\', '/'), CI: '', GITHUB_ACTIONS: '' }; // CI keeps no receipt, and this row is about a machine that does
  const at = (dir, ...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd: path.join(box, dir), encoding: 'utf8', timeout: 120000, env }); return { code: r.status, out: r.stdout + r.stderr }; };
  const git = (...a) => { const r = at('w', ...a); assert.equal(r.code, 0, `${a.join(' ')}: ${r.out}`); return r.out; };
  const ran = () => { const f = path.join(box, 'ran'); const n = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').length : 0; fs.rmSync(f, { force: true }); return n; };
  const write = (f, text, o) => { fs.mkdirSync(path.dirname(path.join(box, 'w', f)), { recursive: true }); fs.writeFileSync(path.join(box, 'w', f), text, o); };
  write('scripts/secret-gate.mjs', "import fs from 'node:fs';\nif (process.argv.includes('--pre-push')) console.log('scanned ' + fs.readFileSync(0, 'utf8').trim().split('\\n').length + ' ref(s)');\n");
  write('scripts/verify.mjs', "import fs from 'node:fs';\nfs.appendFileSync(process.env.BOX + '/ran', 'x');\n");
  write('scripts/test.mjs', '');
  for (const f of ['owed-tests', 'temp-link']) write(`scripts/lib/${f}.mjs`, read(`templates/published-code/scripts/lib/${f}.mjs`));
  for (const h of ['pre-commit', 'pre-push']) write(`.githooks/${h}`, read(`templates/published-code/.githooks/${h}`), { mode: 0o755 });
  git('init', '-q', '-b', 'main', '.'); git('init', '-q', '--bare', '../to.git'); git('config', 'core.hooksPath', '.githooks'); git('config', 'core.autocrlf', 'false'); git('remote', 'add', 'to', '../to.git');
  const push = (dir, ...refs) => at(dir, 'push', 'to', ...refs);
  const landed = (ref) => at('.', '--git-dir=to.git', 'rev-parse', '--verify', '-q', ref).code === 0;
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  assert.equal(ran(), 1, 'the commit was judged');
  const first = push('w', 'main');
  assert.deepEqual([first.code, ran(), landed('main')], [0, 0, true], first.out);
  for (const said of [/scanned 1 ref\(s\)/, /pre-push: what is pushed passed this gate here before/, /pre-push: the gate finished, every check passed/]) assert.match(first.out, said);
  // a commit that never passed here, and its tag, pushed from the checkout of another
  git('checkout', '-q', '-b', 'side'); write('new.txt', 'x'); git('add', '-A'); git('commit', '-q', '--no-verify', '-m', 'two'); git('tag', '-a', 'v1', '-m', 'v1'); git('checkout', '-q', 'main');
  for (const refs of [['v1'], ['main:again', 'side']]) {
    const r = push('w', ...refs);
    assert.deepEqual([r.code, ran(), landed('v1'), landed('side'), landed('again')], [1, 0, false, false, false], r.out);
    assert.match(r.out, /pre-push: REFUSED, the gate cannot judge what is pushed:/);
    assert.doesNotMatch(r.out, /the gate finished/);
  }
  git('worktree', 'add', '-q', '--detach', '../cure', 'v1');
  const cure = push('cure', 'v1');
  assert.deepEqual([cure.code, ran(), landed('v1')], [0, 1, true], 'the cure the refusal names: ' + cure.out);
  const beside = push('w', 'v1^{}:refs/heads/beside');
  assert.deepEqual([beside.code, ran(), landed('beside')], [0, 0, true], 'what passed in one worktree passed in the clone: ' + beside.out);
  git('checkout', '-q', 'side'); write('more.txt', 'y'); git('add', '-A'); git('commit', '-q', '--no-verify', '-m', 'three');
  const own = push('w', 'side');
  assert.deepEqual([own.code, ran(), landed('side')], [0, 1, true], own.out);
  git('checkout', '-q', 'main');
  const later = push('w', 'side:later');
  assert.deepEqual([later.code, ran(), landed('later')], [0, 0, true], later.out);
  const gone = push('w', ':v1');
  assert.deepEqual([gone.code, ran(), landed('v1')], [0, 0, false], gone.out);
});

test('the scanner tells every key of the list in every form of the list, two keys by two names, but for the pairs the list calls quiet', () => {
  const ask = (key, form) => scanBytes(Buffer.from(FORMS[form](KEYS[key]())), 'k.txt').map((h) => h.fp).sort().join();
  const quiet = [], alike = [];
  for (const key of Object.keys(KEYS)) for (const form of Object.keys(FORMS)) {
    const [a, b] = [ask(key, form), ask(key, form)];
    if (!a || !b) quiet.push(key + ' | ' + form); else if (a === b) alike.push(key + ' | ' + form);
  }
  assert.deepEqual(alike, []);
  assert.deepEqual(quiet, QUIET.map(([key, form]) => key + ' | ' + form));
  assert.deepEqual([Object.keys(KEYS).length, Object.keys(FORMS).length], [21, 35], 'a key or a form that leaves the list, or joins it, changes this line in the same commit');
});
// the limit is a guard against a hang and no measure: node:vm ends a scan that is still running, and this test fails by its name
test('a line of one million equal signs is read: backslashes, as text and before a quote, and blanks, # and * under a marker', () => {
  const run = String.fromCharCode(92).repeat(2 ** 20), marker = '-----BEGIN ' + 'PRIVATE KEY-----\n';
  const hits = (text) => vm.runInNewContext('go()', { go: () => scanBytes(Buffer.from(text), 'k.txt').length }, { timeout: 60000 });
  for (const text of [run, run + '"', run + '"d' + run + '"']) assert.equal(hits(text), 0);
  for (const c of [' ', '#', '*', '-', '+']) assert.equal(hits(marker + c.repeat(2 ** 20) + '!'), 1, 'the marker itself, over a line of ' + c);
});
