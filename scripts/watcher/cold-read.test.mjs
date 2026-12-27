// cold-read: the COLD sources of an instance are read by hand, compared with their own last-seen state, and printed in the digests' shape. Hermetic: a stub fetch, no network, no Worker.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sandboxEnv } from '../lib/sandbox-env.mjs';

// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-read-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
import { coldRead } from './cold-read.mjs';
import { pickRun } from './watcher.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const atom = (...titles) => `<feed>${titles.map((t, i) => `<entry><id>${t}-${i}</id><title>${t}</title><link href="https://example.invalid/${t}"/></entry>`).join('')}</feed>`;
const config = {
  instance: 'demo', maxPerRun: 5,
  sources: [
    { id: 'hot-one', name: 'Hot', url: 'https://example.invalid/hot', kind: 'atom', everyHours: 1 },
    { id: 'cold-feed', name: 'Cold feed', url: 'https://example.invalid/cold-feed', kind: 'atom', everyHours: 24, tier: 'cold' },
    { id: 'cold-page', name: 'Cold page', url: 'https://example.invalid/cold-page', kind: 'raw', everyHours: 24, tier: 'cold' },
  ],
};
const stub = (bodies, calls = []) => async (url) => {
  calls.push(String(url));
  const b = bodies[String(url)];
  if (b === undefined) return { ok: false, status: 503, headers: { get: () => null } };
  return { ok: true, status: 200, headers: { get: () => null }, body: new Response(b).body };
};
const NOW = Date.parse('2026-11-16T12:00:00Z');

