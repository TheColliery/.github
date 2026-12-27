// The slips a person makes on a command line, each refused before any work starts: the shared reader (cli-args.mjs) and, through a small script, what a
// shell sees of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { nearest, readArgs } from './cli-args.mjs';

const USAGE = 'usage: node scripts/report.mjs [--all] [--out <file>] [--skip <name>]... [<folder>]\n  it reads a folder; example: node scripts/report.mjs docs';
const SPEC = { usage: USAGE, flags: { '--all': 'flag', '--out': 'value', '--skip': 'values', '-q': 'flag' }, words: 1 };
const read = (argv, spec = SPEC) => { const said = { out: [], err: [] }; const got = readArgs(argv, spec, { out: (s) => said.out.push(s), err: (s) => said.err.push(s) }); return { ...got, ...said }; };
const refused = (argv, why, spec) => {
  const r = read(argv, spec); const shown = JSON.stringify(argv);
  assert.equal(r.end, 2, shown); assert.deepEqual(r.out, [], shown + ': a refusal says nothing on stdout'); assert.equal(r.err.length, 1, shown);
  const lines = r.err[0].split('\n'); assert.equal(lines[0], why, shown); assert.equal(lines[1], USAGE.split('\n')[0], shown + ': the usage line follows'); assert.equal(lines.length, 3, shown);
  assert.equal(r.flags, undefined, shown + ': nothing to work with is handed back');
};

test('a good line is read: flags, a value behind a space or a =, a list, a word, and what was not given', () => {
  const plain = ({ end, flags, words, out, err }) => ({ end, flags, words, said: out.length + err.length });
  assert.deepEqual(plain(read([])), { end: null, flags: { '--all': false, '--out': null, '--skip': [], '-q': false }, words: [], said: 0 });
  assert.deepEqual(plain(read(['--all', '--out', 'a.txt', '--skip=x', 'docs', '--skip', 'y', '-q'])), { end: null, flags: { '--all': true, '--out': 'a.txt', '--skip': ['x', 'y'], '-q': true }, words: ['docs'], said: 0 });
  assert.equal(read(['--out=-x=1']).flags['--out'], '-x=1', 'the first = parts the name from the value, and a value may begin with a dash there');
  assert.equal(read(['--out', '-']).flags['--out'], '-', 'a lone dash is a value');
  assert.deepEqual(read(['-']).words, ['-']);
  assert.deepEqual(read(['--all', '--', '--help']).words, ['--help'], 'behind -- everything is a word');
  assert.deepEqual(read(['a', 'b', 'c'], { usage: USAGE, words: Infinity }).words, ['a', 'b', 'c']);
});

test('--help and -h print the whole usage on stdout and hand back nothing to work with, wherever they stand and whatever is wrong beside them', () => {
  for (const argv of [['--help'], ['-h'], ['--all', '--help'], ['docs', '-h'], ['--out', '--help'], ['--hepl', '--help']]) {
    const r = read(argv); assert.equal(r.end, 0, argv.join(' ')); assert.deepEqual(r.out, [USAGE]); assert.deepEqual(r.err, []); assert.equal(r.flags, undefined);
  }
});

test('a flag nobody declared is refused with the nearest one, never dropped and never taken for a file', () => {
  refused(['--hepl'], 'unknown flag "--hepl": did you mean --help?');
  refused(['--al', 'docs'], 'unknown flag "--al": did you mean --all?');
  refused(['--Out', 'x'], 'unknown flag "--Out": did you mean --out?');
  refused(['-help'], 'unknown flag "-help": did you mean --help?');
  refused(['--bogus'], 'unknown flag "--bogus"');
  refused(['--bogus=1'], 'unknown flag "--bogus"');
  refused(['--version'], 'unknown flag "--version"');
  refused(['--__proto__', 'x'], 'unknown flag "--__proto__"');
  refused(['--constructor'], 'unknown flag "--constructor"');
});

test('a word too many is refused by its name, with the flag it was meant for where one is near', () => {
  refused(['docs', 'more'], '"more" is one word too many');
  refused(['help'], '"help" is one word too many: did you mean --help?', { ...SPEC, words: 0 });
  refused(['all'], '"all" is one word too many: did you mean --all?', { usage: USAGE, flags: SPEC.flags });
  refused(['docs', '--', '--all'], '"--all" is one word too many: did you mean --all?');
});

test('an empty word is refused, never taken for the folder the person stands in: a variable that was not set hands one over', () => {
  for (const argv of [[''], ['  '], ['--all', ''], ['--', ''], ['', 'docs']]) refused(argv, 'one word is empty: is it a variable that was not set?');
  refused(['--out', '  '], '--out needs a value'); refused(['--out= '], '--out needs a value');
});

