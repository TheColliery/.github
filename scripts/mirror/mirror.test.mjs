import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { parseReleases, assetKey, validateConfig, runOnce, settle, buildFailureMail, FAIL_RUNS, BUDGET, TOKEN_NAME, USER_AGENT } from './mirror.mjs';
import { accept, verifySignature, MAX_BODY } from './hook.mjs';
import config from './config.mjs';
import worker from './worker.mjs';

const OWNER = 'DemoOrg';
const cfg = (over = {}) => ({ org: OWNER, keep: 2, repos: ['alpha', 'beta'], ...over });
const TOKEN = 'made-up-key-0001';
// the releases of one repository, the newest first, a day apart
const tags = (...names) => names.map((tag_name, i) => ({ tag_name, draft: false, published_at: new Date(1_600_000_000_000 - i * 86_400_000).toISOString() }));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

let clock = 1_700_000_000_000; const tick = () => (clock += 1000); // the one clock of the overlap tests: a stored object and a run's start each take the next second

// R2 bucket fake: put consumes a stream or buffer, checks {sha256} the way R2 does, list pages by cursor.
function fakeBucket(initial = {}) {
  const objects = new Map(Object.entries(initial).map(([k, v]) => [k, { body: Buffer.from(v), meta: {}, uploaded: new Date(0) }]));
  const calls = { put: [], delete: [] };
  return {
    objects, calls,
    async head(key) { const o = objects.get(key); return o ? { key, size: o.body.length, customMetadata: o.meta.customMetadata } : null; },
    async get(key) { const o = objects.get(key); return o ? { text: async () => o.body.toString('utf8') } : null; },
    async put(key, value, opts = {}) {
      const body = Buffer.from(typeof value === 'string' ? value : await new Response(value).arrayBuffer());
      if (opts.sha256 && sha(body) !== opts.sha256) throw new Error('checksum mismatch');
      objects.set(key, { body, meta: opts, uploaded: new Date(tick()) }); calls.put.push(key);
      return { key, size: body.length };
    },
    async delete(keys) { for (const k of [].concat(keys)) { objects.delete(k); calls.delete.push(k); } },
    async list({ prefix = '', cursor, limit = 3 } = {}) {
      limit = Math.min(limit, 3); // a small page, so a listing that is not followed to its end shows
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const page = all.slice(from, from + limit);
      return { objects: page.map((key) => ({ key, size: objects.get(key).body.length, uploaded: objects.get(key).uploaded })), truncated: from + limit < all.length, cursor: String(from + limit) };
    },
  };
}

// GitHub fake: the API's release lists, an asset's address that answers with a redirect to the file host, and the bytes there. `seen` records every request.
function fakeGitHub({ releases = {}, lists = {}, failAssets = false, failList = [], seen = [], moveTo = (id) => `https://release-assets.githubusercontent.com/f/${id}?sig=signed-part` } = {}) {
  const all = Object.entries(releases).flatMap(([at, files]) => files.map((f) => ({ at, f })));
  const assetsOf = (repo, tag) => all.flatMap(({ at, f }, id) => (at === `${repo}/${tag}` ? [{ name: f.name, state: f.state ?? 'uploaded', size: f.size ?? Buffer.byteLength(f.body), url: f.url ?? `https://api.github.com/repos/DemoOrg/${repo}/releases/assets/${id}`, browser_download_url: `https://github.com/DemoOrg/${repo}/releases/download/${tag}/${f.name}`, digest: f.noDigest ? null : 'sha256:' + (f.digest ?? sha(f.body)) }] : []));
  const fetchFn = async (url, init = {}) => {
    seen.push({ url, headers: init.headers, redirect: init.redirect });
    const a = /^https:\/\/api\.github\.com\/repos\/DemoOrg\/([^/]+)\/releases\?per_page=10$/.exec(url);
    if (a) return failList.includes(a[1]) ? new Response('no', { status: 500 }) : Response.json((lists[a[1]] ?? []).map((r) => ({ ...r, assets: assetsOf(a[1], r.tag_name) })));
    const r = /^https:\/\/api\.github\.com\/repos\/DemoOrg\/[^/]+\/releases\/assets\/(\d+)$/.exec(url);
    if (r) return failAssets ? new Response('blocked', { status: 403 }) : new Response(null, { status: 302, headers: { location: moveTo(r[1]) } });
    const d = /^https:\/\/release-assets\.githubusercontent\.com\/f\/(\d+)\?sig=signed-part$/.exec(url);
    if (d) {
      const { f } = all[d[1]]; const body = f.served ?? f.body;
      return new Response(body, { status: f.missing ? 404 : 200, headers: { 'content-length': String(f.claimed ?? Buffer.byteLength(body)) } });
    }
    return new Response('?', { status: 404 });
  };
  return { fetchFn, seen };
}
const run = (over) => runOnce({ config: cfg(), now: 1_700_000_000_000, token: TOKEN, ...over });
const hostOf = (s) => new URL(s.url).hostname; // parsed, not substring-matched (CodeQL js/incomplete-url-substring-sanitization)

