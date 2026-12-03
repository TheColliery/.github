// child-env-census.mjs -- zero-dependency, node builtins only (it imports the canon lexer beside it).
//
// THE CANON CHILD-ENV CENSUS (2026-11-09; rebuilt 2026-12-03 around its question). The rule: a TEST that starts a child process must not leave that child able to resolve the OPERATOR'S
// home or temp folder. A child that holds the operator's HOME, USERPROFILE, TEMP, TMP or TMPDIR can read and write the operator's profile and temp folder, and a fixture that does so
// is one typo from a real write. So the census judges what the child GETS, for every spawner call of a test file:
//   whole    the operator's environment handed over: `env: process.env`, or a bare copy of it in any spelling (`{ ...process.env }`, `{ ...process['env'] }`, `const { env } = process`)
//   spread   a copy of it with more members that does not point all five keys elsewhere
//   partial  HOME or USERPROFILE is set and TEMP, TMP and TMPDIR are not all set
//   nohome   an env that copies nothing and does not set all five (`{ PATH }`): the child resolves the operator's own from the platform
//   inherit  a spawn that names no env at all, so the child inherits everything
//   operator a sandbox key pointed back at the operator's own (`HOME: process.env.HOME`, `TEMP: os.tmpdir()`)
//   ok       all five keys point somewhere the file chose
//   unread   the census cannot tell (a parameter, an import, a spread it cannot read): counted and listed, never silently a pass
// `whole` and `partial` are findings. The rest of the exposures (spread, nohome, inherit, operator) are COUNTED and LISTED by default, and are findings when the caller asks
// (`{ reach: 'finding' }`, or `{ spread: 'finding' }` for the copies alone), because promoting them multiplies a room's sweep and that decision is the room's.
//
// WHAT IT FOLLOWS, within one file: an env reached through a variable (the nearest declaration in scope), through a spread of one (in the env, or in the options object), through a
// helper the file defines (judged by what it returns), and through Object.assign. THE SHARED HELPER: a call of `sandboxEnv` imported by that name from a `lib/sandbox-env.mjs` sets
// the five keys to its first argument; the census trusts it by name and path and never opens it, so a room that uses one keeps a behaviour test of it.
//
// It is a TOKEN census on the canon's own lexer (git-env-census.mjs, which it imports; a room that adopts this file adopts that one too): the files are passed in, the pins are the
// ROOM's (scanChildEnv(files, pins)), a pin is { rel, blob, why } and holds only while the file's git blob id is the pinned one. SPAWNERS are spawn, spawnSync, execFile,
// execFileSync, fork, exec, execSync called bare (imported from child_process by name) or as a member of a child_process namespace; HELPERS are the canon's `env`-taking helpers
// (runWaves, runSuite), called bare or as a member, which hand their children process.env when given none.
//
// THE NAMED CEILING:
//   1. a value that comes from a parameter, from an import other than the shared helper, or from a name the file reassigns is `unread`;
//   2. a member written or deleted after the declaration (`delete env.HOME`, `env.HOME = x`) is not followed;
//   3. the five keys are the question here; a platform's other profile variables (APPDATA, LOCALAPPDATA, HOMEDRIVE, HOMEPATH on Windows) are not judged;
//   4. a command that rebuilds its own environment (a shell string, `env -i`) is outside a reading of the spawn;
//   5. the lexer is git-env-census.mjs's, with its own ceiling (regex against division, templates); this census reads the same tokens and inherits it.
import { lex, gitBlobId } from './git-env-census.mjs';

export const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']);
export const HELPERS = new Set(['runWaves', 'runSuite']);
export const SANDBOX_KEYS = ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR'];
export const SANDBOX_HELPER = Object.freeze({ name: 'sandboxEnv', from: /(^|\/)lib\/sandbox-env\.mjs$/ });
const CP = new Set(['child_process', 'node:child_process']);
const PROCESS = new Set(['process', 'node:process']);
const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);
const MAX_HOPS = 6;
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

