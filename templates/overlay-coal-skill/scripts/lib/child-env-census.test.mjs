// child-env-census.test.mjs -- the canon child-env census against its WITNESS LIST: one leg per vector, each fixture run through scanChildEnv with NO pins.
// Hermetic: the fixtures are strings, written nowhere. Portable: a room that adopts the census by blob id adopts this file with it (and git-env-census.mjs, whose lexer it reads),
// and adds its own pins and its own tree in a test of its own (this file names no path outside scripts/lib/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanChildEnv, censusChildEnv, SANDBOX_KEYS } from './child-env-census.mjs';
import { gitBlobId } from './git-env-census.mjs';

// The fixtures spell the spawners in capitals: the repo's text-level spawn policing (a timeout, an env word) reads raw source and cannot tell a fixture string from a call.
const PAIRS = [['SPAWNSYNC', 'spawnSync'], ['EXECFILESYNC', 'execFileSync'], ['EXECFILE', 'execFile'], ['FORK', 'fork'], ['EXECSYNC', 'execSync'], ['EXEC', 'exec']];
const RESTORE = (t) => PAIRS.reduce((s, [a, b]) => s.split(a + '(').join(b + '('), t);
const scan = (text, pins = [], opts = {}) => scanChildEnv([{ rel: 'fixture.test.mjs', text: RESTORE(text) }], pins, opts);
const IMPORT = "import { spawnSync, execFileSync, execFile, fork } from 'node:child_process';\n";
const FIVE = "HOME: '/d', USERPROFILE: '/d', TEMP: '/d', TMP: '/d', TMPDIR: '/d'";
const WAVES = "import { runWaves } from './lib/wave-run.mjs';\n";

// [name, fixture, expected finding count, a regex the one finding matches]
const REFUSED = [
  ['spawnSync with env: process.env', `${IMPORT}SPAWNSYNC('node', ['x'], { env: process.env });`, /passes process\.env whole/],
  ['execFileSync with env: process.env', `${IMPORT}EXECFILESYNC('node', ['x'], { cwd: d, env: process.env, encoding: 'utf8' });`, /passes process\.env whole/],
  ['fork with env: process.env', `${IMPORT}FORK('x.mjs', [], { env: process.env });`, /passes process\.env whole/],
  ['a member call on the module namespace', "import cp from 'node:child_process';\ncp.SPAWNSYNC('node', [], { env: process.env });", /passes process\.env whole/],
  ['a namespace import', "import * as cp from 'node:child_process';\ncp.EXECFILESYNC('node', [], { env: process.env });", /passes process\.env whole/],
  ['a require of the module', "const cp = require('child_process');\ncp.SPAWNSYNC('node', [], { env: process.env });", /passes process\.env whole/],
  ['a destructured require', "const { spawnSync } = require('node:child_process');\nSPAWNSYNC('node', [], { env: process.env });", /passes process\.env whole/],
  ['a destructured dynamic import', "const { spawnSync } = await import('node:child_process');\nSPAWNSYNC('node', [], { env: process.env });", /passes process\.env whole/],
  ['an imported name under an alias', "import { spawnSync as run } from 'node:child_process';\nrun('node', [], { env: process.env });", /passes process\.env whole/],
  ['the canon helper runWaves, called as a member', "const wave = await import('./wave-run.mjs');\nawait wave.runWaves({ files: ['a'], cwd: d, env: process.env, heapMb: 512 });", /passes process\.env whole/],
  ['the helper runSuite, a room helper, still counted', "runSuite({ repo, tests, env: process.env });", /passes process\.env whole/],
  ['env held in a const', `${IMPORT}const env = process.env;\nSPAWNSYNC('node', [], { env });`, /passes process\.env whole/],
  ['options held in a const', `${IMPORT}const opts = { cwd: d, env: process.env };\nSPAWNSYNC('node', [], opts);`, /passes process\.env whole/],
  ['a helper of the file that returns process.env', `${IMPORT}const childEnv = () => process.env;\nSPAWNSYNC('node', [], { env: childEnv() });`, /passes process\.env whole/],
  ['a function of the file that returns process.env', `${IMPORT}function childEnv() { return process.env; }\nSPAWNSYNC('node', [], { env: childEnv() });`, /passes process\.env whole/],
  ['a bare copy of the environment', `${IMPORT}SPAWNSYNC('node', [], { env: { ...process.env } });`, /passes a copy of process\.env whole/],
  ['HOME and USERPROFILE without TEMP, TMP and TMPDIR', `${IMPORT}SPAWNSYNC('node', [], { env: { PATH: p, HOME: d, USERPROFILE: d } });`, /sets HOME and USERPROFILE but not TEMP, TMP, TMPDIR/],
  ['HOME alone', `${IMPORT}SPAWNSYNC('node', [], { env: { HOME: d } });`, /sets HOME but not TEMP, TMP, TMPDIR/],
  ['HOME, USERPROFILE and TEMP without TMP and TMPDIR', `${IMPORT}SPAWNSYNC('node', [], { env: { HOME: d, USERPROFILE: d, TEMP: d } });`, /but not TMP, TMPDIR/],
  ['a half sandbox in a helper of the file', `${IMPORT}const sandboxEnv = (d) => ({ HOME: d, USERPROFILE: d, TEMP: d });\nSPAWNSYNC('node', [], { env: sandboxEnv(dir) });`, /but not TMP, TMPDIR/],
  ['two spawns, one clean and one not', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE} } });\nSPAWNSYNC('node', [], { env: process.env });`, /passes process\.env whole/],
];
for (const [name, text, re] of REFUSED) {
  test(`child-env census refuses: ${name}`, () => {
    const r = scan(text);
    assert.equal(r.findings.length, 1, `${name}: ${JSON.stringify(r.findings)}`);
    assert.match(r.findings[0], re);
    assert.match(r.findings[0], /^fixture\.test\.mjs:\d+ /, 'a finding names the file and the line');
    assert.ok(r.calls >= 1 && r.withEnv >= 1, 'the spawn was counted');
  });
}

const CLEAN = [
  ['a literal that sets all five', `${IMPORT}SPAWNSYNC('node', [], { env: { PATH: p, ${FIVE} } });`],
  ['a copy of the environment that sets all five', `${IMPORT}SPAWNSYNC('node', [], { env: { ...process.env, ${FIVE} } });`],
  ['no env option at all (counted apart; a finding only when asked)', `${IMPORT}SPAWNSYNC('node', ['x'], { cwd: d });`],
  ['a string and a comment that name the bad form', `${IMPORT}// SPAWNSYNC('node', [], { env: process.env })\nconst s = "SPAWNSYNC('node', [], { env: process.env })";\nSPAWNSYNC('node', [], { env: { ${FIVE} } });`],
  ['a regex exec, not a spawner', "const m = /a/.exec('a');\nfoo.exec('x', { env: process.env });"],
  ['a local function named spawnSync that is not child_process', "function SPAWNSYNC(a, b, c) { return c; }\nSPAWNSYNC('x', [], { env: process.env });"],
  ['an arrow function body that merely mentions the env', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, KEEP: process.env.KEEP } });`],
];
for (const [name, text] of CLEAN) {
  test(`child-env census passes: ${name}`, () => {
    const r = scan(text);
    assert.deepEqual(r.findings, [], name);
    // a clean read must be a READ: the spawn was seen and its env judged ok, so a census that sees nothing cannot pass this leg
    if (/^no env option/.test(name)) assert.ok(r.calls === 1 && r.withEnv === 0, `${name}: counted, no env option`);
    else if (/^(a regex exec|a local function)/.test(name)) assert.equal(r.calls, 0, `${name}: not a spawner`);
    else assert.ok(r.calls >= 1 && r.withEnv >= 1 && r.ok >= 1, `${name}: the spawn was counted and its env judged ok (${JSON.stringify({ c: r.calls, w: r.withEnv, ok: r.ok })})`);
  });
}

test('child-env census: an env it cannot read (an import, a parameter, a reassigned name) is UNREAD: counted and listed, never a finding', () => {
  const imported = scan(`${IMPORT}import { gitEnv } from './git-env.mjs';\nSPAWNSYNC('git', [], { env: gitEnv() });`);
  assert.deepEqual(imported.findings, []); assert.equal(imported.unread, 1); assert.match(imported.unreadList[0], /gitEnv\(\) is not defined in this file/);
  const param = scan(`${IMPORT}export function run(env) { return SPAWNSYNC('node', [], { env }); }`);
  assert.deepEqual(param.findings, []); assert.equal(param.unread, 1);
  const moved = scan(`${IMPORT}let env = { ${FIVE} };\nenv = process.env;\nSPAWNSYNC('node', [], { env });`);
  assert.deepEqual(moved.findings, []); assert.equal(moved.unread, 1, 'a name the file reassigns');});

test('child-env census: a spread of process.env that sets fewer than all five is COUNTED and listed (spreadList), a finding only when asked -- the rule as ruled names whole and partial', () => {
  const text = `${IMPORT}SPAWNSYNC('node', [], { env: { ...process.env, X: '1' } });`;
  const counted = scan(text);
  assert.deepEqual(counted.findings, []); assert.equal(counted.spread, 1); assert.match(counted.spreadList[0], /copies process\.env and does not set HOME, USERPROFILE, TEMP, TMP, TMPDIR/);
  const strict = scan(text, [], { spread: 'finding' });
  assert.equal(strict.findings.length, 1); assert.match(strict.findings[0], /copies process\.env and does not set/);
  assert.equal(censusChildEnv([{ rel: 'a.test.mjs', text: RESTORE(text) }], [], { spread: 'finding' }).length, 1);
});

test('child-env census: a pin { rel, blob, why } exempts a file only while its git blob id is the pinned one; one added byte spends it', () => {
  const text = `${IMPORT}SPAWNSYNC('node', [], { env: process.env });\n`;
  const pin = { rel: 'fixture.test.mjs', blob: gitBlobId(RESTORE(text)), why: 'a witness' }; // the census reads (and hashes) the restored text
  const pinned = scan(text, [pin]);
  assert.deepEqual(pinned.findings, []); assert.equal(pinned.exempted, 1);
  assert.equal(scan(text + '\n', [pin]).findings.length, 1, 'the edited file is read again');
  assert.equal(scan(text, [{ ...pin, rel: 'other.test.mjs' }]).findings.length, 1, 'a pin names its file');
});

test('child-env census: the sandbox keys are the five the rule names', () => {
  assert.deepEqual(SANDBOX_KEYS, ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR']);
});

// ---- 2026-12-03: the census judges what the child GETS. Every way a child can still resolve the operator's home or temp folder is counted, and is a finding when asked ({ reach: 'finding' }).
const asked = (text) => scan(text, [], { reach: 'finding' });
const SB = "import { sandboxEnv } from './lib/sandbox-env.mjs';\n";
const EXPOSED = [
  // the next two were read as clean until 2026-12-03: such a child still resolves the operator's own home and temp folder
  ['a named pick of one variable', `${IMPORT}SPAWNSYNC('node', [], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });`, 'nohome', /copies nothing and does not set HOME/],
  ['a literal that sets none of the five and copies nothing', `${IMPORT}SPAWNSYNC('node', [], { env: { PATH: '/bin', FOO: '1' } });`, 'nohome', /copies nothing and does not set HOME/],
  ['a spawn that names no env', `${IMPORT}SPAWNSYNC('node', ['x'], { cwd: d });`, 'inherit', /names no env/],
  ['a spawn with no options at all', `${IMPORT}EXECFILESYNC('git');`, 'inherit', /names no env/],
  ['a spawn with an argument array and no options', `${IMPORT}SPAWNSYNC('git', ['--version']);`, 'inherit', /names no env/],
  ['the canon helper runWaves with no env', "runWaves({ files: ['a'], cwd: d, heapMb: 1 });", 'inherit', /names no env/],
  ['an env literal that sets no home', `${IMPORT}SPAWNSYNC('node', [], { env: { PATH: p, SystemRoot: s } });`, 'nohome', /copies nothing and does not set HOME, USERPROFILE, TEMP, TMP, TMPDIR/],
  ['an env literal that sets the temp folders and no home', `${IMPORT}SPAWNSYNC('node', [], { env: { TEMP: d, TMP: d, TMPDIR: d } });`, 'nohome', /does not set HOME, USERPROFILE/],
  ['an env literal with every key but USERPROFILE', `${IMPORT}SPAWNSYNC('node', [], { env: { HOME: d, TEMP: d, TMP: d, TMPDIR: d } });`, 'nohome', /does not set USERPROFILE/],
  ['a sandbox key pointed back at the operator', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: process.env.HOME } });`, 'operator', /points HOME back/],
  ['TEMP pointed back at os.tmpdir()', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, TEMP: os.tmpdir() } });`, 'operator', /points TEMP back/],
  ['a copy written after the sandbox keys', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, ...process.env } });`, 'spread', /does not set HOME/],
  ['an env reached through a spread of options the file holds', `const base = { env: { PATH: p } };\nrunWaves({ ...base, files: [] });`, 'nohome', /does not set HOME/],
  ['the innermost of two declarations the use can see', `${IMPORT}const env = { ${FIVE} };\nfunction b() { const env = { PATH: p }; SPAWNSYNC('node', [], { env }); }`, 'nohome', /does not set HOME/],
  ['the declaration the use can see, not another of the same name', `${IMPORT}function a() { const env = { ${FIVE} }; return env; }\nfunction b() { const env = { PATH: p }; SPAWNSYNC('node', [], { env }); }`, 'nohome', /does not set HOME/],
];
for (const [name, text, kind, re] of EXPOSED) {
  test(`child-env census counts, and finds when asked: ${name}`, () => {
    const counted = scan(text);
    assert.deepEqual(counted.findings, [], 'counted by default');
    assert.equal(counted[kind], 1, `${kind}: ${JSON.stringify({ ok: counted.ok, unread: counted.unread, calls: counted.calls })}`);
    const found = asked(text);
    assert.equal(found.findings.length, 1, JSON.stringify(found.findings));
    assert.match(found.findings[0], re);
    assert.match(found.findings[0], /^fixture\.test\.mjs:\d+ /);
  });
}