test('parseReleases gives the published releases, the newest first by their day of publication, and leaves out a draft, a repeat and a tag that is no safe key segment', () => {
  const at = { org: 'O', repo: 'r' }; const of = (list) => parseReleases(list, at).map((r) => r.tag);
  assert.deepEqual(of(tags('v2.0.0', 'v1.9.0', 'v1.8.0')), ['v2.0.0', 'v1.9.0', 'v1.8.0']);
  assert.deepEqual(of(tags('v3', 'v2', 'v1').toReversed()), ['v3', 'v2', 'v1'], 'whatever order the list has');
  assert.deepEqual(of([...tags('v1'), { ...tags('v2')[0], draft: true }, ...tags('v1'), null]), ['v1']);
  assert.deepEqual(of(tags('v1', 'a/b', '..', 'x y', 'v1..2', 'v2')), ['v1', 'v2']);
  assert.deepEqual(of([]), []);
  for (const bad of [null, {}, { message: 'Not Found' }, 'text']) assert.throws(() => parseReleases(bad, at), /no list of releases/);
});

test('parseReleases names each asset with its size and checksum, and no address for one that is not uploaded or not at this repository of the API', () => {
  const d = 'a'.repeat(64); const own = 'https://api.github.com/repos/O/r/releases/assets/';
  const asset = (over) => ({ name: 'one.zip', state: 'uploaded', size: 3, url: own + '7', digest: 'sha256:' + d, ...over });
  const of = (over) => parseReleases([{ ...tags('v1')[0], assets: [asset(over)] }], { org: 'O', repo: 'r' })[0].assets[0];
  assert.deepEqual(of({}), { name: 'one.zip', size: 3, url: own + '7', digest: d });
  for (const digest of [null, undefined, 'sha512:' + d, 'sha256:short']) assert.equal(of({ digest }).digest, null);
  for (const over of [{ state: 'starter' }, { url: 'https://api.github.com/repos/O/other/releases/assets/7' }, { url: 'https://evil.example/repos/O/r/releases/assets/7' }, { url: own + '7/../8' }, { url: own.replace('/r/', '/q/') + '7' }, { url: undefined }]) assert.equal(of(over).url, null, JSON.stringify(over));
  assert.deepEqual(parseReleases(tags('v1'), { org: 'O', repo: 'r' })[0].assets, []);
});

test('assetKey is <repo>/<tag>/<file> and refuses any segment that could climb or split the path', () => {
  assert.equal(assetKey('CoalMine', 'v3.22.1', 'rot-canary.zip'), 'CoalMine/v3.22.1/rot-canary.zip');
  for (const bad of [['a/b', 'v1', 'f'], ['r', '..', 'f'], ['r', 'v1', '../f'], ['r', 'v1', 'a/b'], ['r', 'v1', ''], ['r', 'v1', 'f\nx']]) assert.throws(() => assetKey(...bad));
});

test('validateConfig accepts a sound config and names the first fault otherwise', () => {
  assert.equal(validateConfig(cfg()), null);
  for (const bad of [null, cfg({ org: 'bad org' }), cfg({ keep: 0 }), cfg({ keep: 6 }), cfg({ repos: [] }), cfg({ repos: ['a', 'a'] }), cfg({ repos: ['a/b'] }), cfg({ repos: 'alpha' })]) assert.equal(typeof validateConfig(bad), 'string');
});

test('a new release is copied under <repo>/<tag>/<file>, its checksum enforced, and a marker written last', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1.0.0') }, releases: { 'alpha/v1.0.0': [{ name: 'a.zip', body: 'AAA' }, { name: 'SHA256SUMS.txt', body: 'sums' }] } });
  const bucket = fakeBucket();
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.equal(bucket.objects.get('alpha/v1.0.0/a.zip').body.toString(), 'AAA');
  assert.equal(bucket.objects.get('alpha/v1.0.0/a.zip').meta.sha256, sha('AAA'));
  assert.equal(bucket.objects.get('alpha/v1.0.0/a.zip').meta.httpMetadata.contentType, 'application/zip');
  assert.equal(bucket.objects.get('alpha/v1.0.0/SHA256SUMS.txt').meta.httpMetadata.contentType, 'text/plain; charset=utf-8');
  assert.equal(bucket.objects.get('alpha/v1.0.0/a.zip').meta.customMetadata.sha256, sha('AAA'));
  assert.deepEqual(bucket.calls.put.filter((k) => k.startsWith('.mirror/alpha')), ['.mirror/alpha/v1.0.0.json']);
  assert.ok(bucket.calls.put.indexOf('.mirror/alpha/v1.0.0.json') > bucket.calls.put.indexOf('alpha/v1.0.0/SHA256SUMS.txt'));
  assert.deepEqual(JSON.parse(bucket.objects.get('.mirror/alpha/v1.0.0.json').body.toString()).files.map((f) => f.name), ['a.zip', 'SHA256SUMS.txt']);
  assert.equal(out.copied, 2); assert.equal(out.errors, 0);
});