// Names bound to child_process in this file: { named: local names that ARE a spawner, ns: local names of the module itself }.
function cpBindings(toks) {
  const named = new Set();
  const ns = new Set();
  toks.forEach((t, i) => {
    if (t.k !== 'str' || !CP.has(t.v)) return;
    // import ... from 'child_process'
    if (isId(toks[i - 1], 'from')) {
      let s = i - 2;
      while (s >= 0 && !isId(toks[s], 'import')) s--;
      if (s < 0) return;
      let k = s + 1;
      while (k < i - 1) {
        if (isP(toks[k], '{')) {
          const e = matching(toks, k);
          for (let m = k + 1; m < e; m++) {
            if (!isId(toks[m])) continue;
            const imported = toks[m].v;
            const local = isId(toks[m + 1], 'as') && isId(toks[m + 2]) ? toks[m + 2].v : imported;
            if (SPAWNERS.has(imported)) named.add(local);
            if (isId(toks[m + 1], 'as')) m += 2;
          }
          k = e + 1;
        } else if (isP(toks[k], '*') && isId(toks[k + 1], 'as') && isId(toks[k + 2])) { ns.add(toks[k + 2].v); k += 3; }
        else if (isId(toks[k]) && !isP(toks[k + 1], ',')) { ns.add(toks[k].v); k++; }
        else k++;
      }
      return;
    }
    // const x = require('child_process'), const { a } = require(...), const { a } = await import(...)
    const call = isP(toks[i - 1], '(') ? toks[i - 2] : null;
    if (call && isId(call) && (call.v === 'require' || call.v === 'import')) {
      let s = i - 3;
      while (s >= 0 && i - s < 12 && !(isId(toks[s]) && DECL.has(toks[s].v))) s--;
      if (s < 0 || i - s >= 12) return;
      if (isP(toks[s + 1], '{')) {
        const e = matching(toks, s + 1);
        for (let m = s + 2; m < e; m++) {
          if (!isId(toks[m])) continue;
          const imported = toks[m].v;
          const local = isP(toks[m + 1], ':') && isId(toks[m + 2]) ? toks[m + 2].v : imported;
          if (SPAWNERS.has(imported)) named.add(local);
          if (isP(toks[m + 1], ':')) m += 2;
        }
      } else if (isId(toks[s + 1])) ns.add(toks[s + 1].v);
    }
  });
  return { named, ns };
}

// Every name the file binds: declarations, functions, parameters and imports, each with the token range it is visible in. kind: 'init' (init = [s, e)), 'fn' (a function: body = [s, e)),
// 'env' (an alias of process.env), 'helper' (the shared sandbox helper), 'opaque' (a parameter, another import, a destructured member: nothing to read).
function bindings(toks) {
  const braces = []; // the '{' ... '}' ranges, to find the innermost block of a position
  const stack = [];
  toks.forEach((t, i) => {
    if (isP(t, '{') || t.k === 'tplopen') stack.push(isP(t, '{') ? i : -2);
    else if (isP(t, '}') || t.k === 'tplclose') { const o = stack.pop(); if (o >= 0) braces.push([o, i]); }
  });
  const blockOf = (i) => { let best = [-1, toks.length]; for (const [s, e] of braces) if (s < i && i < e && s > best[0]) best = [s, e]; return best; };
  const names = new Map();
  const add = (name, b) => { if (!names.has(name)) names.set(name, []); names.get(name).push(b); };
  const assigned = new Set();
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
  const params = (s, e, body) => { for (let j = s; j < e; j++) if (isId(toks[j]) && !isP(toks[j - 1], '.') && !isP(toks[j + 1], ':') && !isP(toks[j - 1], '=')) add(toks[j].v, { kind: 'opaque', scope: body, at: body[0] }); };
  const arrowBody = (a) => { const b = a + 1; if (isP(toks[b], '{')) return [b - 1, matching(toks, b) + 1]; return [b - 1, initEnd(b)]; };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isId(t) && DECL.has(t.v)) {
      const scope = blockOf(i);
      if (isId(toks[i + 1]) && isP(toks[i + 2], '=')) {
        const s = i + 3; const e = initEnd(s);
        add(toks[i + 1].v, { kind: 'init', init: [s, e], scope, at: i, mutable: t.v !== 'const' });
      } else if (isP(toks[i + 1], '{')) {
        const c = matching(toks, i + 1);
        const fromProcess = isP(toks[c + 1], '=') && isId(toks[c + 2], 'process') && !isP(toks[c + 3], '.');
        for (const [s, e] of parts(toks, i + 2, c)) {
          if (!isId(toks[s])) continue;
          const local = isP(toks[s + 1], ':') && isId(toks[s + 2]) ? toks[s + 2].v : toks[s].v;
          add(local, { kind: fromProcess && toks[s].v === 'env' ? 'env' : 'opaque', scope, at: i });
          void e;
        }
      } else if (isId(toks[i + 1])) add(toks[i + 1].v, { kind: 'opaque', scope, at: i });
      continue;
    }
    if (isId(t, 'import') && !isP(toks[i + 1], '(') && !isP(toks[i + 1], '.')) {
      let f = i + 1;
      while (f < toks.length && toks[f].k !== 'str') f++;
      const spec = toks[f]?.v ?? '';
      for (let j = i + 1; j < f; j++) {
        if (!isId(toks[j]) || toks[j].v === 'from' || toks[j].v === 'as') continue;
        const imported = toks[j].v;
        const local = isId(toks[j + 1], 'as') && isId(toks[j + 2]) ? toks[j + 2].v : imported;
        if (isId(toks[j + 1], 'as')) j += 2;
        const kind = imported === SANDBOX_HELPER.name && SANDBOX_HELPER.from.test(spec) ? 'helper' : imported === 'env' && PROCESS.has(spec) ? 'env' : 'opaque';
        add(local, { kind, scope: [-1, toks.length], at: i });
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
      const e = matching(toks, c + 1);
      if (named) add(named, { kind: 'fn', body: [c + 1, e + 1], arrow: false, scope: blockOf(i), at: i });
      params(o + 1, c, [c, e + 1]);
      continue;
    }
    if (isP(t, '=>')) {
      const body = arrowBody(i);
      if (isP(toks[i - 1], ')')) { let d = 0; let o = i - 1; for (; o >= 0; o--) { if (closes(toks[o])) d++; else if (opens(toks[o])) { d--; if (d === 0) break; } } params(o + 1, i - 1, body); }
      else if (isId(toks[i - 1])) add(toks[i - 1].v, { kind: 'opaque', scope: body, at: body[0] });
      continue;
    }
    if (isId(t) && isP(toks[i + 1], '=') && !isP(toks[i - 1], '.') && !(isId(toks[i - 1]) && DECL.has(toks[i - 1].v))) assigned.add(t.v);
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
  return { names, assigned };
}

