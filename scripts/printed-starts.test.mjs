// Every script the canon runs, hands to a room or tells a person to run prints the start of a script by its full path, so the printed line starts that file from any folder (scripts/lib/printed-starts.mjs says what is read).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './lib/sandbox-env.mjs';
import { gitBlobId } from './lib/worker-payload.mjs';
import { START_LINE, printedStarts, starts, texts } from './lib/printed-starts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MADE = fs.mkdtempSync(path.join(os.tmpdir(), 'printed-starts-'));
process.on('exit', () => { try { fs.rmSync(MADE, { recursive: true, force: true }); } catch { /* the OS clears its temp folder */ } });
const BOX = fs.realpathSync.native(MADE);

// A file that stays as it is, held to its blob: when the blob moves, read it again.
const LEFT = {
  'templates/overlay-coal-skill/scripts/lib/machine-reading.mjs': { blob: '9e73258f6215350d87f0240aa422f66d69bb3c14', starts: ['usage: machine-reading.mjs', 'node machine-reading.mjs'], why: 'its home is CoalFace; it is adopted here by blob id and never edited here' },
};

// what is read: the files beside the README, and these folders whole, tests left out
const FILES = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel); else if (!/\.test\.mjs$/.test(rel)) FILES.push(rel); } };
['.github', 'benchmarks', 'scripts', 'templates'].forEach(walk);
const SCRIPTS = FILES.filter((f) => /\.[cm]?js$/.test(f)).sort();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const show = (rel, found) => found.map((p) => `${rel}:${p.line}: ${p.text}`);

