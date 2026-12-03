// child-env-census.test.mjs -- the canon child-env census against its WITNESS LIST: one leg per vector, each fixture run through scanChildEnv with NO pins.
// Hermetic: the fixtures are strings, written nowhere. Portable: a room that adopts the census by blob id adopts this file with it (and git-env-census.mjs, whose lexer it reads),
// and adds its own pins and its own tree in a test of its own (this file names no path outside scripts/lib/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanChildEnv, censusChildEnv, SANDBOX_KEYS } from './child-env-census.mjs';
import { gitBlobId } from './git-env-census.mjs';

// The fixtures spell the spawners in capitals: the repo's text-level spawn policing (a timeout, an env word) reads raw source and cannot tell a fixture string from a call.
const PAIRS = [['SPAWNSYNC', 'spawnSync'], ['EXECFILESYNC', 'execFileSync'], ['FORK', 'fork']];
const RESTORE = (t) => PAIRS.reduce((s, [a, b]) => s.split(a + '(').join(b + '('), t);
const scan = (text, pins = [], opts = {}) => scanChildEnv([{ rel: 'fixture.test.mjs', text: RESTORE(text) }], pins, opts);
const IMPORT = "import { spawnSync, execFileSync, fork } from 'node:child_process';\n";
const FIVE = 'HOME: d, USERPROFILE: d, TEMP: d, TMP: d, TMPDIR: d';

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
  ['the canon helper runSuite', "runSuite({ repo, tests, env: process.env });", /passes process\.env whole/],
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
  ['a helper of the file that returns all five', `${IMPORT}const sandboxEnv = (d) => ({ PATH: p, ${FIVE} });\nSPAWNSYNC('node', [], { env: sandboxEnv(dir) });`],
  ['a function of the file that builds on a copy and sets all five', `${IMPORT}function childEnv(d) { return { ...process.env, ${FIVE} }; }\nSPAWNSYNC('node', [], { env: childEnv(dir) });`],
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

const SANDBOXED = [
  ['the shared helper, from the folder beside', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: sandboxEnv(d, { X: '1' }) });`],
  ['the shared helper, from a folder outside scripts, under another name', `${IMPORT}import { sandboxEnv as box } from '../../scripts/lib/sandbox-env.mjs';\nSPAWNSYNC('node', [], { env: box(d) });`],
  ['a variable that holds the helper\'s answer', `${IMPORT}${SB}const e = sandboxEnv(d);\nSPAWNSYNC('node', [], { env: e });`],
  ['an env reached through a spread of options the file holds', `const SANDBOX = { ${FIVE} };\nconst base = { files: [], env: SANDBOX };\nrunWaves({ ...base, deadlineMs: 0 });`],
  ['an env that spreads a sandbox the file holds', `${IMPORT}const sb = { ${FIVE} };\nSPAWNSYNC('node', [], { env: { ...sb, X: '1' } });`],
  ['a module constant written after the callback that uses it', `${IMPORT}test('x', () => { SPAWNSYNC('node', [], { env: LATER }); });\nconst LATER = { ${FIVE} };`],
  ['options that spread what a helper of the file returns, after the env', `const SANDBOX = { ${FIVE} };\nconst limits = (ms) => ({ heapMb: 1, deadlineMs: ms });\nrunWaves({ files: [], env: SANDBOX, ...limits(5) });`],
  ['a copy that the sandbox keys come after', `${IMPORT}SPAWNSYNC('node', [], { env: { ...process.env, ${FIVE} } });`],
];
for (const [name, text] of SANDBOXED) {
  test(`child-env census reads as sandboxed, asked or not: ${name}`, () => {
    const r = asked(text);
    assert.deepEqual(r.findings, [], name);
    assert.ok(r.calls === 1 && r.withEnv === 1 && r.ok === 1, `${name}: ${JSON.stringify({ calls: r.calls, withEnv: r.withEnv, ok: r.ok, unread: r.unreadList })}`);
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
  ['execFile with options it cannot read before the callback', `${H}const run = (opts) => EXECFILESYNC('f', [], opts, () => {});`, 'unread', false, /may be the options/],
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
    assert.match([...full.findings, ...full.unreadList].join('\n'), re);
  });
}

const PROVEN = [
  ['the shared helper handed an extra it cannot read: the helper\'s keys come after it', `${IMPORT}${SB}const run = (extra) => SPAWNSYNC('node', [], { env: sandboxEnv(d, extra) });`],
  ['the shared helper handed an extra that names a key: it cannot win', `${IMPORT}${SB}SPAWNSYNC('node', [], { env: sandboxEnv(d, { HOME: process.env.HOME }) });`],
  ['all five written after a part it cannot read', `${IMPORT}const run = (extra) => SPAWNSYNC('node', [], { env: { ...extra, ${FIVE} } });`],
  ['a nested function\'s return is not the helper\'s', `${IMPORT}function box(d) { function unused() { return process.env; } return { ${FIVE} }; }\nSPAWNSYNC('node', [], { env: box(d) });`],
  ['both branches of a condition are sandboxes', `${IMPORT}SPAWNSYNC('node', [], { env: x ? { ${FIVE} } : { ${FIVE}, K: 1 } });`],
  ['another member written on the name afterwards', `${IMPORT}const e = { ${FIVE} };\ne.PATH = p;\nSPAWNSYNC('node', [], { env: e });`],
  ['a for-of name does not outlive its loop', `${IMPORT}const env = { ${FIVE} };\nfor (const env of list) {}\nSPAWNSYNC('node', [], { env });`],
];
for (const [name, text] of PROVEN) {
  test(`child-env census reads as sandboxed only what it can prove: ${name}`, () => {
    const r = asked(text);
    assert.deepEqual(r.findings, [], name);
    assert.ok(r.calls === 1 && r.withEnv === 1 && r.ok === 1, `${name}: ${JSON.stringify({ calls: r.calls, withEnv: r.withEnv, ok: r.ok, unread: r.unreadList })}`);
  });
}