// The binding a name has at position `at`: the innermost visible one, preferring one written before the use (a module-level const used inside a later-run callback may be written after it).
function resolve(ctx, name, at) {
  const seen = (ctx.names.get(name) || []).filter((b) => b.scope[0] < at && at < b.scope[1]);
  if (seen.length === 0) return null;
  const depth = Math.max(...seen.map((b) => b.scope[0]));
  const here = seen.filter((b) => b.scope[0] === depth);
  const before = here.filter((b) => b.at < at);
  const pick = before.length ? before[before.length - 1] : here[0];
  if (pick.kind === 'init' && pick.mutable && ctx.assigned.has(name)) return { kind: 'opaque' };
  return pick;
}

const isProcessEnv = (toks, s, e) => e - s === 3 && isId(toks[s], 'process') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'env');
// true when `process.env` appears as a WHOLE value in the tokens (not followed by a member access or an index)
function usesEnvWhole(toks, s, e) {
  for (let i = s; i + 2 < e; i++) {
    if (isId(toks[i], 'process') && isP(toks[i + 1], '.') && isId(toks[i + 2], 'env') && !(isP(toks[i + 3], '.') || isP(toks[i + 3], '[') || isP(toks[i + 3], '?.'))) return true;
  }
  return false;
}
// true when a sandbox key's value is the operator's own: `process.env.<home or temp key>`, `os.homedir()`, `os.tmpdir()`
function operatorValue(toks, s, e) {
  if (isId(toks[s], 'process') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'env')) {
    const member = isP(toks[s + 3], '.') ? toks[s + 4]?.v : isP(toks[s + 3], '[') ? toks[s + 4]?.v : null;
    return SANDBOX_KEYS.includes(member);
  }
  const call = isId(toks[s], 'os') && isP(toks[s + 1], '.') ? s + 2 : s;
  return (isId(toks[call], 'homedir') || isId(toks[call], 'tmpdir')) && isP(toks[call + 1], '(') && isP(toks[call + 2], ')') && call + 3 === e;
}

// THE SHAPE of an environment expression: { exact, copy, bare, set: Map key -> 'sandbox' | 'operator', open } or { unread: why }.
// copy: it carries the operator's environment · bare: nothing but that copy · open: a part the census cannot read may add members.
const shapeOf = (more = {}) => ({ exact: false, copy: false, bare: false, set: new Map(), open: false, ...more });
const theirs = (more) => { const s = shapeOf({ copy: true, ...more }); for (const k of SANDBOX_KEYS) s.set.set(k, 'operator'); return s; };
function merge(into, from) {
  into.copy ||= from.copy;
  into.open ||= from.open;
  for (const [k, v] of from.set) into.set.set(k, v);
}