test('the key goes to the API alone: every request names TheColliery, none asks a page of github.com, and the file host is asked without it', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A' }] } });
  const bucket = fakeBucket(); const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.deepEqual(gh.seen.map(hostOf), ['api.github.com', 'api.github.com', 'api.github.com', 'release-assets.githubusercontent.com']);
  for (const s of gh.seen) { assert.equal(s.headers['user-agent'], USER_AGENT); assert.equal(s.redirect, 'manual'); assert.equal(s.headers.authorization, hostOf(s) === 'api.github.com' ? 'Bearer ' + TOKEN : undefined); }
  assert.equal(USER_AGENT, 'TheColliery-release-mirror/1 (+https://thecolliery.org)');
  assert.ok(![...bucket.objects.values()].some((o) => o.body.includes(TOKEN) || o.body.includes('signed-part')) && !JSON.stringify(out).includes(TOKEN));
});

test('an address the API names that is no file host of GitHub is not asked, and is not quoted', async () => {
  for (const to of ['https://evil.example/f/0?sig=signed-part', 'http://release-assets.githubusercontent.com/f/0', 'https://githubusercontent.com.evil.example/f/0', 'https://evilgithubusercontent.com/f/0', 'https://github.com/DemoOrg/alpha/releases/download/v1/a.zip', '/f/0', '']) {
    const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A' }] }, moveTo: () => to });
    const bucket = fakeBucket(); const out = await run({ bucket, fetchFn: gh.fetchFn });
    assert.ok(gh.seen.every((s) => hostOf(s) === 'api.github.com'), to);
    assert.deepEqual(out.problems, ['alpha@v1: a.zip: the API named no file host of GitHub'], to);
    assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
  }
});

test('with no key, or a value that no header can carry, nothing is asked or pruned and the run is a failed one; a key that is refused is named', async () => {
  for (const token of [undefined, '', 'made-up\nkey', 'made up']) {
    const gh = fakeGitHub({ lists: { alpha: tags('v1') } }); const bucket = fakeBucket({ 'alpha/v0/a.zip': 'x' });
    const out = await run({ bucket, fetchFn: gh.fetchFn, token });
    assert.equal(gh.seen.length, 0); assert.equal(out.errors, 1); assert.ok(out.problems[0].includes(TOKEN_NAME) && !out.problems[0].includes('made'));
    assert.ok(bucket.objects.has('alpha/v0/a.zip')); assert.equal(JSON.parse(bucket.objects.get('.mirror/last-run.json').body.toString()).errors, 1);
  }
  const out = await run({ bucket: fakeBucket(), fetchFn: async () => new Response('{}', { status: 401 }) });
  assert.equal(out.problems[0], 'alpha: release list HTTP 401, the key in GITHUB_PUBLIC_READ_TOKEN is refused');
});

test('a release that already has its marker costs one list request and nothing else', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A' }] } });
  const bucket = fakeBucket();
  await run({ bucket, fetchFn: gh.fetchFn });
  const before = gh.seen.length; bucket.calls.put.length = 0;
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.deepEqual(gh.seen.slice(before).map((s) => new URL(s.url).pathname), ['/repos/DemoOrg/alpha/releases', '/repos/DemoOrg/beta/releases']);
  assert.equal(out.copied, 0);
  assert.deepEqual(bucket.calls.put, ['.mirror/last-run.json']);
});

