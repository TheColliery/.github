import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { parseReleases, assetKey, validateConfig, remember, runOnce, settle, buildMail, BUDGET, LOOKS, MOST_NOTES, TOKEN_NAME, USER_AGENT } from './mirror.mjs';
import { accept, verifySignature, MAX_BODY } from './hook.mjs';
import config from './config.mjs';
import worker from './worker.mjs';

const OWNER = 'DemoOrg'; const DAY = 86_400_000; const NOW = 20_000 * DAY; // an even day: `alpha` is the repository whose turn it is
const cfg = (over = {}) => ({ org: OWNER, repos: ['alpha', 'beta'], ...over });
const TOKEN = 'made-up-key-0001';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// R2 bucket fake: the version (etag) is a hash of the text, as strict as the store can be; `fail(op, key)` makes a call throw. put checks {sha256} and the two conditions the way R2 does, list pages by cursor and gives the metadata only where it is asked for. A delete, or a write over a release's file, fails the test that made it.
function fakeBucket(initial = {}) {
  const objects = new Map(); const calls = { put: [] }; const bucket = { fail: () => false }; const may = (op, key) => { if (bucket.fail(op, key)) throw new Error('store error'); };
  const set = (key, body, opts = {}) => objects.set(key, { body: Buffer.from(body), opts, etag: sha(body) });
  for (const [k, v] of Object.entries(initial)) set(k, v, { customMetadata: { sha256: sha(v) } });
  return Object.assign(bucket, {
    objects, calls, set, text: (k) => objects.get(k)?.body.toString('utf8'), json: (k) => JSON.parse(objects.get(k).body.toString('utf8')), files: () => [...objects.keys()].filter((k) => !k.startsWith('.mirror/')).sort(),
    async head(key) { may('head', key); const o = objects.get(key); return o ? { key, size: o.body.length, customMetadata: o.opts.customMetadata } : null; },
    async get(key) { may('get', key); const o = objects.get(key); return o ? { etag: o.etag, text: async () => o.body.toString('utf8') } : null; },
    async put(key, value, opts = {}) {
      may('put', key);
      const body = Buffer.from(typeof value === 'string' ? value : await new Response(value).arrayBuffer()); const there = objects.get(key);
      if (opts.sha256 && sha(body) !== opts.sha256) throw new Error('checksum mismatch');
      if (there && opts.onlyIf?.etagDoesNotMatch === '*') return null;
      if (opts.onlyIf?.etagMatches && there?.etag !== opts.onlyIf.etagMatches) return null;
      assert.ok(!there || key.startsWith('.mirror/'), 'a file of a release is written over: ' + key);
      set(key, body, opts); calls.put.push(key); return { key, size: body.length, etag: objects.get(key).etag };
    },
    async delete() { assert.fail('the mirror deletes nothing'); },
    async list({ prefix = '', cursor, limit = 3, include = [], delimiter } = {}) {
      may('list', prefix);
      if (delimiter) { const tops = [...new Set([...objects.keys()].filter((k) => k.startsWith(prefix) && k.slice(prefix.length).includes(delimiter)).map((k) => k.slice(0, k.indexOf(delimiter, prefix.length) + 1)))].sort(); const n = Number(cursor ?? 0); return { objects: [], delimitedPrefixes: tops.slice(n, n + 3), truncated: n + 3 < tops.length, cursor: String(n + 3) }; }
      const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort(); const from = Number(cursor ?? 0); const to = from + Math.min(limit, 3); // a small page, so a listing that is not followed to its end shows
      return { objects: all.slice(from, to).map((key) => ({ key, ...(include.includes('customMetadata') ? { customMetadata: objects.get(key).opts.customMetadata } : {}) })), truncated: to < all.length, cursor: String(to) };
    },
  });
}

// GitHub fake. `state` is { repo: [{ tag, pre, draft, at, files: { name: text } }] }, the newest first and a day apart where `at` is not given; it can be changed between runs. A file's value can be an object:
// { body, served (other bytes at the file host), bare (no checksum), state, url }. `answer(path)` may give another Response for a request to the API. `seen` records every request.
function fakeGitHub(state = {}, { answer = () => undefined, moveTo = (id) => `https://release-assets.githubusercontent.com/f/${id}?sig=signed-part` } = {}) {
  const seen = []; const files = []; const idOf = (repo, tag, name, f) => { const key = JSON.stringify([repo, tag, name, f]); if (!files.some((x) => x.key === key)) files.push({ key, f }); return files.findIndex((x) => x.key === key); };
  const rows = (repo) => (state[repo] ?? []).map((r, n) => ({ tag_name: r.tag, draft: r.draft ?? false, prerelease: r.pre ?? false, published_at: new Date(r.at ?? 1_600_000_000_000 - n * DAY).toISOString(),
    assets: Object.entries(r.files ?? {}).map(([name, v]) => { const f = typeof v === 'string' ? { body: v } : v; return { name, state: f.state ?? 'uploaded', url: f.url ?? `https://api.github.com/repos/DemoOrg/${repo}/releases/assets/${idOf(repo, r.tag, name, f)}`, digest: f.bare ? null : 'sha256:' + sha(f.body) }; }) }));
  const fetchFn = async (url, init = {}) => {
    seen.push({ url, headers: init.headers, redirect: init.redirect }); const u = new URL(url);
    if (u.hostname === 'api.github.com') {
      const special = await answer(u.pathname + u.search); if (special) return special;
      let m = /^\/repos\/DemoOrg\/([^/]+)\/releases$/.exec(u.pathname); if (m) return Response.json(rows(m[1]).slice(0, Number(u.searchParams.get('per_page'))));
      m = /^\/repos\/DemoOrg\/([^/]+)\/releases\/tags\/([^/]+)$/.exec(u.pathname); if (m) { const row = rows(m[1]).find((r) => r.tag_name === decodeURIComponent(m[2]) && !r.draft); return row ? Response.json(row) : new Response('{}', { status: 404 }); }
      m = /\/releases\/assets\/(\d+)$/.exec(u.pathname); if (m) return new Response(null, { status: 302, headers: { location: moveTo(m[1]) } });
    }
    const f = files[/^\/f\/(\d+)$/.exec(u.pathname)?.[1]]?.f; const body = f?.served ?? f?.body;
    return f ? new Response(body, { status: f.status ?? 200, headers: { 'content-length': String(Buffer.byteLength(body)) } }) : new Response('?', { status: 404 });
  };
  return { fetchFn, seen, state, paths: () => seen.filter((s) => hostOf(s) === 'api.github.com').map((s) => s.url.replace('https://api.github.com/repos/DemoOrg/', '')) };
}
const hostOf = (s) => new URL(s.url).hostname; // parsed, not substring-matched (CodeQL js/incomplete-url-substring-sanitization)
const run = (bucket, gh, over = {}) => runOnce({ config: cfg(), now: NOW, token: TOKEN, bucket, fetchFn: gh.fetchFn, wait: async () => {}, ...over });
const event = (bucket, gh, tag, over = {}) => run(bucket, gh, { config: cfg({ repos: ['alpha'] }), tag, ...over });
const said = (out) => Object.fromEntries(Object.entries(out.said).filter(([, t]) => t.text).map(([s, t]) => [s, t.text]));
const R = (tag, files = { 'a.zip': 'A' + tag }, more = {}) => ({ tag, files, ...more });

test('parseReleases gives the releases, the newest first by their day of publication, marks a pre-release, and leaves out a draft and a repeat', () => {
  const at = { org: 'O', repo: 'r' }; const day = (tag_name, n, more) => ({ tag_name, draft: false, prerelease: false, published_at: new Date(1_600_000_000_000 - n * DAY).toISOString(), ...more });
  const of = (list) => parseReleases(list, at).map((r) => r.tag + (r.pre ? ' pre' : ''));
  assert.deepEqual(of([day('v1', 3), day('v3', 1), day('v2-beta.1', 2, { prerelease: true })]), ['v3', 'v2-beta.1 pre', 'v1'], 'whatever order the list has');
  assert.deepEqual(of([day('v1', 1), day('v2', 0, { draft: true }), day('v1', 5), null, {}, { tag_name: 7 }]), ['v1']); assert.deepEqual(of([]), []);
  for (const bad of [null, {}, { message: 'Not Found' }, 'text']) assert.throws(() => parseReleases(bad, at), /no list of releases/);
});

test('parseReleases names each asset with its checksum, and no address for one that is not uploaded or not at this repository of the API', () => {
  const d = 'a'.repeat(64); const own = 'https://api.github.com/repos/O/r/releases/assets/';
  const of = (over) => parseReleases([{ tag_name: 'v1', assets: [{ name: 'one.zip', state: 'uploaded', size: 3, url: own + '7', digest: 'sha256:' + d, ...over }] }], { org: 'O', repo: 'r' })[0].assets[0];
  assert.deepEqual(of({}), { name: 'one.zip', url: own + '7', digest: d });
  for (const digest of [null, undefined, 'sha512:' + d, 'sha256:short']) assert.equal(of({ digest }).digest, null);
  for (const over of [{ state: 'starter' }, { url: 'https://api.github.com/repos/O/other/releases/assets/7' }, { url: 'https://evil.example/repos/O/r/releases/assets/7' }, { url: own + '7/../8' }, { url: undefined }]) assert.equal(of(over).url, null, JSON.stringify(over));
});

test('assetKey is <repo>/<tag>/<file> and refuses any segment that could climb or split the path', () => {
  assert.equal(assetKey('CoalMine', 'v3.22.1', 'rot-canary.zip'), 'CoalMine/v3.22.1/rot-canary.zip');
  for (const bad of [['a/b', 'v1', 'f'], ['r', '..', 'f'], ['r', 'v1', '../f'], ['r', 'v1', 'a/b'], ['r', 'v1', ''], ['r', 'v1', 'f\nx']]) assert.throws(() => assetKey(...bad));
});

test('validateConfig accepts a sound config and names the first fault otherwise', () => {
  assert.equal(validateConfig(cfg()), null); assert.equal(validateConfig(config), null);
  for (const bad of [null, cfg({ org: 'bad org' }), cfg({ repos: [] }), cfg({ repos: ['a', 'a'] }), cfg({ repos: ['a/b'] }), cfg({ repos: 'alpha' })]) assert.equal(typeof validateConfig(bad), 'string');
});

test('a new release is copied under <repo>/<tag>/<file>, its checksum enforced by the store and recorded beside it; the next run downloads nothing', async () => {
  const gh = fakeGitHub({ alpha: [R('v1.0.0', { 'a.zip': 'AAA', 'SHA256SUMS.txt': 'sums' })] }); const bucket = fakeBucket();
  const out = await run(bucket, gh); assert.deepEqual([out.copied, out.errors, bucket.files()], [2, 0, ['alpha/v1.0.0/SHA256SUMS.txt', 'alpha/v1.0.0/a.zip']]);
  const { body, opts } = bucket.objects.get('alpha/v1.0.0/a.zip');
  assert.deepEqual([body.toString(), opts], ['AAA', { onlyIf: { etagDoesNotMatch: '*' }, sha256: sha('AAA'), httpMetadata: { contentType: 'application/zip' }, customMetadata: { sha256: sha('AAA') } }]);
  assert.equal(bucket.objects.get('alpha/v1.0.0/SHA256SUMS.txt').opts.httpMetadata.contentType, 'text/plain; charset=utf-8');
  gh.seen.length = 0; const again = await run(bucket, gh); assert.deepEqual([again.copied, again.errors, gh.paths()], [0, 0, ['alpha/releases?per_page=10', 'beta/releases?per_page=100']], 'and the turn is the other one\'s');
});

test('the key goes to the API alone: every request names TheColliery, none asks a page of github.com, and the file host is asked without it', async () => {
  const gh = fakeGitHub({ alpha: [R('v1')] }); const bucket = fakeBucket(); const out = await run(bucket, gh);
  assert.deepEqual(gh.seen.map(hostOf), ['api.github.com', 'api.github.com', 'api.github.com', 'release-assets.githubusercontent.com']);
  for (const s of gh.seen) { assert.equal(s.headers['user-agent'], USER_AGENT); assert.equal(s.redirect, 'manual'); assert.equal(s.headers.authorization, hostOf(s) === 'api.github.com' ? 'Bearer ' + TOKEN : undefined); }
  assert.equal(USER_AGENT, 'TheColliery-release-mirror/1 (+https://thecolliery.org)');
  assert.ok(![...bucket.objects.values()].some((o) => o.body.includes(TOKEN) || o.body.includes('signed-part')) && !JSON.stringify(out).includes(TOKEN));
});

test('an address the API names that is no file host of GitHub is not asked, and is not quoted', async () => {
  for (const to of ['https://evil.example/f/0?sig=signed-part', 'http://release-assets.githubusercontent.com/f/0', 'https://githubusercontent.com.evil.example/f/0', 'https://evilgithubusercontent.com/f/0', 'https://github.com/DemoOrg/alpha/releases/download/v1/a.zip', '/f/0', '']) {
    const gh = fakeGitHub({ alpha: [R('v1')] }, { moveTo: () => to }); const bucket = fakeBucket(); const out = await run(bucket, gh);
    assert.ok(gh.seen.every((s) => hostOf(s) === 'api.github.com'), to); assert.deepEqual([out.problems, bucket.files()], [['alpha@v1: a.zip: the API named no file host of GitHub'], []], to);
  }
});

test('with no key, or a value that no header can carry, nothing is asked and it is told; a key that is refused is named', async () => {
  for (const token of [undefined, '', 'made-up\nkey', 'made up']) {
    const gh = fakeGitHub(); const bucket = fakeBucket(); const out = await run(bucket, gh, { token });
    assert.deepEqual([gh.seen.length, out.errors, bucket.json('.mirror/last-run.json').errors], [0, 1, 1]); assert.ok(out.problems[0].includes(TOKEN_NAME) && !out.problems[0].includes('made'));
  }
  assert.equal((await run(fakeBucket(), { fetchFn: async () => new Response('{}', { status: 401 }) })).problems[0], 'alpha: release list HTTP 401, the key in GITHUB_PUBLIC_READ_TOKEN is refused');
});