function shape(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  while (isP(toks[s], '(') && matching(toks, s) === e - 1) { s++; e--; }
  if (s >= e) return { unread: 'empty' };
  if (hops > MAX_HOPS) return { unread: 'too many hops' };
  if (isProcessEnv(toks, s, e)) return theirs({ exact: true, bare: true });
  if (isP(toks[s], '{') && matching(toks, s) === e - 1) return literal(ctx, parts(toks, s + 1, e - 1), hops);
  if (e - s === 1 && isId(toks[s])) {
    const b = resolve(ctx, toks[s].v, s);
    if (b?.kind === 'env') return theirs({ exact: true, bare: true });
    if (b?.kind === 'init') return shape(ctx, b.init[0], b.init[1], hops + 1);
    return { unread: `${toks[s].v} is not one declaration of this file` };
  }
  // Object.assign(a, b, ...) is `{ ...a, ...b }`
  if (isId(toks[s], 'Object') && isP(toks[s + 1], '.') && isId(toks[s + 2], 'assign') && isP(toks[s + 3], '(') && matching(toks, s + 3) === e - 1) {
    return literal(ctx, parts(toks, s + 4, e - 1).map(([a, b]) => ({ spread: [a, b] })), hops);
  }
  // a call: the shared helper, or a helper of the file judged by what it returns
  if (isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1) {
    const name = toks[s].v;
    const b = resolve(ctx, name, s);
    if (b?.kind === 'helper') {
      const args = parts(toks, s + 2, e - 1);
      const out = shapeOf();
      const from = args[0] && operatorValue(toks, args[0][0], args[0][1]) ? 'operator' : 'sandbox';
      for (const k of SANDBOX_KEYS) out.set.set(k, from);
      if (args[1]) { const extra = shape(ctx, args[1][0], args[1][1], hops + 1); if (!extra.unread) merge(out, extra); }
      return out;
    }
    const fn = b?.kind === 'fn' ? b : b?.kind === 'init' ? b.fn : null;
    if (!fn) return { unread: `${name}() is not defined in this file` };
    const returns = returnsOf(ctx, fn);
    if (returns.length === 0) return { unread: `${name}() returns nothing the census reads` };
    let worst = null;
    for (const [a, z] of returns) { const r = shape(ctx, a, z, hops + 1); if (!worst || RANK[verdict(r).v] > RANK[verdict(worst).v]) worst = r; }
    return worst;
  }
  // any other expression: judged by whether it carries the whole process.env, and by the keys of the literals inside it
  if (usesEnvWhole(toks, s, e)) {
    const out = theirs();
    for (let i = s; i < e; i++) if (isP(toks[i], '{')) { const c = matching(toks, i); if (c > 0) for (const [k, v] of literal(ctx, parts(toks, i + 1, c), hops + 1).set) out.set.set(k, v); }
    return out;
  }
  return { unread: 'an expression the census does not read' };
}

// The expressions a helper of the file returns: [[s, e), ...].
function returnsOf(ctx, fn) {
  const { toks } = ctx;
  const [bs, be] = fn.body;
  if (fn.arrow && !isP(toks[bs], '{')) return [[bs, be]];
  const out = [];
  for (let i = bs; i < be; i++) {
    if (!isId(toks[i], 'return')) continue;
    let d = 0; let end = i + 1;
    for (; end < be; end++) { if (opens(toks[end])) d++; else if (closes(toks[end])) { if (d === 0) break; d--; } else if (d === 0 && isP(toks[end], ';')) break; }
    out.push([i + 1, end]);
  }
  return out;
}

// A literal's members in the order written: a later one wins over an earlier one.
function literal(ctx, members, hops) {
  const { toks } = ctx;
  const out = shapeOf();
  let own = 0; let spreads = 0; let bareSpread = false;
  for (const m of members) {
    const [a, z] = Array.isArray(m) ? m : m.spread;
    const spread = !Array.isArray(m) || isP(toks[a], '...');
    if (spread) {
      const from = Array.isArray(m) ? a + 1 : a;
      if (isP(toks[from], '{') && matching(toks, from) === from + 1) continue; // `{}` adds nothing
      spreads++;
      const sh = shape(ctx, from, z, hops + 1);
      if (sh.unread) out.open = true;
      else { merge(out, sh); bareSpread = sh.bare; }
      continue;
    }
    own++;
    if ((isId(toks[a]) || toks[a].k === 'str') && (isP(toks[a + 1], ':') || z === a + 1)) {
      const key = toks[a].v;
      const [vs, ve] = z === a + 1 ? [a, z] : [a + 2, z];
      if (SANDBOX_KEYS.includes(key)) out.set.set(key, operatorValue(toks, vs, ve) ? 'operator' : 'sandbox');
    } else if (!isP(toks[a + 1], '(')) out.open = true; // a computed key
  }
  out.bare = out.copy && own === 0 && spreads === 1 && bareSpread;
  return out;
}

