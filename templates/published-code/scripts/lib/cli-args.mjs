// cli-args.mjs -- one reading of the command line for every script a person runs by name, so that a slip is refused and never starts the work.
//
//   const USAGE = `usage: ${SELF} [--all] [--out <file>] <folder>\n  what it does, one example, and where to report a problem`; // SELF: the script's own start, as the scripts beside it print it
//   const args = readArgs(process.argv.slice(2), { usage: USAGE, flags: { '--all': 'flag', '--out': 'value' }, words: 1 });
//   if (args.end !== null) process.exitCode = args.end;
//   else await main(args.flags, args.words);        // args.flags['--all'] is true or false, args.flags['--out'] is a string or null
//
// A flag's kind:  'flag'    it takes nothing                 answers true or false
//                 'value'   it takes one value, once         answers the string, or null when it was not given
//                 'values'  it takes one value, many times   answers a list
// `words` is how many words without a dash the script takes: 0 when it is left out, Infinity for any number. A script that NEEDS a word says so itself.
// `version` ('name 1.2.3', read from the manifest) is for a script that ships with one: `--version` prints it.
//
// What the user sees:
//   -h or --help, anywhere before a `--`: the usage on stdout, nothing else is done, exit 0.
//   a flag nobody declared, a word too many or an empty one, a flag with no value, one that takes none, one given twice, one behind a long dash: one line on
//   stderr that names it (and the nearest flag there is), then the first line of the usage. Nothing is done, exit 2.
// A script that takes words gets `help` and `/?` as words.
// A value stands behind a space or a `=`. One that begins with a dash needs the `=`, so a forgotten value never swallows the next flag. A lone `-` is a word;
// behind a `--` everything is.
//
// It prints and answers; it never ends the process, so a caller's output is not cut. Zero dependencies.

/** How many letters to change, add, drop or swap with the neighbour to get from a to b. */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const bare = (s) => s.replace(/^-+/, '').toLowerCase();

/** The known flag nearest to what was typed, or null when none is near: one letter off for a short name, one in three for a long one. */
export function nearest(typed, known) {
  const t = bare(typed);
  if (!t || t.length > 40) return null; // no flag is that long, and the table grows with it
  const [best] = known.map((k) => ({ k, n: distance(t, bare(k)) })).filter(({ k, n }) => n <= Math.max(1, Math.floor(bare(k).length / 3)) && n < bare(k).length)
    .sort((a, b) => a.n - b.n);
  return best ? best.k : null;
}

const longDash = (s) => /^[\p{Pd}\u{2212}]/u.test(s) && !s.startsWith('-'); // as a web page or a word processor writes it
// what was typed, on one line and never a control sign to the terminal
const quoted = (s) => `"${(s.length > 80 ? s.slice(0, 77) + '...' : s).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')}"`;

/** Reads argv (without node and the script). Answers { end: null, flags, words }, or { end: 0 | 2 } after it has printed. */
export function readArgs(argv, { usage, flags = {}, words: most = 0, version = null }, { out = console.log, err = console.error } = {}) {
  for (const [k, kind] of Object.entries(flags)) if (!['flag', 'value', 'values'].includes(kind)) throw new TypeError(`readArgs: ${k} is declared as ${kind}, which is no kind of flag`);
  const known = [...Object.keys(flags), '--help', ...(version ? ['--version'] : [])];
  const stop = argv.indexOf('--'), ours = stop < 0 ? argv : argv.slice(0, stop);
  const refuse = (why) => { err(`${why}\n${usage.split('\n')[0]}\nRun it with --help for the rest.`); return { end: 2 }; };
  if (ours.includes('--help') || ours.includes('-h')) { out(usage); return { end: 0 }; }
  if (version && ours.includes('--version')) { out(version); return { end: 0 }; }

  const got = Object.fromEntries(Object.entries(flags).map(([k, kind]) => [k, kind === 'flag' ? false : kind === 'values' ? [] : null]));
  const words = [];
  for (let i = 0; i < ours.length; i++) {
    const a = ours[i];
    if (longDash(a)) return refuse(`${quoted(a)} begins with a long dash: a flag begins with -`);
    if (!a.startsWith('-') || a === '-') { words.push(a); continue; }
    const eq = a.indexOf('='), name = eq < 0 ? a : a.slice(0, eq);
    if (!Object.hasOwn(flags, name) && ['-h', ...known].includes(name)) return refuse(`${name} takes no value`);
    if (!Object.hasOwn(flags, name)) { const n = nearest(name, known); return refuse(`unknown flag ${quoted(name)}${n ? `: did you mean ${n}?` : ''}`); }
    if (flags[name] === 'flag') { if (eq >= 0) return refuse(`${name} takes no value`); got[name] = true; continue; }
    if (eq < 0 && longDash(ours[i + 1] ?? '')) continue; // the next turn refuses it
    const value = eq >= 0 ? a.slice(eq + 1) : ours[i + 1] !== undefined && !/^-./.test(ours[i + 1]) ? ours[++i] : '';
    if (!value.trim()) return refuse(`${name} needs a value${/^-./.test(ours[i + 1] ?? '') && eq < 0 ? ` (one that begins with a dash is written ${name}=<value>)` : ''}`);
    if (flags[name] === 'values') got[name].push(value);
    else if (got[name] !== null) return refuse(`${name} is given twice`);
    else got[name] = value;
  }
  if (stop >= 0) words.push(...argv.slice(stop + 1));
  if (words.some((w) => !w.trim())) return refuse('one word is empty: is it a variable that was not set?');
  if (words.length > most) { const w = words[most], n = nearest(w, known); return refuse(`${quoted(w)} is one word too many${n ? `: did you mean ${n}?` : ''}`); }
  return { end: null, flags: got, words };
}