test('a file that joins a release, or takes the place of another, after the copy is copied by the next run; a marker of the reader before this one holds by name and size', async () => {
  const bucket = fakeBucket(); const at = (files) => run({ bucket, fetchFn: fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': files } }).fetchFn });
  const a = { name: 'a.zip', body: 'AAA' };
  assert.equal((await at([])).releasesDone, 1);
  assert.equal((await at([a])).copied, 1);
  assert.equal((await at([a, { name: 'b.zip', body: 'B' }])).copied, 1);
  assert.equal((await at([{ name: 'a.zip', body: 'CCC' }, { name: 'b.zip', body: 'B' }])).copied, 1);
  assert.equal(bucket.objects.get('alpha/v1/a.zip').body.toString(), 'CCC');
  const old = (...files) => bucket.put('.mirror/alpha/v1.json', JSON.stringify({ repo: 'alpha', tag: 'v1', files, at: 'x' }));
  await old({ name: 'a.zip', size: 3 }); assert.equal((await at([a])).releasesDone, 0);
  await old({ name: 'a.zip', size: 4 }); assert.equal((await at([a])).releasesDone, 1, 'another size');
  await old({ name: 'a.zip', size: 3 }, { name: 'gone.zip', size: 1 }); assert.equal((await at([a])).releasesDone, 1, 'a file that was taken away');
  for (const torn of ['{', '{}', 'null', '{"files":{}}', '{"files":[null]}']) { await bucket.put('.mirror/alpha/v1.json', torn); assert.equal((await at([a])).releasesDone, 1, torn); }
});

test('an asset that is not uploaded yet leaves the release without a marker, and the next run finishes it', async () => {
  const bucket = fakeBucket(); const at = (state) => run({ bucket, fetchFn: fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A', state }] } }).fetchFn });
  assert.deepEqual((await at('starter')).problems, ['alpha@v1: a.zip: not uploaded yet, or no address of its own']); assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
  assert.equal((await at('uploaded')).errors, 0); assert.ok(bucket.objects.has('.mirror/alpha/v1.json'));
});

test('only the latest keep releases are held: older tags and their markers are deleted by name, nothing else is touched', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v3', 'v2') }, releases: { 'alpha/v3': [{ name: 'a.zip', body: '3' }], 'alpha/v2': [{ name: 'a.zip', body: '2' }] } });
  const bucket = fakeBucket({ 'alpha/v1/a.zip': '1', '.mirror/alpha/v1.json': '{}', 'other/keep.txt': 'x', 'alphabet/v9/a.zip': 'y', 'top.txt': 't' });
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
  assert.ok(bucket.objects.has('alpha/v3/a.zip') && bucket.objects.has('alpha/v2/a.zip'));
  for (const k of ['other/keep.txt', 'alphabet/v9/a.zip', 'top.txt']) assert.ok(bucket.objects.has(k), k);
  assert.deepEqual(bucket.calls.delete.sort(), ['.mirror/alpha/v1.json', 'alpha/v1/a.zip']);
});

test('a third release in the list is neither copied nor kept when keep is 2', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v3', 'v2', 'v1') }, releases: { 'alpha/v3': [{ name: 'a.zip', body: '3' }], 'alpha/v2': [{ name: 'a.zip', body: '2' }], 'alpha/v1': [{ name: 'a.zip', body: '1' }] } });
  const bucket = fakeBucket({ 'alpha/v1/a.zip': '1' });
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.equal(out.errors, 0);
  assert.ok(!gh.seen.some((s) => s.url.endsWith('/assets/2')));
});

test('an object with no recorded checksum, or another one, already at the key is replaced, not trusted', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA' }] } });
  const bucket = fakeBucket({ 'alpha/v1/a.zip': 'torn' });
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.equal(bucket.objects.get('alpha/v1/a.zip').body.toString(), 'AAA');
});

test('a download that answers an error status is refused even when its body happens to be the listed size', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA', noDigest: true, missing: true }] } });
  const bucket = fakeBucket();
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.equal(out.errors, 1);
});

test('pruning pages through a long listing', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v9') }, releases: { 'alpha/v9': [] } });
  const initial = {}; for (let i = 0; i < 7; i++) initial[`alpha/old${i}/f`] = 'x';
  const bucket = fakeBucket(initial);
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.equal([...bucket.objects.keys()].filter((k) => k.startsWith('alpha/old')).length, 0);
});

test('a failed list prunes nothing for that repo and is reported', async () => {
  const gh = fakeGitHub({ failList: ['alpha'], lists: { beta: tags() } });
  const bucket = fakeBucket({ 'alpha/v1/a.zip': '1', '.mirror/alpha/v1.json': '{}' });
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(bucket.objects.has('alpha/v1/a.zip')); assert.equal(bucket.calls.delete.length, 0);
  assert.ok(out.errors >= 1);
});

test('a run that still holds the older list does not delete what another run stored after it began, and the next run deletes the release that fell out -- RED before 2026-12-25', async () => {
  const files = { 'alpha/v3': [{ name: 'a.zip', body: 'C' }], 'alpha/v2': [{ name: 'a.zip', body: 'B' }], 'alpha/v1': [{ name: 'a.zip', body: 'A' }] };
  const bucket = fakeBucket(); const one = cfg({ repos: ['alpha'] }); const now = tick();
  const newer = fakeGitHub({ releases: files, lists: { alpha: tags('v3', 'v2', 'v1') } }); const older = fakeGitHub({ releases: files, lists: { alpha: tags('v2', 'v1') } });
  let delivered = false;
  const fetchFn = async (url, init) => { if (/assets/.test(url) && !delivered) { delivered = true; await runOnce({ config: one, bucket, fetchFn: newer.fetchFn, now: tick(), token: TOKEN }); } return older.fetchFn(url, init); };
  await runOnce({ config: one, bucket, fetchFn, now, token: TOKEN });
  assert.ok(bucket.objects.has('alpha/v3/a.zip') && bucket.objects.has('.mirror/alpha/v3.json'), 'the newest release stays');
  await runOnce({ config: one, bucket, fetchFn: newer.fetchFn, now: tick(), token: TOKEN });
  assert.deepStrictEqual([...bucket.objects.keys()].filter((k) => k.startsWith('alpha/')).sort(), ['alpha/v2/a.zip', 'alpha/v3/a.zip']);
});