const RANK = { ok: 0, unread: 1, nohome: 2, inherit: 2, operator: 3, partial: 4, spread: 5, whole: 6 };

// The verdict on a shape: { v, why }.
function verdict(sh) {
  if (sh.unread) return { v: 'unread', why: sh.unread };
  const missing = SANDBOX_KEYS.filter((k) => sh.set.get(k) !== 'sandbox');
  if (missing.length === 0) return { v: 'ok' };
  if (sh.copy) {
    if (sh.exact) return { v: 'whole', why: 'passes process.env whole' };
    if (sh.bare) return { v: 'whole', why: 'passes a copy of process.env whole' };
    return { v: 'spread', why: `copies process.env and does not set ${missing.join(', ')}` };
  }
  const back = SANDBOX_KEYS.filter((k) => sh.set.get(k) === 'operator');
  if (back.length) return { v: 'operator', why: `points ${back.join(', ')} back at the operator's own` };
  const homes = ['HOME', 'USERPROFILE'].filter((k) => sh.set.has(k));
  const temps = ['TEMP', 'TMP', 'TMPDIR'].filter((k) => !sh.set.has(k));
  if (homes.length && temps.length) return { v: 'partial', why: `sets ${homes.join(' and ')} but not ${temps.join(', ')}` };
  if (sh.open) return { v: 'unread', why: 'a part of the environment the census cannot read may set the keys' };
  return { v: 'nohome', why: `copies nothing and does not set ${missing.join(', ')}: the child resolves the operator's own` };
}

// The `env` an options object hands over: { env: [s, e] | null, open } -- the last writer wins, through spreads of objects the file holds.
function envMember(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  let env = null; let open = false; let after = false; // after: a part that cannot be read is written after the env, so it may replace it
  for (const [a, z] of parts(toks, s + 1, e - 1)) {
    if (isP(toks[a], '...')) {
      const inner = spreadObjects(ctx, a + 1, z, hops + 1);
      if (!inner) { open = true; after ||= Boolean(env); continue; }
      for (const [s2, e2] of inner) {
        const sub = envMember(ctx, s2, e2, hops + 1);
        if (sub.env) { env = sub.env; after = sub.after; } else after ||= Boolean(env) && sub.open;
        open ||= sub.open;
      }
    } else if ((isId(toks[a], 'env') || (toks[a].k === 'str' && toks[a].v === 'env')) && (isP(toks[a + 1], ':') || z === a + 1)) {
      env = z === a + 1 ? [a, z] : [a + 2, z]; after = false;
    }
  }
  return { env, open, after };
}
// The object literal an expression is, directly or through names of the file: [s, e) or null.
function objectAt(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  while (isP(toks[s], '(') && matching(toks, s) === e - 1) { s++; e--; }
  if (hops > MAX_HOPS) return null;
  if (isP(toks[s], '{') && matching(toks, s) === e - 1) return [s, e];
  if (e - s === 1 && isId(toks[s])) { const b = resolve(ctx, toks[s].v, s); if (b?.kind === 'init') return objectAt(ctx, b.init[0], b.init[1], hops + 1); }
  return null;
}
// The object literals a spread can be: the one it is, or every one a helper of the file returns; null when any of them cannot be read.
function spreadObjects(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  const one = objectAt(ctx, s, e, hops);
  if (one) return [one];
  if (hops > MAX_HOPS || !(isId(toks[s]) && isP(toks[s + 1], '(') && matching(toks, s + 1) === e - 1)) return null;
  const b = resolve(ctx, toks[s].v, s);
  const fn = b?.kind === 'fn' ? b : b?.kind === 'init' ? b.fn : null;
  if (!fn) return null;
  const all = returnsOf(ctx, fn).map(([a, z]) => objectAt(ctx, a, z, hops + 1));
  return all.length && all.every(Boolean) ? all : null;
}
// true when the expression is certainly not an options object: an array, a string, a function, or a name the file holds as one
function notOptions(ctx, s, e, hops = 0) {
  const { toks } = ctx;
  if (isP(toks[s], '[') || toks[s].k === 'str' || toks[s].k === 'tplopen' || toks[s].k === 'tpl') return true;
  for (let j = s; j < e; j++) if (isP(toks[j], '=>')) return true;
  if (isId(toks[s], 'function') || (isId(toks[s], 'async') && isId(toks[s + 1], 'function'))) return true;
  if (e - s === 1 && isId(toks[s]) && hops < MAX_HOPS) { const b = resolve(ctx, toks[s].v, s); if (b?.kind === 'fn') return true; if (b?.kind === 'init') return notOptions(ctx, b.init[0], b.init[1], hops + 1); }
  return false;
}

