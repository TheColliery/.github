// configure.mjs, the write path. The template's schema is a
// placeholder with no keys, so each test runs a COPY of configure.mjs in a temp project with a one-key stub schema; the template's own lib/repo-fs.mjs is copied
// beside it. Every child has a heap cap and a kill-timeout; every temp folder is removed. Hard links stand in for links where the OS refuses a file symlink
// (Windows without developer mode): a write that follows a link writes through a hard link the same way, and the symlink leg skips visibly where it cannot run.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FORMS } from './lib/read-text-forms.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const made = [];
// A child's home, config and temp folders are the fixture's own folder, never the operator's.
const sandbox = (dir, extra = {}) => ({ ...process.env, ...extra, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, TEMP: dir, TMP: dir, TMPDIR: dir });
// a system tool takes the two variables it needs and the fixture's folder as its home and temp folder
const bare = (dir) => ({ SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir });
// the real path: the walk to the project root expands a short 8.3 name (a hosted Windows temp folder has one) and a linked temp folder, and a row compares paths with it
const tmp = (tag) => { const d = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `configure-${tag}-`)); made.push(d); return d; };
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

const STUB = "export const CONFIG_SCHEMA = [{ key: 'mode', type: 'enum', values: ['auto', 'off'], help: 'the mode' }];\nexport function validateValue() { return null; }\n";
function project() {
  const dir = tmp('proj');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'configure.mjs'), path.join(dir, 'scripts', 'configure.mjs'));
  for (const name of ['repo-fs.mjs', 'read-text.cjs', 'project-root.cjs'].filter((n) => fs.existsSync(path.join(HERE, 'lib', n)))) fs.copyFileSync(path.join(HERE, 'lib', name), path.join(dir, 'scripts', 'lib', name));
  fs.writeFileSync(path.join(dir, 'scripts', 'lib', 'config-schema.mjs'), STUB);
  return { dir, cfg: path.join(dir, '.{{TOOL}}.json') };
}
function run(dir, args = ['--mode', 'auto'], preload = null, extra = {}, home = dir, cwd = dir) {
  const pre = preload ? ['--import', 'file:///' + preload.replace(/\\/g, '/')] : [];
  const r = spawnSync(process.execPath, ['--max-old-space-size=256', ...pre, path.join(dir, 'scripts', 'configure.mjs'), ...args], {
    cwd, encoding: 'utf8', timeout: 30000, env: { ...sandbox(dir, extra), HOME: home, USERPROFILE: home },
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
// a stand-in for a kill between opening the config and writing it: the in-place form opens (truncating) and dies; a write through a descriptor dies before a byte
function killPreload() {
  const p = path.join(tmp('kill'), 'kill.mjs');
  fs.writeFileSync(p, "import fs from 'node:fs';\nconst orig = fs.writeFileSync;\nfs.writeFileSync = function (f, ...rest) {\n  if (typeof f === 'string' && f.endsWith('.json')) { fs.closeSync(fs.openSync(f, 'w')); throw new Error('killed'); }\n  if (typeof f === 'number') throw new Error('killed');\n  return orig.call(this, f, ...rest);\n};\n");
  return p;
}

test('the config is written through a temp file and a rename: a hard link at the config is replaced, never written through, and a kill mid-write leaves the old config whole', () => {
  const { dir, cfg } = project();
  const outside = path.join(tmp('outside'), 'outside.json');
  fs.writeFileSync(outside, '{"keep":true}\n');
  fs.linkSync(outside, cfg);
  const r = run(dir);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), '{"keep":true}\n', 'the file the link shares is untouched');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { keep: true, mode: 'auto' }, 'the config holds the update');

  const k = project();
  fs.writeFileSync(k.cfg, '{"mode":"off"}\n');
  const killed = run(k.dir, ['--mode', 'auto'], killPreload());
  assert.notStrictEqual(killed.code, 0, killed.out);
  assert.strictEqual(fs.readFileSync(k.cfg, 'utf8'), '{"mode":"off"}\n', 'a write that dies leaves the old config byte for byte');
  assert.deepStrictEqual(fs.readdirSync(k.dir).filter((n) => n.includes('tmp')), [], 'and no temp file behind');
});

test('a link at the global config, which is the user\'s own, is replaced, never written through (skips where the OS refuses a file symlink)', (t) => {
  const { dir } = project();
  const cfg = path.join(dir, '.claude', '.{{TOOL}}.json'), outside = path.join(tmp('outside'), 'outside.json');
  fs.mkdirSync(path.dirname(cfg));
  fs.writeFileSync(outside, '{"keep":true}\n');
  try { fs.symlinkSync(outside, cfg, 'file'); } catch (e) { t.skip(`no file symlink here (${e.code})`); return; }
  const r = run(dir, ['--global', '--mode', 'auto']);
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), '{"keep":true}\n');
  assert.match(fs.readFileSync(cfg, 'utf8'), /"mode": *"auto"/, 'the config holds what was asked for');
  assert.ok(fs.lstatSync(cfg).isFile(), 'and is a file of its own where the link was');
});