test('a long dash, as a web page writes it, is refused where a word is allowed too, and is a word behind --', () => {
  for (const dash of ['\u{2014}', '\u{2013}', '\u{2212}']) refused([dash + 'all', 'docs'], `"${dash}all" begins with a long dash: a flag begins with -`);
  refused(['--out', '\u{2014}all'], '"\u{2014}all" begins with a long dash: a flag begins with -'); // behind a flag that waits for its value, too
  assert.equal(read(['--out=\u{2014}all']).flags['--out'], '\u{2014}all', 'behind a = it is meant');
  assert.deepEqual(read(['--', '\u{2014}all']).words, ['\u{2014}all']);
});

test('a kind the script misspelt is an error of the script, and never a flag that swallows the next word', () => {
  for (const kind of ['flags', 'Value', true, undefined]) assert.throws(() => read(['docs'], { usage: USAGE, flags: { '--all': kind }, words: 1 }), { name: 'TypeError', message: /^readArgs: --all is declared as / });
});

test('--help, -h and --version take no value, and say that and not that they are unknown', () => {
  refused(['--help=1'], '--help takes no value'); refused(['-h=1'], '-h takes no value'); refused(['--version=1'], '--version takes no value', { ...SPEC, version: 'report 1.2.3' });
});

test('a value that is missing, not wanted or given twice is refused by the name of its flag', () => {
  refused(['--out'], '--out needs a value'); refused(['--out='], '--out needs a value'); refused(['--out', ''], '--out needs a value'); refused(['--out=', '--all'], '--out needs a value');
  refused(['--out', '--all'], '--out needs a value (one that begins with a dash is written --out=<value>)');
  refused(['--skip', 'a', '--skip'], '--skip needs a value');
  refused(['--out', '--', 'x'], '--out needs a value');
  refused(['--all=yes'], '--all takes no value'); refused(['--all='], '--all takes no value');
  refused(['--out', 'a', '--out', 'b'], '--out is given twice');
  assert.equal(read(['--all', '--all']).flags['--all'], true, 'a flag that takes nothing says the same twice');
});

test('--version answers only where the script has one', () => {
  const r = read(['--version'], { ...SPEC, version: 'report 1.2.3' }); assert.equal(r.end, 0); assert.deepEqual(r.out, ['report 1.2.3']);
  refused(['--verson'], 'unknown flag "--verson": did you mean --version?', { ...SPEC, version: 'report 1.2.3' });
});

test('what was typed is shown on one line, short, with no control sign in it', () => {
  refused(['--x\nPASS\u{1b}[2J\u{202e}y'], 'unknown flag "--x?PASS?[2J?y"');
  refused(['--' + 'z'.repeat(5000)], `unknown flag "--${'z'.repeat(75)}..."`);
});

test('nearest: a swap of two letters is one slip, a far word has none, and a short name is not every short word', () => {
  const known = ['--check', '--names', '--to', '-q', '--help', '--settings'];
  for (const [typed, want] of [['--chek', '--check'], ['--cehck', '--check'], ['--nmes', '--names'], ['--CHECK', '--check'], ['--ot', '--to'], ['--x', null], ['--stings', '--settings'], ['--settled', null], ['--write', null], ['--', null], ['', null]]) assert.equal(nearest(typed, known), want, typed);
});

test('from a shell: a refusal ends 2 on stderr, the help ends 0 on stdout, and the work starts in neither', () => {
  const lib = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli-args.mjs')).href;
  const script = `import { readArgs } from ${JSON.stringify(lib)}; const a = readArgs(process.argv.slice(1), ${JSON.stringify(SPEC)}); if (a.end !== null) process.exitCode = a.end; else console.log('WORK ' + a.words);`;
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-args-'));
  process.on('exit', () => fs.rmSync(box, { recursive: true, force: true }));
  const run = (...argv) => { const r = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', script, '--', ...argv], { encoding: 'utf8', timeout: 30000, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: box, USERPROFILE: box, TEMP: box, TMP: box, TMPDIR: box } }); return [r.status, r.stdout, r.stderr]; };
  assert.deepEqual(run('docs'), [0, 'WORK docs\n', '']);
  assert.deepEqual(run('docs', '--help'), [0, USAGE + '\n', '']);
  const [status, out, err] = run('docs', '--hepl'); assert.equal(status, 2); assert.equal(out, ''); assert.match(err, /^unknown flag "--hepl": did you mean --help\?\nusage: /);
});