// What one spawner call hands its child: { v, why, named } (named: the call names an env).
function judgeCall(ctx, name, open, close) {
  const args = parts(ctx.toks, open + 1, close);
  const helper = HELPERS.has(name);
  let env = null; let unknown = false; let literals = 0; let after = false;
  for (const [s, e] of args) {
    const o = objectAt(ctx, s, e);
    if (!o) continue;
    literals++;
    const m = envMember(ctx, o[0], o[1]);
    if (m.env) { env = m.env; after = m.after; }
    unknown ||= m.open;
  }
  if (env && after) return { v: 'unread', why: 'a part of the options the census cannot read is written after the env and may replace it', named: true };
  if (env) return { ...verdict(shape(ctx, env[0], env[1])), named: true };
  if (unknown) return { v: 'unread', why: 'the options carry a part the census cannot read', named: false };
  if (literals === 0 && args.length > (helper ? 0 : 1)) {
    const [s, e] = args[args.length - 1];
    if (!notOptions(ctx, s, e)) return { v: 'unread', why: 'the last argument may be the options and the census cannot read it', named: false };
  }
  return { v: 'inherit', why: 'names no env: the child inherits the operator\'s', named: false };
}

export function scanChildEnv(files, pins = [], { spread = 'count', reach = 'count' } = {}) {
  const findings = [];
  const counts = { files: files.length, calls: 0, withEnv: 0, ok: 0, unread: 0, whole: 0, spread: 0, partial: 0, nohome: 0, inherit: 0, operator: 0, exempted: 0 };
  const lists = { unread: [], spread: [], nohome: [], inherit: [], operator: [] };
  for (const { rel, text } of files) {
    if (pins.some((e) => e.rel === rel && e.blob === gitBlobId(text))) { counts.exempted++; continue; }
    const toks = normalize(lex(text));
    const { named, ns } = cpBindings(toks);
    const ctx = { toks, ...bindings(toks) };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (!isId(t) || !isP(toks[i + 1], '(')) continue;
      const prev = toks[i - 1];
      const member = isP(prev, '.') || isP(prev, '?.');
      let isCall = false;
      if (HELPERS.has(t.v)) isCall = !(isId(prev, 'function'));
      else if (!member && named.has(t.v)) isCall = !(isId(prev, 'function'));
      else if (member && SPAWNERS.has(t.v) && isId(toks[i - 2]) && ns.has(toks[i - 2].v)) isCall = true;
      if (!isCall) continue;
      const close = matching(toks, i + 1);
      if (close < 0) continue;
      counts.calls++;
      const r = judgeCall(ctx, t.v, i + 1, close);
      if (r.named) counts.withEnv++;
      counts[r.v]++;
      if (r.v === 'ok') continue;
      const line = `${rel}:${t.ln} ${t.v}() env ${r.why}`;
      if (r.v === 'unread') lists.unread.push(`${rel}:${t.ln} ${t.v}: ${r.why}`);
      else if (r.v === 'whole' || r.v === 'partial' || reach === 'finding' || (r.v === 'spread' && spread === 'finding')) {
        findings.push(`${line} -- ${r.v === 'whole' || r.v === 'inherit' ? 'give the child a sandboxed environment' : 'set HOME, USERPROFILE, TEMP, TMP and TMPDIR to the test\'s own folder'}`);
      } else lists[r.v].push(line);
    }
  }
  return { findings, unreadList: lists.unread, spreadList: lists.spread, noHomeList: lists.nohome, inheritList: lists.inherit, operatorList: lists.operator, ...counts };
}

export function censusChildEnv(files, pins = [], opts = {}) {
  return scanChildEnv(files, pins, opts).findings;
}