// A project's config is a file of that project, so a link there is refused before anything is read. The junction row below holds the same rule where no file link can be made
test('a link at the project config is refused before it is read: no backup, no write, nothing of the other file shown (skips where the OS refuses a file symlink)', (t) => {
  for (const body of ['{"keep":"elsewhere"}\n', 'elsewhere, no JSON', null]) {
    const { dir, cfg } = project();
    const outside = path.join(tmp('outside'), 'outside.json');
    if (body !== null) fs.writeFileSync(outside, body);
    try { fs.symlinkSync(outside, cfg, 'file'); } catch (e) { t.skip(`no file symlink here (${e.code})`); return; }
    const r = run(dir);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /it is a link, .*nothing was written/);
    assert.ok(!r.out.includes('elsewhere'), r.out);
    assert.deepStrictEqual(listing(dir), ['.{{TOOL}}.json'], 'no backup and no temp file');
    assert.ok(fs.lstatSync(cfg).isSymbolicLink(), 'the link is left');
    assert.strictEqual(fs.existsSync(outside) ? fs.readFileSync(outside, 'utf8') : null, body, 'the other file is as it was');
  }
});

// lib/project-root.cjs, the flock's one walk: a .git above the start folder is the project's only inside home, or where the runner owns it, and the walk stops at home
test('a .git that is not the runner\'s, above a start folder outside home, is not the project; the runner\'s own inside home is', () => {
  const others = path.join(tmp('uid'), 'uid.mjs');
  fs.writeFileSync(others, 'process.getuid = () => 987654;\n');
  for (const [inside, at] of [[false, 'start'], [true, '.']]) {
    const { dir } = project();
    const start = path.join(dir, 'start'), home = inside ? path.dirname(dir) : tmp('home');
    fs.mkdirSync(start);
    const r = run(dir, ['--mode', 'off'], others, {}, home, start);
    assert.strictEqual(r.code, 0, r.out);
    assert.deepStrictEqual([listing(start).includes('.{{TOOL}}.json'), listing(dir).includes('.{{TOOL}}.json')], [at === 'start', at === '.'], r.out);
  }
});

test('the walk stops at home: a .git above it is not the project', () => {
  const { dir } = project();
  const home = path.join(dir, 'home'), start = path.join(home, 'start');
  fs.mkdirSync(start, { recursive: true });
  const r = run(dir, ['--mode', 'off'], null, {}, home, start);
  assert.strictEqual(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(start, '.{{TOOL}}.json')) && !listing(dir).includes('.{{TOOL}}.json'), r.out);
});

test('a home folder that is not an absolute path is no home: --global is refused and nothing is written; the project config still works', () => {
  for (const home of ['not-absolute', path.join('.', 'x', 'y')]) {
    const { dir, cfg } = project();
    const before = fs.readdirSync(dir).sort();
    const r = run(dir, ['--global', '--mode', 'off'], null, {}, home);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, /home folder is not an absolute path.*nothing was written/);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), before);
    assert.strictEqual(run(dir, ['--mode', 'off'], null, {}, home).code, 0);
    assert.ok(fs.existsSync(cfg));
  }
});