const WHOLE_SPELLINGS = [
  ['process.env destructured and copied', `${IMPORT}const { env } = process;\nSPAWNSYNC('node', [], { env: { ...env } });`],
  ['process.env destructured under another name', `${IMPORT}const { env: mine } = process;\nSPAWNSYNC('node', [], { env: mine });`],
  ['env imported from node:process', `${IMPORT}import { env } from 'node:process';\nSPAWNSYNC('node', [], { env: { ...env } });`],
  ['process["env"] copied', `${IMPORT}SPAWNSYNC('node', [], { env: { ...process['env'] } });`],
  ['a variable that holds it, declared beside a sandbox of the same name', `${IMPORT}let env = process.env;\nfunction f() { const env = { ${FIVE} }; }\nSPAWNSYNC('node', [], { env });`],
];
for (const [name, text] of WHOLE_SPELLINGS) {
  test(`child-env census refuses every spelling of the whole environment: ${name}`, () => {
    const r = scan(text);
    assert.equal(r.findings.length, 1, `${name}: ${JSON.stringify({ f: r.findings, ok: r.ok, unread: r.unreadList })}`);
    assert.match(r.findings[0], /passes (a copy of )?process\.env whole/);
  });
}

const CANNOT_TELL = [
  ['a helper of the same name from another file', `${IMPORT}import { sandboxEnv } from './other.mjs';\nSPAWNSYNC('node', [], { env: sandboxEnv(d) });`],
  ['a part of the options it cannot read, written after the env', `${IMPORT}const run = (opts) => SPAWNSYNC('node', [], { env: { ${FIVE} }, ...opts });`],
  ['a parameter that hides a sandbox of the same name', `${IMPORT}const env = { ${FIVE} };\nconst run = (env) => SPAWNSYNC('node', [], { env });`],
  ['a last argument that may be the options', `${IMPORT}const run = (o) => SPAWNSYNC('git', ['x'], o);`],
  ['an env that copies nothing and spreads something it cannot read', `${IMPORT}const run = (extra) => SPAWNSYNC('node', [], { env: { PATH: p, ...extra } });`],
];
for (const [name, text] of CANNOT_TELL) {
  test(`child-env census says unread, never ok: ${name}`, () => {
    const r = asked(text);
    assert.deepEqual(r.findings, [], name);
    assert.ok(r.unread === 1 && r.ok === 0, `${name}: ${JSON.stringify({ unread: r.unread, ok: r.ok, inherit: r.inherit, nohome: r.nohome })}`);
  });
}

// ---- every way the first rebuild still answered `ok` (or went silent) for a child that may hold the operator's folders. [name, fixture, verdict, a default finding?, why]
const H = `${IMPORT}`;
const F = `{ ${FIVE} }`;
const TURNED = [
  ['a held object that carries an unreadable part may replace the keys written before it', `${H}const run = (extra) => { const more = { PATH: p, ...extra }; SPAWNSYNC('node', [], { env: { ${FIVE}, ...more } }); };`, 'unread', false, /may replace HOME/],
  ['a helper with a half sandbox on one return and a copy on the other keeps the default finding', `${H}function f(x) { if (x) return { HOME: d }; return { ...process.env, X: 1 }; }\nSPAWNSYNC('node', [], { env: f(1) });`, 'partial', true, /sets HOME but not TEMP/],
  ['the shared helper handed the operator\'s own folder', `${H}${SB}SPAWNSYNC('node', [], { env: sandboxEnv(os.tmpdir()) });`, 'operator', false, /points HOME, USERPROFILE/],
  ['a for-header declaration does not hide the outer one after its loop',`${H}let env = process.env;\nfor (let env = ${F}; false;) {}\nSPAWNSYNC('node', [], { env });`, 'whole', true, /passes process\.env whole/],
  ['HOME pointed at the operator with no temp folder stays a default finding', `${H}SPAWNSYNC('node', [], { env: { HOME: process.env.HOME } });`, 'partial', true, /sets HOME but not TEMP/],
  ['an options helper with two returns, one handing the environment', `${H}function o(x) { if (x) return { env: process.env }; return { env: ${F} }; }\nSPAWNSYNC('node', [], { ...o(1) });`, 'whole', true, /passes process\.env whole/],
  ['a helper return without HOME is kept through the keys written after it', `${H}function childEnv(d, mode) { if (mode === 'home') return { HOME: d }; return { USERPROFILE: d, TEMP: d, TMP: d, TMPDIR: d }; }\nSPAWNSYNC('node', [], { env: { ...childEnv(d, m), USERPROFILE: d, TEMP: d, TMP: d, TMPDIR: d } });`, 'nohome', false, /does not set HOME/],
  ['one branch of a condition is the environment', `${H}SPAWNSYNC('node', [], { env: use ? ${F} : process.env });`, 'whole', true, /passes process\.env whole/],
  ['an unreadable spread after all five keys', `${H}const run = (extra) => SPAWNSYNC('node', [], { env: { ${FIVE}, ...extra } });`, 'unread', false, /may replace HOME/],
  ['an unreadable spread after the shared helper', `${H}${SB}const run = (extra) => SPAWNSYNC('node', [], { env: { ...sandboxEnv(d), ...extra } });`, 'unread', false, /may replace HOME/],
  ['Object.assign with an unreadable last writer', `${H}const sb = (d) => ({ PATH: p, ${FIVE} });\nconst child = (d, extra) => Object.assign(sb(d), extra);\nSPAWNSYNC('node', [], { env: child(dir) });`, 'unread', false, /may replace HOME/],
  ['HOME: undefined after all five takes HOME away', `${H}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: undefined } });`, 'nohome', false, /does not set HOME/],
  ['a temp folder that one branch leaves undefined', `${H}SPAWNSYNC('node', [], { env: { ${FIVE}, TEMP: x ? d : undefined } });`, 'partial', true, /but not TEMP/],
  ['a key whose fallback is the operator\'s own', `${H}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: x || process.env.HOME } });`, 'operator', false, /points HOME back/],
  ['a key held in a name that is the operator\'s home', `${H}const home = os.homedir();\nSPAWNSYNC('node', [], { env: { ${FIVE}, HOME: home } });`, 'operator', false, /points HOME back/],
  ['a computed env key written after the env', `${H}SPAWNSYNC('node', [], { env: ${F}, ['env']: process.env });`, 'whole', true, /passes process\.env whole/],
  ['a computed key of unknown name after all five', `${H}SPAWNSYNC('node', [], { env: { ${FIVE}, [k]: v } });`, 'unread', false, /may replace HOME/],
  ['a helper that can end without returning', `${H}function box(x) { if (x) return ${F}; }\nSPAWNSYNC('node', [], { env: box(1) });`, 'unread', false, /may end without returning/],
  ['a second declarator of one statement', `${H}const env = ${F};\nfunction f() { const a = 1, env = process.env; SPAWNSYNC('node', [], { env }); }`, 'whole', true, /passes process\.env whole/],
  ['an array pattern that hides an outer sandbox', `${H}const env = ${F};\nfunction f(list) { const [env] = list; SPAWNSYNC('node', [], { env }); }`, 'unread', false, /env is not one declaration/],
  ['a method parameter that hides an outer sandbox', `${H}const env = ${F};\nconst o = { run(env) { SPAWNSYNC('node', [], { env }); } };`, 'unread', false, /env is not one declaration/],
  ['a catch name that hides an outer sandbox', `${H}const env = ${F};\ntry { go(); } catch (env) { SPAWNSYNC('node', [], { env }); }`, 'unread', false, /env is not one declaration/],
  ['a sandbox key written on the name afterwards', `${H}const e = ${F};\ne.HOME = h;\nSPAWNSYNC('node', [], { env: e });`, 'unread', false, /may replace HOME/],
  ['a sandbox key deleted from the name', `${H}const e = ${F};\ndelete e.HOME;\nSPAWNSYNC('node', [], { env: e });`, 'unread', false, /may replace HOME/],
  ['the env of held options written afterwards', `${H}const o = { env: ${F} };\no.env = process.env;\nSPAWNSYNC('node', [], o);`, 'unread', false, /may replace/],
  ['execFile with options it cannot read before the callback', `${H}const run = (opts) => EXECFILE('f', [], opts, () => {});`, 'unread', false, /may be the options/],
  ['an argument that is the options or a callback', `${H}EXECFILE('n', [], flag ? { env: process.env } : () => {});`, 'whole', true, /passes process\.env whole/],
  ['a temp folder one branch leaves undefined and the other points at the operator', `${H}SPAWNSYNC('node', [], { env: { ${FIVE}, TEMP: flag ? undefined : os.tmpdir() } });`, 'partial', true, /but not TEMP/],
  ['the whole environment stays a default finding when an unreadable options part follows', `${H}const run = (opts) => SPAWNSYNC('node', [], { env: process.env, ...opts });`, 'whole', true, /passes process\.env whole/],
  ['a copy with one key written later on the name stays a default finding', `${H}const e = { ...process.env };\ne.HOME = h;\nSPAWNSYNC('node', [], { env: e });`, 'whole', true, /copy of process\.env whole/],
];
for (const [name, text, kind, byDefault, re] of TURNED) {
  test(`child-env census never reads as sandboxed: ${name}`, () => {
    const plain = scan(text);
    const full = asked(text);
    assert.equal(full.ok, 0, name);
    assert.equal(plain[kind], 1, `${kind}: ${JSON.stringify({ f: plain.findings, u: plain.unreadList, ok: plain.ok, nohome: plain.nohome, inherit: plain.inherit, operator: plain.operator, partial: plain.partial, whole: plain.whole, spread: plain.spread })}`);
    assert.equal(plain.findings.length, byDefault ? 1 : 0, `default findings: ${JSON.stringify(plain.findings)}`);
    // the message lands in the list its verdict names, and the other list stays empty
    const [said, quiet] = kind === 'unread' ? [full.unreadList, full.findings] : [full.findings, full.unreadList];
    assert.match(said.join('\n'), re);
    assert.deepEqual(quiet, [], name);
  });
}