test('a marker whose file another run deleted is not believed: the next run copies the file again -- RED before 2026-12-25', async () => {
  const files = { 'alpha/v3': [{ name: 'a.zip', body: 'C' }], 'alpha/v2': [{ name: 'a.zip', body: 'B' }], 'alpha/v1': [{ name: 'a.zip', body: 'A' }] }; const lists = (...t) => fakeGitHub({ releases: files, lists: { alpha: tags(...t) } }).fetchFn;
  const bucket = fakeBucket(), one = cfg({ repos: ['alpha'] }), run = (b, fetchFn) => runOnce({ config: one, bucket: b, fetchFn, now: tick(), token: TOKEN });
  // the newer run has stored its file and is about to write its marker when another starts, is given an older list, and deletes that file
  const newer = { ...bucket, put: async (key, ...rest) => { if (key === '.mirror/alpha/v3.json') await run(bucket, lists('v2', 'v1')); return bucket.put(key, ...rest); } };
  await run(newer, lists('v3', 'v2', 'v1')); assert.deepEqual(['.mirror/alpha/v3.json', 'alpha/v3/a.zip'].map((k) => bucket.objects.has(k)), [true, false], 'the case itself: a marker and no file');
  const next = await run(bucket, lists('v3', 'v2', 'v1')); assert.equal(next.errors, 0); assert.ok(bucket.objects.has('alpha/v3/a.zip'), 'the next daily run copies it again');
  assert.equal((await run(bucket, lists('v3', 'v2', 'v1'))).copied, 0, 'and the run after that finds it whole');
});

test('a full page that names fewer releases than are kept deletes nothing; a short page does -- RED before 2026-12-25', async () => {
  const drafts = (n) => Array.from({ length: n }, (_, i) => ({ tag_name: 'd' + i, draft: true, published_at: null }));
  for (const [n, kept] of [[9, true], [8, false]]) {
    const bucket = fakeBucket({ 'alpha/v2/a.zip': 'B', '.mirror/alpha/v2.json': '{}' });
    await runOnce({ config: cfg({ repos: ['alpha'] }), bucket, fetchFn: fakeGitHub({ releases: { 'alpha/v3': [{ name: 'a.zip', body: 'C' }] }, lists: { alpha: [...drafts(n), ...tags('v3')] } }).fetchFn, now: tick(), token: TOKEN });
    assert.strictEqual(bucket.objects.has('alpha/v2/a.zip'), kept, n + ' drafts');
  }
  const full = Array.from({ length: 10 }, (_, i) => 'v' + (20 - i)); const bucket = fakeBucket({ 'alpha/v18/a.zip': 'A' });
  await runOnce({ config: cfg({ repos: ['alpha'] }), bucket, fetchFn: fakeGitHub({ lists: { alpha: tags(...full) } }).fetchFn, now: tick(), token: TOKEN });
  assert.strictEqual(bucket.objects.has('alpha/v18/a.zip'), false, 'a full page that names enough releases does delete');
});

test('an empty list prunes nothing either', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags() } });
  const bucket = fakeBucket({ 'alpha/v1/a.zip': '1' });
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(bucket.objects.has('alpha/v1/a.zip'));
});

test('a refused asset writes no marker and is retried next run', async () => {
  const releases = { 'alpha/v1': [{ name: 'a.zip', body: 'A' }] };
  const bucket = fakeBucket();
  const out = await run({ bucket, fetchFn: fakeGitHub({ lists: { alpha: tags('v1') }, releases, failAssets: true }).fetchFn });
  assert.ok(!bucket.objects.has('.mirror/alpha/v1.json')); assert.equal(out.errors, 1);
  const again = await run({ bucket, fetchFn: fakeGitHub({ lists: { alpha: tags('v1') }, releases }).fetchFn });
  assert.ok(bucket.objects.has('.mirror/alpha/v1.json')); assert.equal(again.errors, 0);
});

test('bytes that do not match the checksum GitHub published are refused and no marker is written', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA', served: 'EVIL' }] } });
  const bucket = fakeBucket();
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
  assert.equal(out.errors, 1);
});

test('a download whose body is not the length the server announced is removed and not marked, even with no digest to check', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA', noDigest: true, claimed: 4 }] } });
  const bucket = fakeBucket();
  const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
  assert.equal(out.errors, 1);
});

test('a failed asset download is reported and the other assets of the release still land, without a marker', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A', served: 'EVIL' }, { name: 'b.zip', body: 'B' }] } });
  const bucket = fakeBucket();
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(bucket.objects.has('alpha/v1/b.zip')); assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.ok(!bucket.objects.has('.mirror/alpha/v1.json'));
});

test('an asset already in the bucket with the published checksum recorded is not downloaded again', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA' }, { name: 'b.zip', body: 'B' }] } });
  const bucket = fakeBucket();
  await bucket.put('alpha/v1/a.zip', 'AAA', { customMetadata: { sha256: sha('AAA') } });
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.deepEqual(gh.seen.filter((s) => s.url.includes('/assets/')).map((s) => s.url.split('/').pop()), ['1']);
  assert.ok(bucket.objects.has('.mirror/alpha/v1.json'));
});