test('a malformed config is backed up before it is rebuilt; a .bak that holds anything else is never replaced or written through, and then nothing is written', () => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  const r = run(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.strictEqual(fs.readFileSync(cfg + '.bak', 'utf8'), '{oops', 'the .bak holds the malformed config');
  assert.ok(!/Successfully/.test(r.out) && r.out.includes(`Rebuilt the malformed configuration in: ${cfg}`), 'exit 1 and its words agree: ' + r.out);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { mode: 'auto' }, 'and the config is rebuilt');

  // an earlier backup: other bytes, an empty config after a whole one, a link to a file elsewhere, one too large to be read
  const outside = path.join(tmp('outside'), 'outside.txt');
  for (const [config, earlier] of [['{second', '{"every":"key",'], ['', '{"every":"key",'], ['{oops', null], ['{oops', 'x'.repeat(1100000)]]) {
    const p = project();
    fs.writeFileSync(p.cfg, config);
    if (earlier === null) { fs.writeFileSync(outside, 'outside\n'); fs.linkSync(outside, p.cfg + '.bak'); } else fs.writeFileSync(p.cfg + '.bak', earlier);
    const kept = run(p.dir);
    assert.strictEqual(kept.code, 1, kept.out);
    assert.ok(fs.readFileSync(p.cfg + '.bak', 'utf8') === (earlier ?? 'outside\n'), 'the earlier backup is kept: ' + kept.out);
    assert.strictEqual(fs.readFileSync(p.cfg, 'utf8'), config, 'and the config is left as it was');
    assert.ok(/FAIL .*\.bak: something else is already there, perhaps an earlier backup -- move it away, .*nothing was written/.test(kept.out), kept.out);
  }
  // the same bytes are the backup already: it stands, and the config is rebuilt
  const again = project();
  fs.writeFileSync(again.cfg, '{oops');
  fs.writeFileSync(again.cfg + '.bak', '{oops');
  assert.strictEqual(run(again.dir).code, 1);
  assert.strictEqual(fs.readFileSync(again.cfg + '.bak', 'utf8'), '{oops');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(again.cfg, 'utf8')), { mode: 'auto' });

  const b = project();
  fs.writeFileSync(b.cfg, '{oops');
  fs.mkdirSync(b.cfg + '.bak'); // the backup cannot be written
  const blocked = run(b.dir);
  assert.strictEqual(blocked.code, 1, blocked.out);
  assert.strictEqual(fs.readFileSync(b.cfg, 'utf8'), '{oops', 'a config that cannot be backed up is left byte for byte');
  assert.ok(/FAIL .*\.bak: .*the malformed config .* was left untouched and nothing was written/.test(blocked.out), blocked.out);
});

test('the config is read bounded, and a folder at its path is refused with a reason: a sentence, never a raw errno, and nothing written', () => {
  const { dir, cfg } = project();
  fs.mkdirSync(cfg);
  const r = run(dir);
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes('it is a folder, not a config file -- remove or rename that folder and re-run; nothing was written'), r.out);
  assert.ok(!/EISDIR|EPERM/.test(r.out), 'no raw errno: ' + r.out);

  const big = project();
  const body = '{"pad":"' + 'x'.repeat(1100000) + '"}\n';
  fs.writeFileSync(big.cfg, body);
  const rb = run(big.dir);
  assert.strictEqual(rb.code, 1, rb.out.slice(0, 300));
  assert.ok(rb.out.includes('config is larger than 1 MiB, so it is not read; nothing was written'), rb.out.slice(0, 300));
  assert.strictEqual(fs.readFileSync(big.cfg, 'utf8'), body, 'an oversize config is left byte for byte');

  const bom = project();
  fs.writeFileSync(bom.cfg, String.fromCharCode(0xfeff) + '{"keep":1}\n');
  assert.strictEqual(run(bom.dir).code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(bom.cfg, 'utf8')), { keep: 1, mode: 'auto' }, 'a leading byte-order mark is still read past');
});

// A config is written back only when it was read whole as text. One row per form of the shared table (lib/read-text-forms.mjs), each put at the config's path as the
// whole file, then the forms that a config is really met in. Each row holds the folder's own listing and the config's bytes, so a refusal is a run that changed nothing.
// A form that decodes and is not JSON is the malformed case: its backup is held byte for byte against the file. The table's small caps are not this script's (its cap is
// 1 MiB, held in the test above), so those rows are judged with no cap.
const listing = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('.{{TOOL}}')).sort();
const REFUSED_BY = { 'utf-16': 'it looks like UTF-16, or it holds NUL bytes', 'nul-byte': 'it holds NUL bytes', 'not-utf-8': 'it holds bytes that are not UTF-8' };
function refusedUntouched(name, bytes, why) {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, bytes);
  const r = run(dir);
  assert.ok(Buffer.from(bytes).equals(fs.readFileSync(cfg)), `${name}: the config is left byte for byte: ${r.out}`);
  assert.deepStrictEqual(listing(dir), ['.{{TOOL}}.json'], `${name}: no backup and no temp file: ${r.out}`);
  assert.strictEqual(r.code, 1, `${name}: ${r.out}`);
  assert.ok(r.out.includes(`.{{TOOL}}.json: it is not UTF-8 text (${REFUSED_BY[why]})`) && r.out.includes('-- save it as UTF-8 text with no NUL byte in it, or move it away to start a new config, and re-run; nothing was written'), `${name}: a sentence for a person: ${r.out}`);
}
const oneCap = (row) => (row.want.why === 'too-large' ? { text: null, why: 'not-utf-8' } : row.want);
for (const row of FORMS.filter((f) => !(f.want.why === 'too-large' && f.name !== 'over the cap and not UTF-8: too-large wins'))) {
  const { text, why } = oneCap(row);
  test(`a config in the form "${row.name}": ${why ? 'refused, nothing changed on disk' : 'read, and what is not JSON is backed up byte for byte'}`, () => {
    if (why) { refusedUntouched(row.name, row.bytes, why); return; }
    assert.throws(() => JSON.parse(text), 'the table holds texts, none of them a config');
    const { dir, cfg } = project();
    fs.writeFileSync(cfg, row.bytes);
    const r = run(dir);
    assert.strictEqual(r.code, 1, 'a config that was backed up and rebuilt is told by the exit code too: ' + r.out);
    assert.ok(Buffer.from(row.bytes).equals(fs.readFileSync(cfg + '.bak')), 'the backup holds the same bytes: ' + r.out);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { mode: 'auto' });
  });
}

