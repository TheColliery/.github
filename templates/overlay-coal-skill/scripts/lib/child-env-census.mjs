// child-env-census.mjs -- zero-dependency, node builtins only (it imports the canon lexer beside it).
//
// ponytail: 1016 lines at declaration -- one census in one file: a room adopts it by blob id beside its lexer, and a split would be one more file for every room to carry and pin.
//
// THE CANON CHILD-ENV CENSUS (2026-11-09; rebuilt 2026-12-03 around its question). The rule: a TEST that starts a child process must not leave that child able to resolve the OPERATOR'S
// home or temp folder. A child that holds the operator's HOME, USERPROFILE, TEMP, TMP or TMPDIR can read and write the operator's profile and temp folder, and a fixture that does so
// is one typo from a real write. Every spawner call of a test file gets one verdict.
//
// `ok` IS READ FROM A CLOSED SET, NEVER REASONED OUT. JavaScript can spell an environment in more ways than a token reading can follow, so the census enumerates the bounded side:
// a call reads sandboxed only when the call itself shows all of this --
//   the name it is called by, and for a member call the name of the child_process namespace (itself no property of something else), is bound ONCE in the file, by the import or
//   the whole `require` (or `await import`) of child_process that binds it and by nothing else: the file writes that name nowhere else but as a property or key of that spelling,
//   as the imported half of an alias, and to call it (a namespace: to call one of its members);
//   the options are an object literal written at the call, where Node reads them, last or followed only by inline functions: second for exec and execSync (told by the name
//   child_process exports, whatever the file calls it); second for every other spawner, or third behind one array literal; first for the canon helper `runWaves`, imported by that
//   name in braces from a `lib/wave-run.mjs` and used for nothing but calling it (no other helper reads sandboxed). A helper's module is named by a relative path that ends in that
//   file name, with no query, no fragment, no scheme and no escape. No argument is a spread. The last `env` member is written out
//   with a value, only plain `key: value` or shorthand members follow it (a string key written with an escape is not one), and that value is
//     either an object literal in which each of the five keys is written as a plain member after every member that is not one (a spread, a computed key, a method), its value one
//     non-empty string, or one name bound by its one visible declaration to a MADE FOLDER (below; not `undefined`, `null`, `true`, `false`, `NaN`),
//     or a call of the shared helper: `sandboxEnv` imported by that name in braces from a `lib/sandbox-env.mjs`, a name the file uses for nothing but calling it, handed first
//     one such string or name (a test that sits inside a `lib/` folder writes that path as `../lib/sandbox-env.mjs`).
// A MADE FOLDER is one the file's own text shows it made: a non-empty string; `mkdtempSync` of the fs module (imported from `fs` or `node:fs`, by the name in braces or as the module, or the name
// holding `require` of it, bound once in the file), or an AWAITED `mkdtemp` of the fs/promises module (the same ways, from `fs/promises` or `node:fs/promises`: a Promise not awaited is no folder, and the callback `mkdtemp` of `fs` never is one); `realpathSync` (or its `.native`) of a made folder; `path.join` (the path module, bound once) of a made folder and then plain strings that climb nowhere
// (no `..`); or a name whose one visible declaration, the innermost and never reassigned, holds such an expression whole. A parameter, a destructured name, a name a helper of the file returns, a member, a
// template and `path.resolve` are not one, and a call that rests on one reads `unread`. The module handle (`fs`, `path`) is read BY POLARITY, from the side that can be proved: only while every mention of its name outside its own binding is a call down a member chain
// of members the module OWNS as this Node ships it (`fs.mkdtempSync(…)`, `fs.realpathSync.native(…)`; the census asks the module itself, so no list of members is kept, and a member in brackets counts only as a plain string), and the name is
// given no new value. A key of a literal or a pattern (`{ fs: 1 }`) is no mention of the name; shorthand `{ fs }` is one. A handle written in any spelling (`fs.mkdtempSync = …`, `(fs).x = …`, `Object.assign(fs, …)`), aliased, parenthesized,
// destructured, read without a call, called through a member the module inherits (`fs.__defineGetter__(…)`, `fs.valueOf()`) or a computed one (`fs[k](…)`), or passed to another function shows nothing made, and the call reads `unread`: no list of the ways to change a handle is kept, so a spelling nobody named reads `unread` too. A namespace import (`import * as fs`) is judged against the module's namespace object, which owns `default` (the module as `import fs from` binds it) beside the named members, so `fs.default.existsSync(…)` is a call of a shipped member. A name bound in braces is the module only as `default`: `{ promises as fs }` is not it. The named `realpathSync`, `mkdtempSync`, `mkdtemp` and `join` are read on the same terms: a name the file uses for nothing but calling it (`realpathSync.native(…)` included), no new value.
// THE MODULE SIDE: every mention of child_process the census did not judge is counted `unread` too, one per mention: the specifier of a statement whose every binding it did not read (`{ default as cp }`, a rest,
// a re-export, a property of the require that is no spawner, `process.getBuiltinModule`, `createRequire(...)`, a require wrapped in another call), and every use of a name bound to it that is no call it judged,
// no binding it wrote and no key or property of that spelling (`name.call(`, `Reflect.apply(name`, `ns['x'](`, `const { x } = ns`, `name?.(`). A name bound to two spawners is read as each, and the worst
// word is the call's. A module specifier built from parts (`require('child' + '_process')`) is not counted: no mention of the module's name stands in the file for the census to find.
// Everything else that is not an exposure is `unread`, counted and listed, never a pass.
//
// THE EXPOSURES. The census still follows variables in scope, spreads, helpers of the file, Object.assign and choices (`a ? b : c`, `||`, `&&`), to FIND, never to clear:
//   whole    the operator's environment handed over: `env: process.env`, or a bare copy of it (`{ ...process.env }`, `{ ...process['env'] }`, `const { env } = process`)
//   partial  HOME or USERPROFILE is named and TEMP, TMP and TMPDIR are not all set (`{ HOME: process.env.HOME }` too)
//   spread   a copy of the environment with more members that does not point all five keys elsewhere
//   operator a sandbox key pointed back at the operator's own (`TEMP: os.tmpdir()`), where the env is not one of the above
//   nohome   an env that copies nothing and does not set all five (`{ PATH }`): the child resolves the operator's own from the platform
//   inherit  a spawn that names no env at all, so the child inherits everything
// `whole` and `partial` are findings. The rest are COUNTED and LISTED by default, and are findings when the caller asks (`{ reach: 'finding' }`, or `{ spread: 'finding' }` for
// the copies alone), because promoting them multiplies a room's sweep and that decision is the room's. A `whole` or `partial` read in an argument Node may take as the options is
// never turned into another word: not by an options part the census cannot read written after it, nor by a spread argument before it, nor by an argument after it; behind such a
// spread every other reading is `unread`. The census reads the options Node reads: for exec and execSync the second argument Node receives (behind a spread that may have moved
// that place, every later argument is searched), and of two arguments that can be the options only the first, whether it is written at the call or held in a name. The operator's
// environment itself standing in that place reads `whole`: it names no env, so the child inherits it. Following is a token reading: an exposure it does not see ends `unread`, or
// in a counted class that is not a finding, never `ok`.
//
// It is a TOKEN census on the canon's own lexer (git-env-census.mjs, which it imports; a room that adopts this file adopts that one too): the files are passed in, the pins are the
// ROOM's (scanChildEnv(files, pins)), a pin is { rel, blob, why } and holds only while the file's git blob id is the pinned one. SPAWNERS are spawn, spawnSync, execFile,
// execFileSync, fork, exec, execSync called bare (imported from child_process by name) or as a member of a child_process namespace; HELPERS are the `env`-taking helpers counted
// as calls (runWaves, runSuite), called bare or as a member, which hand their children process.env when given none. Only runWaves has a module in the canon; runSuite is a
// room's own, so its calls are counted and judged for exposures and never read sandboxed.
//
// THE NAMED CEILING:
//   1. in the closed set a string is taken as a folder the file chose, and a made folder as one the system made fresh: the census does not prove what a string holds, and it reads a name
//      through its one visible declaration only. A name it can follow to the operator's own folder or to `undefined` is reported; every other name (a parameter, a destructured name,
//      a name a helper of the file returns) reads `unread`;
//   2. the shared helper is trusted by name and path to write the five keys AFTER everything it is handed; the census never opens it, so a room that uses one keeps a behaviour test
//      of it, one that shows an `extra` naming a key cannot win. runWaves is trusted the same way, to hand its children the env it is given;
//   3. a delete or a write on the name of a followed object makes it unreadable even when it comes after the copy that was spawned with (it errs to `unread`);
//   4. the five keys are the question here; a platform's other profile variables (APPDATA, LOCALAPPDATA, HOMEDRIVE, HOMEPATH on Windows) are not judged;
//   5. a command that rebuilds its own environment (a shell string, `env -i`) is outside a reading of the spawn, and a spawner reached under a name the file did not import it by
//      is not seen as a call (the mention that reaches it, a `getBuiltinModule`, a `createRequire`, a destructure of the namespace, is counted `unread`), nor a helper reached under
//      another name than its own;
//   6. the lexer is git-env-census.mjs's, with its own ceiling (regex against division, templates); this census reads the same tokens and inherits it;
//   7. a call whose arguments take more alternatives than the census follows reads `unread`, an exposure among them included;
//   8. `require` and `import` are taken as Node's own, and the module they return as unchanged: a rewrite of it through a second handle (`require('child_process').spawnSync = x`,
//      a mock set up in another file) is outside the reading. Inside the file a handle is read by polarity (the made-folder sentence above), so a write through `Object.defineProperty`, `Reflect.set`, an alias or a function the handle is passed to reads `unread`, and is no ceiling. What no token reading can follow is a rewrite that holds no token of the name: a string handed to `eval` or `new Function` (`eval("fs.mkdtempSync = …")`) reads as the file shows it, which is a ceiling.
//      The named import `realpathSync` and the module handle `fs.realpathSync` are two handles of one object: a member written through one is not seen through the other, and the census reads each as the file shows it.
import { lex, gitBlobId } from './git-env-census.mjs';
import shippedFs from 'node:fs';
import shippedFsPromises from 'node:fs/promises';
import shippedPath from 'node:path';
import * as shippedFsNs from 'node:fs';
import * as shippedFsPromisesNs from 'node:fs/promises';
import * as shippedPathNs from 'node:path';
import * as shippedPathPosixNs from 'node:path/posix';
import * as shippedPathWin32Ns from 'node:path/win32';