test('the run stays inside the external-request budget and finishes the rest next run', async () => {
  const files = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.zip`, body: 'x' + i }));
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': files } });
  const bucket = fakeBucket();
  const first = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(gh.seen.length <= BUDGET, `${gh.seen.length} requests`);
  assert.ok(!bucket.objects.has('.mirror/alpha/v1.json')); assert.ok(first.deferred >= 1);
  await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(bucket.objects.has('.mirror/alpha/v1.json'));
});

test('a file whose length is not the size the API names is removed and not marked', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'AAA', noDigest: true, size: 4 }] } });
  const bucket = fakeBucket(); const out = await run({ bucket, fetchFn: gh.fetchFn });
  assert.ok(!bucket.objects.has('alpha/v1/a.zip')); assert.equal(out.errors, 1);
});

test('the last run is stored where the API can read it, with counts and no address', async () => {
  const gh = fakeGitHub({ lists: { alpha: tags('v1') }, releases: { 'alpha/v1': [{ name: 'a.zip', body: 'A' }] } });
  const bucket = fakeBucket();
  await run({ bucket, fetchFn: gh.fetchFn });
  const last = JSON.parse(bucket.objects.get('.mirror/last-run.json').body.toString());
  assert.equal(last.at, '2023-11-14T22:13:20.000Z'); assert.equal(last.copied, 1); assert.equal(last.repos, 2);
  assert.ok(!/@/.test(JSON.stringify(last)));
});

const settled = async (go, answer = async () => new Response('down', { status: 503 })) => { const waits = []; const real = globalThis.fetch; globalThis.fetch = answer; try { const res = await go({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits); return { res, waits: waits.length }; } finally { globalThis.fetch = real; } };

test('the Worker entry runs the whole list on the cron tick with the bucket and the key, and writes the last-run record', async () => {
  const bucket = fakeBucket();
  const { waits } = await settled((ctx) => worker.scheduled({ scheduledTime: 1_700_000_000_000 }, { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN }, ctx));
  assert.equal(waits, 1);
  const last = JSON.parse(bucket.objects.get('.mirror/last-run.json').body.toString());
  assert.equal(last.repos, 8); assert.equal(last.errors, 8);
});

// ---- the webhook door ----
const HOOK_SECRET = 'made-up-hook-secret'; const DOOR = 'https://demo-release-mirror.example.workers.dev/';
const sign = (body, secret = HOOK_SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
const release = (over = {}) => JSON.stringify({ action: 'published', repository: { full_name: 'DemoOrg/alpha' }, release: { tag_name: 'v1' }, ...over });
const post = (body = release(), headers = {}) => new Request(DOOR, { method: 'POST', body, headers: { 'x-github-event': 'release', 'x-hub-signature-256': sign(body), ...headers } });
const door = (request, secret = HOOK_SECRET) => accept(request, { secret, config: cfg() });

test('the door starts a run for one signed release event, action published, of a listed repository, and for nothing else', async () => {
  assert.deepEqual(await door(post()), { status: 202, repo: 'alpha' });
  for (const [status, request, secret] of [
    [405, new Request(DOOR)], [405, new Request(DOOR, { method: 'PUT', body: release(), headers: { 'x-github-event': 'release', 'x-hub-signature-256': sign(release()) } })],
    [500, post(), ''], [401, post(release(), { 'x-hub-signature-256': sign(release(), 'another') })], [401, post(release(), { 'x-hub-signature-256': sign(release({ action: 'edited' })) })],
    [401, post(release(), { 'x-hub-signature-256': '' })], [401, post(release(), { 'x-hub-signature-256': sign(release()).toUpperCase() })], [401, post(release(), { 'x-hub-signature-256': sign(release()).slice(7) })],
    [204, post(release(), { 'x-github-event': 'ping' })], [204, post(release(), { 'x-github-event': 'push' })], [204, post(release({ action: 'created' }))], [204, post(release({ action: 'edited' }))], [204, post(release({ action: ['published'] }))],
    [204, post(release({ repository: { full_name: 'DemoOrg/gamma' } }))], [204, post(release({ repository: { full_name: 'Other/alpha' } }))], [204, post(release({ repository: { name: 'alpha' } }))], [204, post(release({ repository: null }))],
    [400, post('not json')], [204, post('null')], [204, post('[]')], [401, new Request(DOOR, { method: 'POST' })],
  ]) assert.deepEqual(await door(request, secret), { status }, request.method + ' ' + status);
});

test('a body past the cap is refused before it is signed, by its announced length and by its bytes alike', async () => {
  const over = 'x'.repeat(MAX_BODY + 1);
  assert.deepEqual(await door(new Request(DOOR, { method: 'POST', body: 'x', headers: { 'content-length': String(MAX_BODY + 1) } })), { status: 413 });
  assert.deepEqual(await door(post(over)), { status: 413 });
  assert.deepEqual(await door(post(' '.repeat(MAX_BODY - release().length) + release())), { status: 202, repo: 'alpha' }, 'a body of exactly the cap is read');
});

test('the two readers of a signed request are the event inbox\'s own text, letter for letter', () => {
  const text = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const part = (t, head) => { const i = t.indexOf(head); assert.ok(i > 0, head); return t.slice(i, t.indexOf('\n}\n', i)); };
  for (const head of ['export async function verifySignature(', 'async function readCapped(']) assert.equal(part(text('./hook.mjs'), head), part(text('../inbox/inbox.mjs'), head));
  assert.equal(verifySignature.length, 3);
});

test('a published release copies that repository alone, after the answer; every answer is a bare status and no log line holds a word of the request', async () => {
  const lines = []; const { log, error } = console; console.log = (l) => lines.push(l); console.error = (l) => lines.push(l);
  try {
    const repo = config.repos[2]; const body = release({ repository: { full_name: `${config.org}/${repo}` }, release: { tag_name: 'v1', body: 'words-of-the-body' } });
    const bucket = fakeBucket(); const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, GITHUB_WEBHOOK_SECRET: HOOK_SECRET }; const asked = [];
    const yes = await settled((ctx) => worker.fetch(post(body), env, ctx), async (url) => { asked.push(url); return Response.json([]); });
    assert.deepEqual([yes.res.status, await yes.res.text(), yes.waits], [202, '', 1]);
    assert.deepEqual(asked, [`https://api.github.com/repos/${config.org}/${repo}/releases?per_page=10`]);
    assert.ok(!bucket.objects.has('.mirror/streak.json'));
    const no = await settled((ctx) => worker.fetch(post(body, { 'x-hub-signature-256': sign(body, 'another') }), env, ctx));
    assert.deepEqual([no.res.status, await no.res.text(), no.waits], [401, '', 0]);
    const broken = await settled((ctx) => worker.fetch({ get method() { throw new Error('words-of-the-body'); } }, env, ctx));
    assert.deepEqual([broken.res.status, broken.waits], [500, 0]);
    const said = lines.join('\n'); assert.ok(lines.length >= 4 && said.includes('"hook":202') && said.includes('"hook":401'));
    for (const word of [HOOK_SECRET, TOKEN, 'words-of-the-body', sign(body).slice(7), sign(body, 'another').slice(7)]) assert.ok(!said.includes(word), word);
  } finally { console.log = log; console.error = error; }
});