test('a config that holds a value which is not text is refused, with every key it held still on disk', () => {
  const around = (bytes) => Buffer.concat([Buffer.from('{"note":"'), Buffer.from(bytes), Buffer.from('","keep":1}\n')]);
  const bad = FORMS.filter((f) => f.want.why === 'not-utf-8' && !f.name.includes('mark'));
  assert.strictEqual(bad.length, 5, 'the rows of the table this test takes');
  for (const row of bad) refusedUntouched(`a value in the form "${row.name}"`, around(row.bytes), 'not-utf-8');
});

test('a config saved as UTF-16 is refused in both byte orders, with a mark and without', () => {
  const le = Buffer.from('{"keep":1}\n', 'utf16le');
  const be = Buffer.from(le).swap16();
  for (const [name, bytes] of [['LE', le], ['BE', be], ['LE with a mark', Buffer.concat([Buffer.from([0xff, 0xfe]), le])], ['BE with a mark', Buffer.concat([Buffer.from([0xfe, 0xff]), be])]]) refusedUntouched(name, bytes, 'utf-16');
});

test('a config whose values are not ASCII keeps them: Thai, a character outside the basic plane, and a real U+FFFD', () => {
  const { dir, cfg } = project();
  const held = { th: '\u0e44\u0e17\u0e22', plane: '\u{1f600}', mark: String.fromCharCode(0xfffd) };
  fs.writeFileSync(cfg, JSON.stringify(held));
  const r = run(dir);
  assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { ...held, mode: 'auto' });
});

// Every read error but "too large" was swallowed, so a config that exists but cannot be read was REPLACED,
// exit 0, with only the flag just set: every other key lost. Only "the file does not exist" means an empty config; any other read failure is refused. The witness takes
// read access from the file's owner (icacls on Windows, mode 000 elsewhere) and skips visibly where the owner can still read it (root, or no icacls).
const denyRead = (file) => {
  if (process.platform === 'win32') spawnSync('icacls', [file, '/deny', `${os.userInfo().username}:(RD)`], { timeout: 30000, stdio: 'ignore', env: bare(path.dirname(file)) });
  else fs.chmodSync(file, 0o000);
};
const allowRead = (file) => {
  if (process.platform === 'win32') spawnSync('icacls', [file, '/remove:d', os.userInfo().username], { timeout: 30000, stdio: 'ignore', env: bare(path.dirname(file)) });
  else fs.chmodSync(file, 0o600);
};
test('a config that exists but cannot be read is refused by name, never replaced: exit 1, nothing written, no backup', (t) => {
  const { dir, cfg } = project();
  const body = '{"keep":1,"other":"x"}\n';
  fs.writeFileSync(cfg, body);
  denyRead(cfg);
  let readable = true;
  try { fs.readFileSync(cfg); } catch { readable = false; }
  if (readable) { allowRead(cfg); t.skip('the owner can still read a file denied to it here (root, or no icacls)'); return; }
  let r;
  try { r = run(dir); } finally { allowRead(cfg); }
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(/FAIL .*: it exists but could not be read \(E[A-Z]+\) -- .*; nothing was written/.test(r.out), r.out);
  assert.strictEqual(fs.readFileSync(cfg, 'utf8'), body, 'the config is left byte for byte');
  assert.ok(!fs.existsSync(cfg + '.bak'), 'and no backup is made');
});