test('bytes that are not the checksum GitHub names, and a download that fails, are told; the other files of the release land, and the next run finishes it', async () => {
  const release = R('v1', { 'a.zip': { body: 'AAA', served: 'EVIL' }, 'b.zip': 'B', 'c.zip': { body: 'C', status: 503 } }); const gh = fakeGitHub({ alpha: [release] }); const bucket = fakeBucket();
  assert.deepEqual([said(await run(bucket, gh)), bucket.files()], [{ 'alpha@v1': 'a.zip: put refused (checksum or length); c.zip: download HTTP 503' }, ['alpha/v1/b.zip']]);
  release.files = { 'a.zip': 'AAA', 'b.zip': 'B', 'c.zip': 'C' }; const again = await run(bucket, gh); assert.deepEqual([again.copied, again.errors, bucket.text('alpha/v1/a.zip')], [2, 0, 'AAA']);
});

test('a file that is not uploaded yet, has no checksum or no plain name is not copied and is told by its release', async () => {
  const gh = fakeGitHub({ alpha: [R('v1', { 'a.zip': { body: 'A', state: 'starter' }, 'b.zip': { body: 'B', bare: true }, 'c d': 'C', 'd.zip': 'D' })] }); const bucket = fakeBucket();
  assert.deepEqual([said(await run(bucket, gh)), bucket.files()], [{ 'alpha@v1': 'GitHub names no checksum for b.zip: not copied and not compared; a.zip: not uploaded yet, or no address of its own; unsafe asset name: not copied' }, ['alpha/v1/d.zip']]);
});

// ---- the mirror only adds ----
test('no release goes because a newer one came: every release that was copied stays, and so does what an older version left in the bucket', async () => {
  const gh = fakeGitHub({ alpha: [R('v1')] }); const bucket = fakeBucket({ '.mirror/alpha/v1.json': '{}', '.mirror/streak.json': '{}' });
  for (const tag of ['v2', 'v3', 'v4']) { await run(bucket, gh); gh.state.alpha.unshift(R(tag)); }
  assert.equal((await run(bucket, gh)).errors, 0); assert.deepEqual(bucket.files(), ['v1', 'v2', 'v3', 'v4'].map((t) => `alpha/${t}/a.zip`)); assert.ok(bucket.objects.has('.mirror/streak.json'));
});

test('two runs at once: a key that is taken is not written over; the same file is fine, another one is told and ends the copy of that release', async () => {
  for (const [first, says, files] of [['A', undefined, 2], ['OTHER', 'a.zip: another run stored another file first: nothing more was added to this release', 1]]) {
    const gh = fakeGitHub({ alpha: [R('v1', { 'a.zip': 'A', 'b.zip': 'B' })] }); const bucket = fakeBucket(); const real = bucket.put; let n = 0;
    bucket.put = async (k, v, o) => { if (k.endsWith('a.zip') && !n++) bucket.set(k, first, { customMetadata: { sha256: sha(first) } }); return real(k, v, o); };
    assert.deepEqual([said(await run(bucket, gh))['alpha@v1'], bucket.files().length, bucket.text('alpha/v1/a.zip')], [says, files, first]);
  }
});

test('pre-releases are not copied and do not take the place of a stable one: ten rows of them are asked again as a hundred, and the ten newest stable ones are copied; one that turned stable is copied', async () => {
  const pre = (n) => Array.from({ length: n }, (_, i) => R(`v2.0.0-beta.${n - i}`, undefined, { pre: true })); const stable = Array.from({ length: 12 }, (_, i) => R(`v1.${12 - i}.0`));
  const gh = fakeGitHub({ beta: [...pre(11), ...stable] }); const bucket = fakeBucket({ 'beta/v2.0.0-beta.3/a.zip': 'held from before' }); const out = await run(bucket, gh);
  assert.deepEqual([out.errors, out.copied, gh.paths().filter((p) => p.includes('per_page'))], [0, 10, ['alpha/releases?per_page=100', 'beta/releases?per_page=10', 'beta/releases?per_page=100']]);
  assert.ok(bucket.objects.has('beta/v1.3.0/a.zip') && !bucket.objects.has('beta/v1.2.0/a.zip')); assert.equal(bucket.files().filter((f) => f.includes('beta.')).length, 1);
  gh.state.beta[0].pre = false; await run(bucket, gh); assert.ok(bucket.objects.has('beta/v2.0.0-beta.11/a.zip'));
  const ev = fakeBucket(); const one = fakeGitHub({ alpha: pre(1) }); assert.deepEqual([(await event(ev, one, 'v2.0.0-beta.1')).errors, ev.files()], [0, []]);
});

test('the newest release of every repository comes before the second of any, inside the request budget; the rest comes the next day', async () => {
  const many = (p) => Array.from({ length: 10 }, (_, i) => R(`v1.${10 - i}.0`, { 'a.zip': p + i, 'b.zip': p + i })); const gh = fakeGitHub({ alpha: many('a'), beta: many('b') }); const bucket = fakeBucket();
  const first = await run(bucket, gh); assert.ok(gh.seen.length <= BUDGET, gh.seen.length + ' requests'); assert.ok(first.deferred > 0 && first.errors === 0); assert.ok(bucket.objects.has('beta/v1.10.0/a.zip') && !bucket.objects.has('alpha/v1.1.0/a.zip'));
  await run(bucket, gh); assert.equal(bucket.files().length, 40);
});

test('a fault at one release or one repository is told and the rest goes on, the bucket\'s own refusals too', async () => {
  const gh = fakeGitHub({ alpha: [R('v2'), R('v1')], beta: [R('v9')] }); const bucket = fakeBucket(); const list = bucket.list;
  bucket.list = async (o) => { if (o.prefix === 'alpha/v2/') throw new Error('store error'); return list(o); };
  assert.deepEqual([said(await run(bucket, gh)), bucket.files()], [{ 'alpha@v2': 'store error' }, ['alpha/v1/a.zip', 'beta/v9/a.zip']]);
  const down = fakeGitHub({ beta: [R('v9'), R('v8')] }, { answer: (p) => (p.includes('/alpha/') ? new Response('no', { status: 500 }) : undefined) }); assert.deepEqual([said(await run(bucket, down)), bucket.files().length], [{ alpha: 'release list HTTP 500' }, 3]);
  bucket.put = async () => { throw new Error('store is read only'); }; assert.deepEqual(said(await run(bucket, down)).hasOwnProperty('the record'), true, 'a record that cannot be written is told, and the run ends');
});

// ---- the event asks for one release by its name ----
test('an event copies its release by name, asked again while GitHub does not name it yet, and lists nothing', async () => {
  for (const after of [0, 1, 2, 3, 4]) {
    let n = 0; const slept = []; const gh = fakeGitHub({ alpha: [R('v2'), R('v1')] }, { answer: (p) => (p.includes('/tags/') && n++ < after ? new Response('{}', { status: 404 }) : undefined) }); const bucket = fakeBucket();
    const out = await event(bucket, gh, 'v2', { wait: async (ms) => { slept.push(ms); } });
    assert.deepEqual([slept, bucket.files(), out.problems], [[2000, 5000, 10000].slice(0, after), after < 4 ? ['alpha/v2/a.zip'] : [], after < 4 ? [] : ['alpha@v2: GitHub told of this release and does not name it: nothing was copied']]); assert.ok(!gh.paths().some((p) => p.includes('per_page')));
  }
});

test('an event with a tag that is no plain name asks nothing and is told; an answer about another release, and an error, are told and copy nothing', async () => {
  const gh = fakeGitHub({ alpha: [R('v1')] }); const bucket = fakeBucket(); assert.deepEqual([said(await event(bucket, gh, 'a/../b')), gh.seen.length], [{ 'alpha@a/../b': 'its tag is no plain name: not copied' }, 0]);
  for (const [res, says] of [[Response.json({ tag_name: 'v0', assets: [] }), 'GitHub answered with another release'], [new Response('', { status: 503 }), 'HTTP 503'], [new Response('', { status: 401 }), 'HTTP 401, the key in GITHUB_PUBLIC_READ_TOKEN is refused']]) assert.deepEqual([said(await event(bucket, fakeGitHub({}, { answer: () => res }), 'v1')), bucket.files()], [{ 'alpha@v1': says }, []]);
});

// ---- what was withdrawn: the notes. The numbers are the invariants of the rule this was built by ----
const mailer = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); }, to: 'dest-fixture', from: 'from-fixture', org: OWNER }; };
// one run and its mail on day `n` (a part of a day is an hour of it); an event of a release taken away writes its note first, as the Worker's door does
const live = (bucket, gh, mail, always = {}) => async (n, over = {}) => {
  const now = NOW + Math.round(n * DAY); if (over.gone) await remember({ bucket, repo: 'alpha', tag: over.tag, now, listed: true });
  const out = await (over.tag ? event : run)(bucket, gh, ...(over.tag ? [over.tag] : []), { now, ...always, ...over }); return { out, ...await settle({ bucket, run: out, ...mail }) };
};
const NOTE = (tag, file, repo = 'alpha') => `.mirror/gone/${repo}/${tag}${file ? '/' + file : ''}.json`;
const stands = (bucket, ...at) => bucket.objects.has(NOTE(...at)) && !bucket.json(NOTE(...at)).lifted;
const world = (state, held, answer) => { const gh = fakeGitHub(state, answer ? { answer } : {}); const bucket = fakeBucket(held); const mail = mailer(); return { gh, bucket, mail, step: live(bucket, gh, mail), last: () => mail.sent.at(-1).text }; };
const HARM = 'folder alpha/<version>/ of a withdrawn release, or the one file named: delete only what was withdrawn for harm; the mirror may hold the last copy.';

test('a withdrawn release is mailed at its event and by every daily run until its files are gone, and it is the first that a daily run asks for; then its note is over and the files may come again', async () => {
  const { gh, bucket, mail, step, last } = world({ alpha: [R('v3')], beta: [R('v2'), R('v1')] }); await step(0); assert.equal(mail.sent.length, 0); const [v3] = gh.state.alpha;
  gh.state.alpha = []; await step(0.1, { tag: 'v3', gone: true }); assert.equal(mail.sent.length, 1); assert.equal(mail.sent[0].subject, '[DemoOrg mirror] alpha@v3');
  assert.ok(last().includes(HARM) && last().includes('v3 (GitHub told us on 2024-10-04; not confirmed)'), last()); assert.equal(gh.paths().filter((p) => p.includes('/tags/')).length, 0, 'the event\'s run asks GitHub nothing');
  for (let d = 1; d <= 4; d++) { gh.seen.length = 0; await step(d); assert.equal(mail.sent.length, 1 + d); assert.equal(gh.paths()[0], 'alpha/releases/tags/v3', 'asked for first'); }
  bucket.objects.delete('alpha/v3/a.zip'); for (let d = 5; d < 8; d++) await step(d); assert.equal(mail.sent.length, 5); assert.ok(!stands(bucket, 'v3') && bucket.json(NOTE('v3')).lifted);
  gh.state.alpha = [v3]; await step(8); assert.ok(bucket.objects.has('alpha/v3/a.zip')); assert.equal(mail.sent.length, 5);
});

test('(2, 6) no answer, an error, a refused key, an answer about another release and a body that is no JSON leave every note as it is, letter for letter, and it is mailed all the same', async () => {
  let special; const { gh, bucket, mail, step, last } = world({ alpha: [R('v3')] }, {}, (p) => (p.includes('/tags/') ? special?.() : undefined)); await step(0); gh.state.alpha = []; await step(0.1, { tag: 'v3', gone: true });
  const kinds = [...[401, 403, 429, 500].map((status) => () => new Response('{}', { status })), () => { throw new Error('no answer'); }, () => Response.json({ tag_name: 'v0', assets: [] }), () => Response.json({}), () => new Response('<html>')];
  for (const [i, k] of kinds.entries()) {
    special = k; const before = bucket.text(NOTE('v3')); const out = await run(bucket, gh, { now: NOW + (2 + i) * DAY }); assert.equal(bucket.text(NOTE('v3')), before, 'kind ' + i);
    const n = mail.sent.length; await settle({ bucket, run: out, ...mail }); assert.equal(mail.sent.length, n + 1); assert.ok(last().includes('v3 (GitHub told us on 2024-10-04; not confirmed)'), last());
  }
});

test('(7) with no key, and with a refused one, every standing withdrawal whose files the bucket holds is in the day\'s mail', async () => {
  for (const over of [{ token: '' }, { token: undefined }, {}]) {
    const refuse = () => new Response('{}', { status: 401 }); const { bucket, step, last, gh } = world({}, { 'alpha/v3/a.zip': 'A', 'alpha/v4/a.zip': 'A' }, 'token' in over ? undefined : refuse);
    for (const tag of ['v3', 'v4', 'v5']) await remember({ bucket, repo: 'alpha', tag, now: NOW, listed: true });
    await step(1, over); assert.ok(last().includes('v3 (GitHub told us on 2024-10-04; not confirmed) since 2024-10-04 [a.zip], v4 (') && !last().includes('v5'), last()); assert.equal(gh.seen.length > 0, !('token' in over));
  }
});

test('(8) notes that cannot be listed are the first line of every day\'s mail and nothing is added; one that cannot be read is named there, stands, and is not written over', async () => {
  const { bucket, mail, step, last } = world({ alpha: [R('v3')] }); bucket.fail = (op, key) => op === 'list' && key.startsWith('.mirror/gone/');
  for (const d of [0, 1]) { await step(d); assert.equal(mail.sent.length, d + 1); assert.match(last().split('\n')[2], /^ {2}the notes of what was withdrawn could not be read/); assert.deepEqual(bucket.files(), []); }
  bucket.fail = () => false; bucket.set(NOTE('v3'), 'not json'); bucket.set(NOTE('v2'), '{"since":"no day"}'); bucket.set('alpha/v2/a.zip', 'A'); for (const d of [2, 3]) { await step(d); assert.equal(mail.sent.length, d + 1); assert.ok(last().split('\n')[2].startsWith(`  the note ${NOTE('v2')} cannot be read`) && last().includes(NOTE('v3'))); }
  assert.deepEqual([bucket.text(NOTE('v3')), bucket.text(NOTE('v2')), bucket.files()], ['not json', '{"since":"no day"}', ['alpha/v2/a.zip']]);
  await remember({ bucket, repo: 'alpha', tag: 'v3', now: NOW + 4 * DAY, listed: true }); assert.ok(stands(bucket, 'v3'), 'an event writes over it');
});