test('a copy of one repository that fails counts toward the mail, and a clean one does not end the spell of the others', async () => {
  const bucket = fakeBucket(); const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, GITHUB_WEBHOOK_SECRET: HOOK_SECRET };
  const body = release({ repository: { full_name: `${config.org}/${config.repos[0]}` } }); const fails = () => JSON.parse(bucket.objects.get('.mirror/streak.json').body.toString()).fails;
  await settled((ctx) => worker.fetch(post(body), env, ctx)); assert.equal(fails(), 1);
  await settled((ctx) => worker.fetch(post(body), env, ctx), async () => Response.json([])); assert.equal(fails(), 1);
  await settled((ctx) => worker.scheduled({ scheduledTime: 2 }, env, ctx), async () => Response.json([])); assert.equal(fails(), 0);
  await settled((ctx) => worker.scheduled({ scheduledTime: 3 }, env, ctx)); assert.equal(fails(), 1);
});

// ---- UMB-454 / BB-46 (1): ONE mail at the first failed run, reported once per trouble spell: the cron runs once a day ----
const bad = (problems = ['CoalMine@v3.22.1: release page HTTP 503']) => ({ at: '2026-10-08T03:23:21.000Z', repos: 8, copied: 0, releasesDone: 0, deferred: 0, pruned: 0, errors: problems.length, problems });
const good = () => ({ at: '2026-10-08T04:23:21.000Z', repos: 8, copied: 0, releasesDone: 0, deferred: 0, pruned: 0, errors: 0, problems: [] });
const mailer = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); }, to: 'dest-fixture', from: 'from-fixture' }; };

test('buildFailureMail names the run, the number of failed runs, and every failing repo and error in one line each, with no address and nothing a line break could split', () => {
  const m = buildFailureMail({ org: 'TheColliery', fails: 3, run: bad(['CoalMine@v3.22.1: release page HTTP 503', 'CoalFace: feed bad\nBcc: x']) });
  assert.strictEqual(m.subject, '[TheColliery mirror] release mirror: 3 failed runs');
  const one = buildFailureMail({ org: 'O', fails: 1, run: bad() }); assert.deepStrictEqual([one.subject, one.text.split('\n')[0]], ['[O mirror] release mirror: 1 failed run', 'O release mirror, run 2026-10-08T03:23:21.000Z: 1 failed run in a row.']);
  const lines = m.text.split('\n');
  assert.ok(lines[0].includes('2026-10-08T03:23:21.000Z'), 'the run');
  assert.ok(lines.includes('  CoalMine@v3.22.1: release page HTTP 503'));
  assert.ok(lines.includes('  CoalFace: feed bad Bcc: x'), 'one line, the break gone');
  assert.doesNotMatch(m.subject + m.text, /[A-Za-z0-9._-]+@[A-Za-z0-9-]+\.[a-z]{2,}/, 'no address (a repo@tag is not one)');
  const big = buildFailureMail({ org: 'O', fails: 3, run: bad(Array.from({ length: 30 }, (_, i) => 'r' + i + ': ' + 'e'.repeat(500))) });
  assert.ok(big.text.split('\n').every((l) => l.length <= 210));
  assert.strictEqual(big.text.split('\n').filter((l) => /^ {2}r\d+: /.test(l)).length, 10, 'ten problems named');
  assert.ok(big.text.includes('  and 20 more'), 'and the rest counted');
});