// The backup re-read the config BY NAME, unbounded and through a link, so it could back up other bytes than the ones that failed
// to parse. The backup is now written from the bytes the bounded read already holds. The witness stands in for a file changed between the two reads: a preload that
// answers any by-name read of the config with other bytes; the backup must still hold the malformed bytes that were read.
test('a malformed config is backed up from the bytes the bounded read holds, never re-read by name', () => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  const pre = path.join(tmp('reread'), 'reread.mjs');
  fs.writeFileSync(pre, "import fs from 'node:fs';\nconst orig = fs.readFileSync;\nfs.readFileSync = function (f, ...rest) {\n  if (typeof f === 'string' && f.endsWith('.json')) return Buffer.from('CHANGED');\n  return orig.call(this, f, ...rest);\n};\n");
  const r = run(dir, ['--mode', 'auto'], pre);
  assert.strictEqual(fs.readFileSync(cfg + '.bak', 'utf8'), '{oops', 'the backup holds the bytes that failed to parse: ' + r.out);
});

// A link at the .bak names the rebuilt config after the run, so the malformed bytes would be gone with exit words that say they were backed up
test('a .bak that is a link to the malformed config is no backup: refused, both left as they were', (t) => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  try { fs.symlinkSync(cfg, cfg + '.bak', 'file'); } catch (e) { t.skip(`no file link can be made here (${e.code})`); return; }
  const r = run(dir, ['--mode', 'auto']);
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(/FAIL .*\.bak: something else is already there/.test(r.out), r.out);
  assert.strictEqual(fs.readFileSync(cfg, 'utf8'), '{oops', 'the malformed config is still there');
  assert.ok(fs.lstatSync(cfg + '.bak').isSymbolicLink(), 'and so is the link');
});

// The path of the .bak is asked before the read and again after it is open. A link needs a right Windows does not always give, so the second answer is a stand-in: from the
// second read of the backup, the last one before the write, the path answers as a link, as it would when another program put one there between the two
test('a .bak that turns into a link between the look at it and the read is no backup: the malformed config stays', () => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  fs.writeFileSync(cfg + '.bak', '{oops');
  const pre = path.join(tmp('late'), 'late.mjs');
  fs.writeFileSync(pre, "import fs from 'node:fs';\nconst B = process.env.CFG_FILE + '.bak', o = fs.openSync, l = fs.lstatSync;\nlet reads = 0;\nfs.openSync = function (f, ...rest) { if (f === B) reads += 1; return o.call(this, f, ...rest); };\nfs.lstatSync = function (f, ...rest) { const st = l.call(this, f, ...rest); if (f === B && reads > 1) { st.isFile = () => false; st.isSymbolicLink = () => true; } return st; };\n");
  const r = run(dir, ['--mode', 'auto'], pre, { CFG_FILE: cfg });
  assert.deepStrictEqual([fs.readFileSync(cfg, 'utf8'), fs.readFileSync(cfg + '.bak', 'utf8')], ['{oops', '{oops'], r.out);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /FAIL .*\.bak: the backup changed while this ran/);
});

// A pipe has no end to read to and no writer to wait for: at the config's path or at the .bak it is refused at once, never opened and waited on
for (const [at, words] of [['', /FAIL .*: /], ['.bak', /FAIL .*\.bak: something else is already there/]]) {
  test(`a pipe at the config's path${at && ' plus ' + at} is refused at once`, (t) => {
    const { dir, cfg } = project();
    if (at) fs.writeFileSync(cfg, '{oops');
    spawnSync('mkfifo', [cfg + at], { timeout: 30000, stdio: 'ignore', env: bare(dir) });
    const made = fs.lstatSync(cfg + at, { throwIfNoEntry: false });
    if (!made?.isFIFO()) { t.skip('no pipe can be made at a path here'); return; }
    const r = run(dir, ['--mode', 'auto']);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, words);
    assert.ok(fs.lstatSync(cfg + at).isFIFO(), 'the pipe is left');
  });
}