test('no script prints a start by a relative path, or by one only a run can name, but for the files named above', () => {
  assert.ok(SCRIPTS.length > 180 && ['install.mjs', 'benchmarks/CoalWash/score.mjs', 'scripts/secret-gate.mjs', 'templates/article/scripts/release-notes.mjs', 'templates/published-code/.github/scripts/lcov-to-cobertura.mjs'].every((f) => SCRIPTS.includes(f)), `read: ${SCRIPTS.length}`);
  assert.deepEqual(FILES.filter((f) => !/^benchmarks\/\w+\/fixtures\//.test(f) && /\.(?:sh|bash|ps1|psm1|cmd|bat|py|[cm]?ts)$/.test(f)), [], 'a script in a language this reader does not read');
  assert.deepEqual(SCRIPTS.filter((f) => !(f in LEFT)).flatMap((f) => show(f, printedStarts(read(f)))), []);
  for (const [f, { blob, starts: named }] of Object.entries(LEFT)) {
    assert.equal(gitBlobId(read(f)), blob, `${f} changed: read what it prints, then move or remove its row`);
    assert.deepEqual(printedStarts(read(f)).map((p) => p.text), named, f);
  }
});

test('the line that writes a start is one line: a script that has a startOf has it as it stands, and one that uses it has it', () => {
  const using = SCRIPTS.filter((f) => f !== 'scripts/lib/printed-starts.mjs' && /\bstartOf\b/.test(read(f)));
  assert.ok(using.length >= 29, `${using.length} scripts use it`);
  for (const f of using) assert.deepEqual(read(f).split('\n').filter((l) => /\bstartOf = /.test(l)), [START_LINE], f);
});

const NL = String.raw`\n`, TAB = String.raw`\t`;
const PLANTS = {
  'a plain string': ["console.log('run node scripts/x.mjs --help');", 'node scripts/x.mjs'],
  'a line break written as an escape before the interpreter': [`console.log('a${NL}node scripts/x.mjs');`, 'node scripts/x.mjs'],
  'a tab written as an escape': [`console.log('a${TAB}node${TAB}scripts/x.mjs');`, 'node scripts/x.mjs'],
  'a letter written as an escape': [String.raw`console.log('n\x6fde scripts/\u0078.mjs');`, 'node scripts/x.mjs'],
  'a line that breaks after the interpreter': [`console.log('run node${NL}  scripts/x.mjs');`, 'node scripts/x.mjs'],
  'a command that goes on after a backslash': [String.raw`console.log('node \\\n  scripts/x.mjs');`, 'node scripts/x.mjs'],
  'two strings joined': ["console.log('run node ' + 'scripts/x.mjs');", 'node scripts/x.mjs'],
  'a name only a run can say, joined': ["console.log('run node ' + name + ' --all');", 'node ${...}'],
  'a name only a run can say, in a template': ['console.log(`run node ${name} --all`);', 'node ${...}'],
  'a string inside a template hole': ["console.log(`a ${b ? 'node scripts/x.mjs' : ''}`);", 'node scripts/x.mjs'],
  'a flag before the script': ["console.log('node --test scripts/x.mjs');", 'node --test scripts/x.mjs'],
  'a flag that takes a value': ["console.log('node --max-old-space-size 2048 scripts/x.mjs');", 'node --max-old-space-size 2048 scripts/x.mjs'],
  'a quoted path': [`console.log('node "scripts/x.mjs"');`, 'node scripts/x.mjs'],
  'a target with no extension': ["console.log('node scripts/x');", 'node scripts/x'],
  'a command inside a command': ["console.log('due=$(node scripts/x.mjs --due)');", 'node scripts/x.mjs'],
  'the end of a sentence': ["console.log('Then run node scripts/x.mjs.');", 'node scripts/x.mjs'],
  'another interpreter': ["console.log('tsx scripts/x.ts');", 'tsx scripts/x.ts'],
  'a shell': ["console.log('sh scripts/x.sh');", 'sh scripts/x.sh'],
  'a package runner with a flag': ["console.log('npm --silent run build');", 'npm --silent run'],
  'a shell script by itself': ["console.log('./scripts/x.sh');", './scripts/x.sh'],
  'a script by a dot path in a sentence': ["console.log('Run ./scripts/x.mjs first');", './scripts/x.mjs'],
  'a usage line with no interpreter': ["console.log('usage: x.mjs <file>');", 'usage: x.mjs'],
  'an interpreter only a run can say': ['console.log(`${process.execPath} scripts/x.mjs`);', '${...} scripts/x.mjs'],
  'an interpreter only a run can say, joined': ["console.log(NODE + ' scripts/x.mjs');", '${...} scripts/x.mjs'],
  'one of two interpreters': ["console.log((a ? 'node' : 'bun') + ' scripts/x.mjs');", '${...} scripts/x.mjs'],
  'a test file handed to a tool': ["console.log('example: ' + SELF + ' --heap 9 -- x.test.mjs');", '${...} --heap 9 -- x.test.mjs'],
  'a name only a run can say, in a named folder': ['console.log(`node scripts/${name}`);', 'node scripts/${...}'],
  'an interpreter at the end of a text': ["console.log('run node '.concat(name));", 'node ${...}'],
  'the folder itself': ["console.log('node .');", 'node .'],
  'the folder the reader stands in, by name': ["console.log('node ${PWD}/scripts/x');", 'node ./scripts/x'],
  'a runner with its run': ["console.log('deno run -A scripts/x.ts');", 'deno run -A scripts/x.ts'],
  'a file that a flag loads': ["console.log('node --import=./x.mjs -e 1');", 'node --import=./x.mjs'],
  'a colour before the interpreter': [String.raw`console.log('\x1b[1mnode scripts/x.mjs\x1b[0m');`, 'node scripts/x.mjs'],
  'a value set to a command': ["console.log('git config a.b=node scripts/x.mjs');", 'a.b=node scripts/x.mjs'],
  'a mark behind the script': ["console.log('Run node scripts/x.mjs!');", 'node scripts/x.mjs'],
  'output sent to a file': ["console.log('node scripts/x.mjs>out.txt');", 'node scripts/x.mjs'],
};
for (const [what, [line, found]] of Object.entries(PLANTS)) test(`read as it prints: ${what}`, () => assert.deepEqual(printedStarts(`const a = 1;\n${line}\n`), [{ line: 2, text: found }]));

test('what is no such start is not named: a full path, a placeholder, a comment, a module name, a sentence, and the shared line', () => {
  const clean = ["console.log('node C:/a/x.mjs');", String.raw`console.log('node "C:\\a\\x.mjs"');`, "console.log('node /a/x.mjs');", "console.log('node <clone>/scripts/x.mjs');", "console.log('node ~/x.mjs');", "console.log(SELF + ' --out x.mjs');", "console.log('needs node 24 or newer.');", '// node scripts/x.mjs',
    '/* node scripts/x.mjs */', "import a from './x.mjs';", "const b = await import('./x.mjs');", "console.log('needs node 24 or newer; scripts/x.mjs reads the list');", "console.log('scripts/x.mjs is missing');", START_LINE, 'console.log(`usage: ${SELF} <file>`);'];
  assert.deepEqual(clean.flatMap((l) => printedStarts(`${l}\n`)), []);
  assert.deepEqual(printedStarts(`${START_LINE.replace('node ', 'node  ')}\n`).length, 1, 'the shared line written otherwise is read like any other');
  assert.deepEqual(printedStarts('f();\ng(`usage: x\n  more\n  node scripts/x.mjs`);\n').map((p) => p.line), [2], 'a text over several lines is named by the line it begins on');
  assert.throws(() => printedStarts('const a = `never closed;\n'), /cannot be read as a script: a template that begins on line 1/);
  assert.deepEqual(texts("f('a' + `b${c}d` + 'e');"), [[1, 'ab\u{FFFC}de']]);
});

const run = (script, args, cwd) => spawnSync(process.execPath, ['--max-old-space-size=256', script, ...args], { cwd, encoding: 'utf8', timeout: 60000, env: sandboxEnv(BOX) });
const elsewhere = path.join(BOX, 'elsewhere'); fs.mkdirSync(elsewhere);
// how each script is asked for its usage: -h, or a call with nothing
const ASKED = { 'install.mjs': [], 'benchmarks/CoalTipple/score.mjs': [], 'benchmarks/CoalWash/score.mjs': [], 'scripts/gate-check-source.mjs': ['--nope'], 'templates/overlay-coal-skill/scripts/decide-upload.mjs': [], 'templates/published-code/.github/scripts/lcov-to-cobertura.mjs': [], 'templates/overlay-coal-skill/scripts/configure.mjs': ['--help'] };
const ALONE = 'benchmarks/CoalLedger/score.mjs'; // it prints its usage only where no results stand beside it, so a copy is asked
const ownStart = SCRIPTS.filter((f) => read(f).includes('const SELF = startOf(import.meta.url);'));
// one test over the list, and not one for each script: the gate keeps how many tests a file ran, and that number must not follow the tree (another branch has other scripts)
test('the usage of each script that prints its own start, asked for from another folder, starts that very file', () => {
  assert.ok(ownStart.length >= 28, `${ownStart.length} scripts print their own start`);
  for (const f of ownStart) {
    const file = f === ALONE ? path.join(BOX, 'score.mjs') : path.join(ROOT, f);
    if (f === ALONE) fs.copyFileSync(path.join(ROOT, f), file);
    const r = run(file, f === ALONE ? [] : ASKED[f] ?? ['-h'], elsewhere), out = r.stdout + r.stderr, at = fs.realpathSync(file).replaceAll('\\', '/');
    assert.ok(out.includes(/^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(at) ? `node "${at}"` : `"the full path of ${path.basename(f)}, started with node"`), `${f}: ${out}`);
    assert.deepEqual(starts(out), [], `${f}: ${out}`);
  }
});

test('a path that a shell could read as more than a name is not printed: words stand in its place, and a blank or a letter of any script is a name', () => {
  for (const [folder, printed] of [['a b', true], ['ถ่าน', true], ['a$HOME', false], ['a`b', false], ['a%TEMP%', false], ["a'b", false], ['a;b', false], ['a\u{201D}b', false]]) {
    const dir = path.join(BOX, 'paths', folder), file = path.join(dir, 'own.mjs');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `import { fileURLToPath } from 'node:url';\n${START_LINE}\nconsole.log(startOf(import.meta.url));\nconsole.log(startOf(new URL('other.mjs', import.meta.url)));\n`);
    const words = (name) => (printed ? `node "${path.join(dir, name).replaceAll('\\', '/')}"` : `"the full path of ${name}, started with node"`);
    const r = run(file, [], elsewhere);
    assert.equal(r.stdout, `${words('own.mjs')}\n${words('other.mjs')}\n`, folder + r.stderr);
  }
});