test('the first read baselines every cold source and reports none as a change; the hot source is never fetched -- 16l', async () => {
  const calls = [];
  const r = await coldRead({ config, state: { v: 1, sources: {} }, fetchFn: stub({ 'https://example.invalid/cold-feed': atom('v1.0.0'), 'https://example.invalid/cold-page': 'page one' }, calls), now: NOW });
  assert.deepStrictEqual(calls, ['https://example.invalid/cold-feed', 'https://example.invalid/cold-page'], 'cold sources only, in order, one at a time');
  assert.match(r.text, /Baselined 2 source\(s\)/);
  assert.doesNotMatch(r.text, /Changed \(/);
  assert.deepStrictEqual(Object.keys(r.next.sources).sort(), ['cold-feed', 'cold-page']);
  assert.match(r.text, /2 cold source\(s\) read, 0 changed, 2 baselined, 0 failing/);
});

test('a second read prints exactly what changed since the last-seen state, in the digest shape with its change list, and an unchanged source prints nothing', async () => {
  const a = await coldRead({ config, state: { v: 1, sources: {} }, fetchFn: stub({ 'https://example.invalid/cold-feed': atom('v1.0.0'), 'https://example.invalid/cold-page': 'page one' }), now: NOW });
  const b = await coldRead({ config, state: a.next, fetchFn: stub({ 'https://example.invalid/cold-feed': atom('v1.1.0', 'v1.0.0'), 'https://example.invalid/cold-page': 'page one' }), now: NOW + 7 * 86400000 });
  assert.match(b.text, /Changed \(1\):\n {2}Cold feed: v1\.0\.0 -> v1\.1\.0/);
  assert.doesNotMatch(b.text, /Cold page/, 'an unchanged page is not mentioned');
  assert.match(b.text, /--- change list \(JSON lines, schema v1\) ---\n\{"v":1,"instance":"demo","at":"2026-11-23T12:00:00\.000Z","kind":"changed","id":"cold-feed"/);
  assert.strictEqual(b.next.sources['cold-feed'].key.includes('v1.1.0'), true);
});

test('a cold github row is asked with the key it is given, named in the error when it is refused, and refused alone when there is none', async () => {
  const url = 'https://api.github.com/repos/o/r/releases?per_page=10'; const value = 'planted_' + 'cold'.repeat(6); // made up
  const gh = { ...config, sources: [{ id: 'gh', name: 'Gh', url, kind: 'github', everyHours: 24, tier: 'cold' }, config.sources[2]] };
  const seen = []; const answer = (status) => async (u, init) => { seen.push([u, init.headers.authorization]); return u === url ? new Response(JSON.stringify([{ tag_name: 'v1', name: 'v1', published_at: '2026-11-01T00:00:00Z' }]), { status }) : new Response('page one'); };
  const read = (status, github) => coldRead({ config: gh, state: { v: 1, sources: {} }, fetchFn: answer(status), now: NOW, github });
  assert.match((await read(200, { name: 'SOME_KEY', value })).text, /2 cold source\(s\) read, 0 changed, 2 baselined/); assert.deepStrictEqual(seen, [[url, 'Bearer ' + value], ['https://example.invalid/cold-page', undefined]]);
  const no = await read(401, { name: 'SOME_KEY', value }); assert.ok(no.text.includes('Gh - HTTP 401: GitHub refused the key SOME_KEY') && !no.text.includes(value));
  seen.length = 0; const none = await read(200, undefined); assert.ok(none.text.includes('Gh - GITHUB_PUBLIC_READ_TOKEN is not set, or is no key: not asked')); assert.deepStrictEqual(seen.map((s) => s[0]), ['https://example.invalid/cold-page']);
});

test('a cold source past its until day is not asked, and the read names it; on that day it still is', async () => {
  const dated = { ...config, sources: config.sources.map((s) => (s.id === 'cold-page' ? { ...s, until: '2026-11-15' } : s)) };
  const calls = [], fetchFn = stub({ 'https://example.invalid/cold-feed': atom('v1.0.0'), 'https://example.invalid/cold-page': 'page one' }, calls);
  const r = await coldRead({ config: dated, state: { v: 1, sources: {} }, fetchFn, now: NOW });
  assert.deepStrictEqual(calls, ['https://example.invalid/cold-feed']);
  assert.match(r.text, /^Not asked, by their `until`: cold-page$/m);
  assert.match(r.text, /1 cold source\(s\) read, 0 changed, 1 baselined, 0 failing/);
  calls.length = 0;
  const last = await coldRead({ config: dated, state: { v: 1, sources: {} }, fetchFn, now: Date.parse('2026-11-15T23:59:59Z') });
  assert.strictEqual(calls.length, 2); assert.doesNotMatch(last.text, /Not asked/);
});

test('a source that does not answer is named under Failing and the run is not clean; its earlier state is kept', async () => {
  const a = await coldRead({ config, state: { v: 1, sources: {} }, fetchFn: stub({ 'https://example.invalid/cold-feed': atom('v1.0.0'), 'https://example.invalid/cold-page': 'page one' }), now: NOW });
  const b = await coldRead({ config, state: a.next, fetchFn: stub({ 'https://example.invalid/cold-page': 'page one' }), now: NOW });
  assert.strictEqual(b.failing.length, 1);
  assert.match(b.text, /Failing \(1\):\n {2}Cold feed - HTTP 503 \(https:\/\/example\.invalid\/cold-feed\)/);
  assert.deepStrictEqual(b.next.sources['cold-feed'], a.next.sources['cold-feed'], 'a failed read forgets nothing');
});

test('the registries\' cold sources never ride the cron and each is read here: no cold source is picked by pickRun at any hour of the week', async () => {
  for (const name of ['kolwen', 'thecolliery']) {
    const c = (await import(`./sources/${name}.mjs`)).default;
    const cold = c.sources.filter((s) => s.tier === 'cold').map((s) => s.id);
    for (let h = 0; h < 168; h++) for (const s of pickRun(c.sources, h, 1e9).run) assert.ok(!cold.includes(s.id), `${name}: ${s.id} at hour ${h}`);
  }
});

test('CLI: -h prints the usage and exits 0; an unknown flag, no instance or an unknown instance is exit 64; a state file that is not ours is exit 1 and nothing is fetched', () => {
  const run = (args) => spawnSync(process.execPath, ['--max-old-space-size=512', path.join(HERE, 'cold-read.mjs'), ...args], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(BOX, {}, { PATH: process.env.PATH }) });
  const h = run(['-h']);
  assert.strictEqual(h.status, 0); assert.match(h.stdout, /usage: node "[^"]+\/scripts\/watcher\/cold-read\.mjs" <instance>/);
  assert.strictEqual(run(['--nope', 'thecolliery']).status, 64);
  assert.strictEqual(run([]).status, 64);
  assert.strictEqual(run(['nobody']).status, 64);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-read-'));
  try {
    const bad = path.join(dir, 'state.json');
    fs.writeFileSync(bad, '{"v":2}\n');
    const r = run(['thecolliery', `--state=${bad}`, '--dry-run']);
    assert.strictEqual(r.status, 1); assert.match(r.stderr, /cannot be read/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 29b (queue row UMB4-115 part (b)): the entry guard was `catch { return true; }`, so an import where process.argv[1] is a path that names no file ran the command. Imported that way it now
// runs nothing: no output, exit 0. (Run with no instance, the command prints "name an instance" and exits 64, so the old guard shows on both.)
test('cold-read.mjs imported with an argv path that names no file does not run: the entry guard fails closed -- RED before 29b', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cold-import-'));
  try {
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(path.join(HERE, 'cold-read.mjs')).href)})`, path.join(dir, 'nosuchfolder', 'cold-read.mjs')], { encoding: 'utf8', timeout: 60000, cwd: dir, env: sandboxEnv(dir, {}, { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, SYSTEMROOT: process.env.SYSTEMROOT }) });
    assert.strictEqual(r.stdout + r.stderr, '', 'the import ran the command: ' + (r.stdout + r.stderr).slice(0, 120));
    assert.strictEqual(r.status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