// What another program saves at the config's path while this runs was never read, so it is never replaced. A preload stands in for that program: it saves at one chosen
// call of this script. The witness is that program's bytes: they must still be on disk.
function saverPreload(when) {
  const p = path.join(tmp('saver'), 'saver.mjs');
  const save = "const save = () => { done = true; write(process.env.CFG_FILE, Buffer.from(process.env.CFG_SAVED, 'base64')); };";
  const at = {
    'the writable check': "const o = fs.openSync; fs.openSync = function (f, flag, ...rest) { if (!done && flag === 'r+') save(); return o.call(this, f, flag, ...rest); };",
    'the first look at a missing config': "const o = fs.openSync; fs.openSync = function (f, ...rest) { if (done || f !== process.env.CFG_FILE) return o.call(this, f, ...rest); try { return o.call(this, f, ...rest); } finally { save(); } };",
    'the backup': "const o = fs.openSync; fs.openSync = function (f, ...rest) { const fd = o.call(this, f, ...rest); if (!done && f === process.env.CFG_FILE + '.bak') save(); return fd; };",
    'the look at the backup path': "const l = fs.lstatSync; fs.lstatSync = function (f, ...rest) { const st = l.call(this, f, ...rest); if (!done && f === process.env.CFG_FILE) save(); return st; };",
    'the read': 'let at = -1; const o = fs.openSync; fs.openSync = function (f, ...rest) { const fd = o.call(this, f, ...rest); if (f === process.env.CFG_FILE) at = fd; return fd; }; const r = fs.readSync; fs.readSync = function (fd, ...rest) { if (!done && fd === at) save(); return r.call(this, fd, ...rest); };',
  }[when];
  fs.writeFileSync(p, `import fs from 'node:fs';\nconst write = fs.writeFileSync;\nlet done = false;\n${save}\n${at}\n`);
  return p;
}
for (const [name, before, when, saved, backup] of [
  ['a key just added', '{"keep":1}\n', 'the writable check', '{"keep":1,"new":2}\n'],
  ['the same length, other bytes', '{"keep":1}\n', 'the writable check', '{"keep":2}\n'],
  ['a file that is not text', '{"keep":1}\n', 'the writable check', [0xff, 0xfe, 0x7b, 0x00]],
  ['a repaired config, before the backup', '{oops', 'the writable check', '{"keep":1}\n'],
  ['a repaired config, after the backup', '{oops', 'the backup', '{"keep":1}\n', '{oops'],
  ['a config where there was none', null, 'the first look at a missing config', '{"keep":1}\n'],
  ['a config cut short while it is read', '{"keep":1}\n', 'the read', ''],
]) {
  test(`a config that another program saves while this runs is never replaced: ${name}`, () => {
    const { dir, cfg } = project();
    if (before !== null) fs.writeFileSync(cfg, before);
    const r = run(dir, ['--mode', 'auto'], saverPreload(when), { CFG_FILE: cfg, CFG_SAVED: Buffer.from(saved).toString('base64') });
    assert.ok(Buffer.from(saved).equals(fs.readFileSync(cfg)), 'what the other program saved is on disk: ' + r.out);
    assert.strictEqual(r.code, 1, r.out);
    assert.ok(/FAIL .*: it changed while this ran -- re-run; /.test(r.out), r.out);
    assert.ok(r.out.includes(backup ? `only the backup ${cfg}.bak was written` : 'nothing was written'), r.out);
    assert.deepStrictEqual(listing(dir), backup ? ['.{{TOOL}}.json', '.{{TOOL}}.json.bak'] : ['.{{TOOL}}.json'], 'and nothing else is left');
  });
}

test('a backup that another program makes after this run saw none is never replaced', () => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  const r = run(dir, ['--mode', 'auto'], saverPreload('the look at the backup path'), { CFG_FILE: cfg + '.bak', CFG_SAVED: Buffer.from('theirs').toString('base64') });
  assert.strictEqual(fs.readFileSync(cfg + '.bak', 'utf8'), 'theirs', r.out);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /FAIL .*\.bak: something else is already there, .*nothing was written/);
  assert.strictEqual(fs.readFileSync(cfg, 'utf8'), '{oops', 'and the malformed config is left');
  assert.deepStrictEqual(listing(dir), ['.{{TOOL}}.json', '.{{TOOL}}.json.bak']);
});

test('a backup that cannot be written whole is taken away again, and the malformed config is left', () => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{oops');
  const full = path.join(tmp('full'), 'full.mjs');
  fs.writeFileSync(full, "import fs from 'node:fs';\nconst w = fs.writeFileSync;\nfs.writeFileSync = function (f, data, ...rest) { w.call(this, f, data.subarray(0, 2), ...rest); throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };\n");
  const r = run(dir, ['--mode', 'auto'], full);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /FAIL .*\.bak: the backup could not be written \(ENOSPC\).*nothing was written/);
  assert.deepStrictEqual([listing(dir), fs.readFileSync(cfg, 'utf8')], [['.{{TOOL}}.json'], '{oops']);
});