test('(5) no note is lifted before it is 24 hours old, by the clock and not by the date, and a 404 of each day does not make it younger', async () => {
  const { bucket, step, gh } = world({ alpha: [R('v3')] }); await step(0); await step(0.99, { tag: 'v3', gone: true }); const { since } = bucket.json(NOTE('v3'));
  await step(1.14); assert.ok(stands(bucket, 'v3'), 'named by GitHub four hours after the event'); const { alpha } = gh.state; gh.state.alpha = []; await step(1.5); assert.equal(bucket.json(NOTE('v3')).how, '404'); gh.state.alpha = alpha; await step(1.98); assert.ok(stands(bucket, 'v3')); await step(2); assert.ok(!stands(bucket, 'v3'));
  const [v3] = gh.state.alpha; gh.state.alpha = []; await step(3, { tag: 'v3', gone: true }); assert.notEqual(bucket.json(NOTE('v3')).since, since, 'a new event begins anew'); for (const d of [3.5, 3.9]) await step(d); gh.state.alpha = [v3]; await step(4); assert.ok(!stands(bucket, 'v3'));
});

test('(1, 4) an event that writes the note while the daily run is about to lift it wins, and no two writings of a note are equal', async () => {
  const { bucket, step } = world({ alpha: [R('v3')] }); await step(0); await step(0.1, { tag: 'v3', gone: true }); const real = bucket.put; let n = 0;
  bucket.put = async function (k, v, o) { if (k === NOTE('v3') && String(v).includes('"lifted"') && !n++) { bucket.put = real; await remember({ bucket, repo: 'alpha', tag: 'v3', now: NOW + 2 * DAY, listed: true }); } return real.call(this, k, v, o); };
  await step(2); assert.equal(n, 1); assert.ok(stands(bucket, 'v3')); assert.equal(bucket.json(NOTE('v3')).since, new Date(NOW + 2 * DAY).toISOString());
  const texts = []; for (let i = 0; i < 2; i++) { await remember({ bucket, repo: 'alpha', tag: 'v3', now: NOW, listed: true }); texts.push(bucket.text(NOTE('v3'))); } assert.notEqual(texts[0], texts[1]);
});