// THE CLOSED SET: the only shapes that read `ok`, one row each. Anything else is `unread` at best (the table under it).
const FIVE_S = "HOME: '/s', USERPROFILE: '/s', TEMP: '/s', TMP: '/s', TMPDIR: '/s'";
const SHORT = 'HOME, USERPROFILE, TEMP, TMP, TMPDIR';
const CLOSED = [
  ['the keys in a literal at the call', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE} } });`],
  ['the keys after a copy of the environment', `${IMPORT}SPAWNSYNC('node', [], { env: { ...process.env, ${FIVE} } });`],
  ['the keys after a spread nothing can read, with other members before and after them', `${IMPORT}const run = (extra) => SPAWNSYNC('node', [], { env: { ...extra, PATH: p, ${FIVE}, CI: '1' } });`],
  ['the keys written twice, the last write after the spread', `${IMPORT}const run = (extra) => SPAWNSYNC('node', [], { env: { ${FIVE}, ...extra, ${FIVE} } });`],
  ['string folders', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE_S} } });`],
  ['shorthand keys, each a name the file made', `${IMPORT}const HOME = '/s', USERPROFILE = '/s', TEMP = '/s', TMP = '/s', TMPDIR = '/s';\nSPAWNSYNC('node', [], { env: { ${SHORT} } });`],
  ['options with other members around the env', `${IMPORT}const run = (o) => SPAWNSYNC('node', [], { ...o, cwd: d, env: { ${FIVE} }, encoding: 'utf8' });`],
  ['options as the second argument', `${IMPORT}EXECFILESYNC('git', { env: { ${FIVE} } });`],
  ['an inline callback after the options', `${IMPORT}EXECFILE('git', ['x'], { env: { ${FIVE} } }, (err) => done(err));`],
  ['a canon helper whose options are a literal at the call', `${WAVES}runWaves({ files: [], env: { ${FIVE} } });`],
  ['the shared helper at the call', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: sandboxEnv('/d', { X: '1' }) });`],
  ['the shared helper under another name, from a folder outside scripts', `${IMPORT}import { sandboxEnv as box } from '../../scripts/lib/sandbox-env.mjs';\nSPAWNSYNC('node', [], { env: box('/d') });`],
  ['the shared helper handed an extra it cannot read: its keys come after it', `${IMPORT}${SB}const run = (extra) => SPAWNSYNC('node', [], { env: sandboxEnv('/d', extra) });`],
  ['the shared helper handed an extra that names a key: it cannot win', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: sandboxEnv('/d', { HOME: process.env.HOME }) });`],
];
for (const [name, text] of CLOSED) {
  test(`child-env census reads as sandboxed, a shape of the closed set: ${name}`, () => {
    const r = asked(text);
    assert.deepEqual(r.findings, [], name);
    assert.ok(r.calls === 1 && r.withEnv === 1 && r.ok === 1, `${name}: ${JSON.stringify({ calls: r.calls, withEnv: r.withEnv, ok: r.ok, unread: r.unreadList })}`);
  });
}

// One step outside the closed set: `unread`, whatever it would do at run time. A census that widens the set by any one of these turns the row red.
const OUTSIDE = [
  ['a function of the file that builds on a copy and sets all five', `${IMPORT}function childEnv(d) { return { ...process.env, ${FIVE} }; }\nSPAWNSYNC('node', [], { env: childEnv(dir) });`],
  ['the keys in a literal held in a name', `${IMPORT}const e = { ${FIVE} };\nSPAWNSYNC('node', [], { env: e });`],
  ['a shorthand env', `${IMPORT}const env = { ${FIVE} };\nSPAWNSYNC('node', [], { env });`],
  ['the shared helper\'s answer held in a name', `${IMPORT}${SB}const e = sandboxEnv(d);\nSPAWNSYNC('node', [], { env: e });`],
  ['a helper of the file', `${IMPORT}const box = (d) => ({ ${FIVE} });\nSPAWNSYNC('node', [], { env: box(d) });`],
  ['a literal that takes the keys from a spread', `${IMPORT}const sb = { ${FIVE} };\nSPAWNSYNC('node', [], { env: { ...sb, X: '1' } });`],
  ['a literal that spreads the shared helper', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: { ...sandboxEnv(d), X: '1' } });`],
  ['a choice between two sandboxes', `${IMPORT}SPAWNSYNC('node', [], { env: x ? { ${FIVE} } : { ${FIVE} } });`],
  ['options held in a name', `${IMPORT}const o = { env: { ${FIVE} } };\nSPAWNSYNC('node', [], o);`],
  ['options spread from a name', `${WAVES}const base = { files: [], env: { ${FIVE} } };\nrunWaves({ ...base });`],
  ['a computed key after the env', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE} }, ['cwd']: d });`],
  ['a spread of what a helper returns after the env', `${WAVES}const limits = () => ({ heapMb: 1 });\nrunWaves({ files: [], env: { ${FIVE} }, ...limits() });`],
  ['a spread of an unknown name after the keys, held empty', `${IMPORT}const none = {};\nSPAWNSYNC('node', [], { env: { ${FIVE}, ...none } });`],
  ['a computed key of another name after the keys', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, ['X']: y } });`],
  ['a method after the keys', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, toString() { return ''; } } });`],
  ['Object.assign over a literal', `${IMPORT}SPAWNSYNC('node', [], { env: Object.assign({}, { ${FIVE} }) });`],
  ['a key whose value is a member', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: box.dir } });`],
  ['a key whose value is a call', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: path.join(d, 'h') } });`],
  ['a key whose value is an empty string', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: '' } });`],
  ['a key whose value is null', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, HOME: null } });`],
  ['an argument array held in a name before the options', `${IMPORT}const run = (args) => SPAWNSYNC('node', args, { env: { ${FIVE} } });`],
  ['a spread among the arguments', `${IMPORT}const run = (c) => SPAWNSYNC(...c, { env: { ${FIVE} } });`],
  ['a callback held in a name after the options', `${IMPORT}const run = (cb) => EXECFILE('git', [], { env: { ${FIVE} } }, cb);`],
  ['the shared helper handed a folder that is an expression', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: sandboxEnv(box.dir) });`],
  ['the shared helper handed nothing but a spread', `${IMPORT}${SB}const run = (a) => SPAWNSYNC('node', [], { env: sandboxEnv(...a) });`],
  ['the shared helper\'s name bound a second time', `${IMPORT}${SB}function run(sandboxEnv) { SPAWNSYNC('node', [], { env: sandboxEnv(d) }); }`],
  ['the shared helper\'s name written again', `${IMPORT}import { sandboxEnv as box } from './lib/sandbox-env.mjs';\nif (x) { var box = other; }\nSPAWNSYNC('node', [], { env: box(d) });`],
  ['a helper of the same name from another file', `${IMPORT}import { sandboxEnv } from './other.mjs';\nSPAWNSYNC('node', [], { env: sandboxEnv(d) });`],
  // the spellings the patrol found reading `ok`
  ['a var inside a block of a function hides the outer sandbox', `${IMPORT}const env = { ${FIVE} };\nfunction f() { if (go) { var env = process.env; } SPAWNSYNC('node', [], { env }); }`],
  ['a falsy operand as a key\'s value', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, TEMP: dir && dir.temp } });`],
  ['a return followed by a line break', `${IMPORT}${SB}function f() {\n  return\n  sandboxEnv(d);\n}\nSPAWNSYNC('node', [], { env: f() });`],
  ['a reassigned destructured alias of the environment', `${IMPORT}let { env } = process;\nenv = { ${FIVE} };\nSPAWNSYNC('node', [], { env });`],
  ['a delete on the name after a copy was taken', `${IMPORT}const e = { ${FIVE} };\nconst copy = { ...e };\ndelete e.HOME;\nSPAWNSYNC('node', [], { env: copy });`],
];
for (const [name, text] of OUTSIDE) {
  test(`child-env census says unread outside the closed set: ${name}`, () => {
    const r = asked(text);
    assert.deepEqual(r.findings, [], name);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1, `${name}: ${JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unread, inherit: r.inherit, nohome: r.nohome })}`);
  });
}