export const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']);
export const HELPERS = new Set(['runWaves', 'runSuite']);
export const SANDBOX_KEYS = ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR'];
// A helper's module: a relative path (so it has no scheme) that ends in the file name, with no query, no fragment and no escape, which could write either.
export const SANDBOX_HELPER = Object.freeze({ name: 'sandboxEnv', from: /^\.\.?\/(?:[^?#\\]*\/)?lib\/sandbox-env\.mjs$/ });
export const WAVE_HELPER = Object.freeze({ name: 'runWaves', from: /^\.\.?\/(?:[^?#\\]*\/)?lib\/wave-run\.mjs$/ });
const OPTIONS_SECOND = new Set(['exec', 'execSync']); // (command, options): an array there is the options Node reads
const CP = new Set(['child_process', 'node:child_process']);
const PROCESS = new Set(['process', 'node:process']);
const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);
const MAX_HOPS = 6;
const MAX_ALTS = 24;
const ASSIGN = new Set(['=', '+=', '||=', '&&=', '??=']);
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function']);
const DECL = new Set(['const', 'let', 'var']);
const STARTS = new Set(['const', 'let', 'var', 'function', 'export', 'test', 'import', 'return', 'if', 'for', 'assert', 'await']);

const isP = (t, v) => Boolean(t) && t.k === 'p' && t.v === v;
const isId = (t, v) => Boolean(t) && t.k === 'id' && (v === undefined || t.v === v);
const opens = (t) => Boolean(t) && (t.k === 'tplopen' || (t.k === 'p' && OPEN.has(t.v)));
const closes = (t) => Boolean(t) && (t.k === 'tplclose' || (t.k === 'p' && CLOSE.has(t.v)));

// The index of the token that closes the opener at toks[i], or -1.
function matching(toks, i) {
  let d = 0;
  for (let j = i; j < toks.length; j++) {
    if (opens(toks[j])) d++;
    else if (closes(toks[j])) { d--; if (d === 0) return j; }
  }
  return -1;
}

// The top-level parts of toks[s, e), split at commas: [[from, to), ...], empty parts dropped.
function parts(toks, s, e) {
  const out = [];
  let d = 0; let from = s;
  for (let j = s; j < e; j++) {
    if (opens(toks[j])) d++;
    else if (closes(toks[j])) d--;
    else if (d === 0 && isP(toks[j], ',')) { if (j > from) out.push([from, j]); from = j + 1; }
  }
  if (e > from) out.push([from, e]);
  return out;
}

// `process['env']` and `process?.env` are `process.env`: one spelling for every reading below.
function normalize(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (isId(toks[i], 'process') && isP(toks[i + 1], '[') && toks[i + 2]?.k === 'str' && toks[i + 2].v === 'env' && isP(toks[i + 3], ']')) {
      out.push(toks[i], { k: 'p', v: '.', ln: toks[i].ln }, { k: 'id', v: 'env', ln: toks[i].ln }); i += 3; continue;
    }
    if (isId(toks[i], 'process') && isP(toks[i + 1], '?.')) { out.push(toks[i], { k: 'p', v: '.', ln: toks[i].ln }); i += 1; continue; }
    out.push(toks[i]);
  }
  return out;
}

// true when `require(...)` or `await import(...)`, its string at toks[i], is the whole value written after a `=` at the index returned: nothing wraps it and nothing follows it.
function wholeRequire(toks, i) {
  const call = toks[i - 2];
  if (!isP(toks[i - 1], '(') || !isP(toks[i + 1], ')')) return -1;
  const eq = isId(call, 'require') ? i - 3 : isId(call, 'import') && isId(toks[i - 3], 'await') ? i - 4 : -1;
  return eq > 0 && isP(toks[eq], '=') && ends(toks, i + 1) ? eq : -1;
}
// true when the token at `last` ends a value: nothing follows it on its statement
function ends(toks, last) {
  const after = toks[last + 1];
  return !after || [';', ',', '}'].some((v) => isP(after, v)) || (isId(after) && after.ln > toks[last].ln);
}

// Names bound to child_process in this file: { named: local name -> the spawners it was bound from (a name written twice has both), ns: local names of the module itself, sites: local name -> the
// places it is bound by a statement that is certainly child_process's own (an import of it, its require as a whole declared value, or its require as a property that is a spawner), bound: the
// token of every name a binding of the module writes, understood: the specifier of each statement whose every binding the census read }.
function cpBindings(toks) {
  const named = new Map();
  const ns = new Set();
  const sites = new Map();
  const bound = new Set();
  const understood = new Set();
  const site = (at) => sites.set(toks[at].v, [...(sites.get(toks[at].v) ?? []), at]);
  const bindNamed = (at, imported, own) => { const n = toks[at].v; named.set(n, [...new Set([...(named.get(n) ?? []), imported])]); bound.add(at); if (own) site(at); };
  const bindNs = (at, own) => { ns.add(toks[at].v); bound.add(at); if (own) site(at); };
  toks.forEach((t, i) => {
    if (t.k !== 'str' || !CP.has(t.v)) return;
    // import ... from 'child_process'
    if (isId(toks[i - 1], 'from')) {
      let s = i - 2;
      while (s >= 0 && !isId(toks[s], 'import')) s--;
      if (s < 0) return;
      // a string or an `export` between the two words means the `import` found is another statement's
      const own = toks.slice(s + 1, i - 1).every((x) => x.k !== 'str' && !isId(x, 'export'));
      let fine = own; // every binding of the statement is one the census reads: `default` inside braces is not
      let k = s + 1;
      while (k < i - 1) {
        if (isP(toks[k], '{')) {
          const e = matching(toks, k);
          for (let m = k + 1; m < e; m++) {
            if (!isId(toks[m])) continue;
            const imported = toks[m].v;
            const at = isId(toks[m + 1], 'as') && isId(toks[m + 2]) ? m + 2 : m;
            if (imported === 'default') fine = false;
            else if (SPAWNERS.has(imported)) bindNamed(at, imported, own);
            m = at;
          }
          k = e + 1;
        } else if (isP(toks[k], '*') && isId(toks[k + 1], 'as') && isId(toks[k + 2])) { bindNs(k + 2, own); k += 3; }
        else if (isId(toks[k])) { bindNs(k, own); k++; }
        else k++;
      }
      if (fine) understood.add(i);
      return;
    }
    // const x = require('child_process'), const { a } = require(...), const { a } = await import(...), const a = require(...).a
    const call = isP(toks[i - 1], '(') ? toks[i - 2] : null;
    if (call && isId(call) && (call.v === 'require' || call.v === 'import')) {
      let s = i - 3;
      while (s >= 0 && i - s < 12 && !(isId(toks[s]) && DECL.has(toks[s].v))) s--;
      if (s < 0 || i - s >= 12) return;
      const eq = wholeRequire(toks, i);
      if (isP(toks[s + 1], '{')) {
        const e = matching(toks, s + 1);
        const own = eq === e + 1;
        let fine = own;
        for (let m = s + 2; m < e; m++) {
          if (!isId(toks[m])) continue;
          if (isP(toks[m - 1], '...')) fine = false; // a rest holds spawners under a name the census does not follow
          const imported = toks[m].v;
          const at = isP(toks[m + 1], ':') && isId(toks[m + 2]) ? m + 2 : m;
          if (SPAWNERS.has(imported)) bindNamed(at, imported, own);
          if (isP(toks[m + 1], ':')) m += 2;
        }
        if (fine) understood.add(i);
      } else if (isId(toks[s + 1])) {
        const member = isP(toks[i + 1], ')') && isP(toks[i + 2], '.') && isId(toks[i + 3]) && SPAWNERS.has(toks[i + 3].v);
        if (eq === s + 2) { bindNs(s + 1, true); understood.add(i); }
        else if (member && s + 2 === i - 3 && isP(toks[s + 2], '=') && isId(toks[i - 2], 'require') && ends(toks, i + 3)) { bindNamed(s + 1, toks[i + 3].v, true); understood.add(i); }
        else bindNs(s + 1, false);
      }
    }
  });
  return { named, ns, sites, bound, understood };
}

// true when the name is bound once, at a child_process statement, and every other place the file writes it is one that cannot bind it again or change what it holds: a property or a key
// of that spelling, the imported half of an alias, and a call (of the name for a spawner, of a member for a namespace). Read from the bounded side: any other use answers false.
function boundOnce(ctx, name, isNamespace) {
  const { toks } = ctx;
  const at = ctx.sites.get(name) ?? [];
  if (at.length !== 1) return false;
  const called = (open) => { if (!isP(toks[open], '(')) return false; const c = matching(toks, open); return c > 0 && !isP(toks[c + 1], '{'); };
  return toks.every((t, i) => {
    if (i === at[0] || !isId(t, name)) return true;
    const prev = toks[i - 1];
    if (isP(prev, '.') || isP(prev, '?.')) return true;
    if ((isP(prev, '{') || isP(prev, ',')) && (isP(toks[i + 1], ':') || isId(toks[i + 1], 'as'))) return true;
    if (isNamespace) return (isP(toks[i + 1], '.') || isP(toks[i + 1], '?.')) && isId(toks[i + 2]) && (called(i + 3) || (isP(toks[i + 3], '?.') && called(i + 4)));
    return called(i + 1); // a declaration or a method of that spelling is followed by a block, so `called` refuses it
  });
}

// The index of the token that opens the closer at toks[i], or -1.
function opening(toks, i) {
  let d = 0;
  for (let j = i; j >= 0; j--) {
    if (closes(toks[j])) d++;
    else if (opens(toks[j])) { d--; if (d === 0) return j; }
  }
  return -1;
}

// Every name the file binds: declarations, functions, parameters, catch names and imports, each with the token range it is visible in. kind: 'init' (init = [s, e)), 'fn' (a function:
// body = [s, e)), 'env' (an alias of process.env), 'helper' (the shared sandbox helper), 'waves' (the canon runWaves), 'opaque' (anything with nothing to read). A binding also carries the members written or deleted
// on its name later (`writes`: a key, or null for one the census cannot name).
// the member chain that starts at token p (`.a`, `['a']`, `.a.b['c']`): the index after it, how many members it has, the first member's name (null when it is not a plain name) and every member's name
// (a string for `.a` and for a plain string in brackets, null for anything computed)
function memberChain(toks, p) {
  let key = null;
  const names = [];
  for (;;) {
    let next;
    let k = null;
    if (isP(toks[p], '.') && isId(toks[p + 1])) { next = p + 2; k = toks[p + 1].v; }
    else if (isP(toks[p], '[') && matching(toks, p) > 0) { next = matching(toks, p) + 1; k = next === p + 3 && toks[p + 1].k === 'str' && !escaped(toks[p + 1]) ? toks[p + 1].v : null; }
    else return { end: p, n: names.length, key, names };
    if (names.length === 0) key = k;
    names.push(k);
    p = next;
  }
}
function bindings(toks) {
  const braces = []; // the '{' ... '}' ranges, to find the innermost block of a position
  const stack = [];
  toks.forEach((t, i) => {
    if (isP(t, '{') || t.k === 'tplopen') stack.push(isP(t, '{') ? i : -2);
    else if (isP(t, '}') || t.k === 'tplclose') { const o = stack.pop(); if (o >= 0) braces.push([o, i]); }
  });
  const blockOf = (i) => { let best = [-1, toks.length]; for (const [s, e] of braces) if (s < i && i < e && s > best[0]) best = [s, e]; return best; };
  const names = new Map();
  const add = (name, b) => { if (!names.has(name)) names.set(name, []); names.get(name).push({ ...b, writes: [] }); };
  const assigned = new Set();
  const writes = [];
  const bodies = new Map(); // the '{' of a function's block -> the index after its '}'
  const initEnd = (from) => {
    let d = 0;
    const ln0 = toks[from] ? toks[from].ln : 0;
    for (let j = from; j < toks.length; j++) {
      const t = toks[j];
      if (opens(t)) d++;
      else if (closes(t)) { if (d === 0) return j; d--; }
      else if (d === 0 && (isP(t, ';') || isP(t, ','))) return j;
      if (d === 0 && j > from && t.ln > ln0 && toks[j - 1] && (closes(toks[j - 1]) || ['id', 'str', 'num'].includes(toks[j - 1].k)) && t.k === 'id' && STARTS.has(t.v)) return j;
    }
    return toks.length;
  };
  // the names a parameter list or a destructuring pattern binds
  const patternNames = (s, e) => { const out = []; for (let j = s; j < e; j++) if (isId(toks[j]) && !isP(toks[j - 1], '.') && !isP(toks[j + 1], ':') && !isP(toks[j - 1], '=')) out.push(toks[j].v); return out; };
  const params = (s, e, body) => { for (const n of patternNames(s, e)) add(n, { kind: 'opaque', scope: body, at: body[0] }); };
  const block = (b) => { const e = matching(toks, b) + 1; bodies.set(b, e); return e; };
  const arrowBody = (a) => { const b = a + 1; if (isP(toks[b], '{')) return [b - 1, block(b)]; return [b - 1, initEnd(b)]; };
  // a declaration in a `for` header is visible in that statement only
  const forScope = (i) => {
    if (!isP(toks[i - 1], '(') || !(isId(toks[i - 2], 'for') || (isId(toks[i - 2], 'await') && isId(toks[i - 3], 'for')))) return null;
    const c = matching(toks, i - 1);
    return [i - 1, isP(toks[c + 1], '{') ? matching(toks, c + 1) + 1 : initEnd(c + 1) + 1];
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isId(t) && DECL.has(t.v)) {
      const scope = forScope(i) ?? blockOf(i);
      for (let j = i + 1; j < toks.length;) {
        if (isId(toks[j])) {
          if (isP(toks[j + 1], '=')) { const e = initEnd(j + 2); add(toks[j].v, { kind: 'init', init: [j + 2, e], scope, at: i, mutable: t.v !== 'const' }); j = e; }
          else { add(toks[j].v, { kind: 'opaque', scope, at: i }); j++; }
        } else if (isP(toks[j], '{') || isP(toks[j], '[')) {
          const c = matching(toks, j);
          const fromProcess = isP(toks[j], '{') && isP(toks[c + 1], '=') && isId(toks[c + 2], 'process') && !isP(toks[c + 3], '.');
          for (const [s, e] of parts(toks, j + 1, c)) {
            if (fromProcess && isId(toks[s], 'env') && (e === s + 1 || (isP(toks[s + 1], ':') && isId(toks[s + 2]) && e === s + 3))) add(toks[e - 1].v, { kind: 'env', scope, at: i, mutable: t.v !== 'const' });
            else for (const n of patternNames(s, e)) add(n, { kind: 'opaque', scope, at: i });
          }
          j = isP(toks[c + 1], '=') ? initEnd(c + 2) : c + 1;
        } else break;
        if (!isP(toks[j], ',')) break;
        j++;
      }
      continue;
    }
    if (isId(t, 'import') && !isP(toks[i + 1], '(') && !isP(toks[i + 1], '.')) {
      let f = i + 1;
      while (f < toks.length && toks[f].k !== 'str') f++;
      const spec = toks[f]?.v ?? '';
      let braced = false; // a default or a namespace binding stands outside the braces
      for (let j = i + 1; j < f; j++) {
        if (isP(toks[j], '{') || isP(toks[j], '}')) braced = isP(toks[j], '{');
        if (!isId(toks[j]) || toks[j].v === 'from' || toks[j].v === 'as') continue;
        const imported = toks[j].v;
        const namespace = isId(toks[j - 1], 'as') && isP(toks[j - 2], '*'); // `import * as name`
        const local = isId(toks[j + 1], 'as') && isId(toks[j + 2]) ? toks[j + 2].v : imported;
        if (isId(toks[j + 1], 'as')) j += 2;
        const canon = (h) => braced && imported === h.name && h.from.test(spec);
        const kind = canon(SANDBOX_HELPER) ? 'helper' : canon(WAVE_HELPER) ? 'waves' : imported === 'env' && PROCESS.has(spec) ? 'env' : 'opaque';
        add(local, { kind, scope: [-1, toks.length], at: i, to: f, imported, braced, namespace });
      }
      i = f;
      continue;
    }
    if (isId(t, 'function')) {
      let n = i + 1;
      if (isP(toks[n], '*')) n++;
      const named = isId(toks[n]) ? toks[n].v : null;
      const o = named ? n + 1 : n;
      if (!isP(toks[o], '(')) continue;
      const c = matching(toks, o);
      if (c < 0 || !isP(toks[c + 1], '{')) continue;
      const e = block(c + 1);
      if (named) add(named, { kind: 'fn', body: [c + 1, e], arrow: false, scope: blockOf(i), at: i });
      params(o + 1, c, [c, e]);
      continue;
    }
    if (isId(t, 'catch') && isP(toks[i + 1], '(')) {
      const c = matching(toks, i + 1);
      if (c > 0 && isP(toks[c + 1], '{')) params(i + 2, c, [c, matching(toks, c + 1) + 1]);
      continue;
    }
    if (isP(t, '=>')) {
      const body = arrowBody(i);
      if (isP(toks[i - 1], ')')) params(opening(toks, i - 1) + 1, i - 1, body);
      else if (isId(toks[i - 1])) add(toks[i - 1].v, { kind: 'opaque', scope: body, at: body[0] });
      continue;
    }
    // a method of a literal or a class: `name(a) {`
    if (isId(t) && !NOT_A_METHOD.has(t.v) && isP(toks[i + 1], '(') && (['{', ',', '}', ';', '*'].some((v) => isP(toks[i - 1], v)) || ['async', 'static', 'get', 'set'].some((v) => isId(toks[i - 1], v)))) {
      const c = matching(toks, i + 1);
      if (c > 0 && isP(toks[c + 1], '{')) params(i + 2, c, [c, block(c + 1)]);
    }
    // later writes: `x = …`, `({ x } = …)`, `for (x of …)`, `x.k = …`, `delete x.k`, `Object.assign(x, …)`
    if (isP(t, '=') && (isP(toks[i - 1], '}') || isP(toks[i - 1], ']'))) {
      const o = opening(toks, i - 1);
      if (o > 0 && ['(', ';', '{', '}'].some((v) => isP(toks[o - 1], v))) for (const n of patternNames(o + 1, i - 1)) assigned.add(n);
    }
    if (!isId(t) || isP(toks[i - 1], '.')) continue;
    if (toks[i + 1]?.k === 'p' && ASSIGN.has(toks[i + 1].v) && !(isId(toks[i - 1]) && DECL.has(toks[i - 1].v))) assigned.add(t.v);
    if (isP(toks[i - 1], '(') && isId(toks[i - 2], 'for') && (isId(toks[i + 1], 'of') || isId(toks[i + 1], 'in'))) assigned.add(t.v);
    const chain = memberChain(toks, i + 1);
    if (chain.n > 0 && ((toks[chain.end]?.k === 'p' && ASSIGN.has(toks[chain.end].v)) || isId(toks[i - 1], 'delete'))) writes.push({ name: t.v, key: chain.key, at: i });
    if (t.v === 'Object' && isP(toks[i + 1], '.') && isId(toks[i + 2], 'assign') && isP(toks[i + 3], '(') && isId(toks[i + 4]) && isP(toks[memberChain(toks, i + 5).end], ',')) writes.push({ name: toks[i + 4].v, key: null, at: i + 4 });
  }
  // an arrow held in a const is also a function: `const f = (a) => <expr or block>`
  for (const list of names.values()) {
    for (const b of list) {
      if (b.kind !== 'init') continue;
      const [s, e] = b.init;
      let d = 0;
      for (let j = s; j < e; j++) {
        if (opens(toks[j])) d++; else if (closes(toks[j])) d--;
        else if (d === 0 && isP(toks[j], '=>')) { b.fn = { body: [j + 1, e], arrow: true }; break; }
      }
    }
  }
  const ctx = { names, assigned, bodies };
  for (const w of writes) { const b = find(ctx, w.name, w.at); if (b) b.writes.push(w.key); }
  return ctx;
}

// The binding a name has at position `at`: the innermost visible one, preferring one written before the use (a module-level const used inside a later-run callback may be written after it).
function find(ctx, name, at) {
  const seen = (ctx.names.get(name) || []).filter((b) => b.scope[0] < at && at < b.scope[1]);
  if (seen.length === 0) return null;
  const depth = Math.max(...seen.map((b) => b.scope[0]));
  const here = seen.filter((b) => b.scope[0] === depth);
  const before = here.filter((b) => b.at < at);
  return before.length ? before[before.length - 1] : here[0];
}
// the same, with a name the file reassigns reading as nothing
function resolve(ctx, name, at) {
  const b = find(ctx, name, at);
  return b && b.mutable && ctx.assigned.has(name) ? { kind: 'opaque', writes: [] } : b;
}

const isProcessEnv = (toks, s, e) => e - s === 3 && isId(toks[s], 'process') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'env');
// true when `process.env` appears as a WHOLE value in the tokens (not followed by a member access or an index)
function usesEnvWhole(toks, s, e) {
  for (let i = s; i + 2 < e; i++) {
    if (isId(toks[i], 'process') && isP(toks[i + 1], '.') && isId(toks[i + 2], 'env') && !(isP(toks[i + 3], '.') || isP(toks[i + 3], '[') || isP(toks[i + 3], '?.'))) return true;
  }
  return false;
}
// [s, e) without its outer parentheses and a leading `await`
function bare(toks, s, e) {
  const [a, z] = bareAwait(toks, s, e);
  return [a, z];
}
// the same, and whether a leading `await` was taken off: [s, e, awaited]
function bareAwait(toks, s, e) {
  let awaited = false;
  for (;;) {
    if (isP(toks[s], '(') && matching(toks, s) === e - 1) { s++; e--; }
    else if (isId(toks[s], 'await')) { s++; awaited = true; }
    else return [s, e, awaited];
  }
}
// The values an expression can take when it chooses: [[s, e) | null (adds nothing: the falsy left of `&&`)], or null when it does not choose.
function choices(toks, s, e) {
  const at = (...ops) => {
    let d = 0;
    for (let j = s; j < e; j++) {
      if (opens(toks[j])) d++;
      else if (closes(toks[j])) d--;
      else if (d === 0 && toks[j].k === 'p' && ops.includes(toks[j].v)) return j;
    }
    return -1;
  };
  const arrow = at('=>');
  const q = at('?');
  if (q >= 0 && (arrow < 0 || q < arrow)) {
    let d = 0; let nest = 0;
    for (let j = q + 1; j < e; j++) {
      if (opens(toks[j])) d++;
      else if (closes(toks[j])) d--;
      else if (d === 0 && isP(toks[j], '?')) nest++;
      else if (d === 0 && isP(toks[j], ':')) { if (nest === 0) return [[q + 1, j], [j + 1, e]]; nest--; }
    }
    return null;
  }
  if (arrow >= 0) return null;
  const or = at('||', '??');
  if (or >= 0) return [[s, or], [or + 1, e]];
  const and = at('&&');
  return and >= 0 ? [null, [and + 1, e]] : null;
}
// a string written with an escape: the lexer keeps its source text, so as a key it may be any name, `env` and the five included
const escaped = (t) => t.k === 'str' && t.v.includes('\\');
// a member of a literal: { key, value: [s, e) | null (a method or accessor) }, or null when the census cannot name it
function member(toks, a, z) {
  let n = a;
  const word = (t) => Boolean(t) && (t.k === 'id' || t.k === 'str' || t.k === 'num');
  const accessor = (isP(toks[a], '*') || ['async', 'get', 'set'].some((v) => isId(toks[a], v))) && a + 1 < z && (word(toks[a + 1]) || isP(toks[a + 1], '['));
  if (accessor) n++;
  let key; let after;
  if (isP(toks[n], '[')) { if (matching(toks, n) !== n + 2 || toks[n + 1].k !== 'str' || escaped(toks[n + 1])) return null; key = toks[n + 1].v; after = n + 3; }
  else if (word(toks[n]) && !escaped(toks[n])) { key = toks[n].v; after = n + 1; }
  else return null;
  if (accessor || isP(toks[after], '(')) return { key, value: null };
  if (isP(toks[after], ':')) return { key, value: [after + 1, z] };
  return after === z && n === a && isId(toks[a]) ? { key, value: [a, z] } : null;
}

// true when an expression is the operator's own folder: `process.env.<home or temp key>` (or through an alias of process.env), `os.homedir()`, `os.tmpdir()`
function operatorSpelling(ctx, s, e) {
  const { toks } = ctx;
  const envAt = isId(toks[s], 'process') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'env') ? s + 3 : isId(toks[s]) && resolve(ctx, toks[s].v, s)?.kind === 'env' ? s + 1 : -1;
  if (envAt >= 0) {
    if ((isP(toks[envAt], '.') || isP(toks[envAt], '?.')) && envAt + 2 === e) return SANDBOX_KEYS.includes(toks[envAt + 1]?.v);
    const open = isP(toks[envAt], '?.') ? envAt + 1 : envAt;
    return isP(toks[open], '[') && open + 3 === e && SANDBOX_KEYS.includes(toks[open + 1]?.v);
  }
  const call = isId(toks[s], 'os') && isP(toks[s + 1], '.') ? s + 2 : s;
  return (isId(toks[call], 'homedir') || isId(toks[call], 'tmpdir')) && isP(toks[call + 1], '(') && isP(toks[call + 2], ')') && call + 3 === e;
}
const WORSE = { sandbox: 0, operator: 1, absent: 2 };
// what a sandbox key's value is, over every value it can take: 'operator' (the operator's own folder), 'absent' (undefined: the key is not handed over) or 'sandbox' (anything else)
function keyValue(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  [s, e] = bare(toks, s, e);
  const many = choices(toks, s, e);
  if (many) return many.reduce((worst, c) => { const v = c ? keyValue(ctx, c[0], c[1], hops + 1) : 'sandbox'; return WORSE[v] > WORSE[worst] ? v : worst; }, 'sandbox');
  if (isId(toks[s], 'void')) return 'absent';
  if (operatorSpelling(ctx, s, e)) return 'operator';
  if (e - s === 1 && isId(toks[s]) && hops <= MAX_HOPS) {
    const b = resolve(ctx, toks[s].v, s);
    if (b?.kind === 'init') return keyValue(ctx, b.init[0], b.init[1], hops + 1);
    if (!b && toks[s].v === 'undefined') return 'absent';
  }
  return 'sandbox';
}

// THE SHAPE of one environment an expression can be: { exact, copy, bare, set: Map key -> 'sandbox' | 'operator' | 'absent', maybe: keys a later part the census cannot read may have
// replaced, open: such a part may add members } or { unread: why }.
// copy: it carries the operator's environment · bare: nothing but that copy.
const shapeOf = (more = {}) => ({ exact: false, copy: false, bare: false, set: new Map(), maybe: new Set(), open: false, ...more });
const theirs = (more) => { const s = shapeOf({ copy: true, ...more }); for (const k of SANDBOX_KEYS) s.set.set(k, 'operator'); return s; };
// a writer the census cannot read lands on a shape
const overwritten = (s) => (s.unread ? s : { ...s, open: true, maybe: new Set([...s.maybe, ...s.set.keys()]) });
// the shape `t` written over the shape `s`
function over(s, t) {
  if (t.unread) return overwritten(s);
  const set = new Map(s.set);
  const maybe = new Set(s.maybe);
  if (t.open) for (const k of set.keys()) if (!t.set.has(k)) maybe.add(k);
  for (const [k, v] of t.set) { set.set(k, v); if (t.maybe.has(k)) maybe.add(k); else maybe.delete(k); }
  return { ...s, exact: false, copy: s.copy || t.copy, open: s.open || t.open, set, maybe };
}
const cross = (as, bs, join) => (as.length * bs.length > MAX_ALTS ? null : as.flatMap((a) => bs.map((b) => join(a, b))));
const TOO_MANY = 'more alternatives than the census follows';
const touches = (b, keys) => b.writes.some((k) => k === null || keys.includes(k));

// every shape the expression [s, e) can be: one per branch of a choice and per return of a helper of the file
function shapes(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  const unread = (why) => [{ unread: why }];
  [s, e] = bare(toks, s, e);
  if (s >= e) return unread('empty');
  if (hops > MAX_HOPS) return unread('too many hops');
  const many = choices(toks, s, e);
  if (many) { const all = many.flatMap((c) => (c ? shapes(ctx, c[0], c[1], hops + 1) : [shapeOf()])); return all.length > MAX_ALTS ? unread(TOO_MANY) : all; }
  if (isProcessEnv(toks, s, e)) return [theirs({ exact: true, bare: true })];
  if (isP(toks[s], '{') && matching(toks, s) === e - 1) return literal(ctx, parts(toks, s + 1, e - 1).map(([a, b]) => (isP(toks[a], '...') ? { spread: [a + 1, b] } : { own: [a, b] })), hops);
  if (e - s === 1 && isId(toks[s])) {
    const b = resolve(ctx, toks[s].v, s);
    if (b?.kind === 'env') return [theirs({ exact: true, bare: true })];
    if (b?.kind !== 'init') return unread(`${toks[s].v} is not one declaration of this file`);
    const held = shapes(ctx, b.init[0], b.init[1], hops + 1);
    return touches(b, SANDBOX_KEYS) ? held.map(overwritten) : held;
  }
  // Object.assign(a, b, ...) is `{ ...a, ...b }`
  if (isId(toks[s], 'Object') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'assign') && isP(toks[s + 3], '(') && matching(toks, s + 3) === e - 1) {
    return literal(ctx, parts(toks, s + 4, e - 1).map((r) => (isP(toks[r[0]], '...') ? { own: r } : { spread: r })), hops);
  }
  // a call: the shared helper, whose keys come after everything it is handed, or a helper of the file judged by every value it returns
  if (isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1) {
    const name = toks[s].v;
    const b = resolve(ctx, name, s);
    if (b?.kind === 'helper') {
      const first = parts(toks, s + 2, e - 1)[0];
      const from = first && keyValue(ctx, first[0], first[1]) === 'operator' ? 'operator' : 'sandbox';
      return [shapeOf({ set: new Map(SANDBOX_KEYS.map((k) => [k, from])) })];
    }
    const fn = b?.kind === 'fn' ? b : b?.kind === 'init' ? b.fn : null;
    if (!fn) return unread(`${name}() is not defined in this file`);
    const { returns, open } = returnsOf(ctx, fn);
    if (returns.length === 0) return unread(`${name}() returns nothing the census reads`);
    const all = returns.flatMap(([a, z]) => shapes(ctx, a, z, hops + 1));
    if (open) all.push({ unread: `${name}() may end without returning` });
    return all.length > MAX_ALTS ? unread(TOO_MANY) : all;
  }
  // any other expression: one that carries the whole process.env is a copy of it; nothing else about it is read
  if (usesEnvWhole(toks, s, e)) return [theirs()];
  return unread('an expression the census does not read');
}

// What a helper of the file returns: { returns: [[s, e), ...], open: it may also end without one }. A function nested in it returns for itself, not for the helper.
function returnsOf(ctx, fn) {
  const { toks } = ctx;
  const [bs, be] = fn.body;
  if (fn.arrow && !isP(toks[bs], '{')) return { returns: [[bs, be]], open: false };
  const returns = [];
  let d = 0; let closing = -1; // the end of the last return or throw that stands as a statement of the block itself
  for (let i = bs; i < be; i++) {
    if (i !== bs && ctx.bodies.has(i)) { i = ctx.bodies.get(i) - 1; continue; }
    if (opens(toks[i])) d++;
    else if (closes(toks[i])) d--;
    if (!isId(toks[i], 'return') && !isId(toks[i], 'throw')) continue;
    let n = 0; let end = i + 1;
    for (; end < be; end++) { if (opens(toks[end])) n++; else if (closes(toks[end])) { if (n === 0) break; n--; } else if (n === 0 && isP(toks[end], ';')) break; }
    if (toks[i].v === 'return') returns.push([i + 1, end]);
    if (d === 1 && (i - 1 === bs || isP(toks[i - 1], ';') || isP(toks[i - 1], '}'))) closing = end;
  }
  let rest = closing;
  while (rest >= 0 && isP(toks[rest], ';')) rest++;
  return { returns, open: closing < 0 || rest < be - 1 };
}

// A literal's members in the order written: a later one wins over an earlier one, and one the census cannot read may replace every key written before it.
function literal(ctx, members, hops) {
  const { toks } = ctx;
  let outs = [shapeOf()];
  let own = 0; let spreads = 0;
  for (const m of members) {
    if (m.spread) {
      const [a, z] = m.spread;
      if (isP(toks[a], '{') && matching(toks, a) === a + 1 && z === a + 2) continue; // `{}` adds nothing
      spreads++;
      outs = cross(outs, shapes(ctx, a, z, hops + 1), (o, t) => ({ ...over(o, t), lastBare: !t.unread && t.bare }));
      if (!outs) return [{ unread: TOO_MANY }];
      continue;
    }
    own++;
    const one = member(toks, m.own[0], m.own[1]);
    if (!one || (one.value === null && SANDBOX_KEYS.includes(one.key))) { outs = outs.map(overwritten); continue; }
    if (!SANDBOX_KEYS.includes(one.key)) continue;
    const value = keyValue(ctx, one.value[0], one.value[1]);
    outs = outs.map((o) => ({ ...o, set: new Map(o.set).set(one.key, value), maybe: new Set([...o.maybe].filter((k) => k !== one.key)) }));
  }
  return outs.map((o) => ({ ...o, bare: o.copy && own === 0 && spreads === 1 && Boolean(o.lastBare) }));
}

const RANK = { ok: 0, unread: 1, nohome: 2, inherit: 2, operator: 3, spread: 4, partial: 5, whole: 6 };

// The verdict on one shape: { v, why }. `ok` is only what is sandboxed whatever the parts the census cannot read hold.
function verdict(sh) {
  if (sh.unread) return { v: 'unread', why: sh.unread };
  const missing = SANDBOX_KEYS.filter((k) => sh.set.get(k) !== 'sandbox');
  if (missing.length === 0) {
    const maybe = SANDBOX_KEYS.filter((k) => sh.maybe.has(k));
    return maybe.length ? { v: 'unread', why: `a part the census cannot read is written after and may replace ${maybe.join(', ')}` } : { v: 'ok' };
  }
  if (sh.copy) {
    if (sh.exact) return { v: 'whole', why: 'passes process.env whole' };
    if (sh.bare) return { v: 'whole', why: 'passes a copy of process.env whole' };
    return { v: 'spread', why: `copies process.env and does not set ${missing.join(', ')}` };
  }
  const homes = ['HOME', 'USERPROFILE'].filter((k) => sh.set.has(k));
  const temps = ['TEMP', 'TMP', 'TMPDIR'].filter((k) => !sh.set.has(k) || sh.set.get(k) === 'absent');
  if (homes.length && temps.length) return { v: 'partial', why: `sets ${homes.join(' and ')} but not ${temps.join(', ')}` };
  const back = SANDBOX_KEYS.filter((k) => sh.set.get(k) === 'operator');
  if (back.length) return { v: 'operator', why: `points ${back.join(', ')} back at the operator's own` };
  if (sh.open) return { v: 'unread', why: 'a part of the environment the census cannot read may set the keys' };
  return { v: 'nohome', why: `copies nothing and does not set ${missing.join(', ')}: the child resolves the operator's own` };
}

// ONE OPTIONS OBJECT an argument can be: { env: shape | null, replaceable: a later part the census cannot read may replace the env, open: such a part may add one }.
const NO_ENV = Object.freeze({ env: null, replaceable: false, open: false });
const unseen = (st) => ({ ...st, replaceable: st.replaceable || Boolean(st.env), open: true });
// the options `t` written over the options `st`; `t` null = a part the census cannot read
const overOptions = (st, t) => {
  if (!t) return unseen(st);
  if (t.env) return { ...t, open: st.open || t.open };
  return t.open ? unseen(st) : st;
};
// every options object the expression [s, e) can be: [options | null (unreadable), ...]
function options(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  [s, e] = bare(toks, s, e);
  if (s >= e || hops > MAX_HOPS) return [null];
  const many = choices(toks, s, e);
  if (many) { const all = many.flatMap((c) => (c ? options(ctx, c[0], c[1], hops + 1) : [NO_ENV])); return all.length > MAX_ALTS ? [null] : all; }
  if (isP(toks[s], '{') && matching(toks, s) === e - 1) {
    let outs = [NO_ENV];
    for (const [a, z] of parts(toks, s + 1, e - 1)) {
      if (isP(toks[a], '...')) outs = cross(outs, options(ctx, a + 1, z, hops + 1), overOptions);
      else {
        const one = member(toks, a, z);
        if (!one) outs = outs.map(unseen);
        else if (one.key === 'env') {
          const held = one.value ? shapes(ctx, one.value[0], one.value[1]) : [{ unread: 'env is a method or an accessor' }];
          outs = cross(outs, held, (st, env) => ({ env, replaceable: false, open: st.open }));
        }
      }
      if (!outs) return [null];
    }
    return outs;
  }
  if (e - s === 1 && isId(toks[s])) {
    const b = resolve(ctx, toks[s].v, s);
    if (b?.kind !== 'init') return [null];
    const held = options(ctx, b.init[0], b.init[1], hops + 1);
    return touches(b, ['env']) ? held.map((st) => (st ? unseen(st) : st)) : held;
  }
  if (isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1) {
    const b = resolve(ctx, toks[s].v, s);
    const fn = b?.kind === 'fn' ? b : b?.kind === 'init' ? b.fn : null;
    if (!fn) return [null];
    const { returns, open } = returnsOf(ctx, fn);
    const all = returns.flatMap(([a, z]) => options(ctx, a, z, hops + 1));
    return open || all.length === 0 || all.length > MAX_ALTS ? [...all.slice(0, MAX_ALTS), null] : all;
  }
  return [null];
}
// true when the expression is certainly not an options object: an array, a string, a function, or a name the file holds as one
function notOptions(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  if (isP(toks[s], '{')) return false;
  const many = choices(toks, s, e);
  if (many) return many.every((c) => !c || notOptions(ctx, c[0], c[1], hops + 1));
  if (isP(toks[s], '[') || toks[s].k === 'str' || toks[s].k === 'tplopen' || toks[s].k === 'tpl') return true;
  let d = 0;
  for (let j = s; j < e; j++) { if (opens(toks[j])) d++; else if (closes(toks[j])) d--; else if (d === 0 && isP(toks[j], '=>')) return true; }
  if (isId(toks[s], 'function') || (isId(toks[s], 'async') && isId(toks[s + 1], 'function'))) return true;
  if (e - s === 1 && isId(toks[s]) && hops < MAX_HOPS) { const b = resolve(ctx, toks[s].v, s); if (b?.kind === 'fn') return true; if (b?.kind === 'init') return notOptions(ctx, b.init[0], b.init[1], hops + 1); }
  return false;
}

// THE CLOSED SET (the file's header): read from the tokens of the call alone. Nothing here follows a name, a spread or a return.
const NOT_A_FOLDER = new Set(['undefined', 'null', 'true', 'false', 'NaN']);
const FS_MODULE = /^(?:node:)?fs(?:\/promises)?$/;
const FS_SYNC_MODULE = /^(?:node:)?fs$/;
const FSP_MODULE = /^(?:node:)?fs\/promises$/;
const PATH_MODULE = /^(?:node:)?path(?:\/posix|\/win32)?$/;
// The node modules as this Node ships them, by the specifier a file binds them by: the object a handle stands for, or the object a name in braces is taken from.
const SHIPPED = [
  [/^(?:node:)?fs$/, shippedFs, shippedFsNs],
  [/^(?:node:)?fs\/promises$/, shippedFsPromises, shippedFsPromisesNs],
  [/^(?:node:)?path$/, shippedPath, shippedPathNs],
  [/^(?:node:)?path\/posix$/, shippedPath.posix, shippedPathPosixNs],
  [/^(?:node:)?path\/win32$/, shippedPath.win32, shippedPathWin32Ns],
];
// the object a binding stands for as Node ships it: the module for a handle (`import fs from`, `import * as fs from`, `{ default as fs }`, `require('node:fs')`), its export for a name in braces; undefined when it is no
// module of the list above
function shippedObject(ctx, b) {
  const { toks } = ctx;
  let spec;
  let member = null;
  if (b.kind === 'opaque' && b.to !== undefined) { spec = toks[b.to].v; if (b.braced && b.imported !== 'default') member = b.imported; }
  else if (b.kind === 'init' && b.init[1] - b.init[0] === 4 && isId(toks[b.init[0]], 'require') && toks[b.init[0] + 2].k === 'str') spec = toks[b.init[0] + 2].v;
  const hit = SHIPPED.find(([re]) => re.test(spec ?? ''));
  if (!hit) return undefined;
  // a namespace import (`import * as fs`) stands for the module's namespace object, which owns `default` (the default export) beside the named members; every other handle stands for the default export
  return member === null ? (b.namespace ? hit[2] : hit[1]) : hit[1][member];
}
// true when every mention of `name` outside its own binding is a CALL, `name(...)` or a call down a member chain, `name.a.b(...)`, of members the bound object OWNS as Node ships it (the census asks the module
// itself; no list of members is kept, and a member in brackets counts only as a plain string): `fs.__defineGetter__(...)`, `fs.valueOf()`, `fs[k](...)` and `fs.mkdtempSync.bind(...)` call members the module
// inherits or that no token names, so they read `unread`. A property of something else (`x.name`) and a key of a literal or a pattern (`{ name: 1 }`) are no mention of it; shorthand `{ name }` is one. A handle
// written (in any spelling), aliased, parenthesized, destructured, read without a call, or passed to another function is none of those: it is read from the side that can be proved, never from a list of
// the ways to change it. `b` is the name's one binding. A rewrite that holds no token of the name (a string handed to `eval`) is outside any token reading: ceiling 8.
function onlyCalledDown(ctx, name, b) {
  const { toks } = ctx;
  const own = b.to !== undefined ? [b.at, b.to] : b.init ? [b.at, b.init[0]] : null; // the tokens of its own binding: the import statement, or `const name =`
  const root = shippedObject(ctx, b);
  if (!own || root === undefined) return false;
  return toks.every((t, i) => {
    if (!isId(t, name) || isP(toks[i - 1], '.') || isP(toks[i - 1], '?.') || (i >= own[0] && i < own[1])) return true;
    if (isP(toks[i + 1], ':') && (isP(toks[i - 1], '{') || isP(toks[i - 1], ','))) return true; // a key
    const chain = memberChain(toks, i + 1);
    if (!isP(toks[chain.end], '(')) return false;
    let at = root;
    for (const m of chain.names) {
      if (typeof m !== 'string' || at === null || at === undefined || !Object.hasOwn(Object(at), m)) return false;
      at = at[m];
    }
    return typeof at === 'function';
  });
}
// true when the name is bound once in the file, as the node module `spec` names: imported from it, or `const name = require('<it>')`, and the file never changed what it holds:
// not given a new value (`fs = …`, `({ fs } = …)`), no member written on it (`fs.mkdtempSync = …`, `Object.assign(fs, …)`), and every mention of its name a call of a member the module owns (`onlyCalledDown`, below)
function moduleHandle(ctx, name, spec) {
  const { toks } = ctx;
  if (ctx.assigned.has(name)) return false;
  const held = ctx.names.get(name) || [];
  if (held.length !== 1) return false;
  const b = held[0];
  if (b.writes.length > 0 || !onlyCalledDown(ctx, name, b)) return false;
  if (b.kind === 'opaque' && b.to !== undefined) return (!b.braced || b.imported === 'default') && spec.test(toks[b.to].v);
  const [s, e] = b.init ?? [0, 0];
  return b.kind === 'init' && e - s === 4 && isId(toks[s], 'require') && isP(toks[s + 1], '(') && toks[s + 2].k === 'str' && spec.test(toks[s + 2].v) && isP(toks[s + 3], ')');
}
// true when the name is bound once in the file, by an import in braces of `imported` from the node module `spec` names, and never given a new value
const importedFrom = (ctx, name, imported, spec) => {
  const held = ctx.names.get(name) || [];
  return !ctx.assigned.has(name) && held.length === 1 && held[0].kind === 'opaque' && held[0].braced && held[0].to !== undefined && held[0].imported === imported && spec.test(ctx.toks[held[0].to].v) && onlyCalledDown(ctx, name, held[0]);
};
// `a.b.c(...)` over [s, e): { names: ['a', 'b', 'c'], open }, or null
function dotted(toks, s, e) {
  const names = [];
  for (let j = s; j < e; j += 2) {
    if (!isId(toks[j])) return null;
    names.push(toks[j].v);
    if (isP(toks[j + 1], '(')) return matching(toks, j + 1) === e - 1 ? { names, open: j + 1 } : null;
    if (!isP(toks[j + 1], '.')) return null;
  }
  return null;
}
// true when the expression [s, e) is a folder the file's own text shows it made: a non-empty string; `mkdtempSync` of the fs module, or an awaited `mkdtemp` of the fs/promises module; `realpathSync` (or its `.native`) of a made folder;
// `path.join` of a made folder and then plain strings that climb nowhere; or a name whose one visible declaration holds such an expression whole. Read from the bounded side: any other
// expression, a parameter, a destructured name, a member or a call of a helper of the file is not one.
function madeFolder(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  let awaited;
  [s, e, awaited] = bareAwait(toks, s, e);
  if (s >= e || hops > MAX_HOPS) return false;
  if (e - s === 1) {
    const t = toks[s];
    if (t.k === 'str') return t.v !== '';
    if (!isId(t) || NOT_A_FOLDER.has(t.v)) return false;
    const b = resolve(ctx, t.v, s);
    return b?.kind === 'init' && madeFolder(ctx, b.init[0], b.init[1], hops + 1);
  }
  const call = dotted(toks, s, e);
  if (!call) return false;
  const { names } = call;
  const args = parts(toks, call.open + 1, e - 1);
  const [head, ...rest] = names;
  const bareName = rest.length === 0;
  const fsMade = (imported, spec) => (bareName ? importedFrom(ctx, head, imported, spec) : rest.length === 1 && rest[0] === imported && moduleHandle(ctx, head, spec));
  // mkdtempSync of fs hands back the folder; mkdtemp of fs/promises hands back a Promise of it, a folder only once awaited; the callback mkdtemp of fs hands back nothing and is never one
  if (fsMade('mkdtempSync', FS_SYNC_MODULE) || (awaited && fsMade('mkdtemp', FSP_MODULE))) return true;
  const realNamed = rest.length === 1 && rest[0] === 'native' && importedFrom(ctx, head, 'realpathSync', FS_MODULE) && ctx.names.get(head)[0].writes.length === 0; // `realpathSync.native(…)` on the named import, while no member was written on it
  const real = bareName ? importedFrom(ctx, head, 'realpathSync', FS_MODULE) : realNamed || (moduleHandle(ctx, head, FS_MODULE) && rest[0] === 'realpathSync' && (rest.length === 1 || (rest.length === 2 && rest[1] === 'native')));
  if (real) return args.length === 1 && madeFolder(ctx, ...args[0], hops + 1);
  const join = bareName ? importedFrom(ctx, head, 'join', PATH_MODULE) : rest.length === 1 && rest[0] === 'join' && moduleHandle(ctx, head, PATH_MODULE);
  const plainString = ([a, z]) => z - a === 1 && toks[a].k === 'str' && toks[a].v !== '' && !toks[a].v.includes('..') && !escaped(toks[a]);
  return Boolean(join) && args.length >= 1 && madeFolder(ctx, ...args[0], hops + 1) && args.slice(1).every(plainString);
}

// a member written as `key: value` or as shorthand: { key, value: [s, e) }, else null (a spread, a computed key, a method, an accessor)
const plain = (toks, a, z) => {
  if ((toks[a].k === 'id' || (toks[a].k === 'str' && !escaped(toks[a]))) && isP(toks[a + 1], ':') && z > a + 2) return { key: toks[a].v, value: [a + 2, z] };
  return toks[a].k === 'id' && z === a + 1 ? { key: toks[a].v, value: [a, z] } : null;
};
const literalAt = (toks, s, e) => isP(toks[s], '{') && matching(toks, s) === e - 1;
function inlineFunction(toks, s, e) {
  if (isId(toks[s], 'async')) s++;
  if (isId(toks[s], 'function')) return true;
  const after = isP(toks[s], '(') ? matching(toks, s) + 1 : isId(toks[s]) ? s + 1 : -1;
  return after > 0 && after < e && isP(toks[after], '=>');
}
// true when the name is bound once, as that kind of canon import, and the file uses it for nothing but calls of it
function onlyCalled(ctx, name, kind) {
  const { toks } = ctx;
  const held = ctx.names.get(name) || [];
  if (held.length !== 1 || held[0].kind !== kind) return false;
  return toks.every((t, i) => {
    if (!isId(t, name) || (i > held[0].at && i < held[0].to)) return true;
    if (!isP(toks[i + 1], '(') || isP(toks[i - 1], '.') || isId(toks[i - 1], 'function')) return false;
    const c = matching(toks, i + 1);
    return c > 0 && !isP(toks[c + 1], '{');
  });
}
function closedEnv(ctx, s, e) {
  const { toks } = ctx;
  if (literalAt(toks, s, e)) {
    const written = new Map();
    let other = -1; // the last member that is not a plain one
    parts(toks, s + 1, e - 1).forEach(([a, z], i) => { const m = plain(toks, a, z); if (!m) other = i; else if (SANDBOX_KEYS.includes(m.key)) written.set(m.key, { i, value: m.value }); });
    return SANDBOX_KEYS.every((k) => written.has(k) && written.get(k).i > other && madeFolder(ctx, ...written.get(k).value));
  }
  if (!(isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1) || !onlyCalled(ctx, toks[s].v, 'helper')) return false;
  const args = parts(toks, s + 2, e - 1);
  return args.length > 0 && madeFolder(ctx, ...args[0]); // a spread first argument is no folder; one after it cannot move the folder
}
function closedCall(ctx, name, open, close) {
  const { toks } = ctx;
  if (!HELPERS.has(name)) {
    // the name this call is made by: the spawner's own, or the namespace it is a member of (itself no property of something else)
    const member = isP(toks[open - 2], '.') || isP(toks[open - 2], '?.');
    if (member && (isP(toks[open - 4], '.') || isP(toks[open - 4], '?.'))) return false;
    if (!boundOnce(ctx, toks[member ? open - 3 : open - 1].v, member)) return false;
  }
  const args = parts(toks, open + 1, close);
  if (args.some(([a]) => isP(toks[a], '...'))) return false;
  let k = args.length - 1;
  while (k >= 0 && inlineFunction(toks, ...args[k])) k--;
  if (HELPERS.has(name)) {
    // the canon's own helper at the call: runWaves, bound by its canon import, called bare
    const at = open - 1;
    if (k !== 0 || toks[at].v !== WAVE_HELPER.name || isP(toks[at - 1], '.') || isP(toks[at - 1], '?.') || !onlyCalled(ctx, WAVE_HELPER.name, 'waves')) return false;
  } else if (OPTIONS_SECOND.has(name)) {
    if (k !== 1) return false;
  } else if (k !== 1 && !(k === 2 && isP(toks[args[1][0]], '[') && matching(toks, args[1][0]) === args[1][1] - 1)) return false;
  const [s, e] = args[k];
  if (!literalAt(toks, s, e)) return false;
  const members = parts(toks, s + 1, e - 1).map(([a, z]) => plain(toks, a, z));
  const at = members.reduce((last, m, i) => (m?.key === 'env' ? i : last), -1);
  return at >= 0 && members.slice(at + 1).every(Boolean) && closedEnv(ctx, ...members[at].value);
}

// true when the expression is the operator's environment itself: `process.env`, an alias of it, or a name that holds one of them
function isEnvironment(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  [s, e] = bare(toks, s, e);
  if (isProcessEnv(toks, s, e)) return true;
  if (e - s !== 1 || !isId(toks[s]) || hops > MAX_HOPS) return false;
  const b = resolve(ctx, toks[s].v, s);
  return b?.kind === 'env' || (b?.kind === 'init' && isEnvironment(ctx, b.init[0], b.init[1], hops + 1));
}
// true when the argument is an object on every path the census follows: Node takes it as the options and reads no later argument as them
function surelyOptions(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  [s, e] = bare(toks, s, e);
  if (hops > MAX_HOPS) return false;
  const many = choices(toks, s, e);
  if (many) return many.every((c) => c && surelyOptions(ctx, c[0], c[1], hops + 1));
  if (literalAt(toks, s, e)) return true;
  if (e - s === 1 && isId(toks[s])) { const b = resolve(ctx, toks[s].v, s); return b?.kind === 'init' && surelyOptions(ctx, b.init[0], b.init[1], hops + 1); }
  if (!(isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1)) return false;
  const b = resolve(ctx, toks[s].v, s);
  const fn = b?.kind === 'fn' ? b : b?.kind === 'init' ? b.fn : null;
  if (!fn) return false;
  const { returns, open } = returnsOf(ctx, fn);
  return !open && returns.every(([a, z]) => surelyOptions(ctx, a, z, hops + 1));
}

// What one spawner call hands its child, the worst over everything its arguments can be: { v, why, named } (named: the call names an env).
function judgeCall(ctx, name, open, close) {
  const args = parts(ctx.toks, open + 1, close);
  let states = [NO_ENV]; let read = false; let unsure = false; let shifted = false;
  let found = null; // the worst `whole` or `partial` read in an argument Node may take as the options: nothing after it takes it back
  // where Node can read the options: a helper takes them first, every spawner somewhere after its command, and exec and execSync second unless a spread may have moved that place
  const first = HELPERS.has(name) ? 0 : 1;
  const spreadAt = args.findIndex(([s]) => isP(ctx.toks[s], '...'));
  const last = OPTIONS_SECOND.has(name) && !(spreadAt >= 0 && spreadAt <= 1) ? 1 : args.length - 1;
  for (const [i, [s, e]] of args.entries()) {
    if (isP(ctx.toks[s], '...')) { shifted = true; continue; }
    if (i < first || i > last || notOptions(ctx, s, e)) continue;
    // the environment itself where the options may stand: they then name no env, so the child inherits it whole
    const can = isEnvironment(ctx, s, e) ? [{ env: theirs({ exact: true, bare: true }), replaceable: false, open: false, held: true }] : options(ctx, s, e);
    if (can.every((o) => o === null)) { unsure = true; continue; }
    read = true;
    for (const o of can) {
      if (!o?.env) continue;
      const r = verdict(o.env);
      if ((r.v === 'whole' || r.v === 'partial') && (!found || RANK[r.v] > RANK[found.v])) found = r;
    }
    states = cross(states, can, overOptions);
    if (!states) return { v: 'unread', why: TOO_MANY, named: false };
    if (surelyOptions(ctx, s, e)) break; // Node reads the first options object it is handed and no other
  }
  if (!read && unsure) return { v: 'unread', why: 'an argument may be the options and the census cannot read it', named: false };
  const judged = states.map((st) => {
    if (!st.env) return st.open ? { v: 'unread', why: 'the options carry a part the census cannot read' } : { v: 'inherit', why: 'names no env: the child inherits the operator\'s' };
    const r = verdict(st.env);
    // a whole or half-sandboxed env stays a finding: the part after it may replace it, and may not
    return st.replaceable && r.v !== 'whole' && r.v !== 'partial' ? { v: 'unread', why: 'a part of the options the census cannot read is written after the env and may replace it' } : r;
  });
  const worst = [...judged, ...(found ? [found] : [])].reduce((w, r) => (RANK[r.v] > RANK[w.v] ? r : w));
  const named = states.some((st) => st.env && !st.held);
  // a spread moves the arguments, so what was read may not be what Node reads: only a hand-over of the operator's folders is still said
  if (shifted && worst.v !== 'whole' && worst.v !== 'partial') return { v: 'unread', why: 'a spread argument stands before the options: the census cannot tell what Node reads', named };
  // nothing the census followed clears a call: `ok` is the closed set's to give
  if (worst.v === 'ok' && !closedCall(ctx, name, open, close)) return { v: 'unread', why: 'not a shape the census proves sandboxed (the five keys written last in a literal at the call, or the shared helper there)', named };
  return { ...worst, named };
}

// true when the token at `i` mentions child_process (its specifier, or a name bound to it) and nothing the census judged or read accounts for it
function unaccounted(toks, i, { named, ns, judged, bound, understood }) {
  const t = toks[i];
  if (t.k === 'str') return CP.has(t.v) && !understood.has(i);
  if (!isId(t) || !(named.has(t.v) || ns.has(t.v))) return false;
  const prev = toks[i - 1];
  if (judged.has(i) || bound.has(i) || isP(prev, '.') || isP(prev, '?.')) return false;
  return !((isP(prev, '{') || isP(prev, ',')) && (isP(toks[i + 1], ':') || isId(toks[i + 1], 'as')));
}

export function scanChildEnv(files, pins = [], { spread = 'count', reach = 'count' } = {}) {
  const findings = [];
  const counts = { files: files.length, calls: 0, withEnv: 0, ok: 0, unread: 0, whole: 0, spread: 0, partial: 0, nohome: 0, inherit: 0, operator: 0, exempted: 0 };
  const lists = { unread: [], spread: [], nohome: [], inherit: [], operator: [] };
  for (const { rel, text } of files) {
    if (pins.some((e) => e.rel === rel && e.blob === gitBlobId(text))) { counts.exempted++; continue; }
    const toks = normalize(lex(text));
    const { named, ns, sites, bound, understood } = cpBindings(toks);
    const ctx = { toks, sites, ...bindings(toks) };
    const judged = new Set(); // the token that heads each call the census judged: the name, or the namespace of a member call
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (!isId(t) || !isP(toks[i + 1], '(')) continue;
      const prev = toks[i - 1];
      const member = isP(prev, '.') || isP(prev, '?.');
      let isCall = false;
      const from = member ? undefined : named.get(t.v); // every spawner a bare name was bound from, whatever the file calls it
      if (from || HELPERS.has(t.v)) isCall = !(isId(prev, 'function'));
      else if (member && SPAWNERS.has(t.v) && isId(toks[i - 2]) && ns.has(toks[i - 2].v)) isCall = true;
      if (!isCall) continue;
      const close = matching(toks, i + 1);
      if (close < 0) continue;
      judged.add(member ? i - 2 : i);
      counts.calls++;
      // a name bound to two spawners is read as each, and the worst word is the call's
      const all = (from ?? [t.v]).map((f) => judgeCall(ctx, f, i + 1, close));
      const r = { ...all.reduce((w, x) => (RANK[x.v] > RANK[w.v] ? x : w)), named: all.some((x) => x.named) };
      if (r.named) counts.withEnv++;
      counts[r.v]++;
      if (r.v === 'ok') continue;
      const line = `${rel}:${t.ln} ${t.v}() env ${r.why}`;
      if (r.v === 'unread') lists.unread.push(`${rel}:${t.ln} ${t.v}: ${r.why}`);
      else if (r.v === 'whole' || r.v === 'partial' || reach === 'finding' || (r.v === 'spread' && spread === 'finding')) {
        findings.push(`${line} -- ${r.v === 'whole' || r.v === 'inherit' ? 'give the child a sandboxed environment' : 'set HOME, USERPROFILE, TEMP, TMP and TMPDIR to the test\'s own folder'}`);
      } else lists[r.v].push(line);
    }
    // THE MODULE SIDE: a mention of child_process, or of a name bound to it, that no call, binding, key or property above accounts for is counted `unread`
    toks.forEach((t, i) => {
      if (!unaccounted(toks, i, { named, ns, judged, bound, understood })) return;
      counts.calls++;
      counts.unread++;
      lists.unread.push(`${rel}:${t.ln} ${t.v}: a mention of child_process the census does not judge as a call`);
    });
  }
  return { findings, unreadList: lists.unread, spreadList: lists.spread, noHomeList: lists.nohome, inheritList: lists.inherit, operatorList: lists.operator, ...counts };
}

export function censusChildEnv(files, pins = [], opts = {}) {
  return scanChildEnv(files, pins, opts).findings;
}