test('(18) a release that comes back is told no more; each old file that GitHub does not name with our checksum has its note first, and where one cannot be written the release\'s own stays', async () => {
  for (const [files, how] of [[{ 'a.zip': 'NEW', 'b.txt': 'B' }, 'GitHub has another file by this name'], [{ 'b.txt': 'B' }, 'GitHub no longer names this file'], [{ 'a.zip': { body: 'A', bare: true }, 'b.txt': 'B' }, 'GitHub names no checksum for this file']]) {
    const { bucket, step, gh, last } = world({ alpha: [R('v3', { 'a.zip': 'A', 'b.txt': 'B' })] }); await step(0); gh.state.alpha = []; await step(0.1, { tag: 'v3', gone: true }); gh.state.alpha = [R('v3', { ...files, 'new.zip': 'N' })];
    bucket.fail = (op, key) => op === 'put' && key === NOTE('v3', 'a.zip'); await step(2); assert.ok(stands(bucket, 'v3'), 'the file\'s note was refused');
    bucket.fail = () => false; await step(3); assert.ok(!stands(bucket, 'v3') && stands(bucket, 'v3', 'a.zip') && !stands(bucket, 'v3', 'b.txt')); assert.ok(last().includes(`v3/a.zip (${how}, seen`) && !/ v3 \(/.test(last()), last()); assert.ok(!bucket.objects.has('alpha/v3/new.zip'), 'never two sets in one folder');
    for (const k of bucket.files()) bucket.objects.delete(k); await step(4); await step(5); assert.ok(!stands(bucket, 'v3', 'a.zip') && bucket.objects.has('alpha/v3/new.zip'));
  }
  const no = world({}, { 'alpha/v1/a.zip': 'A' }); no.bucket.fail = (op, key) => op === 'put' && key.startsWith('.mirror/gone/'); await no.step(0); assert.match(no.last(), /alpha@v1: folder alpha\/v1\/: GitHub no longer names this release, and the mirror could not write that down \(2024-10-04\)\. If it was withdrawn for harm, delete it now/);
  const { bucket, step, gh, mail } = world({ alpha: [R('v3', { 'a.zip': 'A', 'SHA256SUMS.txt': 'S', 'b.txt': 'B' }), R('v2'), R('v1')] }); await step(0); const [v3] = gh.state.alpha; gh.state.alpha.shift(); await step(0.1, { tag: 'v3', gone: true });
  v3.files = { 'b.txt': 'B' }; gh.state.alpha.push(v3); await step(2); assert.ok(stands(bucket, 'v3', 'a.zip') && stands(bucket, 'v3', 'SHA256SUMS.txt'), 'published again with no archive, and now the third: that is no prune'); assert.ok(!mail.sent.some((m) => m.text.includes('own prune')));
});

test('(19) a file taken out of a release that stands, or replaced, has a note of its own and is told each day until the folder no longer holds it; nothing is added beside it', async () => {
  const { bucket, step, gh, mail, last } = world({ alpha: [R('v1', { 'a.zip': 'A', 'b.zip': 'B', 'c.zip': 'C' })] }); await step(0); gh.state.alpha[0].files = { 'a.zip': 'A', 'c.zip': 'OTHER', 'd.zip': 'D' };
  for (let d = 1; d <= 12; d++) { await step(d); assert.equal(mail.sent.length, d); assert.match(last(), /v1\/b\.zip \(GitHub no longer names this file, seen [\d-]+\)/); assert.match(last(), /v1\/c\.zip \(GitHub has another file by this name, seen/); }
  assert.deepEqual(bucket.files(), ['a', 'b', 'c'].map((x) => `alpha/v1/${x}.zip`));
  const copy = fakeBucket(); for (const [k, o] of bucket.objects) copy.set(k, o.body, o.opts); const other = fakeGitHub({}); const m = mailer(); await live(copy, other, m)(12.1, { tag: 'v1', gone: true }); assert.match(m.sent[0].text, /v1 \(GitHub told us/); assert.ok(!m.sent[0].text.includes('v1/'), 'a withdrawn release is told as one, not file by file');
  for (const f of ['b', 'c']) bucket.objects.delete(`alpha/v1/${f}.zip`); await step(13); await step(14); assert.equal(mail.sent.length, 12); assert.equal(bucket.text('alpha/v1/c.zip'), 'OTHER');
});

test('(15) the house\'s own prune is told once, in its own words, and stays so when its release is one of the two newest again; anything short of it is a withdrawal', async () => {
  const full = (t) => R(t, { 'a.zip': 'A' + t, 'SHA256SUMS.txt': 'S' + t, 'notes.md': 'N' }); const taken = (r, ...f) => { for (const x of f) delete r.files[x]; };
  const { bucket, step, gh, mail, last } = world({ alpha: [full('v3'), full('v2'), full('v1')] }); await step(0); taken(gh.state.alpha[2], 'a.zip', 'SHA256SUMS.txt'); await step(1); assert.equal(mail.sent.length, 1);
  assert.match(last(), /alpha@v1 \(archives\): folder alpha\/v1\/: nothing to do\. The house's own prune took SHA256SUMS\.txt, a\.zip/); assert.ok(!/harm/.test(last().split('\n')[2])); gh.state.alpha.shift(); for (const d of [2, 3]) await step(d); assert.ok(!mail.sent.slice(1).some((m) => m.text.includes('v1')), 'v1 is the second newest now'); assert.ok(!stands(bucket, 'v1', 'a.zip'));
  for (const [i, gone] of [[2, ['a.zip']], [2, ['SHA256SUMS.txt']], [2, ['notes.md']], [1, ['a.zip', 'SHA256SUMS.txt']]]) { const w = world({ alpha: [full('v3'), full('v2'), full('v1')] }); await w.step(0); taken(w.gh.state.alpha[i], ...gone); await w.step(1); assert.ok(!w.last().includes('own prune') && w.last().includes(gone[0] + ' (GitHub no longer names'), w.last()); assert.ok(stands(w.bucket, 'v' + (3 - i), gone[0])); }
  const all = world({ alpha: [full('v3'), full('v2'), full('v1')] }); await all.step(0); taken(all.gh.state.alpha[2], 'a.zip', 'SHA256SUMS.txt', 'notes.md'); await all.step(1); assert.ok(stands(all.bucket, 'v1', 'notes.md') && !stands(all.bucket, 'v1', 'a.zip'), 'the prune takes no file of another kind');
  for (const [f, rest] of [['a.zip', 'notes.md'], ['SHA256SUMS.txt', 'notes.md']]) { const w = world({ alpha: [full('v3'), full('v2'), R('v1', { [f]: 'X', [rest]: 'N' })] }); await w.step(0); taken(w.gh.state.alpha[2], f); await w.step(1); assert.ok(stands(w.bucket, 'v1', f), 'one of the two alone is no prune: ' + f); }
  const e = world({ alpha: [full('v3'), full('v2'), full('v1')] }); await e.step(0); taken(e.gh.state.alpha[2], 'a.zip', 'SHA256SUMS.txt'); e.gh.state.alpha[2].files['new.txt'] = 'NEW'; await e.step(0.1, { tag: 'v1' }); assert.equal(e.mail.sent.length, 0, 'an event\'s run cannot tell and leaves it to the daily run');
  await e.step(1); assert.match(e.last(), /own prune/); assert.ok(!e.bucket.objects.has('alpha/v1/new.txt') && !stands(e.bucket, 'v1', 'a.zip'), 'nothing is added beside what the prune took');
});

test('(9) of more withdrawn versions than one mail holds, the ones longest not named come first, and the line says how many are missing', async () => {
  const tags = Array.from({ length: 60 }, (_, i) => 'v' + 'x'.repeat(60) + String(i).padStart(2, '0')); const { bucket, step, mail, last } = world({}, Object.fromEntries(tags.map((t) => [`alpha/${t}/a.zip`, t]))); for (const tag of tags) await remember({ bucket, repo: 'alpha', tag, now: NOW, listed: true });
  await step(1, { token: '' }); const per = tags.filter((t) => last().includes(t)).length; assert.ok(per > 5 && per < 60); assert.ok(last().includes(`, and ${60 - per} more of this repository, named in the next mails`));
  const days = Math.ceil(60 / per); for (let d = 2; d <= days; d++) await step(d, { token: '' }); assert.deepEqual(tags.filter((t) => !mail.sent.some((m) => m.text.includes(t))), []);
});

test('(22) one release costs one request however many notes it has; of more than a run may ask, the ones longest not asked are asked first and the others are told', async () => {
  const tags = Array.from({ length: 30 }, (_, i) => 'v' + String(i).padStart(2, '0')); const { bucket, step, gh, last } = world({}, Object.fromEntries(tags.flatMap((t) => ['a', 'b', 'c'].map((f) => [`alpha/${t}/${f}.zip`, t + f])))); for (const tag of tags) await remember({ bucket, repo: 'alpha', tag, now: NOW, listed: true });
  const asked = () => { const a = gh.paths().filter((p) => p.includes('/tags/')).map((p) => p.split('/').pop()); gh.seen.length = 0; return a; }; const first = await run(bucket, gh, { now: NOW + DAY, config: cfg({ repos: ['beta'] }) }); const one = asked(); assert.equal(one.length, MOST_NOTES); assert.equal(first.notes.length, 30, 'the ones not asked are told too');
  await step(2, { config: cfg({ repos: ['beta'] }) }); const two = asked(); assert.deepEqual([...new Set([...one, ...two])].sort(), tags); assert.ok(last().includes('v29'));
  gh.seen.length = 0; const many = await run(bucket, gh, { now: NOW + 3 * DAY, config: cfg({ repos: Array.from({ length: 30 }, (_, i) => 'r' + i) }) }); assert.equal(gh.seen.length, BUDGET); assert.match(said(many).r29, /no request left in this run/);
});

test('(22b) releases with an older note of a file take the places of no other: each withdrawn release is asked for in its turn, and one that came back is opened; those for which GitHub gives no answer keep their places', async () => {
  const tags = Array.from({ length: MOST_NOTES }, (_, i) => 'h' + i); let fault; const { bucket, step, gh, last, mail } = world({ beta: [R('w', { 'a.zip': 'W', 'late.zip': 'L' })] }, { 'beta/w/a.zip': 'W', ...Object.fromEntries(tags.map((t) => [`alpha/${t}/a.zip`, t])) }, (p) => (p.includes('/alpha/releases/tags/') ? fault?.() : undefined));
  for (const tag of tags) { bucket.set(NOTE(tag, 'a.zip'), JSON.stringify({ since: new Date(NOW - 9 * DAY).toISOString(), how: 'gone', on: '2024-09-25', asked: new Date(NOW - 9 * DAY).toISOString(), saw: 'nothing' })); await remember({ bucket, repo: 'alpha', tag, now: NOW, listed: true }); } bucket.set(NOTE('w', undefined, 'beta'), JSON.stringify({ since: new Date(NOW).toISOString(), how: '404', on: dayOf(0), asked: new Date(NOW).toISOString() }));
  for (const d of [1.1, 2.1, 3.1]) await step(d); assert.ok(!stands(bucket, 'w', undefined, 'beta'), 'asked for within three days'); assert.ok(bucket.objects.has('beta/w/late.zip')); assert.ok(!last().includes('beta'), 'and it is told no more');
  await remember({ bucket, repo: 'beta', tag: 'w', now: NOW + 3.2 * DAY, listed: true }); for (const t of tags) { const n = bucket.json(NOTE(t)); bucket.set(NOTE(t), JSON.stringify({ ...n, asked: undefined })); bucket.set(NOTE(t, 'a.zip'), JSON.stringify({ ...bucket.json(NOTE(t, 'a.zip')), asked: undefined })); }
  fault = () => new Response('{}', { status: 451 }); bucket.set(NOTE('w', undefined, 'beta'), JSON.stringify({ ...bucket.json(NOTE('w', undefined, 'beta')), asked: new Date(NOW + 3.2 * DAY).toISOString() })); const n = mail.sent.length; for (const d of [5, 6, 7]) await step(d); assert.ok(stands(bucket, 'w', undefined, 'beta'), 'never asked for'); assert.equal(mail.sent.length, n + 3); assert.ok(last().includes('w (GitHub told us on'));
});

test('(8b of the rule) a release that has a note is asked for by its name, and its 404 counts also on a day on which the whole repository answers 404: it is mailed as withdrawn, and an ended mail about its file begins anew', async () => {
  let gone = false; const { gh, bucket, step, last, mail } = world({ alpha: [R('v2', { 'a.zip': 'A', 'b.zip': 'B' }), R('v1')] }, {}, (p) => (gone && p.startsWith('/repos/DemoOrg/alpha/') ? new Response('{}', { status: 404 }) : undefined));
  await step(0); delete gh.state.alpha[0].files['b.zip']; await step(1); bucket.objects.delete('.mirror/look/alpha/v2.json'); const n = mail.sent.length; await step(2); assert.equal(mail.sent.length, n, 'ended');
  gone = true; await step(3); assert.ok(last().includes('v2 (GitHub answered 404 on')); assert.ok(!stands(bucket, 'v1'), 'one that has no note gets none'); gone = false; await step(4.1); assert.ok(!stands(bucket, 'v2')); assert.ok(last().includes('v2/b.zip (GitHub no longer names this file'));
});

test('(8 of the rule) a repository whose list answers 404 is told each day with the number of its releases, one that is off the list once and again when the number changes, and none of them is marked withdrawn', async () => {
  const none = (p) => (p.startsWith('/repos/DemoOrg/alpha/') ? new Response('{}', { status: 404 }) : undefined); const { bucket, step, mail, last } = world({}, { 'alpha/v1/a.zip': 'A', 'alpha/v2/a.zip': 'A', 'old/v1/a.zip': 'O', 'withdrawn/alpha.json': '{}' }, none);
  for (const d of [0, 1, 2]) { await step(d); assert.equal(mail.sent.length, d + 1); assert.match(last(), /alpha: folder alpha\/: GitHub answers 404 for this repository's releases, and the mirror still gives out 2 of them/); assert.equal(last().includes('old: '), d === 0); assert.ok(!last().includes('withdrawn:')); }
  assert.match(mail.sent[0].text, /old: folder old\/: it is not on the mirror's list, and the mirror still gives out 1 release\(s\) of it/); bucket.set('old/v2/a.zip', 'O'); await step(2.1); assert.match(last(), /old: .* still gives out 2 release/); bucket.objects.delete('old/v2/a.zip'); await step(2.2); assert.match(last(), /old: .* still gives out 1 release/);
  assert.deepEqual([...bucket.objects.keys()].filter((k) => k.startsWith('.mirror/gone/')), []); bucket.objects.delete('old/v1/a.zip'); await step(3); assert.ok(!last().includes('old:')); assert.ok(!('old' in bucket.json('.mirror/told.json')));
});

// ---- how a daily mail ends: the look file; and what tells the house's own prune from a withdrawal ----
const LOOK = (tag, repo = 'alpha') => `.mirror/look/${repo}${tag ? '/' + tag : ''}.json`; const ends = (key) => `Looked, and no harm? Delete this one file, ${key}, and the daily mail ends.`;
test('(look 1) the look file deleted: for a whole release: no mail from the next day on, whatever word GitHub has for it, while the note still keeps every file out and the record still counts it', async () => {
  const { gh, bucket, mail, step, last } = world({ alpha: [R('v3')] }); await step(0); const [v3] = gh.state.alpha; gh.state.alpha = []; await step(0.1, { tag: 'v3', gone: true }); assert.ok(last().includes(ends(LOOK('v3'))), last()); assert.ok(bucket.objects.has(LOOK('v3')));
  await step(0.2); assert.equal(mail.sent.length, 2); assert.ok(last().includes(ends(LOOK('v3')))); bucket.objects.delete(LOOK('v3'));
  gh.state.alpha = [R('v3', { ...v3.files, 'new.zip': 'N' })]; await step(0.5); gh.state.alpha = []; for (const d of [1, 2, 3]) await step(d); assert.equal(mail.sent.length, 2, 'GitHub\'s 404 is a new word for the same withdrawal'); assert.equal(bucket.json(NOTE('v3')).how, '404');
  assert.ok(stands(bucket, 'v3')); assert.deepEqual(bucket.files(), ['alpha/v3/a.zip']); assert.ok(!bucket.objects.has(LOOK('v3'))); assert.equal(bucket.json('.mirror/last-run.json').withdrawn, 1);
});

test('(look 2) the look file could not be written on the first day and is written on the second: a mail on both days, and the first one names no file to delete', async () => {
  const { gh, bucket, mail, step, last } = world({ alpha: [R('v3')] }); await step(0); gh.state.alpha = []; bucket.fail = (op, key) => op === 'put' && key === LOOK('v3'); await step(0.1, { tag: 'v3', gone: true });
  assert.equal(mail.sent.length, 1); assert.ok(!last().includes('Looked, and no harm?') && !bucket.json(NOTE('v3')).look, 'the note says so only after the file stands'); bucket.fail = () => false; await step(1); assert.equal(mail.sent.length, 2); assert.ok(last().includes(ends(LOOK('v3'))));
  bucket.fail = (op, key) => op === 'put' && key === NOTE('v3'); await step(2); bucket.fail = () => false; await step(3); assert.equal(mail.sent.length, 4); bucket.objects.delete(LOOK('v3')); await step(4); assert.equal(mail.sent.length, 4);
});

test('(look 3) a second withdrawal begins the mail anew: the release\'s own told again, and another file of the release', async () => {
  const { gh, bucket, mail, step, last } = world({ alpha: [R('v3')] }); await step(0); gh.state.alpha = []; await step(0.1, { tag: 'v3', gone: true }); bucket.objects.delete(LOOK('v3')); await step(1); assert.equal(mail.sent.length, 1);
  await step(1.1, { tag: 'v3', gone: true }); assert.equal(mail.sent.length, 2); assert.ok(bucket.objects.has(LOOK('v3'))); await step(2); assert.equal(mail.sent.length, 3); assert.ok(last().includes(ends(LOOK('v3'))));
  const f = world({ alpha: [R('v1', { 'a.zip': 'A', 'b.zip': 'B', 'c.zip': 'C' })] }); await f.step(0); delete f.gh.state.alpha[0].files['a.zip']; await f.step(1); assert.equal(f.mail.sent.length, 1); f.bucket.objects.delete(LOOK('v1')); await f.step(2); assert.equal(f.mail.sent.length, 1);
  delete f.gh.state.alpha[0].files['b.zip']; await f.step(3); assert.equal(f.mail.sent.length, 2); assert.match(f.last(), /v1\/b\.zip/); assert.ok(f.last().includes(ends(LOOK('v1')))); await f.step(4); assert.match(f.last(), /v1\/a\.zip.*v1\/b\.zip|v1\/b\.zip.*v1\/a\.zip/, 'one look file for the release: both are told again');
  for (const refuse of [false, true]) { // a person deleted it, it cannot be looked for, and on that day another file is withdrawn
    const g = world({ alpha: [R('v1', { 'a.zip': 'A', 'b.zip': 'B', 'c.zip': 'C' })] }); await g.step(0); delete g.gh.state.alpha[0].files['a.zip']; await g.step(1); g.bucket.objects.delete(LOOK('v1')); delete g.gh.state.alpha[0].files['b.zip'];
    g.bucket.fail = (op, key) => key === LOOK('v1') && (op === 'head' || (refuse && op === 'put')); await g.step(2); assert.equal(g.bucket.objects.has(LOOK('v1')), !refuse); g.bucket.fail = () => false; await g.step(3); assert.equal(g.mail.sent.length, 3); assert.match(g.last(), /v1\/b\.zip/);
  }
});

test('(look 4) a look file put back by hand: the mail goes while it stands; one that cannot be looked for: the mail goes; one with no standing note says nothing', async () => {
  const { gh, bucket, mail, step } = world({ alpha: [R('v3'), R('v2')] }); await step(0); gh.state.alpha.shift(); await step(0.1, { tag: 'v3', gone: true }); bucket.objects.delete(LOOK('v3')); await step(1); assert.equal(mail.sent.length, 1);
  bucket.set(LOOK('v3'), ''); bucket.set(LOOK('v2'), ''); for (const d of [2, 3]) await step(d); assert.equal(mail.sent.length, 3); assert.ok(!mail.sent.some((m) => m.text.includes('v2'))); bucket.objects.delete(LOOK('v3')); await step(4); assert.equal(mail.sent.length, 3);
  bucket.fail = (op, key) => op === 'head' && key === LOOK('v3'); await step(5); assert.equal(mail.sent.length, 4); assert.ok(!bucket.objects.has(LOOK('v3')), 'and what a person deleted is not written again'); bucket.fail = () => false; await step(6); assert.equal(mail.sent.length, 4);
});

test('(look 5) a repository whose list answers 404 for ten days: told each day until its look file is deleted on the third; one day of another fault between two 404 begins it anew', async () => {
  let status = 404; const { bucket, mail, step, last } = world({}, { 'alpha/v1/a.zip': 'A', 'alpha/v2/a.zip': 'A' }, (p) => (p.startsWith('/repos/DemoOrg/alpha/') ? new Response('{}', { status }) : undefined));
  for (const d of [0, 1, 2]) { await step(d); assert.equal(mail.sent.length, d + 1); assert.ok(last().includes(ends(LOOK('')))); } bucket.objects.delete(LOOK('')); for (let d = 3; d < 10; d++) await step(d); assert.equal(mail.sent.length, 3); assert.deepEqual(bucket.json('.mirror/plan.json').later, {}, 'nothing is put off for it');
  status = 500; await step(10); assert.equal(mail.sent.length, 4); assert.match(last(), /alpha: release list HTTP 500/); status = 404; for (const d of [11, 12]) await step(d); assert.equal(mail.sent.length, 6); assert.ok(last().includes(ends(LOOK('')))); bucket.objects.delete(LOOK('')); await step(13); assert.equal(mail.sent.length, 6);
  bucket.fail = (op, key) => op === 'head' && key === LOOK(''); await step(13.1); bucket.fail = () => false; await step(13.2); assert.equal(mail.sent.length, 7, 'it could not be looked for: one mail, and what a person deleted is not written again');
  bucket.objects.delete('alpha/v2/a.zip'); for (const d of [13.3, 13.4]) await step(d); assert.equal(mail.sent.length, 9, 'another number of releases begins it anew'); assert.match(last(), /still gives out 1 of them/); assert.ok(last().includes(ends(LOOK('')))); bucket.objects.delete(LOOK('')); await step(13.5); assert.equal(mail.sent.length, 9);
  bucket.fail = (op, key) => op === 'put' && key === LOOK(''); status = 500; await step(14); status = 404; const n = mail.sent.length; await step(15); bucket.fail = () => false; await step(16); assert.equal(mail.sent.length, n + 2, 'the first write failed'); assert.ok(!mail.sent[n].text.includes('Looked,') && last().includes(ends(LOOK(''))));
});

const full = (t, x = '') => R(t, { 'a.zip': 'A' + t + x, 'b.zip': 'B' + t + x, 'SHA256SUMS.txt': 'S' + t + x, 'notes.md': 'N' }); const take = (r, ...f) => { for (const n of f) delete r.files[n]; }; const ALL = ['a.zip', 'b.zip', 'SHA256SUMS.txt'];
const older = async () => { const w = world({ alpha: [full('v3'), full('v2'), full('v1')] }); await w.step(0); return w; };
test('(prune 1) a release that came back without its archives, or with others that go within two days, is never told as the house\'s own prune over ten daily runs: `bodyOf` is the one place that carries the mark', async () => {
  for (const back of ['none', 'others', 'no checksum']) {
    const { gh, bucket, mail, step, last } = await older(); const v1 = gh.state.alpha.pop(); await step(0.1, { tag: 'v1', gone: true }); await step(1);
    const again = full('v1', back === 'others' ? 'new' : ''); if (back === 'none') take(again, ...ALL); if (back === 'no checksum') for (const f of ALL) again.files[f] = { body: again.files[f], bare: true }; gh.state.alpha.push(again); await step(2); assert.ok(v1 && !stands(bucket, 'v1')); await step(3); take(again, ...ALL);
    for (let d = 4; d < 14; d++) { await step(d); assert.ok(last().includes('v1/a.zip (GitHub no longer names this file'), back + last()); for (const f of ALL) assert.ok(stands(bucket, 'v1', f) && bucket.json(NOTE('v1', f)).mark === true, 'bodyOf carries the mark through every later writing: ' + f); }
    assert.ok(!mail.sent.some((m) => m.text.includes('own prune')), back);
  }
});

test('(prune 2) one archive taken, and the rest pruned on the next day: told once as the prune, and the mail says to look; half done for over two days, the old note stands and is told each day', async () => {
  const { gh, bucket, mail, step, last } = await older(); const r = gh.state.alpha[2]; take(r, 'a.zip'); await step(1); assert.match(last(), /v1\/a\.zip \(GitHub no longer names/); take(r, ...ALL); await step(2);
  assert.match(last(), /alpha@v1 \(archives\): folder alpha\/v1\/: look whether these files were taken for harm: SHA256SUMS\.txt, a\.zip, b\.zip\. .*own prune/); assert.ok(!last().includes('nothing to do')); assert.equal(mail.sent.length, 2); for (const d of [3, 4]) await step(d); assert.equal(mail.sent.length, 2); assert.ok(!stands(bucket, 'v1', 'a.zip'));
  const q = await older(); take(q.gh.state.alpha[2], 'a.zip'); await q.step(0.6, { tag: 'v1' }); assert.ok(stands(q.bucket, 'v1', 'a.zip')); take(q.gh.state.alpha[2], ...ALL); await q.step(1); assert.ok(!stands(q.bucket, 'v1', 'a.zip'), 'this one does not wait for its 24 hours'); assert.match(q.last(), /look whether these files/);
  const w = await older(); take(w.gh.state.alpha[2], 'a.zip'); for (const d of [1, 2]) await w.step(d); take(w.gh.state.alpha[2], ...ALL); for (const d of [3, 4]) { await w.step(d); assert.match(w.last(), /v1\/a\.zip \(GitHub no longer names/); } assert.ok(stands(w.bucket, 'v1', 'a.zip') && !stands(w.bucket, 'v1', 'b.zip')); const own = w.mail.sent.filter((m) => m.text.includes('own prune')); assert.equal(own.length, 1); assert.match(own[0].text, /taken for harm: SHA256SUMS\.txt, b\.zip\. If not/, 'the old one is not among them');
});

test('(prune 4) a file\'s note that cannot be read may hold the mark: nothing of that release is told as the prune', async () => {
  const { gh, bucket, mail, step } = await older(); bucket.set(NOTE('v1', 'a.zip'), 'not json'); take(gh.state.alpha[2], ...ALL); for (const d of [1, 2]) await step(d); assert.ok(!mail.sent.some((m) => m.text.includes('own prune'))); assert.ok(stands(bucket, 'v1', 'b.zip'));
});

test('(prune 3) a file that GitHub had replaced, then the prune: its note is marked and not lifted, and nothing of that release is told as the prune', async () => {
  const { gh, bucket, mail, step, last } = await older(); const r = gh.state.alpha[2]; r.files['a.zip'] = 'OTHER'; await step(1); assert.match(last(), /v1\/a\.zip \(GitHub has another file by this name/); take(r, ...ALL);
  for (const d of [2, 3, 4]) { await step(d); for (const f of ALL) assert.ok(stands(bucket, 'v1', f), f); assert.match(last(), /v1\/a\.zip \(GitHub no longer names/); } assert.ok(!mail.sent.some((m) => m.text.includes('own prune')));
  const y = await older(); const old = y.gh.state.alpha[2].files['a.zip']; y.gh.state.alpha[2].files['a.zip'] = 'OTHER'; await y.step(1); assert.ok(y.bucket.json(NOTE('v1', 'a.zip')).mark); y.gh.state.alpha[2].files['a.zip'] = old; await y.step(1.5); assert.ok(stands(y.bucket, 'v1', 'a.zip') && !y.bucket.json(NOTE('v1', 'a.zip')).mark, 'too young to lift, and the mark is over');
  const anew = full('v1', 'anew').files; const w = await older(); w.gh.state.alpha[2].files = { ...anew }; await w.step(1); assert.ok(w.bucket.json(NOTE('v1', 'a.zip')).mark); for (const f of w.bucket.files()) if (f.startsWith('alpha/v1/')) w.bucket.objects.delete(f); await w.step(2); await w.step(3); assert.ok(!w.bucket.json(NOTE('v1', 'a.zip')).mark, 'copied anew'); take(w.gh.state.alpha[2], ...ALL); const n = w.mail.sent.length; await w.step(4); assert.equal(w.mail.sent.length, n + 1); assert.match(w.last(), /look whether these files were taken for harm/); await w.step(5); assert.equal(w.mail.sent.length, n + 1);
  r.files = full('v1').files; await step(5); assert.ok(!stands(bucket, 'v1', 'a.zip')); take(r, ...ALL); await step(6); assert.match(last(), /look whether these files were taken for harm/, 'GitHub named it with our checksum again: the mark is over, and the words stay');
});

// ---- the turn, and what is put off ----
const plan = (bucket) => bucket.json('.mirror/plan.json');
test('(10) the turn goes to the repository that was tried longest ago, and the try is written before it begins: one that fails each day keeps no other from its turn', async () => {
  let seen; const { bucket, step, gh } = world({ beta: [R('v1')] }, {}, (p) => { if (p.includes('/alpha/releases?per_page=100')) { seen = plan(bucket).turns.alpha.tried; return new Response('', { status: 500 }); } return undefined; }); const turns = [];
  for (let d = 0; d < 6; d++) { gh.seen.length = 0; await step(d); turns.push(gh.paths().find((p) => p.includes('per_page=100')).split('/')[0]); } assert.deepEqual(turns, ['alpha', 'beta', 'alpha', 'beta', 'alpha', 'beta']); assert.equal(seen, new Date(NOW + 4 * DAY).toISOString()); assert.deepEqual([plan(bucket).turns.alpha.whole, plan(bucket).turns.beta.whole], [undefined, '2024-10-09']);
});

test('(11) a comparison that left one held release unasked does not count as whole; the next one goes on where it stopped, and a withdrawal with no event is found so', async () => {
  const tags = Array.from({ length: LOOKS + 5 }, (_, i) => 'v' + String(i).padStart(2, '0')); const { bucket, step, gh } = world({}, Object.fromEntries(tags.map((t) => [`alpha/${t}/a.zip`, t]))); const only = { config: cfg({ repos: ['alpha'] }) };
  await step(0, only); assert.equal(plan(bucket).turns.alpha.whole, undefined); assert.equal(tags.filter((t) => stands(bucket, t)).length, LOOKS); assert.deepEqual(Object.keys(plan(bucket).later).sort(), ['alpha', ...tags.slice(LOOKS).map((t) => 'alpha@' + t)]);
  gh.seen.length = 0; await step(1, only); assert.ok(gh.seen.length <= BUDGET); assert.equal(tags.filter((t) => stands(bucket, t)).length, tags.length); gh.seen.length = 0; await step(2, only); assert.ok(gh.seen.length <= BUDGET);
  const old = world({}, Object.fromEntries(tags.map((t) => [`alpha/${t}/a.zip`, t])), (p) => (p.includes('/tags/') ? Response.json({ tag_name: p.split('/').pop(), assets: [{ name: 'a.zip', state: 'uploaded', digest: 'sha256:' + sha(p.split('/').pop()) }] }) : undefined)); for (const t of tags) old.bucket.set(`alpha/${t}/a.zip`, t, { customMetadata: { sha256: sha(t) } }); const tried = []; for (const d of [0, 1]) { await old.step(d, only); tried.push(old.gh.paths().filter((p) => p.includes('/tags/v')).map((p) => p.split('/').pop())); old.gh.seen.length = 0; }
  assert.deepEqual(tried[0], tags.slice(0, LOOKS)); for (const t of tags.slice(LOOKS)) assert.ok(tried[1].includes(t), t + ' has its turn next');
  const bad = world({}, { 'alpha/v1/a.zip': 'A' }, (p) => (p.includes('/tags/') ? new Response('', { status: 503 }) : undefined)); await bad.step(0, only); assert.equal(plan(bad.bucket).turns.alpha.whole, undefined); bad.gh.state.alpha = [R('v1', { 'a.zip': 'A' })]; await bad.step(1, only); assert.equal(plan(bad.bucket).turns.alpha.whole, '2024-10-05');
});

test('(13) what is put off is named on the third day, counted from the day it was first put off, whether or not it was tried again, and once', async () => {
  const { bucket, step, mail, last } = world({}, { 'alpha/v1/a.zip': 'A' }, (p) => (p.includes('/tags/') ? new Response('', { status: 503 }) : undefined)); const three = { config: cfg({ repos: ['alpha', 'beta', 'gamma', 'delta'] }) };
  await step(0, three); const n = mail.sent.length; await step(1, three); assert.equal(mail.sent.length, n); await step(2, three); assert.equal(mail.sent.length, n + 1); assert.match(last(), /put off: alpha@v1: GitHub was not asked for this release yet, since 2024-10-04/); assert.match(last(), /put off: alpha: the comparison of this repository did not come to its end, since 2024-10-04/); await step(3, three); assert.equal(mail.sent.length, n + 1);
  const back = world({}, { 'alpha/v1/a.zip': 'A' }, (p) => (p.includes('/tags/') ? new Response('', { status: 503 }) : undefined)); await back.step(0); assert.ok('alpha@v1' in plan(back.bucket).later); back.gh.state.alpha = [R('v1', { 'a.zip': 'A' })]; await back.step(1); await back.step(2); assert.deepEqual(plan(back.bucket).later, {}, 'named by the list again');
  bucket.objects.delete('alpha/v1/a.zip'); await step(4, three); assert.deepEqual(plan(bucket).later, {});
  const big = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${String(i).padStart(2, '0')}.zip`, 'x' + i])); const w = world({ alpha: [R('v1', big)] }); let slow = true; const real = w.bucket.put; w.bucket.put = async function (k, v, o) { if (slow && k.startsWith('alpha/') && !k.endsWith('f00.zip')) throw new Error('slow'); return real.call(this, k, v, o); };
  for (const d of [0, 1, 2]) await w.step(d); assert.match(w.last(), /put off: alpha\/v1\/f2\d\.zip: this file is not copied yet, since 2024-10-04/); assert.equal(plan(w.bucket).later['alpha/v1/f29.zip'], '2024-10-04', 'put off three times'); slow = false; for (const d of [3, 4]) await w.step(d); assert.equal(w.bucket.files().length, 30); assert.deepEqual(plan(w.bucket).later, {});
});

test('(14) a plan that cannot be read is told once and not written over, and the turn goes on by the day', async () => {
  for (const text of ['not json', 'null', '{}']) { const { bucket, step, mail, last, gh } = world({ alpha: [R('v1')] }); bucket.set('.mirror/plan.json', text); for (const d of [0, 1, 2]) await step(d); assert.equal(bucket.text('.mirror/plan.json'), text); assert.equal(mail.sent.length, 1); assert.match(last(), /\.mirror\/plan\.json cannot be read, .* Delete that one file/); assert.ok(gh.paths().some((p) => p === 'beta/releases?per_page=100') && bucket.objects.has('alpha/v1/a.zip')); }
});

test('(12) a warning that could not be sent is there afterwards when a run did not look at its release to the end', async () => {
  let down = false; const { bucket, gh, mail } = world({ alpha: [R('v1', { 'a.zip': { body: 'A', bare: true } })] }, {}, () => (down ? new Response('', { status: 500 }) : undefined)); const mute = live(bucket, gh, { ...mail, send: async () => { throw new Error('no'); } }); const step = live(bucket, gh, mail);
  await mute(0); down = true; await mute(1); await step(2); assert.match(mail.sent[0].text, /alpha@v1: GitHub names no checksum for a\.zip/);
  const part = fakeBucket(); const m = mailer(); await settle({ bucket: part, run: outcome({ 'a@v1': 'one' }) }); await settle({ bucket: part, run: outcome({ 'a@v1': { text: 'HTTP 500', part: true } }) }); await settle({ bucket: part, run: outcome({ 'a@v1': { text: 'HTTP 500', part: true } }), ...m }); assert.match(m.sent[0].text, /a@v1: HTTP 500; one\n/);
  const w = world({ alpha: [R('v1', { 'a.zip': { body: 'A', bare: true } })] }); await w.step(0); assert.ok('alpha@v1' in w.bucket.json('.mirror/told.json')); w.gh.state.alpha = []; for (const d of [1, 2]) await w.step(d); assert.ok(!('alpha@v1' in w.bucket.json('.mirror/told.json')), 'neither GitHub nor the bucket has it: it is over');
});

test('a fault whose text is empty is told like any other', async () => {
  for (const [part, subject] of [['/alpha/releases?', 'alpha'], ['/tags/v0', 'alpha@v0'], ['/assets/', 'alpha@v1']]) { const w = world({ alpha: [R('v1')] }, { 'alpha/v0/a.zip': 'A' }, (p) => { if (p.includes(part)) throw new Error(''); return undefined; }); await w.step(0); assert.ok(w.last().includes(`  ${subject}: `), part + w.last()); assert.match(w.last(), /: (a\.zip: )?Error\n/); }
});

test('(16) no mail says that anything comes back or asks for the delete of what cannot be compared: it says what the folder holds and that nothing is added to it', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => R(`v1.${11 - i}.0`)); const { bucket, step, last } = world({ alpha: rows }); for (const t of ['v1.2.0', 'v1.1.0']) bucket.set(`alpha/${t}/a.zip`, 'A', {}); await step(0);
  for (const t of ['v1.2.0', 'v1.1.0']) assert.ok(last().includes(`alpha@${t}: folder alpha/${t}/: the mirror holds a.zip (at GitHub ${sha('A' + t).slice(0, 12)}) with no recorded checksum and cannot compare it; nothing is added to this folder\n`), last());
  const w = world({ alpha: rows }); await w.step(0); w.bucket.set('alpha/v1.1.0/a.zip', 'OLD', { customMetadata: { sha256: sha('OLD') } }); w.gh.state.alpha[9].files = { 'a.zip': 'NEW' }; await w.step(1); await w.step(2); for (const t of ['v1.2.0', 'v1.1.0']) assert.match(w.last(), new RegExp(t.replaceAll('.', '\\.') + '/a\\.zip \\(GitHub has another file by this name, seen [\\d-]+\\)')); assert.ok(w.last().includes(HARM) && w.last().includes('delete the file named, and the whole folder only where the release itself was withdrawn'));
  for (const text of [last(), w.last()]) assert.doesNotMatch(text, /copies (it|the new set)|comes? in its place|not known today|delete it now/);
  const b = world({ alpha: [R('v1', { 'a.zip': { body: 'A', bare: true }, 'b.zip': 'B' })] }, { 'alpha/v1/a.zip': 'A' }); await b.step(0); assert.match(b.last(), /names no checksum for a\.zip: not copied and not compared; nothing is added to this folder\n/); assert.ok(!b.bucket.objects.has('alpha/v1/b.zip'), 'a held file for which GitHub names no checksum shuts the folder');
  const c = world({ alpha: [R('v1', { 'a.zip': { body: 'A', bare: true }, 'b.zip': 'B' })] }); await c.step(0); assert.match(c.last(), /not copied and not compared\n/); assert.ok(c.bucket.objects.has('alpha/v1/b.zip'));
});

// ---- a second act on the same file, and the day on which an act began ----
const dayOf = (n) => new Date(NOW + n * DAY).toISOString().slice(0, 10);
const since = (text, item) => text.split(` ${item} (`)[1]?.match(/^[^)]*\) since ([\d-]{10})/)?.[1]; // undefined: the mail does not name it
const held1 = async (files = { 'a.zip': 'A', 'b.zip': 'B' }) => { const w = world({ alpha: [R('v1', files)] }); await w.step(0); return { ...w, files: w.gh.state.alpha[0].files, end: () => assert.ok(w.bucket.objects.delete(LOOK('v1')), 'a look file stands'), count: () => w.mail.sent.length }; };

test('(act 1) a second act on one file, by three ways, after a person ended the first: a new mail with its own day and a new look file; the same act seen again stays silent', async () => {
  for (const [way, first, second] of [['replaced, taken away', 'X', undefined], ['taken away, another file', undefined, 'X'], ['replaced, replaced again', 'X', 'Y'], ['replaced, the same bytes uploaded anew', { body: 'X' }, { body: 'X', upload: 2 }]]) {
    const { files, end, count, step, last, bucket } = await held1(); const set = (v) => { if (v) files['a.zip'] = v; else delete files['a.zip']; };
    set(first); await step(1); assert.equal(count(), 1); end(); for (const d of [2, 3, 4]) await step(d); assert.equal(count(), 1, way + ': the same act');
    set(second); await step(5); assert.equal(count(), 2, way); assert.equal(since(last(), 'v1/a.zip'), dayOf(5), last()); assert.ok(last().includes(ends(LOOK('v1')))); await step(6); assert.equal(count(), 3); assert.equal(since(last(), 'v1/a.zip'), dayOf(5));
    end(); for (const d of [7, 8, 9]) await step(d); assert.equal(count(), 3, way + ': ended'); assert.deepEqual(bucket.files(), ['alpha/v1/a.zip', 'alpha/v1/b.zip']);
  }
  const t = await held1(); t.files['a.zip'] = 'X'; await t.step(1.1, { tag: 'v1' }); t.end(); t.files['a.zip'] = 'Y'; await t.step(1.2, { tag: 'v1' }); assert.equal(t.count(), 2, 'on one day too, at once');
});

test('(act 2) two files ended and a new act on one: that one alone on the first day, both from the second on, because the release has one look file', async () => {
  const { files, end, count, step, last } = await held1(); files['a.zip'] = 'X'; delete files['b.zip']; await step(1); end(); await step(2); assert.equal(count(), 1);
  files['a.zip'] = 'Y'; await step(3); assert.equal(count(), 2); assert.deepEqual([since(last(), 'v1/a.zip'), since(last(), 'v1/b.zip')], [dayOf(3), undefined]); await step(4); assert.deepEqual([since(last(), 'v1/a.zip'), since(last(), 'v1/b.zip')], [dayOf(3), dayOf(1)]);
});

test('(act 3) a file ended, then its release withdrawn, ended, and back without the file: the file is mailed anew', async () => {
  const { gh, files, end, count, step, last } = await held1(); delete files['a.zip']; await step(1); end(); await step(2); const { alpha } = gh.state; gh.state.alpha = []; await step(2.5, { tag: 'v1', gone: true }); assert.equal(count(), 2); end(); await step(3); assert.equal(count(), 2);
  gh.state.alpha = alpha; await step(4); assert.equal(count(), 3); assert.equal(since(last(), 'v1/a.zip'), dayOf(4)); assert.equal(since(last(), 'v1'), undefined);
});

test('(act 4) a daily look that finds our own file there again keeps that and begins nothing; the next taking is a new act. The price: one old answer of GitHub on that day costs one mail', async () => {
  const { files, end, count, step, last, bucket } = await held1(); const ours = files['a.zip']; delete files['a.zip']; await step(1.5, { tag: 'v1' }); assert.equal(count(), 1); const first = bucket.json(NOTE('v1', 'a.zip')); end();
  files['a.zip'] = ours; await step(2); assert.equal(count(), 1); assert.ok(stands(bucket, 'v1', 'a.zip'), 'too young to lift'); assert.deepEqual([bucket.json(NOTE('v1', 'a.zip')).since, bucket.json(NOTE('v1', 'a.zip')).look], [first.since, true]);
  delete files['a.zip']; await step(3); assert.equal(count(), 2); assert.equal(since(last(), 'v1/a.zip'), dayOf(3)); end(); for (const d of [4, 5, 6]) await step(d); assert.equal(count(), 2);
  const e = await held1(); delete e.files['a.zip']; await e.step(1.5, { tag: 'v1' }); e.end(); e.files['a.zip'] = ours; await e.step(1.6, { tag: 'v1' }); delete e.files['a.zip']; await e.step(1.7, { tag: 'v1' }); for (const d of [2, 3]) await e.step(d); assert.equal(e.count(), 1, 'a return that only an event\'s run saw is a loss, and the README names it');
});

test('a note that an older version wrote holds no sight: the first look keeps one and begins nothing, and the next other sight is a new act', async () => {
  const { files, end, count, step, last, bucket } = await held1(); files['a.zip'] = 'X'; await step(1); const { saw, ...old } = bucket.json(NOTE('v1', 'a.zip')); assert.ok(saw); bucket.set(NOTE('v1', 'a.zip'), JSON.stringify(old)); end();
  for (const d of [2, 3]) await step(d); assert.equal(count(), 1); assert.equal(bucket.json(NOTE('v1', 'a.zip')).saw, saw); files['a.zip'] = 'Y'; await step(4); assert.equal(count(), 2); assert.equal(since(last(), 'v1/a.zip'), dayOf(4));
});

test('(act 5) a new act whose first mail fails is told by the next daily run, with the day on which it began', async () => {
  const { gh, bucket, mail, files, end, count, step, last } = await held1(); files['a.zip'] = 'X'; await step(1); end(); files['a.zip'] = 'Y'; await live(bucket, gh, { ...mail, send: async () => { throw new Error('no'); } })(2); assert.equal(count(), 1);
  await step(3); assert.equal(count(), 2); assert.equal(since(last(), 'v1/a.zip'), dayOf(2));
});

test('(act 6) a file for which GitHub names no checksum: where a note stood each other one is a new act; with no note it is told once, and a second one is told to nobody', async () => {
  const { files, end, count, step, last } = await held1(); files['a.zip'] = 'X'; await step(1); end(); files['a.zip'] = { body: 'Y', bare: true }; await step(2); assert.equal(since(last(), 'v1/a.zip'), dayOf(2), last()); assert.match(last(), /v1\/a\.zip \(GitHub names no checksum for this file/); const n = count(); end(); await step(3); assert.equal(count(), n);
  files['a.zip'] = { body: 'Z', bare: true }; await step(4); assert.equal(count(), n + 1); assert.equal(since(last(), 'v1/a.zip'), dayOf(4));
  const w = await held1(); for (const [i, body] of ['X', 'Y'].entries()) { w.files['a.zip'] = { body, bare: true }; for (const d of [1, 2]) await w.step(2 * i + d); assert.equal(w.count(), 1, 'a loss, and the README names it'); assert.ok(!stands(w.bucket, 'v1', 'a.zip')); }
  delete w.files['a.zip']; await w.step(5); assert.equal(since(w.last(), 'v1/a.zip'), dayOf(5));
});

test('(act 7) a second act carries the mark: when all archives go afterwards, nothing of that release is told as the house\'s own prune', async () => {
  const { gh, mail, step, last } = await older(); const r = gh.state.alpha[2]; const ours = r.files['a.zip']; take(r, 'a.zip'); await step(0.6, { tag: 'v1' }); r.files['a.zip'] = ours; await step(1); take(r, 'a.zip'); await step(2); take(r, ...ALL);
  for (const d of [3, 4, 5]) { await step(d); for (const f of ALL) assert.ok(since(last(), 'v1/' + f), f); } assert.ok(!mail.sent.some((m) => m.text.includes('own prune')));
});

test('(act 8) a release told of again names the new day, also when that event\'s mail failed and GitHub answers 404 since', async () => {
  const { gh, bucket, mail, end, count, step, last } = await held1(); gh.state.alpha = []; await step(1, { tag: 'v1', gone: true }); end(); await step(2); assert.equal(count(), 1);
  await live(bucket, gh, { ...mail, send: async () => { throw new Error('no'); } })(3.2, { tag: 'v1', gone: true }); await step(4); assert.equal(count(), 2); assert.match(last(), /v1 \(GitHub answered 404 on /); assert.equal(since(last(), 'v1'), dayOf(3));
});

test('(act 9) a new act whose note cannot be written is told each day until it is written, with no checksum, outside the ten newest and in a release that came back too; an ended act that is only seen again stays silent', async () => {
  const refuse = (w) => { w.bucket.fail = (op, key) => op === 'put' && key === NOTE('v1', 'a.zip'); }; const COULD = 'folder alpha/v1/: GitHub does not name a.zip with our checksum, and the mirror could not write that down'; const tells = (w) => w.last().split(COULD).length - 1;
  for (const [n, first, second] of [[2, { body: 'X', bare: true }, { body: 'Y', bare: true }], [3, 'X', 'Y']]) {
    const w = await held1(); w.files['a.zip'] = 'W'; await w.step(1); w.end(); w.files['a.zip'] = first; await w.step(n); w.end(); const c = w.count(); w.files['a.zip'] = second; refuse(w);
    for (const d of [1, 2]) { await w.step(n + d); assert.equal(w.count(), c + d, JSON.stringify(second)); assert.equal(tells(w), 1); assert.ok(w.last().includes(dayOf(n + d))); } w.bucket.fail = () => false; await w.step(n + 3); assert.equal(since(w.last(), 'v1/a.zip'), dayOf(n + 3));
  }
  const many = Array.from({ length: 101 }, (_, i) => R(i === 100 ? 'v1' : 'n' + i, i === 100 ? { 'a.zip': 'X' } : {})); const o = world({ alpha: many }, { 'alpha/v1/a.zip': 'A' }); await o.step(0); o.bucket.objects.delete(LOOK('v1')); await o.step(1); assert.equal(o.mail.sent.length, 1); o.gh.state.alpha.at(-1).files['a.zip'] = 'Y'; refuse(o); await o.step(3); assert.equal(o.mail.sent.length, 2, 'on a day on which the turn is another\'s'); assert.equal(tells(o), 1);
  const b = await held1(); const { alpha } = b.gh.state; b.gh.state.alpha = []; await b.step(1, { tag: 'v1', gone: true }); b.end(); delete b.files['a.zip']; b.gh.state.alpha = alpha; refuse(b); await b.step(3); assert.equal(b.count(), 2); assert.equal(tells(b), 1); assert.ok(stands(b.bucket, 'v1'));
  const e = await held1(); e.files['a.zip'] = 'X'; await e.step(1); e.end(); refuse(e); for (const d of [2, 3]) await e.step(d); assert.equal(e.count(), 1, 'its note stands already');
});

test('(act 10) a lift that the store refuses is told to nobody as a withdrawal: of a file that is ours again, of a release that is back, and where only the mark is taken off; the next run writes it', async () => {
  const COULD = /could not write that down/; const none = (w, c) => { assert.equal(w.count(), c); for (const m of w.mail.sent) assert.doesNotMatch(m.text, COULD); }; let refused;
  const refuse = (w, key) => { refused = 0; w.bucket.fail = (op, k) => { const hit = op === 'put' && k === key; if (hit) refused++; return hit; }; }; const free = (w) => { assert.ok(refused > 0, 'the store was asked'); w.bucket.fail = () => false; };
  const f = await held1(); f.files['a.zip'] = 'X'; await f.step(1); f.end(); f.files['a.zip'] = 'A'; refuse(f, NOTE('v1', 'a.zip')); await f.step(3); none(f, 1); free(f); await f.step(4); none(f, 1); assert.ok(!stands(f.bucket, 'v1', 'a.zip'));
  const r = await held1(); const { alpha } = r.gh.state; r.gh.state.alpha = []; await r.step(1, { tag: 'v1', gone: true }); r.end(); r.gh.state.alpha = alpha; refuse(r, NOTE('v1')); await r.step(3); none(r, 1); free(r); await r.step(4); none(r, 1); assert.ok(!stands(r.bucket, 'v1'));
  const m = await held1(); const note = () => m.bucket.json(NOTE('v1', 'a.zip')); m.files['a.zip'] = 'X'; await m.step(1); m.end(); m.bucket.objects.delete('alpha/v1/a.zip'); await m.step(3); assert.ok(note().lifted && note().mark && m.bucket.text('alpha/v1/a.zip') === 'X', 'a person deleted the old one, and GitHub\'s was copied');
  refuse(m, NOTE('v1', 'a.zip')); await m.step(4); none(m, 1); assert.ok(note().mark); free(m); await m.step(5); none(m, 1); assert.ok(note().lifted && !note().mark);
});

// ---- what the turn compares ----
test('(turn 1) the hundred-and-first release has a note for one file and loses another: its repository\'s turn names it, the first one ended or not, at no request more', async () => {
  const many = Array.from({ length: 101 }, (_, i) => R(i === 100 ? 'v1' : 'n' + i, {})); const paths = [];
  for (const kind of ['stands', 'ended', 'no older note']) {
    const files = { 'a.zip': 'A', 'b.zip': 'B' }; const { step, gh, last, bucket } = world({ alpha: many.map((r) => (r.tag === 'v1' ? { ...r, files } : r)) }, { 'alpha/v1/a.zip': 'A', 'alpha/v1/b.zip': 'B' });
    if (kind !== 'no older note') delete files['a.zip']; await step(0); if (kind !== 'no older note') assert.equal(since(last(), 'v1/a.zip'), dayOf(0)); if (kind === 'ended') bucket.objects.delete(LOOK('v1')); await step(1);
    delete files['b.zip']; gh.seen.length = 0; await step(2); assert.equal(since(last(), 'v1/b.zip'), dayOf(2), kind); paths.push(gh.paths().sort().join(' '));
  }
  assert.deepEqual(new Set(paths), new Set(['alpha/releases/tags/v1 alpha/releases?per_page=100 beta/releases?per_page=10']));
});

test('(turn 2) while the record of what was told cannot be read a comparison is not whole and is put off', async () => {
  const { bucket, step } = world({ alpha: [R('v1')] }); bucket.fail = (op, key) => op === 'get' && key === '.mirror/told.json'; await step(0); assert.equal(plan(bucket).turns.alpha.whole, undefined); assert.equal(plan(bucket).later.alpha, dayOf(0));
  bucket.fail = () => false; await step(1); await step(2); assert.equal(plan(bucket).turns.alpha.whole, dayOf(2)); assert.deepEqual(plan(bucket).later, {});
});

test('(turn 2b) a record whose text does not come is not read: no comparison is whole, and nothing is written over it; one that came and is no JSON is as none, and what the comparison finds is told', async () => {
  const w = await held1(); await w.step(1); const { get } = w.bucket; w.bucket.set('.mirror/told.json', '{"q@v1":{"text":"kept","since":"2024-10-01","sent":true}}'); w.bucket.get = async (key) => { const o = await get(key); return key === '.mirror/told.json' ? { ...o, text: async () => { throw new Error('store error'); } } : o; };
  w.files['a.zip'] = { body: 'X', bare: true }; await w.step(2); assert.equal(plan(w.bucket).turns.alpha.whole, dayOf(0)); assert.equal(plan(w.bucket).later.alpha, dayOf(2)); assert.equal(w.count(), 1); assert.match(w.bucket.text('.mirror/told.json'), /"q@v1"/);
  const n = await held1(); n.bucket.set('.mirror/told.json', 'not json'); delete n.files['a.zip']; await n.step(1); await n.step(2); assert.equal(plan(n.bucket).turns.alpha.whole, dayOf(2)); assert.equal(since(n.last(), 'v1/a.zip'), dayOf(1));
  const p = await older(); take(p.gh.state.alpha[2], ...ALL); await p.step(1); assert.match(p.last(), /own prune/); p.gh.state.alpha.shift(); p.bucket.set('.mirror/told.json', 'not json'); await p.step(2); assert.equal(plan(p.bucket).turns.alpha.whole, dayOf(2)); for (const f of ALL) assert.ok(since(p.last(), 'v1/' + f), 'one of the two newest now: with no record of the prune it is told as a withdrawal');
});

test('a version made again: with its old file unchanged the new file is copied once the note is over; with the old file changed it is not', async () => {
  for (const same of [true, false]) { const w = await held1({ 'a.zip': 'A' }); w.gh.state.alpha = []; await w.step(1, { tag: 'v1', gone: true }); w.gh.state.alpha = [R('v1', { 'a.zip': same ? 'A' : 'X', 'new.zip': 'N' })]; await w.step(1.5); assert.ok(!w.bucket.objects.has('alpha/v1/new.zip'), 'the note stands'); for (const d of [2, 3]) await w.step(d); assert.equal(w.bucket.objects.has('alpha/v1/new.zip'), same); assert.equal(w.bucket.text('alpha/v1/a.zip'), 'A'); }
});

test('(turn 2c) a comparison that did not come to its end is counted as put off, as it is remembered: no answer to the list, and no answer about one release', async () => {
  let fault = /\/alpha\/releases\?/; const w = world({ alpha: [R('v2')] }, { 'alpha/v1/a.zip': 'A' }, (p) => (fault.test(p) ? new Response('{}', { status: 500 }) : undefined)); const at = (d) => run(w.bucket, w.gh, { now: NOW + d * DAY, config: cfg({ repos: ['alpha'] }) });
  const none = await at(0); assert.deepEqual([none.deferred, Object.keys(plan(w.bucket).later)], [1, ['alpha']]); fault = /\/tags\/v1$/; const one = await at(1); assert.deepEqual([one.deferred, Object.keys(plan(w.bucket).later).sort()], [2, ['alpha', 'alpha@v1']]);
});

test('(turn 2d) a comparison is whole also where a held file has no checksum here or at GitHub: the file is told once by itself, and again when GitHub names another checksum for one that has none here', async () => {
  const w = await held1({ 'a.zip': 'A', 'b.zip': { body: 'B', bare: true } }); w.bucket.set('alpha/v1/b.zip', 'B', { customMetadata: { sha256: sha('B') } }); w.bucket.set('alpha/v1/a.zip', 'A'); const day = async (d, n) => { await w.step(d); assert.equal(w.count(), n, 'day ' + d); }; const n = w.count();
  await day(1, n + 1); await day(2, n + 1); assert.equal(plan(w.bucket).turns.alpha.whole, dayOf(2)); await day(3, n + 1); w.files['a.zip'] = 'X'; await day(4, n + 2); assert.ok(w.last().includes(`a.zip (at GitHub ${sha('X').slice(0, 12)}) with no recorded checksum`), w.last()); await day(5, n + 2);
});

test('(turn 3) a release with its own standing note, and a held pre-release, do not keep a comparison from being whole', async () => {
  const { gh, bucket, step } = world({ alpha: [R('v3'), R('v2'), R('v1')] }); await step(0); await step(1); gh.state.alpha[1].pre = true; await step(1.5, { tag: 'v1', gone: true }); await step(2); assert.ok(stands(bucket, 'v1'), 'GitHub names it, and the note is too young to be lifted'); assert.equal(plan(bucket).turns.alpha.whole, dayOf(2));
});

// ---- sentences of the README that no other test holds ----
test('a first line that is cut in the mail stands whole in the record; an event\'s run writes the record too, and the day of the last try does not move', async () => {
  const repo = 'r'.repeat(60); const name = 'n'.repeat(120); const { bucket, step, last } = world({ alpha: [R('v1')] }); bucket.set(`.mirror/gone/${repo}/${name}/${name}.json`, 'not json'); await step(0);
  assert.match(last(), /and \d+ more characters\n/); const { first, at } = bucket.json('.mirror/last-run.json'); assert.match(first[0], /^the note .*n{120}\.json cannot be read\. .* in the bucket$/); assert.equal(at, new Date(NOW).toISOString());
  const { tried } = plan(bucket).turns.alpha; await step(0.5, { tag: 'v1' }); assert.equal(bucket.json('.mirror/last-run.json').at, new Date(NOW + DAY / 2).toISOString()); assert.equal(plan(bucket).turns.alpha.tried, tried);
});

test('of thirty withdrawn releases the eight that were not asked are neither counted as put off nor remembered; a warning that was not sent goes when its matter is over', async () => {
  const tags = Array.from({ length: 30 }, (_, i) => 'v' + i); const { bucket, gh } = world({}, Object.fromEntries(tags.map((t) => [`alpha/${t}/a.zip`, t]))); for (const tag of tags) await remember({ bucket, repo: 'alpha', tag, now: NOW, listed: true });
  const out = await run(bucket, gh, { now: NOW + DAY, config: cfg({ repos: ['beta'] }) }); assert.equal(gh.paths().filter((p) => p.includes('/tags/')).length, MOST_NOTES); assert.equal(out.deferred, 0); assert.deepEqual(plan(bucket).later, {});
  const w = world({ alpha: [R('v1', { 'a.zip': { body: 'A', bare: true } })] }); await live(w.bucket, w.gh, { ...w.mail, send: async () => { throw new Error('no'); } })(0); assert.equal(w.bucket.json('.mirror/told.json')['alpha@v1'].sent, undefined);
  w.gh.state.alpha[0].files['a.zip'] = 'A'; await w.step(1); await w.step(2); assert.equal(w.mail.sent.length, 0);
});

test('the mail names what the folder of a withdrawn release holds, at its event and each day, cut where that is long; and not where the folder could not be listed', async () => {
  const w = world({ alpha: [R('v1', { 'a.zip': 'A', 'b.zip': 'B' }), R('v0', Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['file-' + i + '.zip', 'F' + i])))] }); for (const d of [0, 0.5, 1]) await w.step(d); w.gh.state.alpha = [];
  await w.step(1.1, { tag: 'v1', gone: true }); assert.ok(w.last().includes('since ' + dayOf(1) + ' [a.zip, b.zip]'), w.last()); await w.step(1.2, { tag: 'v0', gone: true }); assert.match(w.last(), /\[file-0\.zip, [^\]]* more characters\]/); await w.step(2); assert.ok(w.last().includes('[a.zip, b.zip]'));
  w.bucket.fail = (op, key) => op === 'list' && key === 'alpha/v1/'; await w.step(3); assert.match(w.last(), /v1 \([^)]*\) since [\d-]+(,|\n)/);
});

// ---- told once ----
function outcome(said_, more = {}) { return { at: '2026-12-30T03:23:00.000Z', daily: true, said: Object.fromEntries(Object.entries(said_).map(([s, t]) => [s, typeof t === 'string' ? { text: t } : t])), ...more }; }
test('settle: a thing is mailed once, again when it says something else or was well in between, and a clean run writes nothing', async () => {
  const bucket = fakeBucket(); const mail = mailer(); const step = (s, more) => settle({ bucket, run: outcome(s, more), ...mail }); const sent = () => mail.sent.length;
  await step({ 'a@v1': '', a: '' }); assert.deepEqual([sent(), bucket.calls.put.length], [0, 0]);
  await step({ 'a@v1': 'one' }); await step({ 'a@v1': 'one' }); await step({ b: '' }); assert.deepEqual([sent(), bucket.calls.put.length], [1, 1]); assert.deepEqual([mail.sent[0].to, mail.sent[0].from], ['dest-fixture', 'from-fixture']);
  await step({ 'a@v1': 'two' }); assert.equal(sent(), 2); await step({ 'a@v1': '' }); await step({ 'a@v1': 'two' }); assert.equal(sent(), 3);
  await step({}, { over: { repo: 'a', alive: ['v1'] } }); assert.ok(bucket.json('.mirror/told.json')['a@v1']); await step({}, { over: { repo: 'a', alive: [] } }); assert.deepEqual(bucket.json('.mirror/told.json'), {});
});

test('settle: a mail that failed is tried again by the next run, whatever that run looked at; with no mail binding the thing waits', async () => {
  const bucket = fakeBucket(); const mail = mailer(); const boom = async () => { const e = new Error('nope'); e.code = 'E_SEND'; throw e; }; const gone = { 'a@v1': 'gone' };
  assert.deepEqual(await settle({ bucket, run: outcome(gone, { daily: false }), ...mail, send: boom }), { open: 1, mailed: false, mailError: 'E_SEND' }); assert.deepEqual(await settle({ bucket, run: outcome({ b: '' }) }), { open: 1, mailed: false });
  assert.equal((await settle({ bucket, run: outcome({ b: '' }, { daily: false }), ...mail })).mailed, true); assert.match(mail.sent[0].text, /a@v1: gone/); assert.deepEqual(bucket.json('.mirror/told.json')['a@v1'], { text: 'gone', since: '2026-12-30', sent: true });
});

test('settle: two runs that write at once lose nothing of each other, and a record that cannot be read or parsed tells everything again and drops no mail', async () => {
  const bucket = fakeBucket(); const mail = mailer(); const slow = { ...mail, send: async (m) => { await settle({ bucket, run: outcome({ 'b@v1': 'gone too' }, { daily: false }), ...mailer() }); await mail.send(m); } };
  await settle({ bucket, run: outcome({ 'a@v1': 'gone' }), ...slow }); assert.deepEqual(Object.keys(bucket.json('.mirror/told.json')).sort(), ['a@v1', 'b@v1']);
  bucket.set('.mirror/told.json', 'not json', {}); assert.equal((await settle({ bucket, run: outcome({ 'a@v1': 'x' }), ...mail })).mailed, true); assert.deepEqual(Object.keys(bucket.json('.mirror/told.json')), ['a@v1']);
  const puts = bucket.calls.put.length; bucket.get = async () => { throw new Error('store error'); }; assert.equal((await settle({ bucket, run: outcome({ 'a@v1': 'x' }), ...mail })).mailed, true); assert.equal(bucket.calls.put.length, puts, 'nothing is written over a record that was not read');
});

test('buildMail: one line for each thing, no line break of theirs, the longest untold first, a cut that says so, what to do, and what did not fit is named in the next mail', async () => {
  const m = buildMail({ org: 'O', at: 'T', news: [['a@v1', { text: 'bad\nBcc: x\u{2028}y' }]] }); assert.equal(m.subject, '[O mirror] a@v1'); assert.ok(m.text.split('\n').includes('  a@v1: bad Bcc: x y')); assert.match(m.text, /delete the file named, .* purge .* see the 404/); assert.match(m.text, /until the mirror no longer holds it, or until its look file is deleted;/); assert.match(buildMail({ org: 'O', at: 'T', first: ['w'.repeat(500)] }).text, /and 100 more characters\n/, 'the first lines stand nowhere else');
  const bucket = fakeBucket(); const mail = mailer(); const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['r@' + i, 'x'])); await settle({ bucket, run: outcome({ 'z@v1': 'y'.repeat(500) }) });
  await settle({ bucket, run: outcome(many, { at: '2026-12-31T03:23:00.000Z' }), ...mail }); assert.equal(mail.sent[0].subject, '[DemoOrg mirror] z@v1 and 60 more'); assert.match(mail.sent[0].text, /and 11 more, named in the next mail/); assert.match(mail.sent[0].text, /z@v1: y+ \.\.\. and 106 more characters; more in \.mirror\/told\.json\n/);
  await settle({ bucket, run: outcome({}), ...mail }); assert.equal(mail.sent[1].text.match(/^ {2}r@\d+: x$/gm).length, 11);
});

test('the last run is stored with counts, the first ten problems and no address', async () => {
  const bucket = fakeBucket(); await run(bucket, fakeGitHub({ alpha: Array.from({ length: 10 }, (_, i) => R('v' + i, { 'a.zip': { body: 'x', bare: true } })), beta: [R('v1', { 'a.zip': { body: 'x', bare: true } }), R('v2')] })); const last = bucket.json('.mirror/last-run.json');
  assert.deepEqual([last.at, last.repos, last.copied, last.errors, last.problems.length, last.said], [new Date(NOW).toISOString(), 2, 1, 11, 10, undefined]); assert.doesNotMatch(JSON.stringify(last), /https?:|[\w.-]+@[\w-]+\.[a-z]{2,}/);
});

const settled = async (go, answer = async () => new Response('down', { status: 503 })) => { const waits = []; const slept = []; const real = [globalThis.fetch, globalThis.setTimeout]; globalThis.fetch = answer; globalThis.setTimeout = (f, ms) => { slept.push(ms); return real[1](f, 0); }; try { const res = await go({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits); return { res, waits: waits.length, slept }; } finally { [globalThis.fetch, globalThis.setTimeout] = real; } };

test('the Worker entry runs the whole list on the cron tick, mails once through its EMAIL binding from DIGEST_FROM to DIGEST_TO, and writes the record', async () => {
  const bucket = fakeBucket(); const mails = []; const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, EMAIL: { send: async (m) => { mails.push(m); } }, DIGEST_TO: 'dest-fixture', DIGEST_FROM: 'from-fixture' };
  for (let i = 0; i < 3; i++) assert.equal((await settled((ctx) => worker.scheduled({ scheduledTime: NOW + i * DAY }, env, ctx))).waits, 0);
  assert.deepEqual([bucket.json('.mirror/last-run.json').repos, bucket.json('.mirror/last-run.json').errors, mails.length, mails[0].to, mails[0].from], [8, 9, 2, 'dest-fixture', 'from-fixture'], 'the eight lists on the first day, the comparison that was put off on the third'); assert.match(mails[0].text, /CoalMine: release list HTTP 503/);
});

test('the daily run keeps its promise open until its mail is taken, and hands nothing to waitUntil', async () => {
  let open; const held = new Promise((r) => { open = r; }); const bucket = fakeBucket(); const { list } = bucket; bucket.list = async (o) => { await held; return list(o); }; const order = [];
  const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, EMAIL: { send: async () => { order.push('mail'); } }, DIGEST_TO: 'dest-fixture', DIGEST_FROM: 'from-fixture' };
  const { waits } = await settled(async (ctx) => { const run_ = worker.scheduled({ scheduledTime: NOW }, env, ctx).then(() => order.push('settled')); await new Promise((r) => setImmediate(r)); assert.deepEqual(order, [], 'the store still holds the run'); open(); await run_; });
  assert.deepEqual(order, ['mail', 'settled']); assert.equal(waits, 0);
});

// ---- the webhook door ----
const HOOK_SECRET = 'made-up-hook-secret'; const DOOR = 'https://demo-release-mirror.example.workers.dev/';
const sign = (body, secret = HOOK_SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
const release = (over = {}) => JSON.stringify({ action: 'published', repository: { full_name: 'DemoOrg/alpha' }, release: { tag_name: 'v1' }, ...over });
const post = (body = release(), headers = {}) => new Request(DOOR, { method: 'POST', body, headers: { 'x-github-event': 'release', 'x-hub-signature-256': sign(body), ...headers } });
const door = (request, secret = HOOK_SECRET) => accept(request, { secret, config: cfg() });

test('the door starts a run for a signed release event of four actions, of a listed repository, that names a release, and for nothing else', async () => {
  for (const [action, gone] of [['published', false], ['released', false], ['deleted', true], ['unpublished', true]]) assert.deepEqual(await door(post(release({ action }))), { status: 202, repo: 'alpha', tag: 'v1', gone, listed: true }, action);
  assert.deepEqual(await door(post(release({ action: 'deleted', repository: { full_name: 'DemoOrg/gamma' } }))), { status: 202, repo: 'gamma', tag: 'v1', gone: true, listed: false }, 'taken away in a repository off the list: the Worker looks whether files of it are held');
  for (const over of [{ release: { tag_name: '../x' } }, { repository: { full_name: 'DemoOrg/a/b' } }, { repository: { full_name: 'DemoOrg/..' } }]) assert.deepEqual(await door(post(release({ action: 'deleted', ...over }))), { status: 204 });
  for (const release_ of [undefined, null, {}, { tag_name: 7 }, { tag_name: '' }]) assert.deepEqual(await door(post(release({ release: release_ }))), { status: 204 }, 'an event that names no release: the daily run has it');
  for (const [status, request, secret] of [
    [405, new Request(DOOR)], [405, new Request(DOOR, { method: 'PUT', body: release(), headers: { 'x-github-event': 'release', 'x-hub-signature-256': sign(release()) } })],
    [500, post(), ''], [401, post(release(), { 'x-hub-signature-256': sign(release(), 'another') })], [401, post(release(), { 'x-hub-signature-256': sign(release({ action: 'edited' })) })],
    [401, post(release(), { 'x-hub-signature-256': '' })], [401, post(release(), { 'x-hub-signature-256': sign(release()).toUpperCase() })], [401, post(release(), { 'x-hub-signature-256': sign(release()).slice(7) })],
    [204, post(release(), { 'x-github-event': 'ping' })], [204, post(release(), { 'x-github-event': 'push' })], [204, post(release({ action: 'created' }))], [204, post(release({ action: 'edited' }))], [204, post(release({ action: 'prereleased' }))], [204, post(release({ action: ['published'] }))], [204, post(release({ action: 'constructor' }))],
    [204, post(release({ repository: { full_name: 'DemoOrg/gamma' } }))], [204, post(release({ repository: { full_name: 'Other/alpha' } }))], [204, post(release({ repository: { name: 'alpha' } }))], [204, post(release({ repository: null }))],
    [400, post('not json')], [204, post('null')], [204, post('[]')], [401, new Request(DOOR, { method: 'POST' })],
  ]) assert.deepEqual(await door(request, secret), { status }, request.method + ' ' + status);
});

test('a body past the cap is refused before it is signed, by its announced length and by its bytes alike', async () => {
  const over = 'x'.repeat(MAX_BODY + 1);
  assert.deepEqual(await door(new Request(DOOR, { method: 'POST', body: 'x', headers: { 'content-length': String(MAX_BODY + 1) } })), { status: 413 });
  assert.deepEqual(await door(post(over)), { status: 413 });
  assert.deepEqual(await door(post(' '.repeat(MAX_BODY - release().length) + release())), { status: 202, repo: 'alpha', tag: 'v1', gone: false, listed: true }, 'a body of exactly the cap is read');
});

test('the two readers of a signed request are the event inbox\'s own text, letter for letter', () => {
  const text = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const part = (t, head) => { const i = t.indexOf(head); assert.ok(i > 0, head); return t.slice(i, t.indexOf('\n}\n', i)); };
  for (const head of ['export async function verifySignature(', 'async function readCapped(']) assert.equal(part(text('./hook.mjs'), head), part(text('../inbox/inbox.mjs'), head));
  assert.equal(verifySignature.length, 3);
});

test('an event copies its release alone, after the answer; every answer is a bare status and no log line holds a word of the request', async () => {
  const lines = []; const { log, error } = console; console.log = (l) => lines.push(l); console.error = (l) => lines.push(l);
  try {
    const repo = config.repos[2]; const body = release({ repository: { full_name: `${config.org}/${repo}` }, release: { tag_name: 'v1', body: 'words-of-the-body' } });
    const bucket = fakeBucket(); const env = { BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: TOKEN, GITHUB_WEBHOOK_SECRET: HOOK_SECRET }; const asked = [];
    const yes = await settled((ctx) => worker.fetch(post(body), env, ctx), async (url) => { asked.push(url); return Response.json({ tag_name: 'v1', assets: [] }); });
    assert.deepEqual([yes.res.status, await yes.res.text(), yes.waits], [202, '', 1]);
    assert.deepEqual(asked, [`https://api.github.com/repos/${config.org}/${repo}/releases/tags/v1`]); assert.ok(!bucket.objects.has('.mirror/told.json'));
    const no = await settled((ctx) => worker.fetch(post(body, { 'x-hub-signature-256': sign(body, 'another') }), env, ctx)); assert.deepEqual([no.res.status, await no.res.text(), no.waits], [401, '', 0]);
    const broken = await settled((ctx) => worker.fetch({ get method() { throw new Error('words-of-the-body'); } }, env, ctx)); assert.deepEqual([broken.res.status, broken.waits], [500, 0]);
    const all = lines.join('\n'); assert.ok(lines.length >= 4 && all.includes('"hook":202') && all.includes('"hook":401'));
    for (const word of [HOOK_SECRET, TOKEN, 'words-of-the-body', sign(body).slice(7), sign(body, 'another').slice(7)]) assert.ok(!all.includes(word), word);
  } finally { console.log = log; console.error = error; }
});

test('the Worker hands the tag and the action of the event on: a release taken away is mailed by its name and logged', async () => {
  const repo = config.repos[2]; const body = release({ action: 'deleted', repository: { full_name: config.org + '/' + repo }, release: { tag_name: 'v9.9.9' } }); const lines = []; const mails = [];
  const env = { GITHUB_WEBHOOK_SECRET: HOOK_SECRET, BUCKET: fakeBucket({ [repo + '/v9.9.9/a.zip']: 'x' }), GITHUB_PUBLIC_READ_TOKEN: TOKEN, EMAIL: { send: async (m) => { mails.push(m); } }, DIGEST_TO: 'dest-fixture', DIGEST_FROM: 'from-fixture' };
  const real = console.log; console.log = (s) => lines.push(s);
  let got; try { got = await settled((ctx) => worker.fetch(post(body), env, ctx), async () => new Response('{}', { status: 404 })); } finally { console.log = real; }
  assert.deepEqual([got.res.status, got.slept.filter((ms) => ms < 15000).length], [202, 0]); const line = JSON.parse(lines.at(-1));
  assert.deepEqual([line.event, line.errors, line.open, line.mailed, line.said], [repo + '@v9.9.9', 0, 0, true, undefined]); assert.equal(line.withdrawn, 1); assert.ok(!('notes' in line)); assert.ok(env.BUCKET.objects.has(`.mirror/gone/${repo}/v9.9.9.json`));
  assert.equal(mails.length, 1); assert.match(mails[0].text, /v9\.9\.9/);
});

test('(2, 3, 20, 21) a release taken away is written down before GitHub is told 202, and GitHub is asked nothing, with no key and for an empty folder too; what the store refuses is answered 500 and mailed at once; off the list only what is held counts', async () => {
  const [repo] = config.repos; const real = console.log; console.log = () => {};
  const go = async (name, { held = {}, token = TOKEN, fail = () => false, during } = {}) => {
    const key = `.mirror/gone/${name}/v9.json`; const bucket = fakeBucket(held); bucket.fail = fail; const { put } = bucket; bucket.put = async function (...a) { for (let i = 0; i < 50; i++) await null; return put.apply(this, a); }; // a store that takes its time
    const mails = []; const asked = []; const env = { GITHUB_WEBHOOK_SECRET: HOOK_SECRET, BUCKET: bucket, GITHUB_PUBLIC_READ_TOKEN: token, EMAIL: { send: async (m) => { mails.push(m.text); } }, DIGEST_TO: 'dest-fixture', DIGEST_FROM: 'from-fixture' };
    const request = post(release({ action: 'deleted', repository: { full_name: `${config.org}/${name}` }, release: { tag_name: 'v9' } })); let stood;
    const { res, waits, slept } = await settled(async (ctx) => { const r = await worker.fetch(request, env, ctx); stood = bucket.objects.has(key); const timer = globalThis.setTimeout; if (during) globalThis.setTimeout = (f, ms) => { during(bucket); return timer(f, ms); }; return r; }, async () => { asked.push(bucket.objects.has(key)); return new Response('{}', { status: 404 }); }); return { status: res.status, stood, asked, mails, waits, slept };
  };
  try {
    for (const token of [TOKEN, '']) for (const held of [{}, { [`${repo}/v9/a.zip`]: 'A' }]) { const g = await go(repo, { held, token }); assert.deepEqual([g.status, g.stood, g.asked.length], [202, true, 0]); assert.equal(g.mails.length, `${repo}/v9/a.zip` in held ? 1 : 0); assert.ok(g.mails.every((m) => m.includes('v9 (GitHub told us on ') && m.includes('; not confirmed)'))); assert.deepEqual(g.slept, `${repo}/v9/a.zip` in held ? [] : [17000], 'a folder that holds a file is mailed at once, an empty one is looked at once more'); }
    const late = await go(repo, { during: (b) => b.set(`${repo}/v9/a.zip`, 'A') }); assert.equal(late.mails.length, 1, 'a copy that ended meanwhile is mailed');
    const no = await go(repo, { held: { [`${repo}/v9/a.zip`]: 'A' }, fail: (op, key) => op === 'put' && key.startsWith('.mirror/gone/') }); assert.deepEqual([no.status, no.stood, no.mails.length], [500, false, 1]); assert.match(no.mails[0], /v9\/: GitHub told at .* taken away, and the mirror could not write that down\. If it was withdrawn for harm, delete it now/);
    const off = await go('retired', { held: { 'retired/v9/a.zip': 'A' } }); assert.deepEqual([off.status, off.stood, off.mails.length], [202, true, 1]); const none = await go('retired', { held: { 'retired/v8/a.zip': 'A' } }); assert.deepEqual([none.status, none.stood, none.mails, none.waits], [204, false, [], 0]);
  } finally { console.log = real; }
});