// ---- 2026-12-04: the signature a call is read by, the spelling of a key, the identity of a helper. [name, fixture, verdict, spawner calls, default findings]
const CP_ALL = "import { spawn, spawnSync, execFile, execFileSync, fork, exec, execSync } from 'node:child_process';\n";
const SIGNED = [
  // exec and execSync take their options SECOND, read by the IMPORTED name: an array there is the options Node reads, and it names no env
  ['execSync with an array where its options are', `${CP_ALL}EXECSYNC('x', [], { env: { ${FIVE} } });`, 'inherit', 1, 0],
  ['execSync imported under the name of a spawner', `import { execSync as spawnSync } from 'node:child_process';\nSPAWNSYNC('x', [], { env: { ${FIVE} } });`, 'inherit', 1, 0],
  ['exec destructured under another name', `const { exec: run } = require('node:child_process');\nrun('x', [], { env: { ${FIVE} } });`, 'inherit', 1, 0],
  ['execSync as a member of the namespace', `import cp from 'node:child_process';\ncp.EXECSYNC('x', [], { env: { ${FIVE} } });`, 'inherit', 1, 0],
  ['control: execSync with its options second', `${CP_ALL}EXECSYNC('x', { env: { ${FIVE} } });`, 'ok', 1, 0],
  ['control: exec with its options second and a callback', `${CP_ALL}EXEC('x', { env: { ${FIVE} } }, (e) => done(e));`, 'ok', 1, 0],
  // a string key written with an escape is a key the census does not read: it may be `env`, or one of the five
  ['an escaped env key after the env', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE} }, 'e\\x6ev': process.env });`, 'unread', 1, 0],
  ['an escaped temp key after the five', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, 'T\\x45MP': process.env.TEMP } });`, 'unread', 1, 0],
  ['an escaped profile key after the five', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE}, 'USERPR\\x4fFILE': process.env.USERPROFILE } });`, 'unread', 1, 0],
  ['control: an escaped key before the env, which the env then wins over', `${IMPORT}SPAWNSYNC('node', [], { 'e\\x6ev': process.env, env: { ${FIVE} } });`, 'ok', 1, 0],
  // a helper reads sandboxed only as the canon's own: runWaves, imported by that name from a lib/wave-run.mjs
  ['a function of the file under a helper name', `${IMPORT}function runSuite(o) { return SPAWNSYNC('node', ['-e', '']); }\nrunSuite({ env: { ${FIVE} } });`, 'unread', 2, 0, 1],
  ['the canon helper name from another module', `import { runWaves } from './my-runner.mjs';\nawait runWaves({ env: { ${FIVE} } });`, 'unread', 1, 0],
  ['a helper name called as a member', `tool.runSuite({ env: { ${FIVE} } });`, 'unread', 1, 0],
  ['the canon helper as a member of its module', `const wave = await import('./lib/wave-run.mjs');\nawait wave.runWaves({ env: { ${FIVE} } });`, 'unread', 1, 0],
  ['runSuite, which the canon module does not export', `import { runSuite } from './lib/wave-run.mjs';\nrunSuite({ env: { ${FIVE} } });`, 'unread', 1, 0],
  ['the canon helper name bound by a default import', `import runWaves from './lib/wave-run.mjs';\nrunWaves({ env: { ${FIVE} } });`, 'unread', 1, 0],
  ['the canon helper name bound a second time', `${WAVES}function f(runWaves) { runWaves({ env: { ${FIVE} } }); }`, 'unread', 1, 0],
  ['control: the canon helper imported by name', `${WAVES}runWaves({ files: [], env: { ${FIVE} } });`, 'ok', 1, 0],
  // the shared helper is bound by a named import only
  ['the shared helper name bound by a default import', `${IMPORT}import sandboxEnv from './lib/sandbox-env.mjs';\nSPAWNSYNC('node', [], { env: sandboxEnv(d) });`, 'unread', 1, 0],
  ['the shared helper name bound to the whole module', `${IMPORT}import * as sandboxEnv from './lib/sandbox-env.mjs';\nSPAWNSYNC('node', [], { env: sandboxEnv(d) });`, 'unread', 1, 0],
  ['control: the shared helper named beside a default import', `${IMPORT}import box, { sandboxEnv } from './lib/sandbox-env.mjs';\nSPAWNSYNC('node', [], { env: sandboxEnv('/d') });`, 'ok', 1, 0],
  // the word for a call Node refuses, for two option objects, and for spread arguments
  ['two arrays before the options, which Node refuses', `${IMPORT}SPAWNSYNC('x', [], [], { env: { ${FIVE} } });`, 'unread', 1, 0],
  ['two option objects, the first sandboxed: Node reads it, and the call is no closed shape', `${IMPORT}SPAWNSYNC('x', { env: { ${FIVE} } }, { env: process.env });`, 'unread', 1, 0],
  ['two option objects, the first handing the environment over', `${IMPORT}SPAWNSYNC('x', { env: process.env }, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['every argument spread', `${IMPORT}const run = (a) => SPAWNSYNC(...a);`, 'unread', 1, 0],
  ['a spread before options that name no env', `${IMPORT}const run = (a) => EXECFILESYNC(...a, { cwd: d });`, 'unread', 1, 0],
  ['control: options that hand the environment over after a spread stay a finding', `${IMPORT}const run = (a) => SPAWNSYNC(...a, { env: process.env });`, 'whole', 1, 1],
  ['control: a spread after the options does not move them', `${IMPORT}const run = (a) => SPAWNSYNC('x', [], { cwd: d }, ...a);`, 'inherit', 1, 0],
];
// ---- 2026-12-04, the last round: every name the closed set rests on is proven where the file binds it, and a finding in hand is never given up.
const CALL = `SPAWNSYNC('x', [], { env: { ${FIVE} } });`;
const MEMBER = `cp.${CALL}`;
const REQ = "const cp = require('node:child_process');\n";
const NSP = "import * as cp from 'node:child_process';\n";
const box = (spec) => `${IMPORT}import { sandboxEnv } from '${spec}';\nSPAWNSYNC('node', [], { env: sandboxEnv('/d') });`;
const wave = (spec) => `import { runWaves } from '${spec}';\nrunWaves({ files: [], env: { ${FIVE} } });`;
const HELD = `const o = { env: process.env };\n`;
// 2026-12-04: the calls figure of a row below is every call the census counted: the spawner calls it judged and every mention of child_process or of a name bound to it that it could not account for
SIGNED.push(
  // the spawner's name, and the namespace's, is bound once, by the import or require of child_process, and nothing else can bind it
  ['a parameter under the spawner name', `${IMPORT}function go(spawnSync) { return ${CALL} }`, 'unread', 2, 0],
  ['a local const under the spawner name holding execSync', `${CP_ALL}function go() { const spawnSync = execSync; return ${CALL} }`, 'unread', 3, 0],
  ['one name bound to two spawners, execSync first (read as each: the execSync reading names no env, and its word is the worst)', "import { execSync as run } from 'node:child_process';\nfunction go() { const { spawnSync: run } = require('node:child_process'); }\nrun('x', [], { env: { " + FIVE + ' } });', 'inherit', 1, 0],
  ['one name bound to two spawners, spawnSync first', "import { spawnSync as run } from 'node:child_process';\nfunction go() { const { execSync: run } = require('node:child_process'); }\nrun('x', { env: { " + FIVE + ' } });', 'unread', 1, 0],
  ['a parameter under the namespace name', `${REQ}function go(cp) { ${MEMBER} }`, 'unread', 2, 0],
  ['a catch name under the spawner name', `${IMPORT}try { go(); } catch (spawnSync) { ${CALL} }`, 'unread', 2, 0],
  ['a function of the file under the spawner name', `const { spawnSync } = require('node:child_process');\nfunction go() { function SPAWNSYNC(a) { return a; } return ${CALL} }`, 'unread', 2, 0],
  ['the spawner name written again', `let { spawnSync, execSync } = require('node:child_process');\nspawnSync = execSync;\n${CALL}`, 'unread', 3, 0],
  ['the spawner name written by a destructuring', `let { spawnSync, execSync } = require('node:child_process');\n[spawnSync] = [execSync];\n${CALL}`, 'unread', 3, 0],
  ['a member of the namespace written', `${REQ}cp.spawnSync = cp.execSync;\n${MEMBER}`, 'unread', 3, 0],
  ['a member of the namespace written by a destructuring', `${REQ}[cp.spawnSync] = [cp.execSync];\n${MEMBER}`, 'unread', 3, 0],
  ['the namespace handed to something that may rewrite it', `${REQ}Object.defineProperty(cp, 'spawnSync', d);\n${MEMBER}`, 'unread', 2, 0],
  ['a class under the namespace name', `${NSP}{ class cp {}\n${MEMBER} }`, 'unread', 2, 0],
  ['a parameter of a computed method under the spawner name', `${IMPORT}const o = { [k](spawnSync) { return ${CALL} } };`, 'unread', 2, 0],
  ['a require handed through another function', `const cp = wrap(require('node:child_process'));\n${MEMBER}`, 'unread', 2, 0],
  ['a member of what require returns, bound as the namespace', `const cp = require('node:child_process').promises;\n${MEMBER}`, 'unread', 2, 0],
  ['a name a re-export left beside an import of another module', `import cp from './x.mjs';\nexport { spawnSync } from 'node:child_process';\n${MEMBER}`, 'unread', 3, 0],
  ['the namespace name as a property of another object', `${REQ}const a = { cp: other };\na.${MEMBER}`, 'unread', 1, 0],
  ['control: a namespace required, with another of its members called', `${REQ}cp.on?.(1);\n${MEMBER}`, 'ok', 2, 0],
  ['control: a namespace imported dynamically', `const cp = await import('node:child_process');\n${MEMBER}`, 'ok', 1, 0],
  ['control: a namespace imported whole', `${NSP}${MEMBER}`, 'ok', 1, 0],
  ['control: a spawner required under another name', "const { spawnSync: run } = require('node:child_process');\nrun('x', [], { env: { " + FIVE + ' } });', 'ok', 1, 0],
  ['control: the spawner name as a key and as a property of other objects', `${IMPORT}const labels = { spawnSync: 1 };\nuse(labels.spawnSync);\n${CALL}`, 'ok', 1, 0],
  // a helper's module is named by a relative path that ends in the file name, with no query, no fragment and no scheme
  ['the shared helper from a specifier with a query', box('./evil.mjs?/lib/sandbox-env.mjs'), 'unread', 1, 0],
  ['the shared helper from a specifier with a fragment', box('./evil.mjs#/lib/sandbox-env.mjs'), 'unread', 1, 0],
  ['the shared helper from a data URL that ends in the path', box('data:text/javascript,export const sandboxEnv = () => process.env;///lib/sandbox-env.mjs'), 'unread', 1, 0],
  ['the shared helper from a specifier that writes the query as an escape', box('./evil.mjs\\x3f/lib/sandbox-env.mjs'), 'unread', 1, 0],
  ['the shared helper from a bare specifier', box('lib/sandbox-env.mjs'), 'unread', 1, 0],
  ['the canon helper runWaves from a specifier with a query', wave('./evil.mjs?/lib/wave-run.mjs'), 'unread', 1, 0],
  ['control: the shared helper from a parent folder', box('../lib/sandbox-env.mjs'), 'ok', 1, 0],
  ['control: the canon helper from a path two folders up', wave('../../scripts/lib/wave-run.mjs'), 'ok', 1, 0],
  // behind a spread the options of exec and execSync are read wherever they stand, to find
  ['execSync, a spread where its options would stand, then options that hand the environment over', `${CP_ALL}EXECSYNC('x', ...[], { env: process.env });`, 'whole', 1, 1],
  ['control: execSync, a spread then options with the five', `${CP_ALL}const run = (a) => EXECSYNC('x', ...a, { env: { ${FIVE} } });`, 'unread', 1, 0],
  // of two arguments that can be the options only the first is read, held in a name too
  ['options held in a name, then another object Node ignores', `${IMPORT}${HELD}SPAWNSYNC('x', o, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['the mirror: sandboxed options held in a name, then an ignored object that hands the environment over', `${IMPORT}const o = { env: { ${FIVE} } };\nSPAWNSYNC('x', o, { env: process.env });`, 'unread', 1, 0],
  ['a name holding the environment where the array goes: Node takes it as the options', `${IMPORT}const held = process.env;\nSPAWNSYNC('x', held, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['the environment itself where the array goes', `${IMPORT}SPAWNSYNC('x', process.env, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['options that may hand the environment over, then another object', `${IMPORT}const o = c ? { env: process.env } : null;\nSPAWNSYNC('x', o, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['options behind &&: a falsy left leaves the later argument to be read', `${IMPORT}const o = c && { env: { ${FIVE} } };\nSPAWNSYNC('x', o, { env: process.env });`, 'whole', 1, 1],
  ['sandboxed options a helper of the file returns, then an ignored object', `${IMPORT}const o = () => ({ env: { ${FIVE} } });\nSPAWNSYNC('x', o(), { env: process.env });`, 'unread', 1, 0],
  ['options a helper may end without returning: the later argument is read', `${IMPORT}function o() { if (c) return { env: { ${FIVE} } }; }\nSPAWNSYNC('x', o(), { env: process.env });`, 'whole', 1, 1],
  ['options named by a choice with their own name: the walk ends', `${IMPORT}const o = c ? o : { env: { ${FIVE} } };\nSPAWNSYNC('x', o, { env: process.env });`, 'whole', 1, 1],
  ['a namespace member read without calling it', `${REQ}const keep = cp.spawnSync;\n${MEMBER}`, 'unread', 2, 0],
  ['a destructured require handed through another function', `const { spawnSync } = wrap(require('node:child_process'));\n${CALL}`, 'unread', 2, 0],
  ['control: the spawner imported under an alias and under its own name', `import { spawnSync as other, spawnSync } from 'node:child_process';\n${CALL}`, 'ok', 1, 0],
  ['control: execSync, a spread after its options place moves nothing', `${CP_ALL}const run = (o, a) => EXECSYNC('x', o, ...a, { env: process.env });`, 'unread', 1, 0],
  ['an alias of the environment where the array goes', `${IMPORT}const { env: held } = process;\nSPAWNSYNC('x', held, { env: { ${FIVE} } });`, 'whole', 1, 1],
  ['options that may name only a home, then another object', `${IMPORT}const o = c ? { env: { HOME: d } } : null;\nSPAWNSYNC('x', o, { env: { ${FIVE} } });`, 'partial', 1, 1],
  ['control: a name holding an array, then the options', `${IMPORT}const a = ['-v'];\nSPAWNSYNC('x', a, { env: { ${FIVE} } });`, 'unread', 1, 0],
);
// a row's own count of spawns that name no env (an `inherit`): 1 on an `inherit` row, 0 elsewhere unless the row says so, and never read back from the census it checks
for (const [name, text, verdict, calls, byDefault, inherit = verdict === 'inherit' ? 1 : 0] of SIGNED) {
  test(`child-env census, by signature, spelling and identity: ${name}`, () => {
    const r = scan(text);
    const said = JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, inherit: r.inherit, whole: r.whole, findings: r.findings });
    assert.equal(r.calls, calls, said);
    assert.equal(r.ok, verdict === 'ok' ? 1 : 0, said);
    assert.equal(r.inherit, inherit, said);
    assert.equal(r[verdict], verdict === 'unread' ? calls - inherit : 1, said); // every call and every mention the census could not account for reads unread, but for a spawn that names no env
    assert.equal(r.findings.length, byDefault, said);
  });
}

// ---- 2026-12-04: the last two sides of `ok` are read by polarity too. THE MODULE SIDE: every mention of child_process, or of a name bound to it, that is not a call
// the census judged is counted `unread` (a call and a list of shapes were never a way to end: ten ordinary spellings read 0 calls). THE VALUE SIDE: a folder name is `ok` only when the file
// shows the folder is one it made.
const TEN_BOUND = [
  // the two the census bound wrongly: they are judged now, and the whole environment is a finding
  ['a spawner taken as a property of the require', "const run = require('node:child_process').spawnSync;\nrun('node', [], { env: process.env });"],
  ['a default import written beside braces', "import cp, { exec } from 'node:child_process';\ncp.SPAWNSYNC('node', [], { env: process.env });"],
];
for (const [name, text] of TEN_BOUND) {
  test(`child-env census, 2.D, bound now and judged: ${name}`, () => {
    const r = scan(text);
    assert.ok(r.calls === 1 && r.whole === 1 && r.findings.length === 1, JSON.stringify({ calls: r.calls, whole: r.whole, unread: r.unreadList, findings: r.findings }));
    assert.match(r.findings[0], /passes process\.env whole/);
  });
}
const TEN_MENTIONED = [
  ['the spawner called through .call', `${IMPORT}spawnSync.call(null, 'node', [], { env: process.env });`],
  ['the spawner handed to Reflect.apply', `${IMPORT}Reflect.apply(spawnSync, null, ['node', [], { env: process.env }]);`],
  ['a member of the namespace written as a string', "import cp from 'node:child_process';\ncp['spawnSync']('node', [], { env: process.env });"],
  ['the spawner destructured from the namespace', "import cp from 'node:child_process';\nconst { spawnSync } = cp;\nSPAWNSYNC('node', [], { env: process.env });"],
  ['the spawner called with an optional call', `${IMPORT}spawnSync?.('node', [], { env: process.env });`],
  ['the module taken by getBuiltinModule', "process.getBuiltinModule('node:child_process').SPAWNSYNC('node', [], { env: process.env });"],
  ['the module taken by createRequire', "import { createRequire } from 'node:module';\ncreateRequire(import.meta.url)('node:child_process').SPAWNSYNC('node', [], { env: process.env });"],
  ['the module imported as default inside braces', "import { default as cp } from 'node:child_process';\ncp.SPAWNSYNC('node', [], { env: process.env });"],
  ['the module re-exported', "export { spawnSync } from 'node:child_process';"],
  ['a rest of the destructured require', "const { spawnSync, ...rest } = require('node:child_process');\nrest.SPAWNSYNC('node', [], { env: process.env });"],
];
for (const [name, text] of TEN_MENTIONED) {
  test(`child-env census, 2.D, a mention it does not judge is counted unread: ${name}`, () => {
    const r = scan(text);
    assert.ok(r.calls >= 1 && r.unread >= 1 && r.ok === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
    assert.match(r.unreadList.join('\n'), /child_process/, 'the list says what it could not account for');
  });
}
const NO_EXTRA = [
  ['control: a call the census judged, written as every call is', `${IMPORT}SPAWNSYNC('node', [], { env: { ${FIVE} } });`],
  ['control: a named import of something that is no spawner', "import { spawnSync, ChildProcess } from 'node:child_process';\nSPAWNSYNC('node', [], { env: { " + FIVE + ' } });'],
  ['control: the namespace and a spawner named in one statement', "import cp, { spawnSync } from 'node:child_process';\ncp.SPAWNSYNC('node', [], { env: { " + FIVE + ' } });\nSPAWNSYNC(\'node\', [], { env: { ' + FIVE + ' } });'],
  ['control: a property and a key spelled like the spawner', `${IMPORT}const labels = { spawnSync: 1 };\nuse(labels.spawnSync, a.spawnSync);\nSPAWNSYNC('node', [], { env: { ${FIVE} } });`],
];
for (const [name, text] of NO_EXTRA) {
  test(`child-env census, 2.D: ${name}`, () => {
    const r = scan(text);
    assert.ok(r.unread === 0 && r.ok === r.calls && r.calls >= 1, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList }));
  });
}

// 2.M: a folder name the file did not make is `unread`, whatever it holds at run time. [name, fixture]
const FS_BOX = "import fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\n";
const KEYS = (v) => `HOME: ${v}, USERPROFILE: ${v}, TEMP: ${v}, TMP: ${v}, TMPDIR: ${v}`;
const NOT_MADE = [
  ['a name that holds an alias of the environment, then a member of it', `${IMPORT}const parent = process.env;\nconst home = parent.USERPROFILE;\nSPAWNSYNC('node', [], { env: { ${KEYS('home')} } });`],
  ['a name destructured from the environment, shorthand', `${IMPORT}const { USERPROFILE } = process.env;\nSPAWNSYNC('node', [], { env: { HOME: USERPROFILE, USERPROFILE, TEMP: USERPROFILE, TMP: USERPROFILE, TMPDIR: USERPROFILE } });`],
  ['a name destructured from the environment under another name', `${IMPORT}const { TEMP: tmp } = process.env;\nSPAWNSYNC('node', [], { env: { ${KEYS('tmp')} } });`],
  ['a parameter', `${IMPORT}function run(d) { return SPAWNSYNC('node', [], { env: { ${KEYS('d')} } }); }`],
  ['a name written by no declaration of the file', `${IMPORT}SPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a name destructured from an object', `${IMPORT}const { dir } = w;\nSPAWNSYNC('node', [], { env: { ${KEYS('dir')} } });`],
  ['a name that holds the result of a helper of the file', `${IMPORT}const d = scratch();\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['the shared helper handed a name destructured from the environment', `${IMPORT}${SB}const { USERPROFILE: home } = process.env;\nSPAWNSYNC('node', [], { env: sandboxEnv(home) });`],
  ['the shared helper handed a parameter', `${IMPORT}${SB}const run = (d) => SPAWNSYNC('node', [], { env: sandboxEnv(d) });`],
  ['a made folder, reassigned', `${IMPORT}${FS_BOX}let d = fs.mkdtempSync('x-');\nd = process.env.HOME;\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['mkdtempSync written with no import of it', `${IMPORT}const d = mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['mkdtempSync of an object that is not the fs module', `${IMPORT}const fs = { mkdtempSync: () => process.env.HOME };\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a join that climbs out of the made folder', `${IMPORT}${FS_BOX}const d = path.join(fs.mkdtempSync('x-'), '..');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a join of a name the file did not make', `${IMPORT}${FS_BOX}const d = path.join(base, 'x');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['the operator\'s temp folder, joined', `${IMPORT}${FS_BOX}const d = path.join(os.tmpdir(), 'x');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a made folder named twice, the second not made', `${IMPORT}${FS_BOX}function a() { const d = fs.mkdtempSync('x-'); }\nfunction b() { const d = other(); SPAWNSYNC('node', [], { env: { ${KEYS('d')} } }); }`],
];
for (const [name, text] of NOT_MADE) {
  test(`child-env census, 2.M, a folder the file did not make reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings, operator: r.operator }));
  });
}
const MADE = [
  ['mkdtempSync of a join under the operator\'s temp folder, imported by name', `${IMPORT}import { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nconst d = mkdtempSync(join(tmpdir(), 'x-'));\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['fs.mkdtempSync of the default import', `${IMPORT}${FS_BOX}const d = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a made folder through realpathSync.native and a join of strings', `${IMPORT}${FS_BOX}const d = fs.realpathSync.native(fs.mkdtempSync('x-'));\nconst t = path.join(d, 'tmp', 'x');\nSPAWNSYNC('node', [], { env: { HOME: d, USERPROFILE: d, TEMP: t, TMP: t, TMPDIR: t } });`],
  ['a made folder, fs required', `${IMPORT}const fs = require('node:fs');\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['the shared helper handed a made folder', `${IMPORT}${SB}${FS_BOX}const d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: sandboxEnv(d) });`],
  ['a made folder held in a second name', `${IMPORT}${FS_BOX}const made = fs.mkdtempSync('x-');\nconst d = made;\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a string folder held in a name', `${IMPORT}const d = '/s';\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
];
for (const [name, text] of MADE) {
  test(`child-env census, 2.M, a folder the file made reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 2.N, the row the auditor's mutant M4 survived: a destructured parameter under the spawner name is no binding of the module. 2.P: two follower shapes that are lost findings and never `ok`.
const NEVER_OK = [
  ['2.N a destructured parameter under the spawner name', `${IMPORT}function go({ spawnSync }) { return ${CALL} }`],
  ['2.P a named function expression of the same name', `${IMPORT}const go = function SPAWNSYNC(a) { return a; };\n${CALL}`],
  ['2.P options in one branch, then a third object', `${IMPORT}const run = (c) => SPAWNSYNC('x', c ? { env: { ${FIVE} } } : [], { env: process.env });`],
];
for (const [name, text] of NEVER_OK) {
  test(`child-env census, never ok: ${name}`, () => {
    const r = scan(text);
    assert.ok(r.ok === 0 && r.calls >= 1, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 2.O: one name bound to two spawners is read by each signature, and the worst word is the call's. 2.Q: the environment standing where the options go is no `env` the call names.
test('child-env census, 2.O: one name bound to two spawners, called with the environment, is a finding whichever binding comes first', () => {
  for (const [first, second] of [['spawnSync', 'execSync'], ['execSync', 'spawnSync']]) {
    const text = `import { ${first} as run } from 'node:child_process';\nfunction go() { const { ${second}: run } = require('node:child_process'); run('x', [], { env: process.env }); }`;
    const r = scan(text);
    assert.equal(r.findings.length, 1, `${first} then ${second}: ${JSON.stringify({ unread: r.unreadList, inherit: r.inherit, findings: r.findings })}`);
    assert.match(r.findings[0], /passes process\.env whole/);
    assert.equal(r.calls, 1);
  }
});
test('child-env census, 2.Q: the environment where the options go is a finding, and counts as naming no env', () => {
  const r = scan(`${IMPORT}SPAWNSYNC('node', process.env);`);
  assert.equal(r.findings.length, 1); assert.equal(r.whole, 1);
  assert.equal(r.withEnv, 0, 'a call that hands the environment where the options go names no env of its own');
  assert.equal(scan(`${IMPORT}SPAWNSYNC('node', [], { env: process.env });`).withEnv, 1, 'control: an env written in the options is named');
});

// Rows the mutants of the made-folder reading asked for: the module it comes from is proven, not named, and what wraps a folder keeps it inside.
const NOT_MADE_TOO = [
  ['fs rebound by a parameter', `${IMPORT}${FS_BOX}function run(fs) { const d = fs.mkdtempSync('x-'); return SPAWNSYNC('node', [], { env: { ${KEYS('d')} } }); }`],
  ['mkdtempSync that is a rename of another export of fs', `${IMPORT}import { readFileSync as mkdtempSync } from 'node:fs';\nconst d = mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['realpathSync of a name the file did not make', `${IMPORT}${FS_BOX}const d = fs.realpathSync.native(base);\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['an fs that is another module', `${IMPORT}import fs from './evil.mjs';\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a path that is another module', `${IMPORT}import fs from 'node:fs';\nimport path from './evil.mjs';\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['a join whose first argument is a string and whose second is a name', `${IMPORT}${FS_BOX}const d = path.join('/s', sub);\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
];
for (const [name, text] of NOT_MADE_TOO) {
  test(`child-env census, 2.M, a folder the file did not make reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
test('child-env census, 2.D: a spawner called on the require itself is a mention the census does not judge, never a spawner it bound to the result', () => {
  const r = scan("const out = require('node:child_process').SPAWNSYNC('node', [], { env: process.env });\nuse(out);");
  assert.ok(r.calls === 2 && r.unread === 2 && r.ok === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, unread: r.unreadList })); // the specifier, and the name the result is held in
  assert.equal(scan("const out = require('node:child_process').spawnSync;\nout('node', [], { env: process.env });").findings.length, 1, 'control: the property kept as a name is judged');
});

// 2026-12-04, the module handle the file changed: a name given a new value, or a member written on it, no longer holds what its one initializer says, so a folder it makes is not shown made.
const HANDLE_CHANGED = [
  ['P1 a required fs handle given a new value', `${IMPORT}let fs = require('node:fs');\nfs = { mkdtempSync: () => process.env.HOME };\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['P2 an imported fs handle given a new value', `${IMPORT}import fs from 'node:fs';\nfs = { mkdtempSync: () => process.env.HOME };\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['P3 a path handle given a new value under a join', `${IMPORT}import fs from 'node:fs';\nlet path = require('node:path');\npath = { join: () => process.env.HOME };\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['P4 a required fs handle replaced by a destructuring assignment', `${IMPORT}let fs = require('node:fs');\n({ fs } = { fs: { mkdtempSync: () => process.env.HOME } });\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['P5 a name imported in braces from fs given a new value', `${IMPORT}import { mkdtempSync } from 'node:fs';\nmkdtempSync = () => process.env.HOME;\nconst d = mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['W1 a member written on a required fs handle', `${IMPORT}const fs = require('node:fs');\nfs.mkdtempSync = () => process.env.HOME;\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['W2 a member written on an imported fs handle', `${IMPORT}import fs from 'node:fs';\nfs.mkdtempSync = () => process.env.HOME;\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['W3 Object.assign onto the fs handle', `${IMPORT}const fs = require('node:fs');\nObject.assign(fs, { mkdtempSync: () => process.env.HOME });\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['W5 a member written on the path handle', `${IMPORT}${FS_BOX}path.join = () => process.env.HOME;\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
  ['N1 a name that shadows NaN', `${IMPORT}${FS_BOX}const NaN = fs.mkdtempSync('x-');\nconst d = NaN;\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`],
];
for (const [name, text] of HANDLE_CHANGED) {
  test(`child-env census, 2.M, a module handle the file changed shows no made folder, so the call reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
test('child-env census, 2.M: a handle nothing changed still shows a made folder (the control of the rows above)', () => {
  for (const text of [`${IMPORT}const fs = require('node:fs');\nconst d = fs.mkdtempSync('x-');\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`, `${IMPORT}${FS_BOX}const d = path.join(fs.mkdtempSync('x-'), 'a');\nother.x = 1;\nSPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`]) {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  }
});
// the named import `realpathSync` followed by `.native`, and a name bound by braces that is not the module itself. The `ok` rows are the controls the `unread` rows must not move.
const NAMED_FS = "import { mkdtempSync, realpathSync } from 'node:fs';\n";
const KEYS_D = `SPAWNSYNC('node', [], { env: { ${KEYS('d')} } });`;
const REAL_OK = [
  ['A0 the named realpathSync, then .native, of a made folder', `${IMPORT}${NAMED_FS}const d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A1 the named realpathSync, called bare, of a made folder', `${IMPORT}${NAMED_FS}const d = realpathSync(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A2 realpathSync.native as a member of the fs module', `${IMPORT}${FS_BOX}const d = fs.realpathSync.native(fs.mkdtempSync('x-'));\n${KEYS_D}`],
  ['A4 the named realpathSync under an alias, then .native', `${IMPORT}import { mkdtempSync, realpathSync as rp } from 'node:fs';\nconst d = rp.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A7 the fs module imported as default inside braces', `${IMPORT}import { default as fs } from 'node:fs';\nconst d = fs.mkdtempSync('x-');\n${KEYS_D}`],
  ['A8 the fs module imported whole', `${IMPORT}import * as fs from 'node:fs';\nconst d = fs.mkdtempSync('x-');\n${KEYS_D}`],
];
const REAL_UNREAD = [
  ['A3 a member written on the named realpathSync before it is called', `${IMPORT}${NAMED_FS}realpathSync.native = () => process.env.HOME;\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A5 Object.assign onto the named realpathSync', `${IMPORT}${NAMED_FS}Object.assign(realpathSync, { native: () => process.env.HOME });\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A3b the named realpathSync given a new value', `${IMPORT}${NAMED_FS}realpathSync = () => process.env.HOME;\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A6 a name bound by braces that is not the module: promises as fs', `${IMPORT}import { promises as fs } from 'node:fs';\nconst d = fs.mkdtemp('x-');\n${KEYS_D}`],
  ['A9 a default import named like a member of the module', `${IMPORT}import mkdtempSync from 'node:fs';\nconst d = mkdtempSync('x-');\n${KEYS_D}`],
  ['A10 the named realpathSync, then .native, of a folder the file did not make', `${IMPORT}${NAMED_FS}const d = realpathSync.native(base);\n${KEYS_D}`],
  ['A11 the named realpathSync of another module, then .native', `${IMPORT}import { mkdtempSync } from 'node:fs';\nimport { realpathSync } from './evil.mjs';\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['A12 another member after the named realpathSync', `${IMPORT}${NAMED_FS}const d = realpathSync.other(mkdtempSync('x-'));\n${KEYS_D}`],
];
for (const [name, text] of REAL_OK) {
  test(`child-env census, 2.M, a folder the file made through the fs names reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text] of REAL_UNREAD) {
  test(`child-env census, 2.M, a folder the fs names do not show made reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
test('child-env census, 2.D, the declared ceiling: a module specifier built from parts is not counted, so the call reads no call at all', () => {
  const r = scan("const cp = require('child' + '_process');\ncp.SPAWNSYNC('node', ['a']);");
  assert.ok(r.calls === 0 && r.ok === 0 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, unread: r.unreadList }));
});

// 313.11, the patrol's row on the made folder: a call's NAME is not the value it hands back. mkdtempSync is a made folder only from fs; mkdtemp only from fs/promises and only awaited (a Promise
// is the text `[object Promise]` in an environment; the callback form of fs hands back undefined, and Node then leaves the key out so the child resolves the operator's own). The callback form is never one.
const FSP = "import { mkdtemp } from 'node:fs/promises';\n";
const FSP_HANDLE = "import fsp from 'node:fs/promises';\n";
const MKDTEMP_UNREAD = [
  ['T1 mkdtemp of fs/promises, not awaited', `${IMPORT}${FSP}const d = mkdtemp('x-');\n${KEYS_D}`],
  ['T3 the fs/promises handle, not awaited', `${IMPORT}${FSP_HANDLE}const d = fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['T4 the callback form on the fs handle', `${IMPORT}${FS_BOX}const d = fs.mkdtemp('x-', () => {});\n${KEYS_D}`],
  ['T5 mkdtemp named from fs, with a callback, awaited', `${IMPORT}import { mkdtemp } from 'node:fs';\nconst d = await mkdtemp('x-', () => {});\n${KEYS_D}`],
  ['T5b mkdtemp named from fs, awaited, no callback written', `${IMPORT}import { mkdtemp } from 'node:fs';\nconst d = await mkdtemp('x-');\n${KEYS_D}`],
  ['T6 the callback form on a required fs, awaited', `${IMPORT}const fs = require('node:fs');\nconst d = await fs.mkdtemp('x-', () => {});\n${KEYS_D}`],
  ['T7 mkdtempSync named from fs/promises (it exports none)', `${IMPORT}import { mkdtempSync } from 'node:fs/promises';\nconst d = mkdtempSync('x-');\n${KEYS_D}`],
  ['T8 realpathSync of a mkdtemp that is not awaited', `${IMPORT}${FSP}import { realpathSync } from 'node:fs';\nconst d = realpathSync(mkdtemp('x-'));\n${KEYS_D}`],
  ['T9 a join of a mkdtemp that is not awaited', `${IMPORT}${FSP}import path from 'node:path';\nconst d = path.join(mkdtemp('x-'), 'a');\n${KEYS_D}`],
  ['T11 an await that wraps the join, not the mkdtemp inside it', `${IMPORT}${FSP}import path from 'node:path';\nconst d = await path.join(mkdtemp('x-'), 'a');\n${KEYS_D}`],
];
const MKDTEMP_OK = [
  ['T0 mkdtempSync of fs', `${IMPORT}${FS_BOX}const d = fs.mkdtempSync('x-');\n${KEYS_D}`],
  ['T2 an awaited mkdtemp of fs/promises', `${IMPORT}${FSP}const d = await mkdtemp('x-');\n${KEYS_D}`],
  ['T3b the awaited fs/promises handle', `${IMPORT}${FSP_HANDLE}const d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['T10 a required fs/promises handle, awaited', `${IMPORT}const fsp = require('node:fs/promises');\nconst d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['T12 an awaited mkdtemp in parentheses', `${IMPORT}${FSP}const d = (await mkdtemp('x-'));\n${KEYS_D}`],
  ['T13 realpathSync of an awaited mkdtemp', `${IMPORT}${FSP}import { realpathSync } from 'node:fs';\nconst d = realpathSync(await mkdtemp('x-'));\n${KEYS_D}`],
  ['T14 a join of an awaited mkdtemp', `${IMPORT}${FSP}import path from 'node:path';\nconst d = path.join(await mkdtemp('x-'), 'a');\n${KEYS_D}`],
];
for (const [name, text] of MKDTEMP_UNREAD) {
  test(`child-env census, 313.11, a mkdtemp that is not shown to hand back a folder reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text] of MKDTEMP_OK) {
  test(`child-env census, 313.11, the control: a folder the file made through the right module and the right await reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 313.12, the patrol's row on the handle: a write anywhere down a member chain, and Object.assign on a member, is a write on the root name (the census cannot follow what it writes).
const NATIVE_STUB = '() => process.env.HOME';
const CALL_NATIVE = `const d = fs.realpathSync.native(fs.mkdtempSync('x-'));\n${KEYS_D}`;
const CHAIN_UNREAD = [
  ['N1 a member of a member written on an imported fs handle', `${IMPORT}${FS_BOX}fs.realpathSync.native = ${NATIVE_STUB};\n${CALL_NATIVE}`],
  ['N2 the same on a required fs handle', `${IMPORT}const fs = require('node:fs');\nfs.realpathSync.native = ${NATIVE_STUB};\n${CALL_NATIVE}`],
  ['N3 a string key on the first member', `${IMPORT}${FS_BOX}fs['realpathSync'].native = ${NATIVE_STUB};\n${CALL_NATIVE}`],
  ['N4 a string key on the second member', `${IMPORT}${FS_BOX}fs.realpathSync['native'] = ${NATIVE_STUB};\n${CALL_NATIVE}`],
  ['N5 Object.assign onto a member of the handle', `${IMPORT}${FS_BOX}Object.assign(fs.realpathSync, { native: ${NATIVE_STUB} });\n${CALL_NATIVE}`],
  ['N6 the chain written after the call', `${IMPORT}${FS_BOX}${CALL_NATIVE}\nfs.realpathSync.native = ${NATIVE_STUB};`],
  ['N7 a chain three members deep', `${IMPORT}${FS_BOX}fs.promises.constants.x = 1;\nconst d = fs.mkdtempSync('x-');\n${KEYS_D}`],
  ['N8 Object.assign onto a member of the path handle', `${IMPORT}${FS_BOX}Object.assign(path.posix, { join: ${NATIVE_STUB} });\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['N9 the chain written on the named import\'s own handle', `${IMPORT}${NAMED_FS}Object.assign(realpathSync.native, { x: 1 });\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
];
const CHAIN_OK = [
  ['N0 nothing written', `${IMPORT}${FS_BOX}${CALL_NATIVE}`],
  ['N10 a chain written on an object that is no handle of the file\'s fs', `${IMPORT}${FS_BOX}other.a.b = 1;\nObject.assign(other.a, { x: 1 });\n${CALL_NATIVE}`],
];
for (const [name, text] of CHAIN_UNREAD) {
  test(`child-env census, 313.12, a member chain written on the handle shows no made folder, so the call reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text] of CHAIN_OK) {
  test(`child-env census, 313.12, the control: a handle nothing was written on reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 313.9: `.native` hangs on the named import of realpathSync and on no other named import of fs (a call that would throw at run time, so the row pins the census's reading, not a real exposure).
test('child-env census, 313.9, .native on another named import of fs is no realpathSync.native: it reads unread', () => {
  const r = asked(`${IMPORT}${NAMED_FS}const d = mkdtempSync.native(mkdtempSync('x-'));\n${KEYS_D}`);
  assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
});

// 313.13: a module handle is read by POLARITY, never by a list of the spellings of a write. `fs`, `path` and the named imports of them show a made folder only while every mention of the
// name in the file is its own binding or a call down a member chain (`fs.mkdtempSync(...)`, `fs.realpathSync.native(...)`, a bare `join(...)`); a mention that is anything else (a write in any spelling,
// an alias, a parenthesis, a comma expression, a for-of target, a function the handle is passed to, Object.defineProperty, Reflect.set) shows nothing made, and the call reads `unread`. Rows K1 to K19 and
// L1 to L6 are the umbrella auditor's, each a fixture that ends in a spawn with all five keys from `d`.
const FAKE_FN = '() => process.env.HOME';
const FS_ONLY = "import fs from 'node:fs';\n";
const MK = "const d = fs.mkdtempSync('x-');\n";
const NATIVE_CALL = "const d = fs.realpathSync.native(fs.mkdtempSync('x-'));\n";
const HANDLE_SPELLINGS = [
  ['K1 (fs).mkdtempSync = ...', `${IMPORT}${FS_ONLY}(fs).mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['K2 Object.assign((fs), {...})', `${IMPORT}${FS_ONLY}Object.assign((fs), { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['K3 two pairs of parentheses: ((fs)).mkdtempSync = ...', `${IMPORT}${FS_ONLY}((fs)).mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['K4 the parenthesis closes after the first member: (fs.realpathSync).native = ...', `${IMPORT}${FS_ONLY}(fs.realpathSync).native = ${FAKE_FN};\n${NATIVE_CALL}${KEYS_D}`],
  ['K5 (fs).realpathSync.native = ...', `${IMPORT}${FS_ONLY}(fs).realpathSync.native = ${FAKE_FN};\n${NATIVE_CALL}${KEYS_D}`],
  ['K6 the whole target in parentheses: (fs.mkdtempSync) = ...', `${IMPORT}${FS_ONLY}(fs.mkdtempSync) = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['K7 (fs)[\'mkdtempSync\'] = ...', `${IMPORT}${FS_ONLY}(fs)['mkdtempSync'] = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['K10 a comma expression: (0, fs).mkdtempSync = ...', `${IMPORT}${FS_ONLY}(0, fs).mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['K11 Object.assign((fs).realpathSync, {...})', `${IMPORT}${FS_ONLY}Object.assign((fs).realpathSync, { native: ${FAKE_FN} });\n${NATIVE_CALL}${KEYS_D}`],
  ['K12 Object.assign((fs.realpathSync), {...})', `${IMPORT}${FS_ONLY}Object.assign((fs.realpathSync), { native: ${FAKE_FN} });\n${NATIVE_CALL}${KEYS_D}`],
  ['K13 the named import: (realpathSync).native = ...', `${IMPORT}${NAMED_FS}(realpathSync).native = ${FAKE_FN};\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['K14 the named import: Object.assign((realpathSync), {...})', `${IMPORT}${NAMED_FS}Object.assign((realpathSync), { native: ${FAKE_FN} });\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['K15 the path handle: (path).join = ...', `${IMPORT}${FS_BOX}(path).join = ${FAKE_FN};\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['K16 a for-of target: for (fs.mkdtempSync of [...]) ;', `${IMPORT}${FS_ONLY}for (fs.mkdtempSync of [${FAKE_FN}]) ;\n${MK}${KEYS_D}`],
  ['K17 the require handle: (fs).mkdtempSync = ...', `${IMPORT}const fs = require('node:fs');\n(fs).mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['L1 an alias of the handle: const g = fs; g.mkdtempSync = ...', `${IMPORT}${FS_ONLY}const g = fs;\ng.mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['L2 Object.defineProperty(fs, ...)', `${IMPORT}${FS_ONLY}Object.defineProperty(fs, 'mkdtempSync', { value: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['L3 Reflect.set(fs, ...)', `${IMPORT}${FS_ONLY}Reflect.set(fs, 'mkdtempSync', ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['L4 a function of the file the handle is passed to', `${IMPORT}${FS_ONLY}const patch = (m) => { m.mkdtempSync = ${FAKE_FN}; };\npatch(fs);\n${MK}${KEYS_D}`],
  ['L5 Object[\'assign\'](fs, {...}), Object.assign under another spelling', `${IMPORT}${FS_ONLY}Object['assign'](fs, { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['L6 globalThis.Object.assign(fs, {...})', `${IMPORT}${FS_ONLY}globalThis.Object.assign(fs, { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['K19 a compound operator the assignment set does not hold: fs.mkdtempSync -= 1', `${IMPORT}${FS_ONLY}fs.mkdtempSync -= 1;\n${MK}${KEYS_D}`],
  ['P1 the handle destructured', `${IMPORT}${FS_ONLY}const { readFileSync } = fs;\n${MK}${KEYS_D}`],
  ['P2 a member of the handle read and not called', `${IMPORT}${FS_ONLY}const p = fs.promises;\n${MK}${KEYS_D}`],
  ['P3 the named realpathSync passed on', `${IMPORT}${NAMED_FS}use(realpathSync);\nconst d = realpathSync(mkdtempSync('x-'));\n${KEYS_D}`],
  ['P4 the named mkdtempSync passed on', `${IMPORT}${NAMED_FS}use(mkdtempSync);\nconst d = mkdtempSync('x-');\n${KEYS_D}`],
];
const HANDLE_CONTROLS = [
  ['K0 control: nothing written, the handle only called', `${IMPORT}${FS_ONLY}${MK}${KEYS_D}`],
  ['K8 control: a destructuring target in a list', `${IMPORT}${FS_ONLY}[fs.mkdtempSync] = [${FAKE_FN}];\n${MK}${KEYS_D}`, 'unread'],
  ['K9 control: a destructuring target in braces', `${IMPORT}${FS_ONLY}({ a: fs.mkdtempSync } = { a: ${FAKE_FN} });\n${MK}${KEYS_D}`, 'unread'],
  ['K18 control: a line break and a comment inside Object.assign(', `${IMPORT}${FS_ONLY}Object.assign(\n  fs /* h */,\n  { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`, 'unread'],
  ['C1 control: the handle called for other things beside the made folder', `${IMPORT}${FS_BOX}${NATIVE_CALL}fs.writeFileSync(path.join(d, 'a'), 'x');\nfs.rmSync(d, { recursive: true });\n${KEYS_D}`],
  ['C2 control: the handle called down a chain of members (fs.promises.rm)', `${IMPORT}${FS_ONLY}${MK}await fs.promises.rm(d, { recursive: true });\n${KEYS_D}`],
  ['C4 control: a property of something else named like the handle, written and called', `${IMPORT}${FS_ONLY}other.fs = 1;\nconst q = other?.fs;\n${MK}${KEYS_D}`],
  ['C3 control: the named realpathSync, called bare and with .native', `${IMPORT}${NAMED_FS}const a = realpathSync(mkdtempSync('x-'));\nconst d = realpathSync.native(a);\n${KEYS_D}`],
];
for (const [name, text] of HANDLE_SPELLINGS) {
  test(`child-env census, 313.13, a handle used in any way but a call down its member chain shows no made folder, so the call reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text, want = 'ok'] of HANDLE_CONTROLS) {
  test(`child-env census, 313.13, the control: ${name}`, () => {
    const r = asked(text);
    const read = want === 'ok' ? r.ok === 1 && r.unread === 0 : r.ok === 0 && r.unread === 1;
    assert.ok(r.calls === 1 && read && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 317.1: the polarity judges WHICH member is called, from the side that can be proved. A mention is a call only when each member down the chain is one the bound object OWNS as Node ships it (the module
// for a handle, the export for a name in braces), and a member in brackets only as a plain string: `fs.__defineGetter__(...)`, `fs.valueOf().x = ...`, `fs[k](...)` call members the module inherits or
// that no token names, and they read `unread`. No list of the members that change an object is kept.
const CALLED_MEMBER_UNREAD = [
  ['R1 fs.__defineGetter__(...)', `${IMPORT}${FS_ONLY}fs.__defineGetter__('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['R3 a call that hands the handle back, then a write: fs.valueOf().mkdtempSync = ...', `${IMPORT}${FS_ONLY}fs.valueOf().mkdtempSync = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['R4 Object.assign(fs.valueOf(), {...})', `${IMPORT}${FS_ONLY}Object.assign(fs.valueOf(), { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['R5 the member in brackets: fs[\'__defineGetter__\'](...)', `${IMPORT}${FS_ONLY}fs['__defineGetter__']('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['R6 one member down: fs.realpathSync.__defineGetter__(...)', `${IMPORT}${FS_ONLY}fs.realpathSync.__defineGetter__('native', () => ${FAKE_FN});\n${NATIVE_CALL}${KEYS_D}`],
  ['R7 the named import: realpathSync.__defineGetter__(...)', `${IMPORT}${NAMED_FS}realpathSync.__defineGetter__('native', () => ${FAKE_FN});\nconst d = realpathSync.native(mkdtempSync('x-'));\n${KEYS_D}`],
  ['R8 the path handle: path.__defineGetter__(...)', `${IMPORT}${FS_BOX}path.__defineGetter__('join', () => ${FAKE_FN});\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['R9 the require handle: fs.__defineGetter__(...)', `${IMPORT}const fs = require('node:fs');\nfs.__defineGetter__('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['R10 the fs/promises handle, awaited', `${IMPORT}${FSP_HANDLE}fsp.__defineGetter__('mkdtemp', () => ${FAKE_FN});\nconst d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['R11 a method planted on Object.prototype, called on the handle: fs.patch()', `${IMPORT}${FS_ONLY}Object.prototype.patch = function () { this.mkdtempSync = ${FAKE_FN}; };\nfs.patch();\n${MK}${KEYS_D}`],
  ['R12 a computed member: fs[k](...)', `${IMPORT}${FS_ONLY}const k = '__defineGetter__';\nfs[k]('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['R14 fs.valueOf()[\'mkdtempSync\'] = ...', `${IMPORT}${FS_ONLY}fs.valueOf()['mkdtempSync'] = ${FAKE_FN};\n${MK}${KEYS_D}`],
  ['R16 every mention a call: fs.constructor.defineProperty(fs.valueOf(), ...)', `${IMPORT}${FS_ONLY}fs.constructor.defineProperty(fs.valueOf(), 'mkdtempSync', { value: ${FAKE_FN} });\n${MK}${KEYS_D}`],
  ['R17 a harmless inherited member: fs.hasOwnProperty(...) (the closed direction)', `${IMPORT}${FS_ONLY}fs.hasOwnProperty('mkdtempSync');\n${MK}${KEYS_D}`],
  ['R18 a harmless inherited member: fs.mkdtempSync.bind(null) (the closed direction)', `${IMPORT}${FS_ONLY}fs.mkdtempSync.bind(null);\n${MK}${KEYS_D}`],
  ['R13 control: an optional chain, fs?.__defineGetter__(...)', `${IMPORT}${FS_ONLY}fs?.__defineGetter__('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['R15 control: the handle is an argument, fs.constructor.assign(fs, {...})', `${IMPORT}${FS_ONLY}fs.constructor.assign(fs, { mkdtempSync: ${FAKE_FN} });\n${MK}${KEYS_D}`],
];
const CALLED_MEMBER_OK = [
  ['R0 control: other members of fs called', `${IMPORT}${FS_ONLY}fs.writeFileSync('a', 'b');\nfs.existsSync('a');\n${MK}${KEYS_D}`],
  ['R19 control: a member of a member, both shipped: fs.promises.readFile(...)', `${IMPORT}${FS_ONLY}fs.promises.readFile('a');\n${MK}${KEYS_D}`],
  ['R20 control: path.posix.join(...) beside path.join of a made folder', `${IMPORT}${FS_BOX}path.posix.join('a', 'b');\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['R21 control: a member in brackets as a plain string: fs[\'writeFileSync\'](...)', `${IMPORT}${FS_ONLY}fs['writeFileSync']('a', 'b');\n${MK}${KEYS_D}`],
];
for (const [name, text] of CALLED_MEMBER_UNREAD) {
  test(`child-env census, 317.1, a call of a member the module does not ship as its own reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text] of CALLED_MEMBER_OK) {
  test(`child-env census, 317.1, the control: a call of a member the module ships as its own reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
// the one rewrite no token reading can follow, named in ceiling 8: a string handed to eval holds no token of the name, so the reading is the one the file shows (a pin of the declared ceiling)
test('child-env census, 317.1, the declared ceiling: a rewrite through a string handed to eval has no token of the name, and reads as the file shows it', () => {
  const r = asked(`${IMPORT}${FS_ONLY}eval("fs.mkdtempSync = () => process.env.HOME");\n${MK}${KEYS_D}`);
  assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
});

// 317.2: a key of an object literal or a pattern is no mention of the binding; shorthand `{ fs }` hands the handle on and stays one.
const KEY_OK = [
  ['Q1 a key of a literal, { fs: 1 }', `${IMPORT}${FS_ONLY}const o = { fs: 1 };\n${MK}${KEYS_D}`],
  ['Q2 the key after a comma, { a: 1, fs: 1 }', `${IMPORT}${FS_ONLY}const o = { a: 1, fs: 1 };\n${MK}${KEYS_D}`],
  ['Q7 a key of a destructuring, const { fs: g } = {...}', `${IMPORT}${FS_ONLY}const { fs: g } = { fs: 1 };\n${MK}${KEYS_D}`],
  ['Q10 the named join and a key { join: 1 }', `${IMPORT}${FS_ONLY}import { join } from 'node:path';\nconst o = { join: 1 };\nconst d = join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['Q11 the named mkdtempSync and a key { mkdtempSync: 1 }', `${IMPORT}import { mkdtempSync } from 'node:fs';\nconst o = { mkdtempSync: 1 };\nconst d = mkdtempSync('x-');\n${KEYS_D}`],
  ['Q12 the path handle and a key { path: \'a\' }', `${IMPORT}${FS_BOX}const o = { path: 'a' };\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
];
for (const [name, text] of KEY_OK) {
  test(`child-env census, 317.2, a key is no mention of the handle, so the call still reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
test('child-env census, 317.2, the control: shorthand { fs } hands the handle on, so the call reads unread', () => {
  const r = asked(`${IMPORT}${FS_ONLY}const o = { fs };\n${MK}${KEYS_D}`);
  assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
});

// 317.3: the three sites of the write collection that decide for an env object the census FOLLOWS (a handle is now refused by the polarity beside them): a member in brackets, Object.assign on the object,
// Object.assign on a member of it. A write turns the followed object into a reading the census cannot follow (`unread`), where untouched it is the counted class `nohome`.
const FOLLOWED = (write) => `${IMPORT}const e = { PATH: 'x' };\n${write}SPAWNSYNC('node', ['a'], { env: e });`;
test('child-env census, 317.3, the control: a followed env object nothing was written on is the counted class, not unread', () => {
  const r = asked(FOLLOWED(''));
  assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 0 && r.findings.length === 1, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
});
for (const [name, write] of [
  ['a member in brackets, e[\'HOME\'] = ...', "e['HOME'] = 'x';\n"],
  ['Object.assign on the object, Object.assign(e, {...})', "Object.assign(e, { HOME: 'x' });\n"],
  ['Object.assign on a member of it, Object.assign(e.a, {...})', "Object.assign(e.a, { HOME: 'x' });\n"],
]) {
  test(`child-env census, 317.3, a write on a followed env object reads unread, never the counted class: ${name}`, () => {
    const r = asked(FOLLOWED(write));
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}

// 317.1, the two rows the mutants of the member walk asked for: a call of a member that is no function, and the path module's own namespaces.
test('child-env census, 317.1, a call of a member the module owns that is no function (fs.promises(...)) reads unread', () => {
  const r = asked(`${IMPORT}${FS_ONLY}fs.promises('a');\n${MK}${KEYS_D}`);
  assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
});
test('child-env census, 317.1, the control: the handle of node:path/posix and of node:path/win32 own their members too', () => {
  for (const spec of ['node:path/posix', 'node:path/win32', 'path/posix']) {
    const r = asked(`${IMPORT}${FS_ONLY}import pp from '${spec}';\nconst d = pp.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, spec + ' ' + JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  }
});

// 317.5: a namespace import (`import * as fs`) is judged against the module's NAMESPACE object, which owns `default` (the module as `import fs from` binds it) beside the named members, so a call
// of a member of `fs.default` is a call of a shipped member; the same namespace is still refused a member the module does not own. 317.4 and the pin of the `fs/promises` handle ride the same push.
const NS_FS = "import * as fs from 'node:fs';\n";
const NS_OK = [
  ['S0 control: the namespace handle only called', `${IMPORT}${NS_FS}fs.writeFileSync('a', 'b');\n${MK}${KEYS_D}`],
  ['S1 the default export of the namespace, called: fs.default.existsSync(...)', `${IMPORT}${NS_FS}fs.default.existsSync('x');\n${MK}${KEYS_D}`],
  ['S5 the namespace of path: path.default.join(...) beside path.join of a made folder', `${IMPORT}${FS_ONLY}import * as path from 'node:path';\npath.default.join('a', 'b');\nconst d = path.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['S1p the namespace of fs/promises: fsp.default.rm(...) beside an awaited mkdtemp', `${IMPORT}import * as fsp from 'node:fs/promises';\nawait fsp.default.rm('a');\nconst d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['S1q the namespace of node:path/posix: pp.default.join(...) beside pp.join of a made folder', `${IMPORT}${FS_ONLY}import * as pp from 'node:path/posix';\npp.default.join('a', 'b');\nconst d = pp.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['S1w the namespace of node:path/win32: pw.default.join(...) beside path.join of a made folder', `${IMPORT}${FS_ONLY}import * as pw from 'node:path/win32';\npw.default.join('a', 'b');\nconst d = pw.join(fs.mkdtempSync('x-'), 'a');\n${KEYS_D}`],
  ['S15 control: { default as fs }, only called', `${IMPORT}import { default as fs } from 'node:fs';\nfs.existsSync('a');\n${MK}${KEYS_D}`],
];
const NS_UNREAD = [
  ['S4 the namespace handle, calls only: fs.default.__defineGetter__(...)', `${IMPORT}${NS_FS}fs.default.__defineGetter__('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['S3 the same write, then syncBuiltinESMExports()', `${IMPORT}${NS_FS}import { syncBuiltinESMExports } from 'node:module';\nfs.default.mkdtempSync = ${FAKE_FN};\nsyncBuiltinESMExports();\n${MK}${KEYS_D}`],
  ['S4b a member the default export does not own: fs.default.valueOf()', `${IMPORT}${NS_FS}fs.default.valueOf();\n${MK}${KEYS_D}`],
  ['S4c a member the namespace does not own: fs.valueOf()', `${IMPORT}${NS_FS}fs.valueOf();\n${MK}${KEYS_D}`],
  ['S4d default of default: fs.default.default.existsSync(...)', `${IMPORT}${NS_FS}fs.default.default.existsSync('x');\n${MK}${KEYS_D}`],
  ['S1r the namespace of fs/promises owns no existsSync: fsp.existsSync(...)', `${IMPORT}import * as fsp from 'node:fs/promises';\nfsp.existsSync('a');\nconst d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
  ['S14 control: { default as fs }, fs.__defineGetter__(...)', `${IMPORT}import { default as fs } from 'node:fs';\nfs.__defineGetter__('mkdtempSync', () => ${FAKE_FN});\n${MK}${KEYS_D}`],
  ['S14b control: the default import, fs.default.existsSync(...) (the module has no default of its own)', `${IMPORT}${FS_ONLY}fs.default.existsSync('x');\n${MK}${KEYS_D}`],
  ['Q22 317.4, the middle of a ternary is an alias of the handle: const g = c ? fs : null', `${IMPORT}${FS_ONLY}const c = 1;\nconst g = c ? fs : null;\n${MK}${KEYS_D}`],
  ['P4 the fs/promises handle is not the fs object: fsp.existsSync(...) on a member only fs owns', `${IMPORT}${FSP_HANDLE}fsp.existsSync('a');\nconst d = await fsp.mkdtemp('x-');\n${KEYS_D}`],
];
for (const [name, text] of NS_OK) {
  test(`child-env census, 317.5, a namespace handle is judged against the namespace object, so the call reads ok: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 1 && r.unread === 0 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
for (const [name, text] of NS_UNREAD) {
  test(`child-env census, 317.5, a call the module does not ship as its own still reads unread: ${name}`, () => {
    const r = asked(text);
    assert.ok(r.calls === 1 && r.ok === 0 && r.unread === 1 && r.findings.length === 0, JSON.stringify({ calls: r.calls, ok: r.ok, unread: r.unreadList, findings: r.findings }));
  });
}
