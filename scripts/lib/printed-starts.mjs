// What a script PRINTS as the start of a program, read from its text: an interpreter with a script named by a relative path, or with one that only a run can name. The scripts of this
// repository print a full path instead (START_LINE), so the line starts that very file from any folder. scripts/printed-starts.test.mjs reads every script the canon runs, hands to a room or tells a person to run.
//
//   import { printedStarts } from './lib/printed-starts.mjs';   printedStarts(text)  ->  [{ line, text }]
//
// A string is read as it prints: its escapes are decoded, strings joined by + are one text, and what a template hole or another expression puts in is one mark, whatever it holds.
// LIMITS: a text put together in another way (an array and join, a replace, a string handed in) is read piece by piece; a comment prints nothing and is not read;
// a sentence that names a script and gives nothing to start it with is no start, but for the first word after "usage:" or "example:".
import { lexAmb } from '../../templates/overlay-coal-skill/scripts/lib/git-env-census.mjs';

/** The one line a script takes, as it stands: startOf(import.meta.url) is the script's own start, startOf(new URL('other.mjs', import.meta.url)) that of the one beside it. Between plain double quotes
 *  cmd.exe, PowerShell and sh read each character it lets through as itself; a path that holds any other is not printed, and words stand in its place. */
export const START_LINE = "const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\\\', '/') : f; return /^[\\p{L}\\p{M}\\p{N} _.:/()+@~-]+$/u.test(p) ? `node \"${p}\"` : `\"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node\"`; }; // starts that file from any folder; the same line in every script that prints a start";

const HOLE = '\u{FFFC}'; // stands for what only a run can say
const ESCAPES = { n: '\n', t: '\t', r: '\r', v: '\v', b: '\b', f: '\f', 0: '\0', '\n': '', '\r\n': '', '\r': '', '\u{2028}': '', '\u{2029}': '' };
const decode = (raw) => raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[^])/g, (_, e) => (/^[ux]./.test(e) ? String.fromCodePoint(parseInt(e.replace(/[ux{}]/g, ''), 16)) : ESCAPES[e] ?? e));

/** Every text a file's strings and templates make, as [line, text]; the ones inside a template hole stand by themselves too. */
export function texts(source) {
  const { toks, bad } = lexAmb(source), out = [], lineOf = (i) => source.slice(0, i).split('\n').length;
  if (bad) throw new Error(`cannot be read as a script: a ${bad.kind} that begins on line ${lineOf(bad.i)} never ends`); // half a file read would pass as a whole one
  const is = (i, v) => toks[i]?.k === 'p' && toks[i].v === v;
  // the text that begins at token i and the token after it
  const one = (i) => {
    if (toks[i].k === 'str') return [decode(toks[i].v), i + 1];
    let text = '';
    for (;;) {
      text += decode(toks[i].v); i++;
      if (toks[i]?.k !== 'tplopen') return [text, i];
      text += HOLE;
      const from = ++i;
      for (let deep = 1; i < toks.length; i++) { if (toks[i].k === 'tplopen') deep++; else if (toks[i].k === 'tplclose' && --deep === 0) break; }
      read(from, i);
      if (++i >= toks.length) return [text, i];
    }
  };
  const read = (i, end) => {
    while (i < end) {
      if (toks[i].k !== 'str' && toks[i].k !== 'tpl') { i++; continue; }
      const line = lineOf(toks[i].i);
      let [text, at] = one(i);
      while (at < end && is(at, '+')) {
        at++;
        if (toks[at]?.k === 'str' || toks[at]?.k === 'tpl') { const [more, next] = one(at); text += more; at = next; continue; }
        text += HOLE;
        const from = at;
        for (let deep = 0; at < end; at++) {
          if (toks[at].k !== 'p') continue;
          if ('([{'.includes(toks[at].v)) deep++;
          else if (')]}'.includes(toks[at].v)) { if (deep-- === 0) break; } else if (deep === 0 && ['+', ',', ';', ':', '?'].includes(toks[at].v)) break;
        }
        read(from, at);
      }
      out.push([line, text]);
      i = at;
    }
  };
  read(0, toks.length);
  return out;
}

const STARTER = /^(?:.*[\\/])?(?:node|nodejs|bun|deno|tsx|ts-node|npx|bunx|bash|sh|zsh|dash|pwsh|powershell|python[\d.]*|py|cmd|source|call)(?:\.exe)?$/i;
const RUNNER = /^(?:npm|pnpm|yarn)(?:\.cmd)?$/i;
const SCRIPT = /\.(?:[cm]?[jt]s|ps1|psm1|sh|bash|cmd|bat|py)$/i;
const FULL = /^(?:[A-Za-z]:)?[\\/]|^[~<%]|^\$(?:HOME|\{)/;
const LOADS = /^(?:from|import|require)$/;

/** The places of one text that start a program by a relative path or by one only a run can name: the words from the starter to its target. */
export function starts(text) {
  // a backslash before a line break goes on with the line; quotes, brackets and what a shell ends a command with are no part of a word
  const words = text.replace(/\\\r?\n/g, ' ').replace(/["'`()[\]{}|;&,]|\$(?=\()/g, ' ').split(/\s+/).filter(Boolean).map((w) => w.replace(/(?<=.)[.:]$/, (c) => (c === ':' ? c : '')));
  const found = [];
  const relative = (w) => w.startsWith(HOLE) || (!FULL.test(w) && (SCRIPT.test(w) || /^\.{1,2}[\\/]/.test(w)));
  words.forEach((w, i) => {
    const prev = words[i - 1] ?? '';
    if (/^\.{1,2}[\\/]/.test(w) && SCRIPT.test(w) && !LOADS.test(prev) && (words.length > 1 || !/[cm]?[jt]s$/i.test(w))) found.push(w); // alone, a ./x.mjs is a module's name
    else if (/^(?:usage|example):$/i.test(prev) && SCRIPT.test(w) && !FULL.test(w)) found.push(`${prev} ${w}`);
    if (!STARTER.test(w) && !RUNNER.test(w)) return;
    let j = i + 1, flag = false;
    for (; j < words.length; j++) { // a flag, and one word after it that is no script: its value
      if (/^-|^\/[a-z]$/i.test(words[j])) flag = !words[j].includes('=');
      else if (flag && !relative(words[j]) && !/^(?:run|test|start|exec)$/.test(words[j])) flag = false;
      else break;
    }
    const t = words[j] ?? '';
    if (RUNNER.test(w) ? /^(?:run|run-script|test|start|exec)$/.test(t) : relative(t) || (!FULL.test(t) && /^[\w@.-]+(?:[\\/][\w@.-]+)+$/.test(t))) found.push(words.slice(i, j + 1).join(' '));
  });
  return found;
}

/** Every start by a relative path, or by one only a run can name, that a script's text prints. The shared line is the one place that writes a start. */
export function printedStarts(source) {
  return texts(source.replaceAll('\r\n', '\n').split('\n').map((l) => (l === START_LINE ? '' : l)).join('\n')).flatMap(([line, text]) => starts(text).map((s) => ({ line, text: s.replaceAll(HOLE, '${...}') })));
}