// Another program puts a file of its own at the .bak: once the backup stands, or in the middle of a write that then fails. Either way that file and the malformed config stay
for (const [name, body, words] of [
  ['after it was written', "const c = fs.closeSync; let done = false; const o = fs.openSync; let at = -1; fs.openSync = function (f, ...rest) { const fd = o.call(this, f, ...rest); if (f === B && !done) at = fd; return fd; }; fs.closeSync = function (fd) { c.call(this, fd); if (!done && fd === at) { done = true; swap(); } };", /FAIL .*\.bak: the backup changed while this ran -- re-run; the malformed config .* was left untouched/],
  ['while its write fails', "fs.writeFileSync = function () { swap(); throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };", /FAIL .*\.bak: the backup could not be written \(ENOSPC\)/],
]) {
  test(`a backup that another program replaced is neither deleted nor taken for this run's: ${name}`, () => {
    const { dir, cfg } = project();
    fs.writeFileSync(cfg, '{oops');
    const pre = path.join(tmp('swap'), 'swap.mjs');
    fs.writeFileSync(pre, `import fs from 'node:fs';\nconst B = process.env.CFG_FILE + '.bak', w = fs.writeFileSync;\nconst swap = () => { fs.unlinkSync(B); w.call(fs, B, 'theirs'); };\n${body}\n`);
    const r = run(dir, ['--mode', 'auto'], pre, { CFG_FILE: cfg });
    assert.deepStrictEqual([fs.readFileSync(cfg + '.bak', 'utf8'), fs.readFileSync(cfg, 'utf8')], ['theirs', '{oops'], r.out);
    assert.strictEqual(r.code, 1, r.out);
    assert.match(r.out, words);
  });
}

// AccessSync(W_OK) sees only the read-only attribute on Windows, never an ACL, and the rename needs DELETE on the
// target, not WRITE, so a config its user denied write to (icacls /deny <user>:(WD)) was replaced. Windows only; elsewhere the read-only test above is the same case.
// The hosted Windows image disables UAC (actions/runner-images, images/windows/scripts/build/Configure-BaseImage.ps1,
// Disable-UserAccessControl, ConsentPromptBehaviorAdmin 0) and runs the job as an administrator; there the config was replaced, so configure's own r+ open succeeded
// after the deny: the deny did not bind that process. The leg now PROBES the capability instead of naming a platform: it runs where icacls sets a deny that an open for
// writing then meets, and skips visibly, with the reason, where icacls is missing or the deny does not bind.
test('an existing config whose owner is denied write by an ACL is refused like a read-only one', (t) => {
  const { dir, cfg } = project();
  const body = '{"keep":1,"mode":"off"}\n';
  fs.writeFileSync(cfg, body);
  const icacls = (...a) => spawnSync('icacls', [cfg, ...a], { timeout: 30000, stdio: 'ignore', env: bare(path.dirname(cfg)) });
  const denied = icacls('/deny', `${os.userInfo().username}:(WD)`);
  if (denied.error || denied.status !== 0) { t.skip(`no ACL deny can be set here (icacls ${denied.error ? denied.error.code : 'exit ' + denied.status}); the read-only test covers this case`); return; }
  let binds = false;
  try { fs.closeSync(fs.openSync(cfg, 'r+')); } catch { binds = true; }
  if (!binds) { icacls('/remove:d', os.userInfo().username); t.skip('the ACL deny does not bind this process (an open for writing still succeeds, as for an elevated administrator on a runner with UAC disabled), so the refusal cannot be witnessed here'); return; }
  let r;
  try { r = run(dir, ['--mode', 'auto']); } finally { icacls('/remove:d', os.userInfo().username); }
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes('nothing was written'), r.out);
  assert.strictEqual(fs.readFileSync(cfg, 'utf8'), body, 'the config is left byte for byte');
  assert.ok(!fs.existsSync(cfg + '.bak'), 'and no backup is made');
});

// A junction at the config path (a folder link any user may make on Windows) was handled, refused with nothing written outside, but no
// test held it. The junction points at a folder outside the project; after the run that folder holds only what it held, and no temp file is left beside the config.
test('a junction at the config path is refused, and nothing is written through it or left beside it', (t) => {
  const { dir, cfg } = project();
  const outside = tmp('junction-target');
  fs.writeFileSync(path.join(outside, 'held.txt'), 'held\n');
  try { fs.symlinkSync(outside, cfg, 'junction'); } catch (e) { t.skip(`no folder link can be made here (${e.code})`); return; }
  const before = fs.readdirSync(path.dirname(cfg)).sort();
  const r = run(dir, ['--mode', 'auto']);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /it is a link, .*nothing was written/);
  assert.deepStrictEqual(fs.readdirSync(outside), ['held.txt'], 'nothing was written through the junction');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(cfg)).sort(), before, 'no temp file or backup is left beside the config');
});

test('a junction at the config path to a folder that is gone is refused as a link, never read as a config that is not there', (t) => {
  const { dir, cfg } = project();
  try { fs.symlinkSync(path.join(tmp('gone'), 'gone'), cfg, 'junction'); } catch (e) { t.skip(`no folder link can be made here (${e.code})`); return; }
  const r = run(dir, ['--mode', 'auto']);
  assert.strictEqual(r.code, 1, r.out);
  assert.match(r.out, /it is a link, .*nothing was written/);
  assert.ok(fs.lstatSync(cfg).isSymbolicLink(), 'the link is left');
});