test('settle: a clean run with no streak sends nothing and writes nothing', async () => {
  const bucket = fakeBucket(); const mail = mailer();
  const out = await settle({ bucket, run: good(), ...mail });
  assert.deepStrictEqual([mail.sent.length, bucket.calls.put.length, out.mailed], [0, 0, false]);
});

test('settle: the first failed run sends ONE mail; the second and third send none; a clean run ends the spell; the next failed run sends one again -- RED before 2026-12-25', async () => {
  const bucket = fakeBucket(); const mail = mailer();
  const step = (run) => settle({ bucket, run, ...mail });
  assert.strictEqual(FAIL_RUNS, 1, 'one run a day: a day of failure is told on that day');
  const first = await step(bad());
  assert.strictEqual(mail.sent.length, 1); assert.strictEqual(first.mailed, true);
  assert.deepStrictEqual([mail.sent[0].to, mail.sent[0].from], ['dest-fixture', 'from-fixture']);
  const putsAtOne = bucket.calls.put.length;
  await step(bad()); await step(bad());
  assert.strictEqual(mail.sent.length, 1, 'once per trouble spell');
  assert.strictEqual(bucket.calls.put.length, putsAtOne, 'a reported, capped spell writes nothing more');
  assert.strictEqual(JSON.parse(bucket.objects.get('.mirror/streak.json').body.toString()).fails, FAIL_RUNS, 'the streak is capped at the threshold');
  await step(good());
  assert.strictEqual(JSON.parse(bucket.objects.get('.mirror/streak.json').body.toString()).fails, 0);
  await step(bad());
  assert.strictEqual(mail.sent.length, 2, 'a new spell is a new mail');
});

test('settle: a failed send keeps the spell unreported, so the next failed run tries again; the error is named and not thrown', async () => {
  const bucket = fakeBucket(); const sent = [];
  let boom = true;
  const send = async (m) => { if (boom) { const e = new Error('nope'); e.code = 'E_SEND'; throw e; } sent.push(m); };
  for (let i = 0; i < 2; i++) await settle({ bucket, run: bad(), send, to: 't', from: 'f' });
  const failed = JSON.parse(bucket.objects.get('.mirror/streak.json').body.toString());
  assert.deepStrictEqual([failed.fails, failed.reported, failed.mailError], [1, false, 'E_SEND']);
  boom = false;
  const again = await settle({ bucket, run: bad(), send, to: 't', from: 'f' });
  assert.deepStrictEqual([sent.length, again.mailed], [1, true]);
});

test('settle: a run with deferred work and no error is not a failure; a missing mail binding counts the streak and sends nothing', async () => {
  const bucket = fakeBucket(); const mail = mailer();
  for (let i = 0; i < 4; i++) await settle({ bucket, run: { ...good(), deferred: 3 }, ...mail });
  assert.strictEqual(mail.sent.length, 0);
  assert.ok(!bucket.objects.has('.mirror/streak.json'));
  for (let i = 0; i < 3; i++) await settle({ bucket, run: bad(), send: undefined, to: undefined, from: undefined });
  const kept = JSON.parse(bucket.objects.get('.mirror/streak.json').body.toString());
  assert.deepStrictEqual(kept, { fails: 1, reported: false }, 'counted, not reported, no error invented');
});

test('settle writes the streak only when it changed: a quiet run after a clean streak writes nothing', async () => {
  const bucket = fakeBucket(); const mail = mailer();
  await settle({ bucket, run: bad(), ...mail });
  assert.strictEqual(bucket.calls.put.length, 1, 'a new streak is a change');
  await settle({ bucket, run: good(), ...mail });
  bucket.calls.put.length = 0;
  await settle({ bucket, run: good(), ...mail }); await settle({ bucket, run: good(), ...mail });
  assert.strictEqual(bucket.calls.put.length, 0);
});

test('the Worker sends the failure mail on the first failed tick, and none on the next two, through its EMAIL binding, from DIGEST_FROM to DIGEST_TO', async () => {
  const bucket = fakeBucket(); const mails = [];
  const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, EMAIL: { send: async (m) => { mails.push(m); } }, DIGEST_TO: 'dest-fixture', DIGEST_FROM: 'from-fixture' };
  const realFetch = globalThis.fetch; globalThis.fetch = async () => new Response('down', { status: 503 });
  try {
    for (let i = 0; i < 3; i++) { const waits = []; await worker.scheduled({ scheduledTime: 1_700_000_000_000 + i * 3600_000 }, env, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); }
  } finally { globalThis.fetch = realFetch; }
  assert.strictEqual(mails.length, 1);
  assert.deepStrictEqual([mails[0].to, mails[0].from], ['dest-fixture', 'from-fixture']);
  assert.match(mails[0].subject, /1 failed run$/); assert.match(mails[0].text, /run 2023-11-14T22:13:20\.000Z/, 'the first tick');
  assert.match(mails[0].text, /CoalMine: release list HTTP 503/);
});