// Ruled: REFUSE. A rename replaces the directory entry, so a config its user made read-only was replaced on POSIX,
// where the old in-place write refused; on Windows the rename failed with a sentence that did not name the cause. An existing config that is not writable is now refused
// with a sentence before anything is backed up or written, on every system: an open for writing (r+) is refused by the read-only bits on POSIX and by the read-only
// attribute on Windows (the accessSync(W_OK) that stood before that open was dropped). The test skips visibly only where the owner writes past
// the bits anyway (root).
test('an existing config that is read-only is refused by name before anything is backed up or written', (t) => {
  const { dir, cfg } = project();
  fs.writeFileSync(cfg, '{"mode":"off"}\n');
  fs.chmodSync(cfg, 0o444);
  let writable = true;
  try { fs.accessSync(cfg, fs.constants.W_OK); } catch { writable = false; }
  if (writable) { fs.chmodSync(cfg, 0o644); t.skip('the owner writes past read-only bits here (root)'); return; }
  let r;
  try { r = run(dir); } finally { fs.chmodSync(cfg, 0o644); }
  assert.strictEqual(r.code, 1, r.out);
  assert.ok(r.out.includes(': it is read-only -- make it writable'), r.out);
  assert.ok(r.out.includes('nothing was written'), r.out);
  assert.strictEqual(fs.readFileSync(cfg, 'utf8'), '{"mode":"off"}\n', 'the read-only config is left byte for byte');

  const m = project(); // a read-only MALFORMED config: refused before a read-only .bak is made
  fs.writeFileSync(m.cfg, '{oops');
  fs.chmodSync(m.cfg, 0o444);
  let rm;
  try { rm = run(m.dir); } finally { fs.chmodSync(m.cfg, 0o644); }
  assert.strictEqual(rm.code, 1, rm.out);
  assert.ok(!fs.existsSync(m.cfg + '.bak'), 'no backup is made of a config the run will not replace');
});

test('the configurator runs whatever type the package.json beside it names', () => {
  for (const type of ['module', 'commonjs']) {
    const { dir, cfg } = project();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type }));
    const r = run(dir);
    assert.deepEqual([r.code, fs.existsSync(cfg)], [0, true], type + r.out);
  }
});
test('with no config there, one is made that holds only what was set, in the project and in the global folder that did not exist', () => {
  for (const args of [['--mode', 'off'], ['--global', '--mode', 'off']]) {
    const { dir } = project();
    const r = run(dir, args);
    assert.strictEqual(r.code, 0, r.out);
    const at = args[0] === '--global' ? path.join(dir, '.claude') : dir;
    assert.deepStrictEqual(listing(at), ['.{{TOOL}}.json'], r.out);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(at, '.{{TOOL}}.json'), 'utf8')), { mode: 'off' });
  }
});

test('a wrong argument is refused before anything is written: a malformed config is not backed up for it', () => {
  for (const args of [['--bogus', 'x'], ['--mode', 'sideways'], ['--mode', 'auto', '--bogus']]) {
    const { dir, cfg } = project();
    fs.writeFileSync(cfg, '{oops');
    const r = run(dir, args);
    assert.strictEqual(r.code, 1, r.out);
    assert.deepStrictEqual(listing(dir), ['.{{TOOL}}.json'], args.join(' ') + ': ' + r.out);
    assert.strictEqual(fs.readFileSync(cfg, 'utf8'), '{oops');
  }
});

// An unknown flag is an error, so its usage goes to stderr with a non-zero exit and stdout stays empty (coding-style, User-Invoked CLI
// Surface); --help still prints usage to stdout and exits 0.
test('an unknown flag prints its usage on stderr and exits 1, with nothing on stdout; --help prints on stdout and exits 0', () => {
  const { dir } = project();
  const cli = (args) => spawnSync(process.execPath, ['--max-old-space-size=256', path.join('scripts', 'configure.mjs'), ...args], { cwd: dir, encoding: 'utf8', timeout: 30000, env: sandbox(dir) });
  const bad = cli(['--no-such-flag']);
  assert.strictEqual(bad.status, 1, bad.stdout + bad.stderr);
  assert.strictEqual(bad.stdout, '', 'nothing on stdout: ' + bad.stdout);
  assert.ok(bad.stderr.includes("Unrecognized option '--no-such-flag'") && bad.stderr.includes('Usage:'), bad.stderr);
  const help = cli(['--help']);
  assert.strictEqual(help.status, 0);
  assert.ok(help.stdout.includes('Usage:'), help.stdout);
});
