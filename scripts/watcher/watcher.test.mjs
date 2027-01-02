#!/usr/bin/env node
// Hermetic tests for the change watcher (scripts/watcher/watcher.mjs): pure parsing, change detection, the digest and one whole run with a fake
// KV, fake fetch and fake email binding. No network, no clock, no Cloudflare. node builtins only.
import test from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sandboxEnv } from '../lib/sandbox-env.mjs';
import { listEntries,
  USER_AGENT, BODY_CAP, CHANGE_LIST_MARK, parseFeed, headingsKey, rawKey, incidentsKey, keyFor, isDue, datedOut, pickRun, fetchSource, buildDigest, runOnce, validateConfig,
} from './watcher.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const atom = (...titles) => `<?xml version="1.0"?><feed><title>Release notes</title>${titles.map((t, i) => `<entry><id>tag:github.com,2008:Repository/1/${t}</id><updated>2026-10-0${i + 1}T00:00:00Z</updated><link rel="alternate" href="https://example.invalid/r/${t}"/><title>${t}</title></entry>`).join('')}</feed>`;
const rss = `<rss><channel><title>x</title><item><title><![CDATA[Plaid &amp; Speed]]></title><link>https://example.invalid/a</link><guid>g-1</guid><pubDate>Mon, 01 Oct 2026 00:00:00 GMT</pubDate></item><item><title>Older</title><guid>g-0</guid></item></channel></rss>`;

test('parseFeed reads the first atom entry: id, title, link, updated', () => {
  const r = parseFeed(atom('v2.0.1', 'v2.0.0'));
  assert.deepStrictEqual([r.key, r.title, r.link, r.updated], ['tag:github.com,2008:Repository/1/v2.0.1', 'v2.0.1', 'https://example.invalid/r/v2.0.1', '2026-10-01T00:00:00Z']);
});

test('parseFeed reads an RSS item: guid as key, CDATA and entities decoded in the title', () => {
  const r = parseFeed(rss);
  assert.deepStrictEqual([r.key, r.title, r.link], ['g-1', 'Plaid & Speed', 'https://example.invalid/a']);
});

test('parseFeed skips entries whose title matches ignoreTitle and takes the first one that does not', () => {
  const r = parseFeed(atom('v3.0.0-nightly.1', 'v3.0.0-alpha.2', 'v2.9.0'), { ignoreTitle: 'nightly|alpha' });
  assert.strictEqual(r.title, 'v2.9.0');
});

test('parseFeed returns null for no entry, for all entries ignored, and for text that is not a feed', () => {
  assert.strictEqual(parseFeed('<feed></feed>'), null);
  assert.strictEqual(parseFeed(atom('nightly'), { ignoreTitle: 'nightly' }), null);
  assert.strictEqual(parseFeed('<html><body>hi</body></html>'), null);
});

test('headingsKey joins the first three headings, tags stripped and entities decoded; none gives null', () => {
  const html = '<h1>Changelog</h1><p>x</p><h2><a href="/a">What&#x27;s &amp; new</a></h2><h3>  Third  one </h3><h2>fourth</h2>';
  const r = headingsKey(html);
  assert.strictEqual(r.key, "Changelog | What's & new | Third one");
  assert.strictEqual(r.title, "What's & new");
  assert.strictEqual(headingsKey('<p>no headings</p>'), null);
});

test('text taken from a page or feed never carries a "<": tags are stripped by character, so no nesting or unterminated tag leaves one (CodeQL js/incomplete-multi-character-sanitization)', () => {
  for (const hostile of ['a<b', 'x<scr<script>ipt>y', '<<b>script>z', 'q<!-- c --', '1 < 2']) {
    const r = headingsKey(`<h1>${hostile}</h1>`);
    assert.ok(r === null || !r.key.includes('<'), JSON.stringify(hostile) + ' -> ' + JSON.stringify(r));
  }
  // entities decode AFTER stripping, so an escaped angle bracket in a title is text and stays text
  assert.strictEqual(headingsKey('<h1>a &lt;b&gt; c</h1>').key, 'a <b> c');
});

test('rawKey changes when the text changes, keeps when it does not, and titles itself with the first heading line', async () => {
  const a = await rawKey('# Changelog\n\n## 1.2.0\n- x\n');
  assert.strictEqual(a.key, (await rawKey('# Changelog\n\n## 1.2.0\n- x\n')).key);
  assert.notStrictEqual(a.key, (await rawKey('# Changelog\n\n## 1.2.1\n- x\n')).key);
  assert.match(a.key, /^[0-9a-f]{64}$/);
  assert.strictEqual(a.title, '1.2.0');
  assert.strictEqual((await rawKey('{"name":"@x/y","version":"0.24.7","dist":{}}')).title, '0.24.7');
});

test('keyFor dispatches on kind and refuses an unknown one', async () => {
  assert.strictEqual((await keyFor({ kind: 'atom' }, atom('v1'))).title, 'v1');
  assert.strictEqual((await keyFor({ kind: 'rss' }, rss)).title, 'Plaid & Speed');
  assert.strictEqual((await keyFor({ kind: 'headings' }, '<h1>A</h1>')).key, 'A');
  assert.match((await keyFor({ kind: 'raw' }, 'x')).key, /^[0-9a-f]{64}$/);
  await assert.rejects(() => keyFor({ kind: 'telepathy' }, 'x'), /unknown kind/);
});

test('isDue staggers by index: an everyHours=3 source is due once in any three consecutive hours, an everyHours=1 source every hour', () => {
  for (const index of [0, 1, 2, 7]) {
    const due = [0, 1, 2].map((h) => isDue({ everyHours: 3 }, index, 1000 + h)).filter(Boolean).length;
    assert.strictEqual(due, 1, 'index ' + index);
  }
  assert.ok([5, 6, 7, 8].every((h) => isDue({}, 4, h)));
});

test('pickRun returns the due sources in list order and defers what passes maxPerRun, naming it', () => {
  const sources = Array.from({ length: 6 }, (_, i) => ({ id: 's' + i, everyHours: 1 }));
  const r = pickRun(sources, 10, 4);
  assert.deepStrictEqual(r.run.map((s) => s.id), ['s0', 's1', 's2', 's3']);
  assert.deepStrictEqual(r.deferred.map((s) => s.id), ['s4', 's5']);
});

// A fake fetch: routes by URL; records the request headers; the body is a stream so the cap can be observed.
const fakeFetch = (routes, seen = []) => async (url, init = {}) => {
  seen.push({ url, headers: init.headers || {} });
  const r = routes[url];
  if (r instanceof Error) throw r;
  const { status = 200, body = '', headers = {} } = r;
  return new Response(status === 304 ? null : body, { status, headers });
};

// a list of GitHub's REST API as it answers: the fields a row is named by stand among others of the same name (an author's address, an asset's name)
const KEY = 'planted_' + 'k3y'.repeat(9); // made up: no key of anybody's
const ghRelease = (tag, { name = tag, at = '2026-10-01T00:00:00Z', notes = '', pre = false } = {}) => ({ url: 'https://api.github.com/repos/o/r/releases/1', html_url: 'https://github.com/o/r/releases/tag/' + encodeURIComponent(tag), id: 1, author: { login: 'a', html_url: 'https://github.com/a' }, node_id: 'N', tag_name: tag, target_commitish: 'main', name, draft: false, prerelease: pre, created_at: at, published_at: at, assets: [{ name: 'an-asset.zip', uploader: { html_url: 'https://github.com/b' } }], body: notes });
const ghList = (...tags) => JSON.stringify(tags.map((t, i) => ghRelease(t, { at: `2026-10-${30 - i}T00:00:00Z` }))); // newest first
const ghTags = (...names) => JSON.stringify(names.map((name) => ({ name, zipball_url: 'https://api.github.com/z', commit: { sha: 'c'.repeat(40), url: 'https://api.github.com/c' }, node_id: 'N' })));
test('fetchSource names TheColliery and the forge in the User-Agent and sends the stored validators', async () => {
  const seen = [];
  const s = { id: 'a', url: 'https://example.invalid/a.atom', kind: 'atom' };
  await fetchSource(s, { etag: '"abc"', lastModified: 'Mon, 01 Oct 2026 00:00:00 GMT', key: 'k' }, fakeFetch({ [s.url]: { status: 304 } }, seen));
  assert.match(seen[0].headers['user-agent'], /TheColliery/);
  assert.strictEqual(seen[0].headers['user-agent'], 'TheColliery-change-watcher/1 (+https://thecolliery.org)');
  assert.strictEqual(USER_AGENT, seen[0].headers['user-agent']);
  assert.strictEqual(seen[0].headers['if-none-match'], '"abc"');
  assert.strictEqual(seen[0].headers['if-modified-since'], 'Mon, 01 Oct 2026 00:00:00 GMT');
  const noPrev = [];
  await fetchSource(s, undefined, fakeFetch({ [s.url]: { status: 304 } }, noPrev));
  assert.ok(!('if-none-match' in noPrev[0].headers) && !('if-modified-since' in noPrev[0].headers));
});

test('fetchSource: 304 is same; an equal key is same; a new key is changed with from and to; no previous state is new', async () => {
  const s = { id: 'a', url: 'https://example.invalid/a.atom', kind: 'atom' };
  const f = (body, headers) => fakeFetch({ [s.url]: { body, headers } });
  assert.strictEqual((await fetchSource(s, { key: 'k' }, fakeFetch({ [s.url]: { status: 304 } }))).status, 'same');
  const prevKey = parseFeed(atom('v1')).key;
  assert.strictEqual((await fetchSource(s, { key: prevKey }, f(atom('v1')))).status, 'same');
  const ch = await fetchSource(s, { key: prevKey, title: 'v1' }, f(atom('v2', 'v1'), { etag: '"e2"' }));
  assert.deepStrictEqual([ch.status, ch.from, ch.to, ch.link, ch.etag], ['changed', 'v1', 'v2', 'https://example.invalid/r/v2', '"e2"']);
  const fresh = await fetchSource(s, undefined, f(atom('v7'), { 'last-modified': 'L' }));
  assert.deepStrictEqual([fresh.status, fresh.to, fresh.lastModified], ['new', 'v7', 'L']);
});

test('fetchSource: a non-2xx status, a thrown fetch and an unreadable body are errors that name the cause, never a throw', async () => {
  const s = { id: 'a', url: 'https://example.invalid/a.atom', kind: 'atom' };
  const r404 = await fetchSource(s, undefined, fakeFetch({ [s.url]: { status: 404 } }));
  assert.deepStrictEqual([r404.status, r404.error], ['error', 'HTTP 404']);
  const boom = await fetchSource(s, undefined, fakeFetch({ [s.url]: new Error('connection reset') }));
  assert.deepStrictEqual([boom.status, boom.error], ['error', 'connection reset']);
  const empty = await fetchSource(s, undefined, fakeFetch({ [s.url]: { body: '<html></html>' } }));
  assert.deepStrictEqual([empty.status, empty.error], ['error', 'no entry found']);
});

// UMB4-388: a feed cut by its body cap before its first kept entry is an error that names the cap, never a quiet same. The three shapes measured
// on 2026-12-21, as fixtures (no network): one long first entry (scubagear), a first entry the filter skips that the cap cuts (skillevaluator), and
// a whole skipped entry with the kept one cut (crush). A bodyCap reaches the entry. The three rows read GitHub's REST API since 2026-12-25; the shapes stay for any feed.
const capEntry = (title, size) => `<entry><id>tag:github.com,2008:Repository/1/${title}</id><updated>2026-12-01T00:00:00Z</updated><link rel="alternate" href="https://example.invalid/r/${encodeURIComponent(title)}"/><title>${title}</title><content>${'x'.repeat(size)}</content></entry>`;
const capFeed = (...entries) => `<?xml version="1.0"?><feed><title>Release notes</title>${entries.join('')}</feed>`;
const CAP_SHAPES = {
  scubagear: capFeed(capEntry('v2.0.0', 95000), capEntry('v1.8.0', 100)),
  skillevaluator: capFeed(capEntry('stable: ci: bump the runner', 70000), capEntry('SkillEvaluator v1.5.0', 20000)),
  crush: capFeed(capEntry('nightly', 60000), capEntry('v1.1.0', 24000)),
};
test('fetchSource: a feed cut by its body cap before its first kept entry is an error that names the cap, never same; a bodyCap reads to its entry (UMB4-388)', async () => {
  const filters = { scubagear: undefined, skillevaluator: '^(?!SkillEvaluator v\\d)', crush: 'nightly' };
  for (const [id, body] of Object.entries(CAP_SHAPES)) {
    const url = 'https://example.invalid/' + id; const row = { id, name: id, url, kind: 'atom', ...(filters[id] ? { ignoreTitle: filters[id] } : {}) };
    const cut = await fetchSource(row, { key: 'old', title: 'v0' }, fakeFetch({ [url]: { body } }));
    assert.deepStrictEqual([cut.status, cut.error], ['error', `no entry found inside bodyCap ${BODY_CAP} (the body was cut there)`], `${id} at the default cap`);
    const reached = await fetchSource({ ...row, bodyCap: 196608 }, undefined, fakeFetch({ [url]: { body } }));
    assert.strictEqual(reached.status, 'new', `${id} at a bodyCap`);
  }
});

test('fetchSource: a body that fills its cap exactly is whole; one byte more is cut; a feed is quiet only when its row has a filter, and a page that is no feed never is', async () => {
  const at = 'https://example.invalid/a.atom';
  const read = (row, body) => fetchSource({ id: 'a', url: at, kind: 'atom', ...row }, { key: 'old', title: 'v0' }, fakeFetch({ [at]: { body } }));
  const filled = (size) => { const f = (n) => capFeed(capEntry('nightly 1', n), capEntry('nightly 2', 10)); return f(size - f(0).length); };
  const filter = { ignoreTitle: 'nightly' };
  assert.strictEqual(filled(BODY_CAP).length, BODY_CAP);
  assert.deepStrictEqual([(await read(filter, filled(BODY_CAP))).status, (await read(filter, filled(BODY_CAP + 1))).status], ['same', 'error']);
  const parts = (...sizes) => new ReadableStream({ start(c) { const all = new TextEncoder().encode(filled(BODY_CAP + 1)); let at = 0; for (const n of sizes) { c.enqueue(all.subarray(at, at + n)); at += n; } c.close(); } });
  assert.strictEqual((await read(filter, parts(BODY_CAP, 1))).status, 'error', 'a read that ends at the cap says nothing of what follows it');
  const nameless = '<feed><entry><x/></entry><entry><y/></entry></feed>';
  assert.deepStrictEqual([(await read({}, nameless)).error, (await read({ kind: 'rss' }, nameless.replaceAll('entry', 'item'))).error], ['no entry found', 'no entry found'], 'nothing was ignored: the reader cannot name these');
  assert.strictEqual((await read(filter, capFeed(capEntry('nightly 1', 10), '<entry><x/></entry>'))).error, 'no entry found', 'one entry the filter did not ignore');
  assert.strictEqual((await read({ ...filter, kind: 'raw', keyPattern: 'v[0-9]+' }, '<item><title>nightly</title></item>')).error, 'no entry found', 'a page that is not a feed');
});

test('a page keyed on its content and longer than its cap says so in the digest, on a first read and on a change; a page keyed on an entry, or read whole, does not', async () => {
  const at = 'https://example.invalid/page';
  const long = (head) => `# ${head}\n${'x'.repeat(BODY_CAP)}`, html = (n) => Array.from({ length: n }, (_, i) => `<h2>h${i}</h2>`).join('') + ' '.repeat(BODY_CAP);
  const NOTE = ` (only its first ${BODY_CAP} bytes are read: a change after them is not seen)`;
  for (const [row, body, noted] of [
    [{ kind: 'raw' }, long('v2'), true], [{ kind: 'raw' }, '# v2\n', false], [{ kind: 'raw', bodyCap: 2 * BODY_CAP }, long('v2'), false], [{ kind: 'raw', keyPattern: 'v[0-9]+' }, long('v2'), false],
    [{ kind: 'headings' }, html(3), false], [{ kind: 'headings' }, html(2), true], [{ kind: 'headings' }, '<h2>a</h2>', false], [{ kind: 'atom' }, capFeed(capEntry('v2', 10), capEntry('v1', BODY_CAP)), false],
  ]) {
    for (const prev of [undefined, { key: 'old', title: 'v1' }]) {
      const r = await fetchSource({ id: 'p', name: 'Page', url: at, ...row }, prev, fakeFetch({ [at]: { body } }));
      assert.strictEqual(r.status, prev ? 'changed' : 'new');
      const { text } = buildDigest({ at: '2026-12-23', instance: 'x', results: [r] });
      assert.strictEqual(text.includes(NOTE), noted, JSON.stringify(row) + ' ' + r.status + '\n' + text);
    }
    const same = await fetchSource({ id: 'p', name: 'Page', url: at, ...row }, { key: 'old', title: row.kind === 'headings' ? 'h1' : 'v2' }, fakeFetch({ [at]: { body } }));
    if (same.sameTitle) assert.strictEqual(buildDigest({ at: '', instance: 'x', results: [same] }).text.includes(NOTE), noted, 'the line of a page whose newest heading held still');
  }
});

test('the Gemini price list is read past the 123,690 bytes it had on 2026-12-21', async () => {
  const row = (await load('kolwen.mjs')).sources.find((x) => x.id === 'gemini-api-pricing');
  assert.ok(row.bodyCap > 123690 * 1.5, 'with room for it to grow');
});

test('fetchSource: a cut feed whose first ten entries are whole and all ignored is quiet; a cut feed of fewer whole entries is not', async () => {
  const s = { id: 'a', url: 'https://example.invalid/a.atom', kind: 'atom', ignoreTitle: 'nightly' };
  const ten = capFeed(...Array.from({ length: 12 }, (_, i) => capEntry('nightly ' + i, 6000)));
  assert.strictEqual((await fetchSource(s, { key: 'k', title: 'v1' }, fakeFetch({ [s.url]: { body: ten } }))).status, 'same', 'ten whole ignored entries inside the cap: no news');
  const three = capFeed(...Array.from({ length: 3 }, (_, i) => capEntry('nightly ' + i, 6000)), capEntry('v2.0.0', 70000));
  assert.strictEqual((await fetchSource(s, { key: 'k', title: 'v1' }, fakeFetch({ [s.url]: { body: three } }))).status, 'error', 'three whole ignored entries, then the cut: no entry found');
});

test('fetchSource: a feed whose first entries are ALL ignored (an alpha-only run of tags) is quiet, same, never an error', async () => {
  const s = { id: 'a', url: 'https://example.invalid/a.atom', kind: 'atom', ignoreTitle: 'alpha' };
  const r = await fetchSource(s, { key: 'old', title: 'v1' }, fakeFetch({ [s.url]: { body: atom('v2-alpha.1', 'v2-alpha.2') } }));
  assert.strictEqual(r.status, 'same');
  const none = await fetchSource(s, undefined, fakeFetch({ [s.url]: { body: atom('v2-alpha.1') } }));
  assert.strictEqual(none.status, 'same');
  // real feeds put attributes on the entry element (GitHub: <entry xml:lang="en-US">): the guard must not depend on a bare <entry>
  const attr = await fetchSource(s, undefined, fakeFetch({ [s.url]: { body: atom('v2-alpha.1').replace(/<entry>/g, '<entry xml:lang="en-US">') } }));
  assert.strictEqual(attr.status, 'same');
});

test('fetchSource reads at most BODY_CAP bytes of a body and cancels the rest', async () => {
  let pulled = 0;
  const chunk = new TextEncoder().encode('x'.repeat(16384));
  const stream = new ReadableStream({ pull(c) { pulled += chunk.length; c.enqueue(chunk); } });
  const fetchFn = async () => new Response(stream, { status: 200 });
  const r = await fetchSource({ id: 'a', url: 'https://example.invalid/big', kind: 'raw' }, undefined, fetchFn);
  assert.strictEqual(r.status, 'new');
  assert.ok(pulled <= BODY_CAP + 2 * chunk.length, 'pulled ' + pulled);
});

test('buildDigest: ONE digest for many changes, each by platform with from, to and link; baselines counted; errors named; no address anywhere', () => {
  const d = buildDigest({
    at: '2026-10-04T12:00:00Z', instance: 'thecolliery',
    results: [
      { source: { id: 'a', name: 'Alpha', url: 'https://example.invalid/a' }, status: 'changed', from: 'v1', to: 'v2', link: 'https://example.invalid/r/v2' },
      { source: { id: 'b', name: 'Beta', url: 'https://example.invalid/b' }, status: 'changed', from: 'x', to: 'y', link: '' },
      { source: { id: 'c', name: 'Gamma', url: 'https://example.invalid/c' }, status: 'new', to: 'g1' },
      { source: { id: 'd', name: 'Delta', url: 'https://example.invalid/d' }, status: 'error', error: 'HTTP 500', fails: 3 },
      { source: { id: 'e', name: 'Eps', url: 'https://example.invalid/e' }, status: 'same' },
    ],
  });
  assert.match(d.subject, /thecolliery/);
  assert.match(d.subject, /2 changed/);
  assert.match(d.text, /Alpha: v1 -> v2\n\s+https:\/\/example\.invalid\/r\/v2/);
  assert.match(d.text, /Beta: x -> y/);
  assert.match(d.text, /Baselined 1 source/);
  assert.match(d.text, /Gamma/);
  assert.match(d.text, /Delta .*HTTP 500.*3 runs/);
  assert.doesNotMatch(d.text, /Eps/);
  assert.doesNotMatch(d.text + d.subject, /@/);
  assert.deepStrictEqual([d.json.changed.length, d.json.baselined.length, d.json.failing.length], [2, 1, 1]);
});

// A fake KV that counts its writes, and an email binding that records what it was handed.
const fakeKv = (initial = {}) => {
  const store = { ...initial };
  const writes = [];
  return { store, writes, get: async (k, type) => (k in store ? (type === 'json' ? JSON.parse(store[k]) : store[k]) : null), put: async (k, v) => { writes.push(k); store[k] = v; } };
};
const cfg = (n = 2) => ({ instance: 'thecolliery', maxPerRun: 24, sources: Array.from({ length: n }, (_, i) => ({ id: 's' + i, name: 'S' + i, url: 'https://example.invalid/s' + i, kind: 'atom', everyHours: 1 })) });
const runWith = ({ kv, routes, send, now = Date.UTC(2026, 9, 4, 12), config = cfg() }) => runOnce({ config, kv, fetchFn: fakeFetch(routes), send, now, to: 'owner-address', from: 'from-address' });

test('runOnce, first sight of the list: baselines every source, writes state and digest once, sends ONE email, and says so', async () => {
  const kv = fakeKv(); const sent = [];
  const routes = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } };
  const r = await runWith({ kv, routes, send: async (m) => { sent.push(m); return { messageId: 'm' }; } });
  assert.deepStrictEqual([r.checked, r.baselined, r.changed, r.emailed], [2, 2, 0, true]);
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(kv.writes.sort(), ['digest:last', 'state']);
  assert.strictEqual(sent[0].to, 'owner-address');
  assert.strictEqual(sent[0].from, 'from-address');
  assert.strictEqual(JSON.parse(kv.store['digest:last']).emailed, true);
});

test('runOnce: a source baselined LATER (it came due in a later hour, or the list grew) is recorded silently: state written, no email, no digest', async () => {
  const kv = fakeKv(); const sent = [];
  const routes = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') }, 'https://example.invalid/s2': { body: atom('c1') } };
  await runWith({ kv, routes, send: async () => ({}), config: cfg(2) }); // the first run: the hello digest
  kv.writes.length = 0;
  const r = await runWith({ kv, routes, send: async (m) => { sent.push(m); }, config: cfg(3) });
  assert.deepStrictEqual([r.baselined, r.changed, r.emailed], [1, 0, false]);
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(kv.writes, ['state']);
  assert.strictEqual(JSON.parse(kv.store.state).sources.s2.title, 'c1');
});

test('runOnce, nothing changed: no KV write, no email, no matter how many sources were checked', async () => {
  const kv = fakeKv(); const sent = [];
  const routes = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } };
  await runWith({ kv, routes, send: async () => ({}) });
  kv.writes.length = 0;
  const r = await runWith({ kv, routes, send: async (m) => { sent.push(m); } });
  assert.deepStrictEqual([r.checked, r.changed, r.baselined, r.emailed], [2, 0, 0, false]);
  assert.deepStrictEqual(kv.writes, []);
  assert.strictEqual(sent.length, 0);
});

test('runOnce, two sources changed in one run: ONE email, one state write, one digest write', async () => {
  const kv = fakeKv(); const sent = [];
  await runWith({ kv, routes: { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } }, send: async () => ({}) });
  kv.writes.length = 0;
  const r = await runWith({ kv, routes: { 'https://example.invalid/s0': { body: atom('a2', 'a1') }, 'https://example.invalid/s1': { body: atom('b2', 'b1') } }, send: async (m) => { sent.push(m); } });
  assert.strictEqual(r.changed, 2);
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual(kv.writes.sort(), ['digest:last', 'state']);
  assert.match(sent[0].text, /S0: a1 -> a2/);
  assert.match(sent[0].text, /S1: b1 -> b2/);
});

test('runOnce: a failing email binding never loses the digest or the state; emailed is false and the error is named', async () => {
  const kv = fakeKv();
  const routes = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } };
  const r = await runWith({ kv, routes, send: async () => { throw new Error('E_SENDER_NOT_VERIFIED'); } });
  assert.strictEqual(r.emailed, false);
  assert.strictEqual(r.emailError, 'E_SENDER_NOT_VERIFIED');
  assert.strictEqual(JSON.parse(kv.store['digest:last']).emailed, false);
  assert.ok(JSON.parse(kv.store.state).sources.s0.key);
});

test('runOnce: a source failing three runs in a row is reported ONCE, at the third; fewer or more is silent; recovery clears the count with one write', async () => {
  const kv = fakeKv(); const sent = [];
  const good = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } };
  await runWith({ kv, routes: good, send: async () => ({}) });
  const bad = { ...good, 'https://example.invalid/s1': { status: 500 } };
  const send = async (m) => { sent.push(m); };
  kv.writes.length = 0;
  await runWith({ kv, routes: bad, send }); await runWith({ kv, routes: bad, send });
  assert.strictEqual(sent.length, 0);
  await runWith({ kv, routes: bad, send });
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /S1 .*HTTP 500.*3 runs/);
  // CHANGED in its own step (B-1): the failure window (the last 8 runs) now grows with each failure, so a dead source writes until the window is full and then stops
  for (let i = 0; i < 5; i++) await runWith({ kv, routes: bad, send });
  assert.strictEqual(sent.length, 1);
  const writesWhenFull = kv.writes.length;
  await runWith({ kv, routes: bad, send });
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(kv.writes.length, writesWhenFull, 'once the window is full nothing is written');
  await runWith({ kv, routes: good, send });
  assert.strictEqual(JSON.parse(kv.store.state).sources.s1.fails, 0);
});

test('runOnce: a source with a stored validator is asked conditionally and a 304 changes nothing', async () => {
  const kv = fakeKv(); const seen = [];
  const r0 = { 'https://example.invalid/s0': { body: atom('a1'), headers: { etag: '"e"' } } };
  const config = cfg(1);
  await runOnce({ config, kv, fetchFn: fakeFetch(r0), send: async () => ({}), now: 1, to: 't', from: 'f' });
  kv.writes.length = 0;
  const r = await runOnce({ config, kv, fetchFn: fakeFetch({ 'https://example.invalid/s0': { status: 304 } }, seen), send: async () => { throw new Error('must not send'); }, now: 2, to: 't', from: 'f' });
  assert.strictEqual(seen[0].headers['if-none-match'], '"e"');
  assert.deepStrictEqual([r.changed, kv.writes.length], [0, 0]);
});

test('runOnce reports what it deferred when more sources are due than maxPerRun', async () => {
  const kv = fakeKv(); const config = { ...cfg(5), maxPerRun: 3 };
  const routes = Object.fromEntries(config.sources.map((s) => [s.url, { body: atom('v1') }]));
  const r = await runOnce({ config, kv, fetchFn: fakeFetch(routes), send: async () => ({}), now: Date.UTC(2026, 9, 4, 12), to: 't', from: 'f' });
  assert.deepStrictEqual([r.checked, r.deferred], [3, 2]);
});

// ---- the auditor's five LOWs (pass 17, B-1 to B-5), each in the probe shape the auditor named ----
const U0 = 'https://example.invalid/s0'; const U1 = 'https://example.invalid/s1';
const entryFeed = (id, title, link, hrefRaw) => `<feed><entry><id>${id}</id><title>${title}</title><link rel="alternate" href="${hrefRaw ?? link}"/></entry></feed>`;
const runAt = (kv, routes, send, n, config = cfg(2)) => runOnce({ config, kv, fetchFn: fakeFetch(routes), send, now: Date.UTC(2026, 9, 4, 12) + n * 3600000, to: 't', from: 'f' });

test('B-1: a source that fails every other run is reported once, as flapping, not left silently half-dead', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const good = { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } };
  const bad = { ...good, [U1]: { status: 503 } };
  await runAt(kv, good, send, 0);
  sent.length = 0;
  for (let i = 1; i <= 8; i++) await runAt(kv, i % 2 ? bad : good, send, i); // 503, 200, 503, 200, 503, 200, 503, 200
  assert.strictEqual(sent.length, 1, 'reported exactly once over 8 alternating runs');
  assert.match(sent[0].text, /S1 .*HTTP 503.*4 of the last 7 runs/);
  assert.doesNotMatch(sent[0].text, /in a row/);
});

test('B-1: a long healthy streak after a report re-arms it, so a later outage is reported again', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const good = { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } };
  const bad = { ...good, [U1]: { status: 500 } };
  await runAt(kv, good, send, 0);
  for (let i = 1; i <= 3; i++) await runAt(kv, bad, send, i);
  assert.strictEqual(sent.length, 2); // hello + the third failure
  for (let i = 4; i <= 6; i++) await runAt(kv, good, send, i);
  for (let i = 7; i <= 9; i++) await runAt(kv, bad, send, i);
  assert.strictEqual(sent.length, 3);
  assert.strictEqual(JSON.parse(kv.store.state).sources.s1.fails, 3);
});

test('B-1: a failure spell is reported once: one answered run in the middle does not start a second report', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const good = { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } };
  const bad = { ...good, [U1]: { status: 500 } };
  await runAt(kv, good, send, 0);
  for (const [i, routes] of [bad, bad, bad, good, bad, bad, bad].entries()) await runAt(kv, routes, send, i + 1);
  assert.strictEqual(sent.length, 2); // hello + one report
});

test('B-4: control characters other than whitespace are stripped from a link and from an error text', async () => {
  const bell = String.fromCharCode(7); const del = String.fromCharCode(127);
  const kv = fakeKv();
  const r = await fetchSource({ id: 'a', url: U0, kind: 'atom' }, undefined, fakeFetch({ [U0]: new Error('x' + bell + 'y' + del + 'z') }));
  assert.strictEqual(r.error, 'x y z');
  const f = await fetchSource({ id: 'a', url: U0, kind: 'atom' }, undefined, fakeFetch({ [U0]: { body: entryFeed('i', 't', 'x', 'https://example.invalid/a' + bell + 'b' + del) } }));
  assert.strictEqual(f.link, 'https://example.invalid/ab');
  assert.ok(kv);
});

test('B-1: an outage that goes on past the report keeps the window full and then writes nothing more', async () => {
  const kv = fakeKv(); const send = async () => {};
  const good = { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } };
  const bad = { ...good, [U1]: { status: 500 } };
  await runAt(kv, good, send, 0);
  for (let i = 1; i <= 8; i++) await runAt(kv, bad, send, i);
  kv.writes.length = 0;
  await runAt(kv, bad, send, 9); await runAt(kv, bad, send, 10);
  assert.deepStrictEqual(kv.writes, [], 'once the window is full of failures a dead source costs no write');
});

test('B-2: a feed whose entry ids change on every render but whose title and link stay is quiet', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const feed = (n) => ({ [U0]: { body: entryFeed('urn:render:' + n, 'Release 5', 'https://example.invalid/r/5') }, [U1]: { body: atom('b1') } });
  await runAt(kv, feed(1), send, 0);
  sent.length = 0;
  const r2 = await runAt(kv, feed(2), send, 1); const r3 = await runAt(kv, feed(3), send, 2);
  assert.deepStrictEqual([r2.changed, r3.changed, sent.length], [0, 0, 0]);
});

test('B-2: a new id WITH a new title, or with a new link, is still a change', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const at = (id, title, link) => ({ [U0]: { body: entryFeed(id, title, link) }, [U1]: { body: atom('b1') } });
  await runAt(kv, at('i1', 'Release 5', 'https://example.invalid/r/5'), send, 0);
  assert.strictEqual((await runAt(kv, at('i2', 'Release 6', 'https://example.invalid/r/5'), send, 1)).changed, 1);
  assert.strictEqual((await runAt(kv, at('i3', 'Release 6', 'https://example.invalid/r/6'), send, 2)).changed, 1);
});

test('B-2: a raw file whose title stays but whose content changes is still a change (the id rule is for feeds only)', async () => {
  const kv = fakeKv(); const send = async () => {};
  const config = { ...cfg(1), sources: [{ id: 's0', name: 'S0', url: U0, kind: 'raw', everyHours: 1 }] };
  await runAt(kv, { [U0]: { body: '# Changelog\n- one\n' } }, send, 0, config);
  assert.strictEqual((await runAt(kv, { [U0]: { body: '# Changelog\n- one\n- two\n' } }, send, 1, config)).changed, 1);
});

test('B-3: a first run that fails everywhere does not forfeit the hello digest; the next answering run sends it', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const r1 = await runAt(kv, { [U0]: { status: 500 }, [U1]: { status: 500 } }, send, 0);
  assert.deepStrictEqual([r1.errors, r1.emailed], [2, false]);
  const r2 = await runAt(kv, { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } }, send, 1);
  assert.deepStrictEqual([r2.baselined, r2.emailed], [2, true]);
  assert.match(sent[0].text, /Baselined 2 source/);
  const r3 = await runAt(kv, { [U0]: { body: atom('a1') }, [U1]: { body: atom('b1') } }, send, 2);
  assert.strictEqual(r3.emailed, false);
});

test('B-4: a newline inside a link href never becomes a line break in the mail; an error text and a huge title are cleaned and capped', async () => {
  const kv = fakeKv(); const sent = [];
  const send = async (m) => { sent.push(m); };
  const big = 'T'.repeat(30000);
  await runAt(kv, { [U0]: { body: entryFeed('i1', 'one', 'x') }, [U1]: { body: atom('b1') } }, send, 0);
  sent.length = 0;
  await runAt(kv, { [U0]: { body: entryFeed('i2', big, 'x', 'https://example.invalid/a?q=1&#10;2\nFORGED: line') }, [U1]: { body: atom('b1') } }, send, 1);
  assert.strictEqual(sent.length, 1);
  assert.doesNotMatch(sent[0].text, /\nFORGED/);
  assert.ok(sent[0].text.length < 1500, 'a 30 KB title is capped, got ' + sent[0].text.length);
  assert.ok(JSON.parse(kv.store.state).sources.s0.title.length <= 200);
  const r = await fetchSource({ id: 'a', url: U0, kind: 'atom' }, undefined, fakeFetch({ [U0]: new Error('reset\nSubject: forged') }));
  assert.ok(!/[\r\n]/.test(r.error));
});

test('no cut of a shown title halves a sign: a face where the title is cut leaves the mail whole, and what the state compares does not move -- RED before 2026-12-31', async () => {
  const face = String.fromCodePoint(0x1f600), head = 'T'.repeat(199); const kv = fakeKv(); const sent = []; const send = async (m) => { sent.push(m); };
  const world = (id, title) => ({ [U0]: { body: entryFeed(id, title, 'x') }, [U1]: { body: atom('b1') } });
  await runAt(kv, world('i1', head + face), send, 0); await runAt(kv, world('i2', 'S' + head.slice(1) + face), send, 1); await runAt(kv, world('i3', 'plain'), send, 2);
  assert.strictEqual(sent.length, 3); for (const m of sent) assert.ok(m.text.isWellFormed() && m.subject.isWellFormed(), JSON.stringify(m.text.slice(0, 700)));
  assert.ok(sent[1].text.includes(`${head} -> S${head.slice(1)}`), sent[1].text.slice(0, 700));
  // what is compared did not move: the same title under another id is quiet, and one that differs in the cut sign alone is told
  const src = { id: 'a', url: U0, kind: 'atom' }; const read = (prev, title) => fetchSource(src, prev, fakeFetch({ [U0]: { body: entryFeed('i2', title, 'x') } })); const link = (await read(undefined, 'a')).link; const held = { key: 'other', title: (head + face).slice(0, 200), link };
  assert.strictEqual((await read(held, head + face)).status, 'same'); assert.strictEqual((await read(held, head)).status, 'changed');
});

test('B-5: a validator the server rotates while the newest entry stays is persisted, so the next run asks with the new one', async () => {
  const kv = fakeKv(); const seen = [];
  const send = async () => {};
  const body = { [U0]: { body: atom('a1'), headers: { etag: '"e1"' } }, [U1]: { body: atom('b1') } };
  await runAt(kv, body, send, 0);
  kv.writes.length = 0;
  await runAt(kv, { ...body, [U0]: { body: atom('a1'), headers: { etag: '"e2"', 'last-modified': 'LM2' } } }, send, 1);
  assert.deepStrictEqual(kv.writes, ['state']);
  assert.strictEqual(JSON.parse(kv.store.state).sources.s0.etag, '"e2"');
  await runOnce({ config: cfg(2), kv, fetchFn: fakeFetch({ ...body, [U0]: { status: 304 } }, seen), send, now: Date.UTC(2026, 9, 4, 14), to: 't', from: 'f' });
  assert.strictEqual(seen.find((s) => s.url === U0).headers['if-none-match'], '"e2"');
});

test('B-5: an unchanged validator costs no write', async () => {
  const kv = fakeKv(); const send = async () => {};
  const body = { [U0]: { body: atom('a1'), headers: { etag: '"e1"' } }, [U1]: { body: atom('b1') } };
  await runAt(kv, body, send, 0);
  kv.writes.length = 0;
  await runAt(kv, body, send, 1);
  assert.deepStrictEqual(kv.writes, []);
});

test('validateConfig accepts a sound list and names the first fault of a bad one', () => {
  assert.strictEqual(validateConfig(cfg(3)), null);
  const bad = (mut) => { const c = cfg(3); mut(c); return validateConfig(c); };
  assert.match(bad((c) => { c.sources[1].id = c.sources[0].id; }), /duplicate id/);
  assert.match(bad((c) => { c.sources[0].url = 'http://example.invalid/x'; }), /https/);
  assert.match(bad((c) => { c.sources[0].kind = 'telepathy'; }), /kind/);
  assert.match(bad((c) => { c.sources[0].everyHours = 0; }), /everyHours/);
  assert.match(bad((c) => { c.sources[0].ignoreTitle = '(['; }), /ignoreTitle/);
  assert.match(bad((c) => { c.maxPerRun = 60; }), /maxPerRun/);
  assert.match(bad((c) => { c.sources[0].apiKey = 'x'; }), /unknown field/);
  assert.match(bad((c) => { c.sources[0].url = 'https://user:pw@example.invalid/x'; }), /credential/);
});

// The shipped lists: every instance file under sources/ is DATA, fits the Free plan's budgets in every hour, and carries no credential.
const INSTANCES = fs.readdirSync(path.join(HERE, 'sources')).filter((f) => f.endsWith('.mjs'));
test('the shipped source lists exist (not vacuous)', () => {
  assert.ok(INSTANCES.includes('thecolliery.mjs'), INSTANCES.join(','));
});
// one test over the folder, and not one for each file in it: the gate keeps how many tests a file ran, and that number must not follow the tree
test('each file of sources/: valid, data only, and no hour of the week asks for more than maxPerRun fetches or the 50-subrequest budget', async () => {
  for (const file of INSTANCES) {
    const config = (await import(pathToFileURL(path.join(HERE, 'sources', file)).href)).default;
    assert.strictEqual(validateConfig(config), null, file);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(config)), config, file + ': a data-only module: nothing a JSON round trip drops');
    assert.ok(config.maxPerRun <= 45, file + ': maxPerRun leaves headroom under 50 external subrequests');
    let worst = 0;
    for (let h = 0; h < 24 * 7; h++) worst = Math.max(worst, pickRun(config.sources, h, 1e9).run.length);
    assert.ok(worst <= config.maxPerRun, `${file}: worst hour asks for ${worst} > ${config.maxPerRun}`);
    for (const s of config.sources) {
      const hours = Array.from({ length: s.everyHours || 1 }, (_, h) => h).filter((h) => isDue(s, config.sources.indexOf(s), h)).length;
      assert.strictEqual(hours, 1, file + ': ' + s.id + ' is due exactly once per its cycle');
    }
  }
});

test('worker.mjs: the scheduled handler runs the watcher with the env bindings, and as deployed (sources.mjs beside it) imports cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-deploy-'));
  try {
    for (const f of ['worker.mjs', 'watcher.mjs']) fs.copyFileSync(path.join(HERE, f), path.join(dir, f));
    fs.copyFileSync(path.join(HERE, 'sources', 'thecolliery.mjs'), path.join(dir, 'sources.mjs'));
    const key = 'planted_' + 'env'.repeat(8); // made up
    const probe = `
      import w from './worker.mjs';
      const puts = []; const sent = [];
      const env = { STATE: { get: async () => null, put: async (k) => { puts.push(k); } }, EMAIL: { send: async (m) => { sent.push(Object.keys(m).sort().join()); } }, DIGEST_TO: 't', DIGEST_FROM: 'f', GITHUB_PUBLIC_READ_TOKEN: ${JSON.stringify(key)} };
      const real = globalThis.fetch; const keyed = [];
      globalThis.fetch = async (u, i) => { if (i.headers.authorization) keyed.push([new URL(u).host, i.headers.authorization]); return new Response('<feed><entry><id>1</id><title>v1</title></entry></feed>', { status: 200 }); };
      const waits = [];
      await w.scheduled({ scheduledTime: Date.UTC(2026, 9, 4, 12) }, env, { waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
      globalThis.fetch = real;
      console.log(JSON.stringify({ puts: puts.sort(), sent, waited: waits.length, keyed }));
    `;
    fs.writeFileSync(path.join(dir, 'probe.mjs'), probe);
    const r = spawnSync(process.execPath, ['--max-old-space-size=256', path.join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000, env: sandboxEnv(dir, {}, { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '' }) });
    assert.strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepStrictEqual(out.puts, ['digest:last', 'state']);
    assert.deepStrictEqual(out.sent, ['from,subject,text,to']);
    assert.strictEqual(out.waited, 0, 'the run is handed to nobody');
    assert.ok(out.keyed.length > 0 && out.keyed.every(([host, sentAs]) => host === 'api.github.com' && sentAs === 'Bearer ' + key), JSON.stringify(out.keyed));
    assert.ok(!r.stdout.replace(out.keyed.map((k) => JSON.stringify(k)).join(), '').includes(key), 'the run line does not hold the key');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker.mjs: the scheduled handler returns its run: its promise is open from the write of the state to the last write after the mail; a run that throws is its rejection, a refused mail is none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-awaits-'));
  try {
    for (const f of ['worker.mjs', 'watcher.mjs']) fs.copyFileSync(path.join(HERE, f), path.join(dir, f));
    fs.copyFileSync(path.join(HERE, 'sources', 'thecolliery.mjs'), path.join(dir, 'sources.mjs'));
    fs.writeFileSync(path.join(dir, 'probe.mjs'), `
      import w from './worker.mjs';
      const lines = []; console.log = console.error = (l) => lines.push(String(l));
      globalThis.fetch = async () => new Response('<feed><entry><id>1</id><title>v1</title></entry></feed>', { status: 200 });
      const at = { scheduledTime: Date.UTC(2026, 9, 4, 12) }; const ctx = { waitUntil() {} }; const out = {};
      const until = async (there) => { while (!there()) await new Promise((yes) => setImmediate(yes)); for (let i = 0; i < 20; i++) await new Promise((yes) => setImmediate(yes)); };
      const puts = []; let taken; let kept; const env = { DIGEST_TO: 't', DIGEST_FROM: 'f',
        STATE: { get: async () => null, put: async (k) => { if (k === 'digest:last') await new Promise((yes) => { kept = yes; }); puts.push(k); } }, EMAIL: { send: () => new Promise((yes) => { taken = yes; }) } };
      let settled = false; const run = w.scheduled(at, env, ctx).then(() => { settled = true; });
      await until(() => taken); out.mailing = [Boolean(taken), puts.includes('state'), settled]; taken(); await until(() => kept); out.keeping = [Boolean(kept), settled]; kept(); await run; out.end = puts.at(-1);
      const fail = await w.scheduled(at, { ...env, STATE: { get: async () => { throw new Error('the store is away ' + 'x'.repeat(400)); } } }, ctx).then(() => null, (e) => e);
      out.fail = [fail instanceof Error, fail?.message.length, JSON.parse(lines.at(-1)).error === fail?.message];
      const puts2 = []; out.refused = await w.scheduled(at, { ...env, STATE: { get: async () => null, put: async (k) => { puts2.push(k); } }, EMAIL: { send: async () => { throw new Error('no'); } } }, ctx).then(() => puts2.at(-1), () => 'rejected'); out.lines = lines.length;
      console.info(JSON.stringify(out));
    `);
    const r = spawnSync(process.execPath, ['--max-old-space-size=256', path.join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000, env: sandboxEnv(dir, {}, { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '' }) });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()), { mailing: [true, true, false], keeping: [true, false], end: 'digest:last', fail: [true, 200, true], refused: 'digest:last', lines: 3 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the registry as data (UMB2-014, UMB-460 (1)): the rows are a list the test reads, not code ----
const load = async (file) => (await import(pathToFileURL(path.join(HERE, 'sources', file)).href)).default;
const idsOf = (c) => c.sources.map((s) => s.id);

test('no instance list names one URL twice (a second row for a feed is a second mail for one change)', async () => {
  for (const file of INSTANCES) {
    const urls = (await load(file)).sources.map((s) => s.url);
    assert.deepStrictEqual(urls.filter((u, i) => urls.indexOf(u) !== i), [], file);
  }
});

const FROM_24 = Date.parse('2026-12-24T00:00:00Z') / 3600000;
const readInAWeek = (sources, from = FROM_24) => new Set(Array.from({ length: 24 * 7 }, (_, h) => pickRun(sources, from + h, 1e9).run).flat());
test('from 2026-12-24 on no instance reads cloudflare.com, github.blog, blog.github.com (that feed answers there) or a host under one of the three, by the cron or by cold-read, and each such row stays in its list', async () => {
  const off = [];
  for (const file of INSTANCES) {
    const { sources } = await load(file);
    const read = readInAWeek(sources);
    assert.ok(read.size > 0, file);
    for (const s of sources.filter((x) => /(^|\.)(cloudflare\.com|github\.blog|blog\.github\.com)$/.test(new URL(x.url).hostname))) { assert.ok(!read.has(s) && s.tier !== 'cold', s.id + ' is still read'); off.push(s.id); }
  }
  assert.strictEqual(off.length, 14, 'the rows are kept: ' + off.join(' '));
});

// Held by address, not by host: each is the house's decision for one row. The number is the row's slot in the stagger.
test('from 2026-12-24 on four rows of the Kolwen list are not asked, by the cron or by cold-read, under any id, and each stays in its slot', async () => {
  const stopped = [[8, 'https://openai.com/news/rss.xml'], [9, 'https://status.openai.com/history.atom'], [17, 'https://openrouter.ai/blog/feed.xml'], [37, 'https://x.ai/news']];
  for (const file of INSTANCES) {
    const { sources } = await load(file); const read = readInAWeek(sources);
    for (const [slot, url] of stopped) {
      if (file === 'kolwen.mjs') assert.strictEqual(sources[slot].url, url, 'slot ' + slot);
      for (const s of sources.filter((x) => x.url === url)) assert.ok(!read.has(s) && s.tier !== 'cold', s.id + ' is still read');
    }
  }
});

// The rule behind the rows above, read from the house's own list of hosts, so a host the list closes later turns the rows that still ask it red. A row on a host with no line is not judged here yet.
const FROM_25 = FROM_24 + 24;
const heldRows = (sources, hosts) => { const read = readInAWeek(sources, FROM_25); return sources.filter((s) => (read.has(s) || (s.tier === 'cold' && !datedOut(s, FROM_25 * 3600000))) && !s.card && ['api', 'closed'].includes(hosts.get(new URL(s.url).host)?.verdict)).map((s) => s.id); };
test('no instance asks a host that scripts/lib/link-hosts.mjs calls api or closed: no row the cron or cold-read can still reach names one, unless it carries `card`', async () => {
  const { LINK_HOSTS } = await import('../lib/link-hosts.mjs');
  // the list speaks for the link check: a host it does not ask can be open to the watcher, by its own reading (AS_IT_STANDS, below, names each such row)
  for (const file of INSTANCES) assert.deepStrictEqual(heldRows((await load(file)).sources, LINK_HOSTS), file === 'kolwen.mjs' ? AS_IT_STANDS : [], file);
  // the rule itself, on planted rows
  const row = (more) => [{ id: 'x', name: 'X', url: 'https://github.com/a/b/releases.atom', kind: 'atom', everyHours: 24, ...more }];
  for (const more of [{}, { tier: 'cold' }, { until: '2026-12-31' }, { tier: 'cold', until: '2026-12-31' }, { url: 'https://docs.github.com/en' }]) assert.deepStrictEqual(heldRows(row(more), LINK_HOSTS), ['x'], JSON.stringify(more));
  for (const more of [{ until: '2026-12-24' }, { tier: 'cold', until: '2026-12-24' }, { card: 'terms' }, { url: 'https://curl.se/x' }, { url: 'https://no-line.example.invalid/x' }]) assert.deepStrictEqual(heldRows(row(more), LINK_HOSTS), [], JSON.stringify(more));
});
// The rows that were feeds of github.com, by id, so one that leaves, or turns back into a feed, is red here.
const GITHUB_ROWS = {
  'kolwen.mjs': ['cloudflare-wrangler', 'cloudflare-mcp-servers', 'cloudflare-agents-sdk', 'cloudflare-sandbox-sdk', 'c2pa-specification', 'c2pa-rs', 'synthid-text', 'marin-releases', 'terms-github-site-policy', 'cloudflare-docs-changelog'],
  'thecolliery.mjs': ['claude-code', 'copilot-cli', 'cline', 'goose', 'opencode', 'roo-code', 'kilo-code', 'continue', 'aider', 'openhands', 'mistral-vibe', 'crush', 'zed', 'skillspector', 'git-for-windows', 'mcp-spec', 'skillevaluator', 'iana-tz', 'scubagear', 'runner-images-announcements'],
};
test('every row that was a feed of github.com reads api.github.com and is asked, no row names a page or a feed of github.com, and the row terms-thaillm is not asked', async () => {
  for (const file of INSTANCES) {
    const { sources } = await load(file); const read = readInAWeek(sources, FROM_25);
    assert.deepStrictEqual(sources.filter((s) => new URL(s.url).host === 'api.github.com').map((s) => s.id), GITHUB_ROWS[file], file);
    assert.deepStrictEqual(sources.filter((s) => s.kind === 'github').map((s) => s.id), GITHUB_ROWS[file], file);
    assert.deepStrictEqual(sources.filter((s) => /(^|\.)github\.com$/.test(new URL(s.url).host) && s.kind !== 'github'), [], file);
    for (const s of sources.filter((x) => x.kind === 'github')) assert.ok(s.until === undefined && (read.has(s) || s.tier === 'cold'), s.id);
    for (const s of sources.filter((x) => x.id === 'terms-thaillm')) assert.ok(s.until === '2026-12-24' && !read.has(s));
  }
});
// The whole set, by id: a row that gets an `until` (or loses one) makes the watcher ask less (or more), so it is written here in the same change.
test('the rows with an `until` are these and no others, in each instance', async () => {
  const dated = {
    'kolwen.mjs': {
      '2026-12-23': ['cloudflare-changelog', 'cloudflare-blog', 'openai-news', 'openai-status', 'openrouter-blog', 'cloudflare-workers-ai', 'xai-news', 'cloudflare-one-client', 'cloudflare-doc-workers-limits', 'cloudflare-doc-workers-pricing', 'cloudflare-doc-kv-limits', 'cloudflare-doc-kv-pricing', 'cloudflare-doc-observability-pricing', 'cloudflare-doc-r2-pricing', 'cloudflare-doc-email-service-limits', 'terms-cloudflare', 'terms-cloudflare-devplatform'],
      '2026-12-24': ['terms-thaillm'],
      '2026-12-29': ['nvidia-dev-blog', 'deepseek-status', 'perplexity-changelog', 'sarvam-blog', 'colab-blog', 'terms-nvidia-api-trial'],
    },
    'thecolliery.mjs': {
      '2026-12-23': ['github-changelog'],
      '2026-12-29': ['gitbook-changelog'],
      '2026-12-31': ['jules'],
    },
  };
  assert.deepStrictEqual(INSTANCES.toSorted(), Object.keys(dated).toSorted());
  for (const file of INSTANCES) {
    const found = {};
    for (const s of (await load(file)).sources) if (s.until !== undefined) (found[s.until] ??= []).push(s.id);
    assert.deepStrictEqual(found, dated[file], file);
  }
});

// The rows that carry `card`, each with its value and its pace: a row that leaves the list, joins it, stops, changes its `card` or is asked more often is red here.
const CARD_ROWS = {
  'kolwen.mjs': [
    [2, 'anthropic-api-notes', 'https://platform.claude.com/docs/en/release-notes/feed.xml', 'changelog', 7], [7, 'anthropic-status', 'https://status.claude.com/history.atom', 'status', 7], [35, 'deepseek-updates', 'https://api-docs.deepseek.com/updates/', 'changelog', 7],
    [44, 'groq-status', 'https://groqstatus.com/api/v2/incidents.json', 'status', 7], [61, 'claude-dev-blog', 'https://claude.dev/rss.xml', 'news', 7],
    [6, 'anthropic-news', 'https://www.anthropic.com/news', 'news', 7], [18, 'openrouter-models', 'https://openrouter.ai/api/v1/models', 'models', 7], [63, 'anthropic-engineering', 'https://www.anthropic.com/engineering', 'news', 7],
    [76, 'terms-anthropic-consumer', 'https://www.anthropic.com/legal/consumer-terms', 'terms', 1], [77, 'terms-anthropic-commercial', 'https://www.anthropic.com/legal/commercial-terms', 'terms', 1],
    [78, 'terms-anthropic-aup', 'https://www.anthropic.com/legal/aup', 'terms', 1], [79, 'terms-anthropic-credit', 'https://www.anthropic.com/legal/credit-terms', 'terms', 1],
    [80, 'terms-anthropic-directory-terms', 'https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms', 'terms', 1], [81, 'terms-anthropic-directory-policy', 'https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy', 'terms', 1],
    [82, 'terms-claude-code-legal', 'https://code.claude.com/docs/en/legal-and-compliance', 'terms', 1],
    [87, 'terms-coderabbit', 'https://tos.coderabbit.ai/', 'terms', 1],
    [86, 'terms-mega', 'https://mega.io/terms', 'terms', 7], [92, 'terms-runpod', 'https://www.runpod.io/legal/terms-of-service', 'terms', 7],
    [93, 'terms-fourcorners', 'https://fourcorners.law/terms', 'terms', 7],
    [101, 'terms-openrouter', 'https://openrouter.ai/terms', 'terms', 1], [102, 'terms-openrouter-privacy', 'https://openrouter.ai/privacy', 'terms', 1], [103, 'terms-openrouter-dpa', 'https://openrouter.ai/data-processing-agreement', 'terms', 1],
    [106, 'terms-openai-usage', 'https://openai.com/policies/usage-policies/', 'terms', 1], [107, 'terms-openai-services', 'https://openai.com/policies/services-agreement/', 'terms', 1],
  ],
  'thecolliery.mjs': [
    [9, 'kiro', 'https://kiro.dev/changelog/', 'changelog', 7],
    [7, 'windsurf', 'https://docs.devin.ai/desktop/changelog.md', 'changelog', 7], [8, 'devin', 'https://docs.devin.ai/release-notes/overview.md', 'changelog', 7],
    [25, 'coderabbit-changelog', 'https://docs.coderabbit.ai/changelog.md', 'changelog', 7], [35, 'claude-changelog', 'https://claude.com/changelog', 'changelog', 7],
  ],
};
test('the card rows are these and no others, each in its slot with its value: a terms page once in seven days, but for three that are asked once a day as any other -- by one request each; of a row that is no terms page and no model list only headings or entry titles are kept', async () => {
  for (const file of INSTANCES) {
    const { sources } = await load(file);
    assert.deepStrictEqual(sources.flatMap((s, i) => (s.card ? [[i, s.id, s.url, s.card]] : [])), CARD_ROWS[file].toSorted((a, b) => a[0] - b[0]).map((r) => r.slice(0, 4)), file);
    for (const [slot, id, url, card, perWeek] of CARD_ROWS[file]) {
      assert.strictEqual(sources[slot].keep, id === 'terms-fourcorners' ? 'hash' : ['terms', 'models'].includes(card) ? undefined : 'headings', id);
      // two weeks, so the week's own seam is in it
      const hours = Array.from({ length: 336 }, (_, h) => FROM_24 + h).filter((h) => pickRun(sources, h, 1e9).run.some((s) => s.url === url));
      assert.strictEqual(hours.length, 2 * perWeek, url);
      for (const h of hours) assert.strictEqual((h + slot) % (168 / perWeek), 0, url + ' keeps its slot');
      assert.strictEqual(new Set(hours.map((h) => Math.floor(h / 24))).size, hours.length, url + ': never twice in a day');
    }
    // an address of such a row stands in no second row
    for (const [, id, url] of CARD_ROWS[file]) assert.deepStrictEqual(sources.filter((s) => s.url === url).map((s) => s.id), [id]);
  }
});

// The README's section on these rows, bullet by bullet: each clause names a pace once, and the rows its names stand for. A row with no name here, a name with no row or another pace is red.
const PACE_WORDS = [
  ['Terms pages and one model list', [
    ['OpenRouter', 'OpenAI', 'Anthropic', 'CodeRabbit'].map((n) => [n, (s) => s.card === 'terms' && s.name.startsWith(n)]),
    ['MEGA', 'RunPod', 'FourCorners'].map((n) => [n, (s) => s.card === 'terms' && s.name.startsWith(n)]),
    [['one public model list', (s) => s.card === 'models']],
  ]],
  ['News and changelog pages', [[['Anthropic', ['anthropic-news', 'anthropic-engineering', 'claude-changelog']], ['CodeRabbit', ['coderabbit-changelog']], ['Devin', ['devin', 'windsurf']]]]],
  ['Six more', [[['the release notes of the Claude Platform', ['anthropic-api-notes']], ["Claude's status", ['anthropic-status']], ['`claude.dev` feed', ['claude-dev-blog']],
    ["DeepSeek's change log", ['deepseek-updates']], ["Groq's incidents", ['groq-status']], ["Kiro's change log", ['kiro']]]]],
];
const pacesOf = (readme, sources) => {
  const section = readme.replaceAll('\r\n', '\n').split('### Card rows\n')[1]?.split('\n### ')[0] ?? '';
  const bullets = section.split('\n').filter((l) => /^- \*\*[^*]*\*\*/.test(l)).slice(0, PACE_WORDS.length); const told = new Map();
  for (const [i, [head, clauses]] of PACE_WORDS.entries()) {
    assert.ok(bullets[i]?.startsWith('- **' + head), `the README's section on these rows has no bullet "${head}"`);
    const parts = bullets[i].split(';'); assert.strictEqual(parts.length, clauses.length, head);
    for (const [j, names] of clauses.entries()) {
      const pace = parts[j].match(/once a (?:day|week)/g) ?? []; assert.strictEqual(pace.length, 1, `${head}: one pace in "${parts[j].trim()}"`);
      for (const [name, which] of names) {
        assert.ok(parts[j].includes(name), `${head}: ${name}`);
        const rows = sources.filter((s) => s.card && (Array.isArray(which) ? which.includes(s.id) : which(s))); assert.ok(rows.length >= (Array.isArray(which) ? which.length : 1), `${head}: no row for ${name}`);
        for (const s of rows) { assert.ok(!told.has(s.id), `${s.id} is named twice`); told.set(s.id, pace[0] === 'once a week' ? 168 : 24); }
      }
    }
  }
  return told;
};
test('the README\'s section on the card rows names every one of them with the pace its list gives it -- RED with the section cut out', async () => {
  const sources = (await Promise.all(INSTANCES.map(load))).flatMap((c) => c.sources); const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8');
  const listed = Object.fromEntries(sources.filter((s) => s.card).map((s) => [s.id, s.everyHours]));
  assert.deepStrictEqual(Object.fromEntries([...pacesOf(readme, sources)].toSorted()), Object.fromEntries(Object.entries(listed).toSorted()));
  assert.throws(() => pacesOf(readme.replace('### Card rows', '### Rows'), sources), /has no bullet "Terms pages/);
});

// THE CLASS: a host on this list is asked by a row that carries `card`, or not at all, under any id and by cold-read too. A host added to the list turns red every row that still asks it without one.
// platform.claude.com is not here: its .md pages are asked by plain rows, and its feed by a row that carries `card`.
const BY_CARD_ALONE = /(^|\.)(anthropic\.com|devin\.ai|coderabbit\.ai|openai\.com|openrouter\.ai|cloudflare\.com|github\.blog|x\.ai|kiro\.dev|groqstatus\.com|thaillm\.or\.th|mega\.io|runpod\.io|gitbook\.com|medium\.com|nvidia\.com|fourcorners\.law)$|^((support|code|status)\.)?claude\.com$|^claude\.dev$|^(api-docs|status)\.deepseek\.com$|^developer\.paddle\.com$|^docs\.perplexity\.ai$|^www\.sarvam\.ai$/;
// One row runs as it stands and is named here, so that no second one follows it.
const AS_IT_STANDS = ['paddle-changelog'];
const FROM_30 = FROM_24 + 6 * 24; // the day the six rows of 2026-12-30f stop
const uncarded = (sources) => { const read = readInAWeek(sources, FROM_30); return sources.filter((s) => BY_CARD_ALONE.test(new URL(s.url).host) && !s.card && (read.has(s) || (s.tier === 'cold' && !datedOut(s, FROM_30 * 3600000)))).map((s) => s.id); };
test('a host that the house asks by a card alone is asked by no row without one: one row stands as it is, by name, and no other -- RED before 2026-12-30e, and before 2026-12-30h with the GitBook row', async () => {
  const found = [];
  for (const file of INSTANCES) found.push(...uncarded((await load(file)).sources));
  assert.deepStrictEqual(found.toSorted(), AS_IT_STANDS);
  // the rule itself, on planted rows
  const row = (more) => [{ id: 'x', name: 'X', url: 'https://mega.io/terms', kind: 'raw', everyHours: 24, ...more }];
  for (const more of [{}, { tier: 'cold' }, { url: 'https://blog.mega.io/feed' }, { url: 'https://www.runpod.io/blog' }, { url: 'https://status.claude.com/x' }, { url: 'https://medium.com/feed/x' }, { url: 'https://status.deepseek.com/x' }, { url: 'https://docs.perplexity.ai/x' }, { url: 'https://www.sarvam.ai/x' }, { url: 'https://assets.ngc.nvidia.com/x' }, { url: 'https://developer.nvidia.com/blog/feed/' }, { url: 'https://fourcorners.law/terms' }, { url: 'https://gitbook.com/docs/changelog/rss.xml' }, { url: 'https://www.gitbook.com/x', tier: 'cold' }]) assert.deepStrictEqual(uncarded(row(more)), ['x'], JSON.stringify(more));
  for (const more of [{ card: 'terms' }, { until: '2026-12-24' }, { url: 'https://platform.claude.com/docs/en/x.md' }, { url: 'https://notmega.io/' }, { url: 'https://huggingface.co/api/models?author=sarvamai' }]) assert.deepStrictEqual(uncarded(row(more)), [], JSON.stringify(more));
});

// The pace the house gives these hosts: every row of one of them, whatever its id, once a day at most. Of platform.claude.com it is the .md pages; its feed is a card row, held above.
const ONCE_A_DAY = /^https:\/\/(aistudio\.google\.com|console\.groq\.com|docs\.mistral\.ai|www\.augmentcode\.com)\/|^https:\/\/platform\.claude\.com\/.*\.md$/;
test('a page of the five hosts read once a day is asked by no row more often -- RED before 2026-12-30f', async () => {
  const paced = {};
  for (const file of INSTANCES) for (const s of (await load(file)).sources) if (ONCE_A_DAY.test(s.url)) paced[s.id] = s.everyHours;
  assert.deepStrictEqual(paced, Object.fromEntries(['anthropic-deprecations', 'anthropic-pricing', 'anthropic-models', 'gemini-api-changelog', 'mistral-changelog', 'groq-changelog', 'gemini-api-pricing', 'terms-gemini-api', 'terms-groq', 'augment'].map((id) => [id, 24])));
});

// 2026-12-30e: where a vendor tells first, against what the lists read. The bodies are the shape of the real ones.
test('the rows of 2026-12-30 close each list: Google Workspace, the Gmail help page, Resend, Hugging Face and the changelog folder of Cloudflare\'s docs repository for Kolwen, the runner images\' announcements for TheColliery -- RED before 2026-12-30e', async () => {
  const k = await load('kolwen.mjs'); const t = await load('thecolliery.mjs');
  assert.deepStrictEqual(idsOf(k).slice(110), ['google-workspace-updates', 'google-gmail-help-17101213', 'resend-changelog', 'hf-changelog', 'cloudflare-docs-changelog']);
  assert.deepStrictEqual(idsOf(t).slice(36), ['runner-images-announcements']);
  const by = Object.fromEntries([...k.sources, ...t.sources].map((s) => [s.id, s]));
  const post = (slug) => `<a href='https://workspaceupdates.googleblog.com/${slug}.html'>x</a>`; const far = 'y'.repeat(145000);
  const issue = (n, title) => ({ url: 'https://api.github.com/repos/actions/runner-images/issues/' + n, html_url: 'https://github.com/actions/runner-images/issues/' + n, id: 9, number: n, title, user: { login: 'a', html_url: 'https://github.com/a' }, labels: [{ name: 'Announcement' }], body: 'words "html_url": "https://github.com/none" {{{' });
  const commit = (sha, message) => ({ sha, commit: { author: { name: 'n' }, message }, html_url: 'https://github.com/x/' + sha });
  const cases = [
    ['google-workspace-updates', far + post('2026/12/weekly-recap-12-18-2026') + post('2026/12/older'), '2026/12/weekly-recap-12-18-2026', far + post('2027/01/new-Thing_2') + post('2026/12/weekly-recap-12-18-2026')],
    ['google-gmail-help-17101213', '<p>Last updated: Dec. 16, 2026</p>', 'Last updated: Dec. 16, 2026', '<p>Last updated: May 3, 2027</p>'],
    ['resend-changelog', '<rss><item><title>One</title><link>https://resend.com/changelog/one</link></item></rss>', 'https://resend.com/changelog/one', '<rss><item><title>Two</title><link>https://resend.com/changelog/two</link></item></rss>'],
    ['hf-changelog', far.slice(0, 64500) + '<a href="/changelog/oauth-apps-access-policy">', 'oauth-apps-access-policy', far.slice(0, 64500) + '<a href="/changelog/a-new-one"><a href="/changelog/oauth-apps-access-policy">'],
    ['cloudflare-docs-changelog', JSON.stringify([commit('b1', '[Cache] Announce a limit (#2)\n\nmore'), commit('a1', 'old')]), 'b1', JSON.stringify([commit('c1', '[R2] New (#3)'), commit('b1', '[Cache]')])],
    ['runner-images-announcements', JSON.stringify([issue(2, '[Windows] A shell changes '), issue(1, 'Old')]), 'https://github.com/actions/runner-images/issues/2', JSON.stringify([issue(3, 'New'), issue(2, '[Windows] A shell changes ')])],
  ];
  for (const [id, now, key, later] of cases) {
    const read = (prev, body) => fetchSource(by[id], prev, async () => new Response(body), { value: 'made_up_value_1' });
    const first = await read(null, now); assert.deepStrictEqual([first.status, first.key], ['new', key], id);
    assert.strictEqual((await read({ key, title: first.to }, now)).status, 'same', id); assert.strictEqual((await read({ key, title: first.to, link: first.link }, later)).status, 'changed', id);
  }
  const one = await fetchSource(by['runner-images-announcements'], null, async () => new Response(cases[5][1]), { value: 'made_up_value_1' });
  assert.deepStrictEqual([one.to, one.link], ['[Windows] A shell changes', 'https://github.com/actions/runner-images/issues/2']);
  assert.strictEqual((await fetchSource(by['cloudflare-docs-changelog'], null, async () => new Response(cases[4][1]), { value: 'made_up_value_1' })).to, '[Cache] Announce a limit (#2)');
});

// ---- the bounds of a row that carries `card`: the watcher holds them for such a row alone ----
const CARD_U = 'https://example.invalid/terms'; const D0 = Date.UTC(2026, 11, 28); const HOURS = 3600000;
const cardRow = (o = {}) => ({ id: 'tm', name: 'Terms', url: CARD_U, kind: 'raw', keyPattern: 'Updated: \\d+', everyHours: 24, card: 'terms', ...o });
const PAGE = (date, text = 'words') => `<html><head><style>p{}</style><script>var a = "<p>no</p>";</script></head><body><h1>Terms</h1><p>Updated: ${date}</p><p>${text} &amp; <b>more</b></p></body></html>`;
// every hour of `days` days from D0; `answer(day)` gives the page of that day. A plain row stands beside the card row.
const cardWorld = (answer, o = {}, kv = fakeKv()) => {
  const asked = []; const sent = []; const row = cardRow(o);
  const config = { instance: 'kolwen', maxPerRun: 24, sources: [row, ...(o.beside ? [o.beside] : [])] }; delete row.beside;
  const tick = async (n) => runOnce({ config, kv, now: D0 + n * HOURS, to: 't', from: 'f', send: async (m) => { sent.push(m); }, fetchFn: async (url, init) => { const day = Math.floor((D0 + n * HOURS) / 86400000) - Math.floor(D0 / 86400000); asked.push({ url, day, init }); const { status = 200, body = '', headers = {} } = answer(day, url); return new Response([304].includes(status) ? null : body, { status, headers }); } });
  return { config, kv, asked, sent, tick, days: async (from, to) => { for (let n = from * 24; n < to * 24; n++) await tick(n); }, state: () => JSON.parse(kv.store.state).sources.tm, day: () => JSON.parse(kv.store['card-days']).tm };
};

// ---- keep: 'hash' and a robots row (2026-12-30g) ----
const SAY = 'the page changed; which words, this watcher does not keep';
test('a card row with keep: \'hash\' keeps one hash and mails that the page changed, and no word of it stands in a mail or in the store -- RED before 2026-12-30g', async () => {
  const pages = [PAGE(1, 'alpha'), PAGE(1, 'alpha').replace('var a', 'var b'), PAGE(1, 'bravo'), PAGE(2, 'bravo'), PAGE(2, 'bravo')];
  const w = cardWorld((day) => ({ body: pages[day] }), { keep: 'hash' }); await w.days(0, 5);
  assert.deepStrictEqual(w.sent.map((m) => m.subject), ['[kolwen watcher] 1 baselined', '[kolwen watcher] 1 changed', '[kolwen watcher] 1 changed'], 'a script is no word of the page; an edit beside a date that held still is told, and so is a new date');
  for (const m of w.sent.slice(1)) assert.ok(m.text.includes(`  Terms: ${SAY}\n    ${CARD_U}\n`), m.text);
  assert.ok(w.sent[0].text.includes('Terms (seen)'));
  const all = JSON.stringify(w.sent) + JSON.stringify(w.kv.store);
  for (const word of ['alpha', 'bravo', 'more', 'Updated', 'New paragraphs']) assert.ok(!all.includes(word), word + ' left the page');
  assert.deepStrictEqual(Object.keys(w.state()), ['key']); assert.match(w.state().key, /^page:[0-9a-f]{64}$/);
  assert.strictEqual(w.asked.length, 5, 'one request a day');
  const cut = cardWorld((day) => ({ body: PAGE(1, 'x'.repeat(70000) + day) }), { keep: 'hash' }); await cut.days(0, 2);
  assert.strictEqual(cut.sent.length, 1); assert.ok(cut.sent[0].text.includes('only its first 65536 bytes are read'), 'what stands past the cap is not seen, and that is said');
});
test('a row that kept something else is compared once when it takes keep: \'hash\', and its old words leave the store -- RED before 2026-12-30g', async () => {
  const from = async (old, page) => { const kv = fakeKv(); const a = cardWorld(() => ({ body: PAGE(1, 'alpha') }), old, kv); await a.days(0, 1); const b = cardWorld(() => ({ body: page }), { keep: 'hash' }, kv); await b.days(1, 3); return b; };
  for (const old of [{ card: undefined }, {}]) {
    const quiet = await from(old, PAGE(1, 'alpha')); assert.strictEqual(quiet.sent.length, 0); assert.deepStrictEqual(Object.keys(quiet.state()), ['key'], 'the date line a plain row kept is gone');
    const told = await from(old, PAGE(2, 'alpha')); assert.strictEqual(told.sent.length, 1); assert.ok(told.sent[0].text.includes(SAY));
  }
  assert.strictEqual((await from({}, PAGE(1, 'bravo'))).sent.length, 1, 'the paragraphs a card row kept say that a word moved');
  // a named limit: where the first read is refused, what the plain row kept stays until the first good read
  const kv = fakeKv(); await cardWorld(() => ({ body: PAGE(1, 'alpha') }), { card: undefined }, kv).days(0, 1); const w = cardWorld((day) => (day === 1 ? { status: 403 } : { body: PAGE(1, 'alpha') }), { keep: 'hash' }, kv); await w.days(1, 2);
  assert.strictEqual(w.state().key, 'Updated: 1'); w.config.sources[0].cleared = '2026-12-29'; await w.days(2, 3); assert.deepStrictEqual(Object.keys(w.state()), ['key']); assert.match(w.state().key, /^page:/);
});

const ROBOTS_U = 'https://example.invalid/robots.txt'; const ROBOTS = 'User-agent: *\n'; const sha = (b) => createHash('sha256').update(b).digest('hex');
const robotsWorld = (robots, page, o = {}) => cardWorld((day, url) => (url.includes('/robots.txt') ? robots(day, url) : page(day)), { card: undefined, robots: sha(ROBOTS), ...o });
test('a robots row asks the host\'s robots file before each read, and no other row does -- RED before 2026-12-30g', async () => {
  const w = robotsWorld(() => ({ body: ROBOTS }), (day) => ({ body: PAGE(day < 2 ? 1 : 2) }), { beside: { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', everyHours: 24 } }); await w.days(0, 3);
  const mine = w.asked.filter((a) => !a.url.endsWith('/plain')).map((a) => a.url); assert.deepStrictEqual(mine, [ROBOTS_U, CARD_U, ROBOTS_U, CARD_U, ROBOTS_U, CARD_U]);
  assert.strictEqual(w.asked.length, 9); assert.strictEqual(w.sent.filter((m) => m.text.includes('Terms: Updated: 1 -> Updated: 2')).length, 1);
  for (const a of w.asked.filter((x) => x.url === ROBOTS_U)) { assert.strictEqual(a.init.redirect, 'manual'); assert.strictEqual(a.init.headers['user-agent'], USER_AGENT); }
});
test('a robots file that changed stops the row: the page is not asked, it is told once, and nothing is asked until the row carries another hash, or `cleared` with the day of the stop -- RED before 2026-12-30g, its second way back before 2026-12-31a', async () => {
  const NEXT = 'User-agent: *\nDisallow: /x\n';
  const w = robotsWorld((day) => ({ body: day ? NEXT : ROBOTS }), (day) => ({ body: PAGE(day < 4 ? 1 : 2) })); await w.days(0, 4);
  assert.deepStrictEqual(w.asked.map((a) => a.day + ' ' + a.url), ['0 ' + ROBOTS_U, '0 ' + CARD_U, '1 ' + ROBOTS_U]);
  assert.strictEqual(w.sent.length, 2); const t = w.sent[1].text; assert.match(w.sent[1].subject, /1 held/);
  assert.ok(t.includes('Stopped (1)') && t.includes(`its sha256 is now ${sha(NEXT)}`) && t.includes("the row tm: the new hash, or, where the file is again the one it stands on, cleared: '2026-12-29'") && !t.includes('Disallow'), t);
  assert.strictEqual(w.state().title, 'Updated: 1', 'what was last seen stays, so a change made meanwhile is told');
  const row = w.config.sources[0]; row.cleared = '2026-12-28'; await w.days(4, 5); assert.strictEqual(w.asked.length, 3, 'another day ends nothing');
  // the right day while the file is still another one: the file is asked once more, and the row is stopped on that new day, which the old `cleared` does not end
  row.cleared = '2026-12-29'; await w.days(5, 8); assert.deepStrictEqual(w.asked.slice(3).map((a) => a.day + ' ' + a.url), ['5 ' + ROBOTS_U]); assert.strictEqual(w.sent.length, 3); assert.strictEqual(w.state().held.day, '2027-01-02');
  row.robots = sha(NEXT); await w.days(8, 10);
  assert.strictEqual(w.asked.length, 8); assert.strictEqual(w.sent.length, 4); assert.ok(w.sent[3].text.includes('Updated: 1 -> Updated: 2')); assert.strictEqual(w.state().held, undefined);
  // a passing refusal, and the file is the right one again: no other hash exists, so the day alone brings the row back
  const back = robotsWorld((day) => (day === 1 ? { status: 429 } : { body: ROBOTS }), (day) => ({ body: PAGE(day < 2 ? 1 : 2) })); await back.days(0, 4); assert.strictEqual(back.asked.length, 3);
  back.config.sources[0].cleared = '2026-12-29'; assert.strictEqual(validateConfig(back.config), null); await back.days(4, 6);
  assert.strictEqual(back.asked.length, 7); assert.ok(back.sent[2].text.includes('Updated: 1 -> Updated: 2')); assert.strictEqual(back.state().held, undefined);
});
test('an answer that is no robots file stops a robots row, a redirect is followed inside the host alone, and trouble leaves the row to its next slot -- RED before 2026-12-30g', async () => {
  const to = (location, status = 301) => ({ status, headers: location ? { location } : {} }); const page = () => ({ body: PAGE(1) });
  const loops = (day, url) => to(url + '/a');
  for (const [name, answer, requests] of [
    ['403', () => ({ status: 403 }), 1], ['404', () => ({ status: 404 }), 1], ['429', () => ({ status: 429 }), 1], ['another host', () => to('https://other.invalid/robots.txt'), 1], ['not https', () => to('http://example.invalid/robots.txt'), 1],
    ['no address', () => to(''), 1], ['itself', () => to(ROBOTS_U), 1], ['the page of the row', () => to('/terms'), 1], ['the page with a mark', () => to('/terms#robots'), 1], ['the page with a query', () => to('/terms?x=1'), 1], ['the page with a last slash', () => to('/terms/'), 1], ['a sixth redirect', loops, 6], ['too long', () => ({ body: ROBOTS + '#'.repeat(70000) }), 1], ['one byte more', () => ({ body: ROBOTS + '\n' }), 1],
  ]) {
    const w = robotsWorld(answer, page); await w.days(0, 3);
    assert.strictEqual(w.asked.length, requests, name); assert.ok(!w.asked.some((a) => a.url === CARD_U), name + ': the page is not asked'); assert.strictEqual(w.sent.length, 1, name + ': told once');
  }
  const moved = robotsWorld((day, url) => (url === ROBOTS_U ? to('/robots.txt/') : { body: ROBOTS }), page); await moved.days(0, 1);
  assert.deepStrictEqual(moved.asked.map((a) => a.url), [ROBOTS_U, ROBOTS_U + '/', CARD_U]);
  // the hash answers for this host alone, so a page that moved is an error of its read, and the new address is not asked
  const gone = robotsWorld(() => ({ body: ROBOTS }), () => to('https://other.invalid/feed')); await gone.days(0, 3);
  assert.deepStrictEqual(gone.asked.filter((a) => a.url !== ROBOTS_U).map((a) => [a.url, a.init.redirect]), Array(3).fill([CARD_U, 'manual'])); assert.ok(gone.sent[0].text.includes('HTTP 301') && gone.sent[0].text.includes('for 3 runs in a row'), gone.sent[0].text);
  const ill = robotsWorld((day) => (day < 4 ? { status: day % 2 ? 503 : 408 } : { body: ROBOTS }), page); await ill.days(0, 5);
  assert.deepStrictEqual(ill.asked.map((a) => a.url), [ROBOTS_U, ROBOTS_U, ROBOTS_U, ROBOTS_U, ROBOTS_U, CARD_U]); assert.ok(ill.sent[0].text.includes('so the page was not asked for 3 runs in a row'), ill.sent[0].text);
  // the bytes decide, not the text they decode to: two broken bytes read as the same sign
  const bytes = (b) => new Uint8Array([...Buffer.from(ROBOTS), b]); const raw = robotsWorld((day) => ({ body: bytes(day ? 0xfe : 0xff) }), page, { robots: sha(bytes(0xff)) }); await raw.days(0, 2);
  assert.strictEqual(raw.asked.length, 3); assert.ok(raw.state().held);
  // a file longer than what is read is not the file, though its first 64 KB are
  const full = 'User-agent: *\n'.padEnd(BODY_CAP, '#'); const long = robotsWorld((day) => ({ body: full + (day ? '\nDisallow: /' : '') }), page, { robots: sha(full) }); await long.days(0, 2);
  assert.strictEqual(long.asked.length, 3); assert.ok(long.state().held.why.includes('was not read whole'));
});
test('validateConfig: keep takes \'hash\' on a page of a card; robots is a sha256 on a plain daily row of the cron, and its requests are counted in the budget -- RED before 2026-12-30g', () => {
  const bad = (o, maxPerRun = 5) => validateConfig({ instance: 'kolwen', maxPerRun, sources: [cardRow(o)] }); const R = { card: undefined, robots: sha(ROBOTS) };
  assert.strictEqual(bad({ keep: 'hash' }), null); assert.match(bad({ keep: 'hash', card: undefined }), /keep belongs/); assert.match(bad({ keep: 'hash', kind: 'rss', keyPattern: undefined }), /titles alone/);
  assert.strictEqual(bad(R), null); for (const robots of ['', 'x', sha(ROBOTS).toUpperCase(), sha(ROBOTS).slice(1), 5]) assert.match(bad({ ...R, robots }), /robots must be/, String(robots));
  assert.match(bad({ robots: sha(ROBOTS) }), /no card/); assert.match(bad({ ...R, tier: 'cold' }), /no tier/); assert.match(bad({ ...R, everyHours: 12 }), /at most once a day/);
  assert.strictEqual(bad(R, 39), null); assert.match(bad(R, 40), /six requests/); assert.strictEqual(bad({}, 45), null);
  const two = (maxPerRun) => validateConfig({ instance: 'kolwen', maxPerRun, sources: [cardRow(R), cardRow({ ...R, id: 'tn' })] }); assert.strictEqual(two(33), null); assert.match(two(34), /six requests/);
  const list = { kind: 'github', url: 'https://api.github.com/repos/x/y/releases?per_page=10', keyPattern: undefined }; assert.strictEqual(bad({ card: undefined, ...list }), null); assert.match(bad({ ...R, ...list }), /no github row/);
  assert.strictEqual(bad({ ...R, cleared: '2026-12-29' }), null); assert.match(bad({ ...R, cleared: 'today' }), /cleared belongs/); assert.match(bad({ card: undefined, cleared: '2026-12-29' }), /cleared belongs/);
});
test('two rows of the Kolwen list stand on the two: the FourCorners terms with one hash, the Google developers blog on its robots file, and that host is asked by no row without it', async () => {
  const by = [];
  for (const file of INSTANCES) for (const s of (await load(file)).sources) {
    if (s.keep === 'hash' || s.robots) by.push([file, s.id, s.card, s.keep, s.robots, s.everyHours, s.until]);
    if (new URL(s.url).host === 'developers.googleblog.com') assert.ok(s.robots, s.id);
  }
  assert.deepStrictEqual(by, [['kolwen.mjs', 'google-developers-blog', undefined, undefined, 'd76c61a8ca0429ff273845bdf8ae8ed5b4bc953e0a0b7d92d993ee04dacd3b90', 24, undefined], ['kolwen.mjs', 'terms-fourcorners', 'terms', 'hash', undefined, 24, undefined]]);
});

test('two runs of one hour that overlap: the hold that one writes stays when the other ends last with nothing to report, and the page is not asked again -- RED before 2026-12-25p', async () => {
  const w = cardWorld((day) => (day ? { status: 403 } : { body: PAGE(1) }), {}); const plain = { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', everyHours: 1 }; w.config.sources.push(plain);
  let etag = 0; const asked = []; let gate = null;
  const run = (who, n) => runOnce({ config: w.config, kv: w.kv, now: D0 + n * HOURS, to: 't', from: 'f', send: async () => {}, fetchFn: async (url) => { asked.push(who + ' ' + url); if (gate?.[who]) await gate[who]; return url === CARD_U ? new Response(n < 24 ? PAGE(1) : 'no', { status: n < 24 ? 200 : 403 }) : new Response('same', { headers: { etag: String(++etag) } }); } });
  for (let n = 0; n < 24; n++) await run('0', n);
  // the first run takes the card row's day and waits in its request; the second reads the state meanwhile, asks the plain row alone, and ends last
  const open = {}; gate = { B: new Promise((r) => { open.B = r; }), A: new Promise((r) => { open.A = r; }) }; const turn = () => new Promise((r) => { setTimeout(r, 5); });
  const B = run('B', 24); await turn(); const A = run('A', 24); await turn(); open.B(); await B; const held = JSON.parse(w.kv.store.state).sources.tm.held; assert.strictEqual(held.day, '2026-12-29'); open.A(); await A; gate = null;
  assert.ok(asked.includes('B ' + CARD_U) && !asked.includes('A ' + CARD_U)); assert.deepStrictEqual(JSON.parse(w.kv.store.state).sources.tm.held, held);
  for (let n = 25; n < 72; n++) await run('later', n);
  assert.ok(!asked.includes('later ' + CARD_U));
});

test('two runs of one hour that overlap: a stop that one writes and tells stays whatever the other found on that row, and the page is not asked again -- RED before 2026-12-31b', async () => {
  const turn = () => new Promise((r) => { setTimeout(r, 5); }); const other = { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', everyHours: 1 };
  for (const robots of [true, false]) for (const [found, page] of [['a new ETag', { body: PAGE(1), headers: { etag: 'two' } }], ['HTTP 500', { status: 500 }], ['a change', { body: PAGE(2) }]]) for (const beside of [false, true]) {
    const what = [robots ? 'robots' : 'card', found, beside ? 'and another row changed' : 'alone'].join(', ');
    const w = robots ? robotsWorld(() => ({ body: ROBOTS }), () => ({ body: PAGE(1) }), { beside: other }) : cardWorld(() => ({ body: PAGE(1) }), { beside: other }); await w.days(0, 1);
    const days = w.kv.store['card-days']; const mails = []; let asked = 0; let open; const gate = new Promise((r) => { open = r; });
    const run = (slow) => { let first = true; const kv = { put: w.kv.put, get: async (k, t) => (k === 'card-days' && first ? (first = false, days ? JSON.parse(days) : null) : w.kv.get(k, t)) }; // both read the days before either wrote them
      return runOnce({ config: w.config, kv, now: D0 + 24 * HOURS, to: 't', from: 'f', send: async (m) => { mails.push(m.subject); }, fetchFn: async (url) => { const a = async () => { if (url === other.url) return { body: slow && beside ? 'news' : PAGE(1) }; if (url === ROBOTS_U && slow) return { body: ROBOTS }; if (!slow) return { status: 403 }; await gate; return page; }; const { status = 200, body = '', headers = {} } = await a(); return new Response(body, { status, headers }); } }); };
    const A = run(true); await turn(); await run(false); assert.strictEqual(w.state().held?.day, '2026-12-29', what); assert.deepStrictEqual(mails, ['[kolwen watcher] 1 held']); open(); await A;
    assert.strictEqual(w.state().held?.day, '2026-12-29', what + ': the stop stays');
    const n = w.asked.length; await w.days(2, 4); asked = w.asked.slice(n).filter((x) => x.url !== other.url).length; assert.strictEqual(asked, 0, what + ': nothing is asked');
    w.config.sources[0].cleared = '2026-12-29'; await w.days(4, 5); assert.strictEqual(w.state().held, undefined, what + ': cleared ends it');
  }
});

test('a stop that cleared has ended never comes back over one that stands: not with a slow run that fails, not with a stale read -- RED before 2026-12-31g', async () => {
  const turn = () => new Promise((r) => { setTimeout(r, 5); }); const other = { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', everyHours: 1 };
  for (const robots of [true, false]) {
    const what = robots ? 'robots' : 'card'; const w = robots ? robotsWorld(() => ({ body: ROBOTS }), () => ({ body: PAGE(1) }), { beside: other }) : cardWorld(() => ({ body: PAGE(1) }), { beside: other }); await w.days(0, 1);
    const row = w.config.sources[0]; row.cleared = '2026-12-20'; const ended = JSON.parse(w.kv.store.state); ended.sources.tm.held = { day: '2026-12-20', why: 'HTTP 403', robots: row.robots }; w.kv.store.state = JSON.stringify(ended);
    const days = w.kv.store['card-days']; let open; const gate = new Promise((r) => { open = r; });
    const run = (slow) => { let first = true; const kv = { put: w.kv.put, get: async (k, t) => (k === 'card-days' && first ? (first = false, days ? JSON.parse(days) : null) : w.kv.get(k, t)) };
      return runOnce({ config: w.config, kv, now: D0 + 24 * HOURS, to: 't', from: 'f', send: async () => {}, fetchFn: async (url) => { if (url === other.url) return new Response('x'); if (url === ROBOTS_U && slow) return new Response(ROBOTS); if (slow) await gate; return new Response('', { status: slow ? 500 : 403 }); } }); };
    const A = run(true); await turn(); await run(false); assert.strictEqual(w.state().held.day, '2026-12-29', what); open(); await A; assert.strictEqual(w.state().held.day, '2026-12-29', what + ': the slow run that failed leaves the new stop');
    // the next run changes another row, and its second read of the state answers with the older value
    let reads = 0; const stale = { put: w.kv.put, get: async (k, t) => (k === 'state' && ++reads === 2 ? structuredClone(ended) : w.kv.get(k, t)) };
    await runOnce({ config: w.config, kv: stale, now: D0 + 25 * HOURS, to: 't', from: 'f', send: async () => {}, fetchFn: async () => new Response('new words') }); assert.ok(reads >= 2);
    assert.strictEqual(w.state().held.day, '2026-12-29', what + ': a stale read does not bring the ended stop back');
    const n = w.asked.length; await w.days(2, 4); assert.strictEqual(w.asked.slice(n).filter((x) => x.url !== other.url).length, 0, what + ': nothing is asked');
  }
});

test('a card row that is refused is named at the first refusal and asked no more, on that day or later, until `cleared` names the day it was held', async () => {
  for (const status of [401, 402, 403, 429, 451, 400, 405, 406, 418]) {
    const w = cardWorld(() => ({ status, body: 'no' })); await w.days(0, 4);
    assert.deepStrictEqual(w.asked.map((a) => a.day), [0], 'HTTP ' + status);
    assert.strictEqual(w.sent.length, 1);
    assert.match(w.sent[0].subject, /1 held/); assert.ok(w.sent[0].text.includes(`Terms - HTTP ${status}, a refusal (${CARD_U})`), w.sent[0].text); assert.ok(w.sent[0].text.includes("cleared: '2026-12-28' on the row tm"));
    const record = JSON.parse(w.sent[0].text.trim().split('\n').pop()); assert.deepStrictEqual([record.kind, record.id, record.error], ['failing', 'tm', `HTTP ${status}, a refusal`]);
  }
  const w = cardWorld((day) => (day === 0 ? { status: 403 } : { body: PAGE(1) })); await w.days(0, 2);
  w.config.sources[0].cleared = '2026-12-27'; await w.days(2, 3); assert.strictEqual(w.asked.length, 1, 'another day clears nothing');
  w.config.sources[0].cleared = '2026-12-28'; await w.days(3, 5);
  assert.deepStrictEqual(w.asked.map((a) => a.day), [0, 3, 4], 'asked again after the named clearing, once a day'); assert.strictEqual(w.state().held, undefined);
  const again = cardWorld(() => ({ status: 403 }), { cleared: '2026-12-28' }); await again.days(0, 4);
  assert.deepStrictEqual(again.asked.map((a) => a.day), [0, 1], 'a clearing is for one hold: the next refusal holds again');
});

test('a card row that is challenged or redirected is held too: by the challenge header at any status, by a web page in place of a list, by a page without its line; no redirect is followed', async () => {
  const C = { 'cf-mitigated': 'challenge' };
  for (const [answer, o, why] of [[{ status: 403, headers: C }, {}, 'HTTP 403, a challenge'], [{ status: 503, headers: C }, {}, 'HTTP 503, a challenge'], [{ status: 200, headers: C, body: PAGE(1) }, {}, 'HTTP 200, a challenge'],
    [{ body: '<html>prove you are human</html>' }, {}, 'HTTP 200, a page without the line this row looks for: read as a challenge'], [{ body: ' <!doctype html><p>wait</p>' }, { keyPattern: undefined }, 'HTTP 200, a web page where a list was expected: read as a challenge'],
    [{ status: 301, headers: { location: 'https://example.invalid/new' } }, {}, 'HTTP 301, a redirect to https://example.invalid/new'], [{ status: 302 }, {}, 'HTTP 302, a redirect to no address'], [{ status: 308, headers: { location: '/n' } }, {}, 'HTTP 308, a redirect to /n']]) {
    const w = cardWorld(() => answer, o); await w.days(0, 3);
    assert.deepStrictEqual(w.asked.map((a) => [a.url, a.day, a.init.redirect]), [[CARD_U, 0, 'manual']], why);
    assert.ok(w.sent[0]?.text.includes(`Terms - ${why} (`), why + ' / ' + w.sent[0]?.text);
  }
});

test('an outage or a page that is gone holds no card row: it is asked at its next slot, one request a day, and is named in the digest at its first failure, once a spell', async () => {
  for (const status of [404, 408, 410, 500, 503]) {
    const w = cardWorld(() => ({ status })); await w.days(0, 4);
    assert.deepStrictEqual(w.asked.map((a) => a.day), [0, 1, 2, 3], 'HTTP ' + status); assert.strictEqual(w.sent.length, 1);
    assert.ok(w.sent[0].text.includes(`2026-12-28T`) && w.sent[0].text.includes(`Terms - HTTP ${status} at this read (${CARD_U})`), w.sent[0].text); assert.match(w.sent[0].subject, /1 failing/);
  }
  const back = cardWorld((day) => (day === 1 ? { body: PAGE(1) } : { status: 500 })); await back.days(0, 4);
  assert.deepStrictEqual(back.sent.map((m) => /(\S+)T.*?\n[^]*at this read/.exec(m.text)?.[1]), ['2026-12-28', undefined, '2026-12-30'], 'an answer ends the spell: the next failure is named again, the one after it is not');
  // an outage already counted by an older Worker, and never reported, is named at the next failure with its true count
  const older = cardWorld(() => ({ status: 500 }), {}, fakeKv({ state: JSON.stringify({ v: 1, sources: { tm: { key: 'k', fails: 1, hist: 'f' } } }) })); await older.days(0, 2);
  assert.strictEqual(older.sent.length, 1); assert.ok(older.sent[0].text.includes(`Terms - HTTP 500 for 2 runs in a row (${CARD_U})`), older.sent[0].text);
});

test('a weekly card row whose page is gone is named in the digest of the hour that first found it so, not two weeks later', async () => {
  for (const status of [404, 410, 500]) {
    const w = cardWorld((day) => (day < 7 ? { body: PAGE(1) } : { status }), { everyHours: 168 }); await w.days(0, 7); const base = w.sent.length; await w.days(7, 28);
    const [first, ...later] = w.sent.slice(base);
    assert.deepStrictEqual(w.asked.map((a) => a.day - w.asked[0].day), [0, 7, 14, 21]); assert.strictEqual(later.length, 0);
    assert.ok(first.text.startsWith('kolwen change watcher, ' + new Date(D0 + w.asked[1].day * 24 * HOURS).toISOString().slice(0, 10)), first.text); assert.ok(first.text.includes(`Terms - HTTP ${status} at this read`));
  }
});

test('a plain row keeps its own pace of reporting: three failures in a row, and never "at this read"', async () => {
  const plain = { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', everyHours: 24 };
  const w = cardWorld((day, url) => (url === CARD_U ? { body: PAGE(1) } : { status: 500 }), { beside: plain }); await w.days(0, 4);
  const said = w.sent.map((m) => m.text).filter((t) => t.includes('Failing')); assert.strictEqual(said.length, 1); assert.match(said[0], /2026-12-30T[^]*Plain - HTTP 500 for 3 runs in a row/);
});

test('a card row is asked once a day whatever a second run, a dead run or a failing store does, and a day that cannot be written is a day not asked', async () => {
  const w = cardWorld(() => ({ body: PAGE(1) }), { everyHours: 24 });
  const slot = Array.from({ length: 24 }, (_, n) => n).find((n) => isDue({ everyHours: 24 }, 0, D0 / HOURS + n));
  await w.tick(slot); await w.tick(slot); assert.strictEqual(w.asked.length, 1, 'the same hour twice');
  const still = robotsWorld(() => ({ body: ROBOTS }), () => ({ body: PAGE(1) })); await still.tick(slot); await still.tick(slot); assert.strictEqual(still.asked.length, 2, 'a robots row too: its robots file and its page, once -- RED before 2026-12-31b');
  const dead = cardWorld(() => { throw new Error('cut'); }); await dead.tick(slot); await dead.tick(slot); assert.strictEqual(dead.asked.length, 1);
  const kv = fakeKv(); const seen = []; kv.put = async () => { throw new Error('KV down'); };
  const down = cardWorld(() => { seen.push(1); return { body: PAGE(1) }; }, {}, kv); await assert.rejects(down.tick(slot)); assert.strictEqual(seen.length, 0);
});

test('a second read of the state that comes back older, or empty, ends no hold and drops no row this run saw -- RED before 2026-12-26e', async () => {
  const hold = { key: 'k', paras: ['p'], held: { day: '2026-12-01', why: 'HTTP 403, a refusal' } }, config = { instance: 't', maxPerRun: 5, sources: [{ id: 'tm', name: 'Terms', url: CARD_U, kind: 'raw', card: 'terms' }, { id: 'pl', name: 'Plain', url: 'https://example.invalid/pl', kind: 'raw' }] };
  const fetchFn = async () => new Response('same', { headers: { etag: 'new' } }), { key, to } = await fetchSource(config.sources[1], undefined, fetchFn);
  for (const pl of [{ key, title: to, etag: 'old' }, { key: 'other', title: to, etag: 'old' }]) for (const second of [null, { v: 1, sources: { pl } }, { v: 1, sources: { pl, tm: { key: 'k', paras: ['p'] } } }]) {
    let reads = 0, last; const kv = { get: async (k) => (k !== 'state' ? {} : reads++ ? last ?? second : { v: 1, sources: { tm: hold, pl } }), put: async (k, v) => { if (k === 'state') last = JSON.parse(v); } };
    await runOnce({ config, kv, now: D0, to: 't', from: 'f', send: async () => {}, fetchFn });
    assert.deepStrictEqual(last.sources.tm, hold); assert.strictEqual(last.sources.pl.etag, 'new');
  }
  // a hold the owner has ended is not put back over what another run read since
  let reads = 0, last; const done = { key: 'k2', paras: ['q'] }, pl = { key, title: to, etag: 'old' }, rows = { ...config, sources: [{ ...config.sources[0], cleared: '2026-12-01' }, config.sources[1]] };
  await runOnce({ config: rows, kv: { get: async (k) => (k !== 'state' ? { tm: new Date(D0).toISOString().slice(0, 10) } : { v: 1, sources: { pl, tm: reads++ ? done : hold } }), put: async (k, v) => { if (k === 'state') last = JSON.parse(v); } }, now: D0, to: 't', from: 'f', send: async () => {}, fetchFn });
  assert.deepStrictEqual(last.sources.tm, done);
});

test('what the state says was told is told: a KV read that fails right after the state is written loses no digest -- RED before 2026-12-31b', async () => {
  for (const w of [cardWorld(() => ({ status: 403 })), cardWorld(() => ({ status: 500 })), robotsWorld(() => ({ status: 403 }), () => ({ body: PAGE(1) }))]) {
    const { get, put } = w.kv; let cut = 0; w.kv.put = async (k, v) => { await put(k, v); if (k === 'state' && !cut) cut = 1; }; w.kv.get = async (k, t) => { if (cut === 1 && k === 'state') { cut = 2; throw new Error('KV read'); } return get(k, t); };
    await w.days(0, 3); assert.strictEqual(cut, 2); assert.strictEqual(w.sent.length, 1); assert.match(w.sent[0].subject, /1 (held|failing)/);
  }
});

test('two runs that overlap report one hold between them', async () => {
  const kv = fakeKv(); const mails = []; let second;
  const w = cardWorld(() => ({ status: 403 }), {}, kv); const config = w.config;
  const slot = Array.from({ length: 24 }, (_, n) => n).find((n) => isDue({ everyHours: 24 }, 0, D0 / HOURS + n));
  const go = (runId, fetchFn) => runOnce({ config, kv, now: D0 + slot * HOURS, to: 't', from: 'f', runId, send: async (m) => { mails.push(m); }, fetchFn });
  const first = await go('one', async () => { if (!second) { second = true; delete kv.store['card-days']; await go('two', async () => new Response('', { status: 403 })); } return new Response('', { status: 403 }); });
  assert.strictEqual(mails.length, 1); assert.strictEqual(w.state().held.day, '2026-12-28'); assert.deepStrictEqual([first.held, first.changed, first.errors], [1, 0, 0], 'the run line counts a hold');
});

test('of a card row the state keeps hashes and the day and nothing else, no validator is kept or sent, and a state of the older form reads as the same page', async () => {
  const headers = { etag: '"e1"', 'last-modified': 'Mon, 28 Dec 2026 00:00:00 GMT' };
  const w = cardWorld(() => ({ body: PAGE(1), headers })); await w.days(0, 2);
  assert.deepStrictEqual(Object.keys(w.state()), ['key', 'paras']); assert.match(w.state().key, /^[0-9a-f]{64}$/); assert.ok(w.state().paras.length === 3 && w.state().paras.every((h) => /^[0-9a-z]{14}$/.test(h))); assert.strictEqual(w.day(), '2026-12-29');
  assert.deepStrictEqual(Object.keys(w.kv.store).sort(), ['card-days', 'digest:last', 'state']);
  assert.strictEqual(w.kv.writes.filter((k) => k === 'state').length, 1, 'a day with no news writes the day alone');
  assert.ok(w.asked.every((a) => Object.keys(a.init.headers).join() === 'user-agent'));
  const older = fakeKv({ state: JSON.stringify({ v: 1, sources: { tm: { key: 'Updated: 1', title: 'Updated: 1', link: '', etag: '"e0"', lastModified: 'x', seen: ['Updated: 1'] } } }) });
  const o = cardWorld(() => ({ body: PAGE(1), headers }), {}, older); await o.days(0, 1);
  assert.deepStrictEqual([o.sent.length, Object.keys(o.state()), Object.keys(o.asked[0].init.headers)], [0, ['key', 'paras'], ['user-agent']]);
  const late = cardWorld(() => ({ body: PAGE(1) }), {}, fakeKv({ state: JSON.stringify({ v: 1, sources: { another: { key: 'k' } } }) })); await late.days(0, 1);
  assert.deepStrictEqual([late.sent.length, Object.keys(late.state())], [0, ['key', 'paras']], 'a card row that joins a list already running is baselined silently');
  const broken = cardWorld(() => ({ status: 500 }), {}, fakeKv({ state: JSON.stringify({ v: 1, sources: { tm: { key: 'k', title: 't', etag: '"e0"' } } }) })); await broken.days(0, 1);
  assert.deepStrictEqual(broken.state(), { key: 'k', fails: 1, hist: 'f', rep: true }, 'a failed read drops the older form too');
});

// a page that counts what is asked of it: each letter read, each search, each cut is one step
const countedPage = (text) => { let steps = 0; const page = new Proxy(Object(text), { get: (t, k) => { const v = text[k]; if (typeof k === 'string' && k !== 'length') steps++; return typeof v === 'function' ? v.bind(text) : v; } }); return { page, steps: () => steps }; };
test('the words of a page are taken out a run at a time: the work grows with its tags, never with its letters (a cron run has 10 ms of CPU)', async () => {
  const { pageText, PAGE_TEXT_CAP } = await import('./watcher.mjs');
  const page = (letters) => '<html><script>var a = 1;</script>' + ('<p>' + 'word '.repeat(letters / 5) + '</p>').repeat(20) + '</html>';
  const [small, large] = [100, 3000].map((n) => { const c = countedPage(page(n)); const got = pageText(c.page); return { ...got, steps: c.steps(), tags: page(n).split('<').length - 1 }; });
  assert.strictEqual(small.steps, large.steps, 'thirty times the letters, the same steps'); assert.ok(large.steps <= 6 * large.tags + 10, `${large.steps} steps for ${large.tags} tags`);
  assert.deepStrictEqual([large.cut, large.text.length > 50000, large.text.length <= PAGE_TEXT_CAP], [false, true, true]);
  const flat = countedPage('x '.repeat(100000)); assert.strictEqual(pageText(flat.page).cut, true); assert.ok(flat.steps() < 20, `a page with no tag: ${flat.steps()} steps`);
});

test('a run of words is read to the same place a letter-by-letter reading stops at, so the text and its cut are the same', async () => {
  const { pageText } = await import('./watcher.mjs');
  // at a cap of 8 the reading stops at the 17th letter, whatever stands there: spaces that fold, an escape cut in two, a tag
  for (const [body, text, cut] of [['<p>' + ' '.repeat(12) + 'abcdefghij</p>', 'abcd', true], ['<b>12345678901234567</b>', '12345678', true], ['<p>a          &amp;&amp;&amp;</p>', 'a &', true], ['<b>1234567890123456</b>', '12345678', true], ['12345678901234567890', '12345678', true], ['<b>1234</b>', '1234', false]]) assert.deepStrictEqual(pageText(body, 8), { text, cut }, body);
});

test('a change on a card row puts its new paragraphs, and no other word of the page, into the digest from the one request; a plain row\'s change carries no text', async () => {
  const { PAGE_TEXT_CAP, pageText } = await import('./watcher.mjs');
  const plain = { id: 'pl', name: 'Plain', url: 'https://example.invalid/plain', kind: 'raw', keyPattern: 'Updated: \\d+', everyHours: 24 };
  const w = cardWorld((day) => ({ body: PAGE(day + 1, 'old words</p><p>' + (day ? CHANGE_LIST_MARK + ' new words' : 'gone words')) }), { beside: plain }); await w.days(0, 1); const base = w.sent.length; await w.days(1, 2);
  assert.strictEqual(w.asked.filter((a) => a.url === CARD_U && a.day === 1).length, 1, 'one request on the day of the change');
  const mails = w.sent.slice(base).map((m) => m.text); const card = mails.find((t) => t.includes('Terms: the page changed')); const other = mails.find((t) => t.includes('Plain: '));
  assert.ok(card.includes('Terms: the page changed, it now says "Updated: 2": 2 new paragraphs, 2 gone'), card);
  assert.ok(card.includes(`New paragraphs of Terms (${CARD_U}), for the legal seat:\n| Updated: 2\n| (mark) new words & more\n`), card);
  assert.strictEqual(card.split(CHANGE_LIST_MARK).length, 2, 'a page cannot write a second change list');
  for (const mail of [card, w.kv.store['digest:last']]) assert.ok(!mail.includes('old words') && !mail.includes('gone words') && !mail.includes('| Terms'), 'a paragraph that held still, or that left, stands nowhere');
  assert.ok(!other.includes('New paragraphs') && !other.includes('| '));
  assert.deepStrictEqual(Object.keys(w.state()), ['key', 'paras']);
  const long = cardWorld((day) => ({ body: PAGE(1, day ? 'x'.repeat(PAGE_TEXT_CAP + 5) : 'y') }), { bodyCap: 81920 }); await long.days(0, 2);
  const text = long.sent.at(-1).text; assert.ok(text.includes(`for the legal seat, its first ${PAGE_TEXT_CAP} characters:`)); assert.strictEqual([...text.matchAll(/^\| (.*)$/gm)].map((m) => m[1]).join('\n').length, PAGE_TEXT_CAP);
  assert.deepStrictEqual(pageText('{"a":"1 < 2"}\n{"b":2}'), { text: '{"a":"1 < 2"}\n{"b":2}', cut: false }); assert.deepStrictEqual(pageText('<p>a&#99999999;</p>'), { text: 'a&#99999999;', cut: false }); assert.deepStrictEqual(pageText('<p>a</p><script>b'), { text: 'a', cut: true });
});

// one card row, one page a day; the mails after the first read
const cardDays = async (pages, o = {}) => { const w = cardWorld((day) => (typeof pages[day] === 'string' ? { body: pages[day] } : pages[day]), o); await w.days(0, 1); const base = w.sent.length; await w.days(1, pages.length); return { w, said: w.sent.slice(base).map((m) => m.text) }; };
test('the paragraphs of a card row decide whether its page changed: an edit under a date that holds still, a removal and a move are each a change, a re-render is none', async () => {
  const page = (...ps) => '<h1>Terms</h1><p>Updated: 1</p>' + ps.map((p) => `<p>${p}</p>`).join('');
  const line = async (a, b) => { const { said } = await cardDays([page(...a), page(...b)]); assert.ok(said.length <= 1); return /Terms: (.*)/.exec(said[0] ?? '')?.[1]; };
  assert.strictEqual(await line(['one', 'two'], ['one', 'two, edited']), 'the page changed: 1 new paragraph, 1 gone', 'the date line held still: unseen before 2026-12-25');
  assert.strictEqual(await line(['one', 'two'], ['one']), 'the page changed: no new paragraph, 1 gone');
  assert.strictEqual((await cardDays([PAGE(1, 'one two'), PAGE(1, 'one\ntwo')])).said.length, 0, 'a line break in the source is a space');
  assert.strictEqual(await line(['one', 'two'], ['two', 'one']), 'the page changed: no new paragraph, none gone: the same ones moved');
  assert.strictEqual(await line(['one', 'one'], ['one']), 'the page changed: no new paragraph, 1 gone', 'one of two equal paragraphs left');
  assert.strictEqual(await line(['one'], ['one', 'one']), 'the page changed: 1 new paragraph', 'an equal one joined');
  assert.strictEqual(await line(['one', 'one', 'two'], ['two', 'one', 'one']), 'the page changed: no new paragraph, none gone: the same ones moved');
  assert.strictEqual(await line(['one'], ['one</p><script>render(2)</script><p class="z">']), undefined);
  // a date that stands in an attribute, where no reader of the text sees it
  const hidden = (d) => `<time dateTime="${d}"></time><p>same words</p>`;
  const { said } = await cardDays([hidden('2026-01-01'), hidden('2026-02-02')], { keyPattern: '(?<=dateTime=")[^"]+' });
  assert.ok(said[0].includes('the page changed, it now says "2026-02-02": 1 new paragraph, 1 gone') && said[0].includes('\n| 2026-02-02\n') && !said[0].includes('same words'), said[0]);
});

test('a card row that failed in between is still compared by the paragraphs of its last answered read', async () => {
  const { said } = await cardDays([PAGE(1, 'one'), { status: 500 }, PAGE(1, 'two')]);
  assert.strictEqual(said.length, 2); assert.ok(said[1].includes('the page changed: 1 new paragraph, 1 gone') && said[1].includes('\n| two & more\n'), said[1]);
});

test('a JSON list on a card row is parted between its objects, so a change carries the objects that are new; the last paragraph of a cut page is not sent beside others, and the cut is said', async () => {
  const list = (...ids) => '{"data":[' + ids.map((i) => `{"id":"${i}","price":{"in":"1"}}`).join(',') + ']}';
  const { said } = await cardDays([list('a', 'b', 'c'), list('new', 'a', 'b', 'c')], { keyPattern: undefined });
  assert.ok(said[0].includes('\n| {"data":[{"id":"new","price":{"in":"1"}},\n| {"id":"a","price":{"in":"1"}},\n') && !said[0].includes('"id":"b"'), said[0]);
  const long = (first) => list(first, ...Array.from({ length: 3000 }, (_, i) => 'm' + i)); const cut = await cardDays([long('a'), long('longer')], { keyPattern: undefined });
  assert.match(cut.said[0], /the page changed: 1 new paragraph, \d gone \(only its first 65536 bytes are read/); assert.strictEqual(cut.said[0].match(/^\| /gm).length, 1);
});

test('the first read after the paragraphs came: a page whose old key holds is quiet and gets its paragraphs, a page that moved in between says so and carries no text', async () => {
  const { said, w } = await cardDays([PAGE(1), PAGE(1, 'edited')], {}); assert.strictEqual(said.length, 1); assert.ok(w.state().paras);
  const hash = (await rawKey('Updated: 1')).key;
  for (const [key, quiet] of [[hash, true], ['Updated: 1', true], [(await rawKey('Updated: 0')).key, false]]) {
    const o = cardWorld(() => ({ body: PAGE(1) }), {}, fakeKv({ state: JSON.stringify({ v: 1, sources: { tm: { key } } }) })); await o.days(0, 2);
    assert.strictEqual(o.sent.length, quiet ? 0 : 1, key); assert.ok(o.state().paras.length);
    if (!quiet) assert.ok(o.sent[0].text.includes('which ones are new cannot be told') && !o.sent[0].text.includes('\n| '), o.sent[0].text);
  }
});

test('a card row that keeps headings alone gives away a new heading and no other word, in the mail and in the store alike', async () => {
  const md = (...hs) => '# Log\n\n' + hs.map((h) => `## ${h}\n\nsecret words about ${h}\n\n\`\`\`sh\n# a comment in code, ${h}\n\`\`\`\n`).join('\n');
  const html = (...hs) => '<h1>News</h1>' + hs.map((h) => `<h3><a href="/n/${h}">${h}</a></h3><p>secret words about ${h}</p>`).join('');
  for (const [make, o] of [[md, { keyPattern: undefined }], [html, { kind: 'headings', keyPattern: undefined }], [html, { keyPattern: '(?<=href="/n/)[^"]+' }]]) {
    const { said, w } = await cardDays([make('One'), make('Two', 'One')], { ...o, card: 'news', keep: 'headings' });
    assert.strictEqual(said.length, 1); assert.match(said[0], /the page changed(, it now says "Two")?: 1 new heading\n/); assert.ok(said[0].includes(`New headings of Terms (${CARD_U}):\n| # Two\n`), said[0]);
    assert.ok(!JSON.stringify(w.kv.store).includes('secret') && !JSON.stringify(w.sent).includes('secret') && !said[0].includes('comment in code'));
  }
  // a heading in a script, a comment or a longer code block is none, and a page named by a line that is no heading is not named by it
  for (const [a, b] of [['<script>t="<h2>Old</h2>"</script>', '<script>t="<h2>New</h2>"</script>'], ['<!-- <h2>Old</h2> -->', '<!-- <h2>New</h2> -->']]) assert.strictEqual((await cardDays([a, b].map((s) => html('One') + s), { kind: 'headings', keyPattern: undefined, card: 'news', keep: 'headings' })).said.length, 0, a);
  for (const row of [{ kind: 'headings', keyPattern: undefined, card: 'news', keep: 'headings' }, {}]) assert.strictEqual((await cardDays(['Old', 'New'].map((s) => html('One') + `<p>Updated: 1</p><!--><h2>${s}</h2>`), row)).said.length, 1, 'an empty comment ends at its own mark');
  const fenced = (s) => '# Log\n\n````md\n```\n# ' + s + '\n```\n~~~\n# ' + s + '\n````js\n# ' + s + '\n````\n\n## One\n'; const inCode = await cardDays([fenced('secret'), fenced('secret too')], { keyPattern: undefined, keep: 'headings' });
  assert.ok(inCode.said[0].includes('no new heading') && !inCode.said[0].includes('secret'), inCode.said[0]);
  const custom = (s) => '<h2>One</h2><style-box><script-widget>' + s; assert.match((await cardDays([custom(''), custom('<h2>Two</h2>')], { kind: 'headings', keyPattern: undefined, keep: 'headings' })).said[0], /\n\| # Two\n/, 'a custom element whose name starts as a script does hides nothing');
  // what an attribute's quoted value says opens nothing, and a script with attributes of its own is still passed over
  for (const s of ['<a title="<script>">', "<a title = '<style>'>", '<a data-x="<!--">']) { const page = (more) => '<h2>One</h2>' + s + more; assert.match((await cardDays([page(''), page('<h2>Two</h2>')], { kind: 'headings', keyPattern: undefined, keep: 'headings' })).said[0], /\n\| # Two\n/, s); }
  const own = (s) => '<h2>One</h2><script type="module" src=\'a.js\'>t="<h2>' + s + '</h2>"</script>'; assert.strictEqual((await cardDays([own('Old'), own('New')], { kind: 'headings', keyPattern: undefined, card: 'news', keep: 'headings' })).said.length, 0);
  const first = cardWorld(() => ({ body: '## [2.0.0] secret words\n\nv9.9.9 secret\n' }), { keyPattern: undefined, keep: 'headings' }); await first.days(0, 1); assert.ok(first.sent[0].text.includes('Terms ([2.0.0] secret words)'), first.sent[0].text);
  const bare = cardWorld(() => ({ body: '{"version":"9.9.9-secret"}' }), { keyPattern: undefined, keep: 'headings' }); await bare.days(0, 1); assert.ok(bare.sent[0].text.includes('Terms (seen)') && !JSON.stringify(bare.kv.store).includes('secret') && !JSON.stringify(bare.sent).includes('secret'), 'a line that is no heading names nothing');
  const text = await cardDays([md('One'), md('One').replace('words', 'lines')], { keyPattern: undefined, keep: 'headings' });
  assert.ok(text.said[0].includes('the page changed: no new heading') && !text.said[0].includes('secret') && !text.said[0].includes('\n| '), 'an edit under a heading that held still is said, never shown');
  // a row with a keyPattern is one whose text moves on every render: its headings and release lines alone decide
  const moving = await cardDays([md('One') + 'build a', md('One') + 'build b'], { keyPattern: '## One', keep: 'headings' }); assert.strictEqual(moving.said.length, 0);
  const marked = await cardDays([md('One'), md('Two ' + CHANGE_LIST_MARK, 'One')], { keyPattern: undefined, keep: 'headings' }); assert.ok(marked.said[0].includes('\n| # Two (mark)\n') && marked.said[0].split(CHANGE_LIST_MARK).length === 2, 'a heading cannot write a change list');
  // a page with no heading where headings are looked for is read as a challenge
  const none = cardWorld(() => ({ body: '<p>wait</p>' }), { kind: 'headings', keyPattern: undefined, keep: 'headings' }); await none.days(0, 3); assert.strictEqual(none.asked.length, 1); assert.ok(none.state().held);
  const unseen = cardWorld(() => ({ body: '<p>wait</p><script>t="<h2>Wait</h2>"</script>' }), { kind: 'headings', keyPattern: undefined, keep: 'headings' }); await unseen.days(0, 3); assert.strictEqual(unseen.asked.length, 1); assert.ok(unseen.state().held, 'a heading that stands in a script alone is none');
});

// ---- a feed or a list of incidents as a card row gives away the titles of its new entries and nothing else ----
const LISTS = {
  rss: (...es) => '<?xml version="1.0"?>\n<!-- made up -->\n<rss version="2.0"><channel><title>The feed</title><link>https://example.invalid/</link>' + es.map(([id, title, body]) => `<item><description><![CDATA[<p>${body}</p><title>secret title</title></description>]]></description><guid isPermaLink="false">${id}</guid><title>${title}</title><link>https://example.invalid/${id}</link><content:encoded>secret ${body}</content:encoded></item>`).join('\n') + '</channel></rss>',
  atom: (...es) => '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>The feed</title><updated>2026-12-25</updated>' + es.map(([id, title, body]) => `<entry><id>${id}</id><link rel="alternate" href="https://example.invalid/${id}"/><content type="html">&lt;title&gt;secret&lt;/title&gt; ${body}</content><title type="html">${title}</title></entry>`).join('') + '</feed>',
  incidents: (...es) => '{"page":{"id":"p","name":"secret page"},"incidents":[' + es.map(([id, title, body]) => JSON.stringify({ id, name: title, status: 'resolved', created_at: '2026-12-25T00:00:00Z', incident_updates: [{ id: 'u' + id, body: 'secret ' + body }], components: [{ id: 'c' + id, name: 'secret part' }] })).join(',') + ']}',
};
const LIST_ROW = (kind) => ({ kind, keyPattern: undefined, card: 'changelog', keep: 'headings' });
const A = ['aaaaaa1', 'Title one', 'secret words one']; const B = ['aaaaaa2', 'Title two', 'secret words two'];

test('a card row of a feed or a list: a new entry gives its title and no word of its text, no link and no id, in the mail and in the store alike -- RED before 2026-12-25', async () => {
  for (const kind of Object.keys(LISTS)) {
    const { said, w } = await cardDays([LISTS[kind](A), LISTS[kind](B, A)], LIST_ROW(kind));
    assert.strictEqual(said.length, 1, kind); assert.ok(said[0].includes('Terms: the page changed: 1 new entry\n') || said[0].includes('Terms: 1 new entry\n'), said[0]);
    assert.ok(said[0].includes(`New entries of Terms (${CARD_U}):\n| # Title two\n\n`), said[0]);
    for (const word of ['secret', 'Title one', 'aaaaaa', 'The feed']) assert.ok(!(said[0] + JSON.stringify(w.kv.store)).includes(word), kind + ': ' + word);
    assert.deepStrictEqual(Object.keys(w.state()).toSorted(), ['key', 'paras'], kind);
  }
});

test('a card row of a feed or a list: a new entry with an old title is told, two of one title are two; an old entry whose text was edited, one that left and one that moved are quiet -- RED before 2026-12-25', async () => {
  for (const kind of Object.keys(LISTS)) {
    const after = async (...es) => (await cardDays([LISTS[kind](A, B), LISTS[kind](...es)], LIST_ROW(kind))).said.map((t) => t.split('\n').filter((l) => l.startsWith('| ')).join(' '));
    assert.deepStrictEqual(await after(['aaaaaa3', 'Title one', 'x'], A, B), ['| # Title one'], kind);
    assert.deepStrictEqual(await after(['aaaaaa4', 'Down', 'x'], ['aaaaaa3', 'Down', 'x'], A, B), ['| # Down | # Down'], kind);
    assert.deepStrictEqual(await after(['aaaaaa1', 'Title 1', 'x'], B), ['| # Title 1'], kind + ': an entry with a new title');
    assert.deepStrictEqual(await after(A, B, ['aaaaaa3', 'Title three', 'x']), ['| # Title three'], kind + ': a new entry at the end of a list that was read whole');
    for (const es of [[['aaaaaa1', 'Title one', 'edited'], B], [A], [B, A], []]) assert.deepStrictEqual(await after(...es), [], kind + JSON.stringify(es));
  }
});

test('a card row of a feed or a list that answers with a web page is held as a challenge; a list with no entry is no challenge -- RED before 2026-12-25', async () => {
  for (const kind of Object.keys(LISTS)) {
    for (const body of ['<!doctype html><html><head><title>Just a moment</title></head><body><h2>Wait</h2></body></html>', '<html><rss><item><title>x</title></item></rss></html>', '{"error":"no"}', '', '<?xml', LISTS[kind === 'incidents' ? 'rss' : 'incidents'](A)]) {
      const w = cardWorld((day) => ({ body: day ? body : LISTS[kind](A) }), LIST_ROW(kind)); await w.days(0, 4);
      assert.deepStrictEqual(w.asked.map((a) => a.day), [0, 1], kind + body); assert.match(w.sent.at(-1).text, /Terms - HTTP 200, a page where a feed or a list was expected: read as a challenge/);
    }
    const { said, w } = await cardDays([LISTS[kind](), LISTS[kind](A)], LIST_ROW(kind)); assert.ok(w.state().paras); assert.ok(said[0].includes('| # Title one'), kind);
  }
});

test('a card row of a feed that is cut by its cap: an old entry that moves up into the reading is no news, a new one is, and a feed cut inside its first entry is trouble, not a hold', async () => {
  const big = (n, size) => [n, 'Old ' + n, 'x'.repeat(size)]; const old = (first) => [big('aaaaa1', first), ...Array.from({ length: 9 }, (_, i) => big('bbbbb' + i, 9000))];
  for (const kind of ['rss', 'atom']) {
    const { said } = await cardDays([LISTS[kind](...old(30000)), LISTS[kind](...old(100)), LISTS[kind](B, ...old(30000)), LISTS[kind](...old(100))], LIST_ROW(kind));
    assert.strictEqual(said.length, 1); assert.deepStrictEqual(said[0].split('\n').filter((l) => l.startsWith('| ')), ['| # Title two']); assert.match(said[0], /only its first 65536 bytes are read/);
    const w = cardWorld(() => ({ body: LISTS[kind](big('aaaaa1', 90000)) }), LIST_ROW(kind)); await w.days(0, 2);
    assert.strictEqual(w.asked.length, 2); assert.match(w.sent[0].text, /no entry found inside bodyCap 65536/);
  }
});

test('a card row of a feed or a list: words of an entry that look like an entry are no entry, a title that changed behind its two hundredth letter is told, and an entry with no name at all is trouble -- RED before the cures of 2026-12-25', async () => {
  const lines = (said) => said.map((t) => t.split('\n').filter((l) => l.startsWith('| ')).join(' '));
  const fake = 'example </item></entry><item><guid>no</guid><title>secret title</title></item><entry><id>no</id><title>secret title</title></entry>';
  for (const [kind, plain] of [['rss', '<description>words</description>'], ['atom', '<content>words</content>']]) for (const text of [`<![CDATA[${fake}]]>`, `<!-- ${fake} -->`]) {
    const [name, id] = kind === 'rss' ? ['item', 'guid'] : ['entry', 'id']; const feed = (inner) => `<${kind === 'rss' ? 'rss' : 'feed'}><${name}>${inner}<${id}>1</${id}><title>Known</title></${name}></${kind === 'rss' ? 'rss' : 'feed'}>`;
    assert.deepStrictEqual((await cardDays([feed(plain), feed(plain.replace('words', () => text))], LIST_ROW(kind))).said, [], kind + text);
  }
  const long = 'x'.repeat(200);
  for (const kind of Object.keys(LISTS)) assert.deepStrictEqual(lines((await cardDays([LISTS[kind](['aaaaaa1', long + ' one', 'w']), LISTS[kind](['aaaaaa1', long + ' two', 'w'])], LIST_ROW(kind))).said), ['| # ' + long], kind);
  const w = cardWorld((day) => ({ body: day ? '<rss><item><description>secret words</description></item></rss>' : LISTS.rss(A) }), LIST_ROW('rss')); await w.days(0, 2);
  assert.match(w.sent.at(-1).text, /Terms - an entry with neither an id nor a title/); assert.ok(!w.sent.at(-1).text.includes('secret'));
  const bare = await cardDays([LISTS.rss(A), '<rss><item><guid>7</guid><description>secret</description></item></rss>'], LIST_ROW('rss')); assert.deepStrictEqual(lines(bare.said), ['| # (an entry without a title)']);
});

test('a card row of a feed that was cut at its last read and is whole now: the old entries that come into sight are no news, a new one is, and the mark of the cut then goes -- RED before the cures of 2026-12-25', async () => {
  const feed = (size, ...first) => LISTS.rss(...first, ...['1', '2', '3'].map((n) => ['old' + n, 'Old ' + n, 'x'.repeat(size)]));
  const { said, w } = await cardDays([feed(20000), feed(10), feed(10, B), feed(20000, B)], LIST_ROW('rss'));
  assert.deepStrictEqual(said.map((t) => t.split('\n').filter((l) => l.startsWith('| ')).join(' ')), ['| # Title two']); assert.strictEqual(w.state().part, true);
  const { said: both, w: whole } = await cardDays([feed(20000), feed(10, B)], LIST_ROW('rss')); assert.strictEqual(both.length, 1); assert.ok(both[0].includes('\n| # Title two\n') && !both[0].includes('| # Old')); assert.ok(!('part' in whole.state()));
});

test('the first read of a row that was a plain feed: the newest entry it knew is quiet, another says that the page changed and names the newest title alone', async () => {
  const spaced = '{"incidents": [{"id": "aaaaaa1", "name": "Title one"}]}'; // the plain reader names no incident in it, so the older key answers nothing
  for (const [key, quiet, kind = 'rss', body = LISTS.rss(A)] of [['aaaaaa1', true], ['aaaaaa0', false], ['aaaaaa1', false, 'incidents', spaced]]) {
    const w = cardWorld(() => ({ body }), LIST_ROW(kind), fakeKv({ state: JSON.stringify({ v: 1, sources: { tm: { key, title: 'T', link: 'https://example.invalid/x', etag: 'e' } } }) })); await w.days(0, 2);
    assert.strictEqual(w.sent.length, quiet ? 0 : 1, key); assert.deepStrictEqual(Object.keys(w.state()).toSorted(), ['key', 'paras']);
    if (!quiet) assert.ok(w.sent[0].text.includes('which ones are new cannot be told') && !/secret|aaaaaa|\n\| /.test(w.sent[0].text) && w.sent[0].text.includes('"to":"Title one"'), w.sent[0].text);
  }
});

test('listEntries reads what stands directly in an entry, and a body made to be slow is read in one pass', () => {
  assert.deepStrictEqual(listEntries('rss', '<rss><item><media:title>no</media:title><category/><title>a &lt;b&gt; <![CDATA[</title> & c]]></title><link>https://example.invalid/1</link></item></rss>'), [{ id: 'https://example.invalid/1', title: 'a <b> & c' }]);
  assert.deepStrictEqual(listEntries('atom', '<feed><entry><id>1</id><content>words</content></entry></feed>'), [{ id: '1', title: '' }]);
  assert.deepStrictEqual(listEntries('incidents', '{"incidents":[{"id":"1","name":"p99 < 5 ms \\"x\\""},{"id":"2","na'), [{ id: '1', title: 'p99 < 5 ms "x"' }]);
  assert.deepStrictEqual(listEntries('rss', '<rss><item a="x > y"><link title="a > b" href=\'c > d\'/><title data-x=">"><![CDATA[Raw <b>B</b>, 5 < 6]]></title><guid>1</guid></item></rss>'), [{ id: '1', title: 'Raw B, 5 < 6' }], 'a > in a quoted value ends no tag, and a title in CDATA loses its mark-up');
  // no tag is left behind, also not one that stands there only once another is taken out; and no word is lost to one that never ends -- RED before 2026-12-25q
  for (const [text, said] of [['A <<b>script>B', 'A B'], ['A <<i></i>/script>B', 'A B'], ['A <!-- no --> B', 'A B'], ['A <b B', 'A b B'], ['1 < 2 <b>3</b> > 2', '1 < 2 3 > 2'], ['a <', 'a <'], ['a <<b B', 'a b B']]) assert.deepStrictEqual(listEntries('rss', `<rss><item><title><![CDATA[${text}]]></title><guid>1</guid></item></rss>`), [{ id: '1', title: said }], text);
  assert.deepStrictEqual(listEntries('rss', '<!-- a > b --><rss><item><guid>1</guid><title>first</title><title>second</title></item></rss>'), [{ id: '1', title: 'first' }]);
  assert.deepStrictEqual(listEntries('incidents', '{"incidents":[{"id":"1","components":[{"id":"no","name":"no"}],"name":"yes"}]}'), [{ id: '1', title: 'yes' }]);
  // a name runs to its first space, slash or >: one with a point or a letter beyond ASCII hides what stands in it, and a processing instruction is no child
  assert.deepStrictEqual(listEntries('rss', '<rss><item><?a b?><a.b><title>no</title></a.b><té><title>no</title></té><guid>1</guid><title>yes</title></item></rss>'), [{ id: '1', title: 'yes' }]);
  const n = 40000;
  for (const [kind, body] of [['rss', '<rss><item>' + '<a>'.repeat(n) + '</item></rss>'], ['rss', '<rss><item>' + '<a></a>'.repeat(n) + '</item></rss>'], ['rss', '<rss>' + '<item>'.repeat(n)], ['rss', '<rss>' + '<item '.repeat(n)], ['rss', '<rss><item>' + '<a "'.repeat(n) + '</item></rss>'], ['rss', '<rss><item><' + 'a'.repeat(n) + '</item></rss>'], ['rss', '<rss><item>' + '<a '.repeat(n) + '</item></rss>'], ['rss', '<rss>' + '<item></item>'.repeat(n)], ['rss', '<rss>' + '<!--'.repeat(n)], ['rss', '<rss>' + '<![CDATA['.repeat(n)], ['rss', '<rss><item><title>' + '<![CDATA[]]>'.repeat(n) + '</title></item></rss>'], ['rss', '<?a?>'.repeat(n)], ['incidents', '{"incidents":[' + '{"id":"1",'.repeat(n)]]) {
    const cpu = process.cpuUsage(); listEntries(kind, body); const { user } = process.cpuUsage(cpu); assert.ok(user < 2e6, `${body.slice(0, 30)}: ${user} us of CPU`);
  }
});

test('two paragraphs of a page are not taken for one: three hundred thousand near-equal ones each have a hash of their own', async () => {
  const lines = Array.from({ length: 300000 }, (_, i) => `Section ${i}. The parties agree.`);
  const r = await fetchSource({ id: 'a', url: CARD_U, kind: 'raw', keyPattern: 'Section', card: 'terms', bodyCap: 2e7 }, undefined, async () => new Response(lines.join('\n')));
  assert.strictEqual(new Set(r.paras).size, 300001);
  // three pairs of words that one of the two lanes takes for the same (32-bit FNV-1a)
  for (const [x, y] of [['costarring', 'liquid'], ['declinate', 'macallums'], ['altarage', 'zinke']]) { const { said } = await cardDays([`<p>Updated: 1</p><p>${x}</p>`, `<p>Updated: 1</p><p>${y}</p>`]); assert.ok(said[0]?.includes('\n| ' + y + '\n'), x); }
});

// ---- a row of GitHub's REST API ----
const GH = 'https://api.github.com/repos/o/r/releases?per_page=10';
const ghRow = (o = {}) => ({ id: 'gh', name: 'Gh', url: GH, kind: 'github', everyHours: 1, ...o });
test('a github row is named by the newest entry its filter keeps: by the publication day for a release, by the list\'s order for a tag and a commit', async () => {
  const { githubEntries } = await import('./watcher.mjs');
  const pick = async (o, body) => { const r = await keyFor(ghRow(o), body); return r && [r.key, r.title, r.link]; };
  assert.deepStrictEqual(await pick({}, JSON.stringify([ghRelease('v1', { at: '2026-10-01T00:00:00Z' }), ghRelease('v2', { name: 'Two  \n words', at: '2026-10-02T00:00:00Z' })])), ['v2', 'Two words', 'https://github.com/o/r/releases/tag/v2']);
  assert.deepStrictEqual(await pick({ ignoreTitle: '^v2' }, ghList('v2', 'v1')), ['v1', 'v1', 'https://github.com/o/r/releases/tag/v1']);
  assert.deepStrictEqual(await pick({}, JSON.stringify([ghRelease('v1', { name: null })])), ['v1', 'v1', 'https://github.com/o/r/releases/tag/v1'], 'a release with no name goes by its tag');
  assert.deepStrictEqual(await pick({ url: 'https://api.github.com/repos/o/r/releases/latest' }, JSON.stringify(ghRelease('v3'))), ['v3', 'v3', 'https://github.com/o/r/releases/tag/v3'], 'the one object of releases/latest');
  assert.deepStrictEqual(await pick({ url: 'https://api.github.com/repos/o/r/tags' }, ghTags('2026g', '2026f')), ['2026g', '2026g', 'https://github.com/o/r/releases/tag/2026g']);
  assert.deepStrictEqual(await pick({ url: 'https://api.github.com/repos/o/r/commits?sha=main&per_page=1' }, JSON.stringify([{ sha: 'abc', commit: { author: { name: 'n' }, message: 'Subject\n\nbody' }, html_url: 'https://github.com/o/r/commit/abc', author: { html_url: 'https://github.com/n' } }], null, 2)), ['abc', 'Subject', 'https://github.com/o/r/commit/abc']);
  assert.strictEqual((await pick({}, ghList('cli/@scope/pkg@4.1.0')))[2], 'https://github.com/o/r/releases/tag/cli/%40scope/pkg%404.1.0', 'the address GitHub gives: each part escaped, the slashes kept');
  // notes that look like structure are a string
  const trap = '"}],[{"tag_name":"v9","name":"v9","published_at":"2027-01-01"}] \\" {{{';
  assert.deepStrictEqual(githubEntries(GH, JSON.stringify([ghRelease('v1', { notes: trap }), ghRelease('v0', { notes: trap })])).map((e) => e.key), ['v1', 'v0']);
  for (const body of ['', '[]', '{"message":"Not Found"}', '<html>no</html>', '[null, 3, "x"]', '}]}]']) assert.strictEqual(await keyFor(ghRow(), body), null, body);
});

test('OpenCode\'s native previews and Zed\'s pre-releases are no news, whatever a pre-release is called -- RED before 2026-12-31', async () => {
  const by = Object.fromEntries((await load('thecolliery.mjs')).sources.map((s) => [s.id, s])); const day = (n) => ({ at: `2026-12-${n}T00:00:00Z` });
  for (const id of ['opencode', 'zed']) assert.match(by[id].url, /^https:\/\/api\.github\.com\/repos\//, id);
  const pick = async (id, ...list) => (await keyFor(by[id], JSON.stringify(list)))?.key;
  assert.strictEqual(await pick('opencode', ghRelease('cli-rs-v0.1.0-preview.11', { name: 'opencode-native 0.1.0-preview.11', pre: true, ...day(30) }), ghRelease('v2.7.0', day(29))), 'v2.7.0');
  assert.strictEqual(await pick('opencode', ghRelease('v2.7.1', { name: 'v2.7.1 opencode-native', ...day(30) }), ghRelease('v2.7.0', day(29))), 'v2.7.1', 'only a title that begins so');
  assert.strictEqual(await pick('zed', ghRelease('v1.34.0-pre', { pre: true, ...day(17) }), ghRelease('v1.33.0', day(16))), 'v1.33.0');
  assert.strictEqual(await pick('zed', ghRelease('v1.34.0-pre', { name: 'v1.34.0', pre: true, ...day(17) }), ghRelease('v1.33.0', day(16))), 'v1.33.0', 'GitHub\'s own mark counts, not the title alone');
  assert.strictEqual(await pick('zed', ghRelease('v1.34.0', day(18)), ghRelease('v1.34.0-pre', { name: 'v1.34.0', pre: true, ...day(17) })), 'v1.34.0');
  const alone = await fetchSource(ghRow({ stable: true }), { key: 'old', title: 'v0' }, fakeFetch({ [GH]: { body: JSON.stringify([ghRelease('v2', { pre: true })]) } }), { value: KEY }); assert.strictEqual(alone.status, 'same', 'a list of pre-releases alone is quiet, no error');
  // the native line is news again once it is stable: only a version with a pre-release part is left out
  assert.strictEqual(await pick('opencode', ghRelease('cli-rs-v1.0.0', { name: 'opencode-native 1.0.0', ...day(30) }), ghRelease('v2.7.0', day(29))), 'cli-rs-v1.0.0');
  // a list in which GitHub's mark is missing is not read as a quiet day
  const unmarked = ghRelease('v2'); delete unmarked.prerelease; const blind = await fetchSource(ghRow({ stable: true }), { key: 'old', title: 'v0' }, fakeFetch({ [GH]: { body: JSON.stringify([unmarked]) } }), { value: KEY }); assert.deepStrictEqual([blind.status, blind.error], ['error', 'no entry found']);
  // a row that asks for no such thing reads a pre-release as before
  assert.strictEqual((await keyFor(ghRow(), JSON.stringify([ghRelease('v2', { pre: true })]))).key, 'v2');
});

test('a release that loses its pre-release mark after a smaller one came out is named then, once -- RED before 2026-12-31', async () => {
  const day = (n) => ({ at: `2026-12-${n}T00:00:00Z` }), row = ghRow({ stable: true }); let state = null; const told = [];
  const read = async (...list) => { const r = await fetchSource(row, state, fakeFetch({ [GH]: { body: JSON.stringify(list) } }), { value: KEY }); if (r.status !== 'same') told.push(r.key); state = { key: r.key, title: r.to, link: r.link, seen: [...(state?.seen ?? []).filter((k) => k !== r.key), r.key] }; };
  const [a, b, c] = [ghRelease('v1.32.9', day(10)), ghRelease('v1.33.0', day(16)), ghRelease('v1.33.1', day(18))]; const late = (pre) => ghRelease('v1.34.0', { pre, ...day(17) });
  await read(b, a); await read(late(true), b, a); await read(c, late(true), b, a); assert.deepStrictEqual(told, ['v1.33.0', 'v1.33.1'], 'an older entry that was never shown is no news');
  for (let i = 0; i < 3; i++) await read(c, late(false), b, a);
  assert.deepStrictEqual(told, ['v1.33.0', 'v1.33.1', 'v1.34.0']);
  // a state that has shown one release alone cannot tell a late one from an old one
  assert.strictEqual((await keyFor(row, JSON.stringify([c, late(false), b]), { key: 'v1.33.1' })).key, 'v1.33.1');
  // a row without `stable` reads as before
  assert.strictEqual((await keyFor(ghRow(), JSON.stringify([c, late(false), b]), { key: 'v1.33.1', seen: ['v1.33.0', 'v1.33.1'] })).key, 'v1.33.1');
});

test('validateConfig: stable is true, on a github row of releases alone', () => {
  const bad = (o) => validateConfig({ instance: 'x', maxPerRun: 5, sources: [ghRow(o)] });
  assert.strictEqual(bad({ stable: true }), null); assert.strictEqual(bad({ stable: true, url: GH.split('?')[0] + '/latest' }), null);
  for (const o of [{ stable: false }, { stable: 'yes' }, { stable: true, url: GH.replace('releases', 'tags') }, { stable: true, kind: 'raw' },
    { stable: true, url: 'https://api.github.com/repos/o/releases/tags' }, { stable: true, url: 'https://api.github.com/repos/o/r/commits?path=/releases/' }]) assert.match(bad(o) ?? 'taken', /stable/, JSON.stringify(o));
  assert.strictEqual(bad({ stable: true, url: 'https://api.github.com/repos/o/tags/releases/latest' }), null, 'the list is read, not a name that looks like one');
});

test('a github row reads an entry whose end the cap cut away, and never says quiet of entries it did not reach', async () => {
  const read = (o, body) => fetchSource(ghRow(o), { key: 'old', title: 'v0' }, fakeFetch({ [GH]: { body } }), { value: KEY });
  const long = (...tags) => JSON.stringify(tags.map((t, i) => ghRelease(t, { at: `2026-10-${30 - i}T00:00:00Z`, notes: 'x "y" {'.repeat(12000) })));
  assert.deepStrictEqual([(await read({}, long('v2', 'v1'))).to, (await read({ ignoreTitle: 'nightly' }, ghList('nightly'))).status], ['v2', 'same']);
  assert.strictEqual((await read({ ignoreTitle: 'nightly' }, long('nightly', 'v1'))).error, `no entry found inside bodyCap ${BODY_CAP} (the body was cut there)`);
  assert.strictEqual((await read({ ignoreTitle: 'nightly', bodyCap: 196608 }, long('nightly', 'v1'))).to, 'v1');
  assert.strictEqual((await read({}, '[]')).error, 'no entry found');
});

test('a github row asks api.github.com alone, once, with the key in one header, a generic name and no redirect followed; no other row carries the key', async () => {
  const asked = []; const config = { instance: 'kolwen', maxPerRun: 24, sources: [ghRow(), { id: 'pl', name: 'Plain', url: 'https://example.invalid/p', kind: 'raw', everyHours: 1 }, cardRow()] };
  const fetchFn = async (url, init) => { asked.push([url, init]); return new Response(url === GH ? ghList('v1') : PAGE(1), { headers: { etag: '"e"' } }); };
  const kv = fakeKv(); for (const n of [0, 1]) await runOnce({ config, kv, fetchFn, send: async () => {}, now: D0 + n * HOURS, to: 't', from: 'f', githubKey: KEY });
  const gh = asked.filter(([u]) => u === GH); assert.strictEqual(gh.length, 2);
  assert.deepStrictEqual([gh[0][1].headers, gh[0][1].redirect], [{ 'user-agent': 'change-watcher', accept: 'application/vnd.github+json', authorization: 'Bearer ' + KEY }, 'manual']); assert.strictEqual(gh[1][1].headers['if-none-match'], '"e"');
  for (const [u, init] of asked) if (u !== GH) assert.ok(!JSON.stringify(init.headers).includes(KEY), u);
  assert.strictEqual((await fetchSource(ghRow(), undefined, async () => new Response(null, { status: 301, headers: { location: 'https://github.com/x' } }), { value: KEY })).error, 'HTTP 301');
});

test('the value of the GitHub key stands in nothing the Worker writes, mails or logs: not when GitHub refuses it, not when an error quotes it; the name of the key does', async () => {
  const ways = [[async () => new Response('Bad credentials ' + KEY, { status: 401 }), /HTTP 401: GitHub refused the key GITHUB_PUBLIC_READ_TOKEN/], [async () => new Response(KEY, { status: 403 }), /HTTP 403: GitHub refused the key GITHUB_PUBLIC_READ_TOKEN, or its requests/],
    [async (u, i) => { throw new TypeError('invalid header value: ' + i.headers.authorization); }, /invalid header value: Bearer GITHUB_PUBLIC_READ_TOKEN/], [async () => new Response(ghList('v1')), null]];
  for (const [answer, says] of ways) {
    const kv = fakeKv(); const mails = []; const lines = []; const beside = { id: 'pl', name: 'Plain', url: 'https://example.invalid/p', kind: 'raw', everyHours: 1 };
    for (let n = 0; n < 4; n++) lines.push(await runOnce({ config: { instance: 'kolwen', maxPerRun: 24, sources: [ghRow(), beside] }, kv, fetchFn: async (u, i) => (u === GH ? answer(u, i) : new Response('# p' + n)), send: async (m) => { mails.push(m); }, now: D0 + n * HOURS, to: 't', from: 'f', githubKey: KEY }));
    const all = JSON.stringify([kv.store, mails, lines]); assert.ok(!all.includes(KEY) && !all.includes(KEY.slice(0, 12)), 'the value is written nowhere');
    if (says) { assert.match(all, says); assert.strictEqual(lines[3].errors, 1); } assert.strictEqual(lines[1].changed, 1, 'the other row runs');
  }
});

test('the GitHub key goes to a list of the REST API and to no other address, whoever calls the reader', async () => {
  for (const url of ['https://example.invalid/repos/o/r/releases', GH.replace('api.github.com', 'api.github.com.example.invalid'), GH.replace('https:', 'http:'), 'https://github.com/o/r/releases.atom']) {
    const asked = []; const r = await fetchSource(ghRow({ url }), undefined, async (u) => { asked.push(u); return new Response('[]'); }, { value: KEY });
    assert.deepStrictEqual([asked, r.status, r.error], [[], 'error', "no list of GitHub's REST API: not asked"], url);
  }
});

test('with no key, or with what is no key, the github rows alone are refused, by name and with no request made; the other rows run', async () => {
  for (const githubKey of [undefined, '', 'short', 'two words of a value', 'line' + '\n' + 'break-in-it']) {
    const asked = []; const kv = fakeKv(); const mails = []; const config = { instance: 'kolwen', maxPerRun: 24, sources: [ghRow(), { id: 'pl', name: 'Plain', url: 'https://example.invalid/p', kind: 'raw', everyHours: 1 }] };
    let last; for (let n = 0; n < 3; n++) last = await runOnce({ config, kv, fetchFn: async (u) => { asked.push(u); return new Response('# p'); }, send: async (m) => { mails.push(m.text); }, now: D0 + n * HOURS, to: 't', from: 'f', githubKey });
    assert.deepStrictEqual([asked.length, asked.includes(GH), last.errors, last.checked], [3, false, 1, 2]); assert.ok(mails.at(-1).includes('GITHUB_PUBLIC_READ_TOKEN is not set, or is no key: not asked for 3 runs in a row')); if (githubKey) assert.ok(!JSON.stringify([kv.store, mails]).includes(githubKey));
  }
});

test('a row that was a feed of github.com is quiet on its first read of the API while its newest entry is the one last seen, and reports a newer one once', async () => {
  const feed = { key: 'tag:github.com,2008:Repository/1/v1', title: 'v1', link: 'https://github.com/o/r/releases/tag/v1', etag: '"old"', seen: ['x'] }; const kv = fakeKv({ state: JSON.stringify({ v: 1, sources: { gh: feed } }) }); const sent = [];
  const run = (n, ...tags) => runOnce({ config: { instance: 'kolwen', maxPerRun: 24, sources: [ghRow()] }, kv, fetchFn: async () => new Response(ghList(...tags)), send: async (m) => { sent.push(m.text); }, now: D0 + n * HOURS, to: 't', from: 'f', githubKey: KEY });
  await run(0, 'v1', 'v0'); assert.strictEqual(sent.length, 0); await run(1, 'v2', 'v1'); await run(2, 'v2', 'v1'); await run(3, 'v1'); await run(4, 'v2', 'v1');
  assert.strictEqual(sent.length, 1); assert.match(sent[0], /Gh: v1 -> v2\n {4}https:\/\/github\.com\/o\/r\/releases\/tag\/v2/);
});

test('validateConfig: a github row is a releases, tags, commits or issues list of api.github.com; keep is a card row\'s and is headings', () => {
  const bad = (s) => validateConfig({ instance: 'kolwen', maxPerRun: 5, sources: [s] });
  for (const url of [GH, 'https://api.github.com/repos/o/r.x/tags', 'https://api.github.com/repos/o/r/releases/latest', 'https://api.github.com/repos/o/r/commits?sha=main&per_page=1', 'https://api.github.com/repos/o/r/commits?path=src/a/b&per_page=10', 'https://api.github.com/repos/o/r/issues?labels=Announcement&state=all']) assert.strictEqual(bad(ghRow({ url })), null, url);
  for (const url of ['https://github.com/o/r/releases.atom', 'https://api.github.com/user', 'https://api.github.com.example.invalid/repos/o/r/tags', 'https://api.github.com/repos/o/r/releases/../../../user', 'https://api.github.com/repos/o/r/issues/1', 'https://api.github.com/repos/o/r/issues/latest', 'https://api.github.com/repos/o/r/commits?path=a#b', 'https://api.github.com/repos/o/r/commits?path=a b', 'https://example.invalid/?https://api.github.com/repos/o/r/tags']) assert.match(bad(ghRow({ url })), /a github row is/, url);
  assert.strictEqual(bad(cardRow({ keep: 'headings' })), null); assert.match(bad(cardRow({ keep: 'text' })), /keep belongs/); assert.match(bad(ghRow({ keep: 'headings' })), /keep belongs/);
});

test('validateConfig: a week is the longest clock, and a card row is a page, a feed or a list of incidents of the cron, asked at most daily, whose `cleared` is a day', () => {
  const bad = (o) => validateConfig({ instance: 'kolwen', maxPerRun: 5, sources: [cardRow(o)] });
  for (const o of [{}, { everyHours: 168 }, { cleared: '2026-12-28' }]) assert.strictEqual(bad(o), null);
  assert.match(bad({ everyHours: 169 }), /1-168/); assert.match(bad({ everyHours: 23 }), /at most once a day/); assert.match(bad({ everyHours: undefined }), /at most once a day/);
  for (const card of ['yes', '', 'AB-12', 'Terms', ['terms'], null, true]) assert.match(bad({ card }), /card must say what the row reads: terms, models, news, changelog, status$/, JSON.stringify(card)); for (const card of ['terms', 'models', 'news', 'changelog', 'status']) assert.strictEqual(bad({ card }), null, card); assert.match(bad({ kind: 'github', keyPattern: undefined }), /never a github row/); assert.match(bad({ ignoreTitle: 'x' }), /no ignoreTitle/);
  for (const kind of ['atom', 'rss', 'incidents']) { assert.match(bad({ kind, keyPattern: undefined }), /titles alone/, kind); assert.strictEqual(bad({ kind, keyPattern: undefined, keep: 'headings' }), null, kind); }
  assert.strictEqual(bad({ kind: 'headings', keyPattern: undefined }), null); assert.match(bad({ tier: 'cold' }), /cron alone/);
  assert.match(bad({ cleared: 'today' }), /cleared/); assert.match(bad({ card: undefined, cleared: '2026-12-28' }), /cleared/);
});

// UMB2-014 added GitHub's six label feeds; UMB4-230 cut them (the owner's rule, ANTENNA.md section 5): each answered 301 to the unfiltered feed at blog.github.com/changelog/feed/ on 2026-12-06, and the big row's own URL answers the same 301 (a body byte for byte the one `github-changelog` reads, 10 entries over 26.8 hours, the busiest 2-hour burst 3), so seven rows read one body.
test('thecolliery.mjs: none of GitHub\'s six label feeds is listed (each redirects to the unfiltered feed), and the one `github-changelog` row that reads that feed stays -- RED before UMB4-230', async () => {
  const c = await load('thecolliery.mjs');
  const labels = ['copilot', 'actions', 'application-security', 'supply-chain-security', 'platform-governance', 'account-management'];
  for (const l of labels) assert.ok(!c.sources.some((s) => s.url.includes(`/changelog/label/${l}/`)), `the ${l} label feed is cut`);
  assert.deepStrictEqual(idsOf(c).filter((id) => id === 'copilot-changelog' || id.startsWith('github-changelog-')), [], 'no label row id is left');
  const g = c.sources.find((s) => s.id === 'github-changelog');
  assert.deepStrictEqual([g?.url, g?.kind, g?.everyHours], ['https://github.blog/changelog/feed/', 'rss', 2], 'the big GitHub feed stays, as it was');
  assert.strictEqual(c.sources.filter((s) => s.url.startsWith('https://github.blog/')).length, 1, 'one GitHub changelog row');
  assert.deepStrictEqual(idsOf(c).slice(0, 24), ['claude-code', 'codex', 'gemini-cli', 'antigravity', 'copilot-cli', 'cursor', 'cline', 'windsurf', 'devin', 'kiro', 'augment', 'goose', 'amp', 'opencode', 'roo-code', 'kilo-code', 'continue', 'aider', 'qwen-code', 'openhands', 'mistral-vibe', 'crush', 'zed', 'jules'], 'the platform rows keep their order; copilot-changelog left');
  assert.strictEqual(validateConfig(c), null);
  const per = Array.from({ length: 168 }, (_, h) => pickRun(c.sources, h, 1e9).run.length);
  assert.ok(Math.max(...per) <= c.maxPerRun && Math.max(...per) <= 45, `the busiest hour asks for ${Math.max(...per)} fetches`);
});

test('kolwen.mjs: the beat\'s rows and the two status watches stand after the allocation of 16l (the agent platforms, GitHub and CodeRabbit went to TheColliery)', async () => {
  const c = await load('kolwen.mjs');
  assert.deepStrictEqual(idsOf(c).slice(0, 5), ['cloudflare-changelog', 'cloudflare-blog', 'anthropic-api-notes', 'anthropic-deprecations', 'anthropic-pricing']);
  assert.ok(c.sources.length >= 60, 'the beat\'s rows are still here');
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  for (const id of ['anthropic-api-notes', 'anthropic-pricing', 'openai-status', 'gemini-api-changelog', 'groq-changelog', 'cloudflare-workers-ai', 'paddle-changelog', 'deepseek-updates', 'xai-news']) assert.ok(byId[id], id);
  assert.strictEqual(byId['paddle-changelog'].url, 'https://developer.paddle.com/changelog.xml');
  assert.strictEqual(byId['anthropic-news'].kind, 'headings');
  assert.strictEqual(byId['anthropic-status'].kind, 'atom');
  const hf = c.sources.filter((s) => s.id.startsWith('hfapi-'));
  assert.strictEqual(hf.length, 18, 'the 13 Hugging Face organisation rows of the beat and the 5 fully open makers of 2026-11-23');
  for (const s of hf) {
    assert.match(s.url, /^https:\/\/huggingface\.co\/api\/models\?author=[A-Za-z0-9._-]+&sort=createdAt&direction=-1&limit=2&expand\[\]=createdAt$/, s.id);
    assert.strictEqual(s.kind, 'raw'); assert.ok([12, 24].includes(s.everyHours), s.id);
  }
  assert.strictEqual(new Set(hf.map((s) => s.url)).size, 18);
  const at = idsOf(c).indexOf('cloudflare-status');
  const tail = c.sources.slice(at, at + 2);
  assert.deepStrictEqual(tail.map((s) => [s.id, s.kind, s.url]), [
    ['cloudflare-status', 'incidents', 'https://www.cloudflarestatus.com/api/v2/incidents.json'],
    ['groq-status', 'incidents', 'https://groqstatus.com/api/v2/incidents.json'],
  ]);
  assert.strictEqual(tail[0].everyHours, 1, 'the platform the zone runs on is read every hour');
  assert.ok(!c.sources.some((s) => /history\.atom$/.test(s.url) && /cloudflarestatus/.test(s.url)), 'not history.atom: its newest entries are scheduled maintenance dated in the future');
  assert.ok(!c.sources.some((s) => /unresolved\.json$/.test(s.url)), 'not the unresolved list: an incident that opens and closes between two reads never shows in it (Issue 39)');
});

test('the stagger keeps every instance\'s busiest hour close to its mean, so a quiet hour is not paid for with a spike', async () => {
  for (const file of INSTANCES) {
    const c = await load(file);
    const per = Array.from({ length: 168 }, (_, h) => pickRun(c.sources, h, 1e9).run.length);
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    assert.ok(Math.max(...per) <= Math.ceil(mean * 1.5), `${file}: worst ${Math.max(...per)}, mean ${mean.toFixed(1)}`);
  }
});

// ---- UMB-453: the machine-readable change list for the zone editors ----
// Where it lands: at the foot of every digest mail, under CHANGE_LIST_MARK, one JSON object per line (the editors already read the mail through their Gmail
// label), and in digest:last.changes (readable through the Cloudflare API). One shape, schema v1: { v, instance, at, kind, id, site, host, url, link?, from?, to?, error? }.
const SRC = (over = {}) => ({ id: 'cf-blog', name: 'Cloudflare blog', url: 'https://blog.cloudflare.com/rss/', ...over });
const digestOf = (results) => buildDigest({ at: '2026-10-08T03:17:00.000Z', instance: 'kolwen', results });
const listOf = (d) => d.text.split('\n').slice(d.text.split('\n').indexOf(CHANGE_LIST_MARK) + 1).filter(Boolean).map((l) => JSON.parse(l));

test('the digest ends with the change list: one JSON line per changed, baselined and failing source, in that order, each with its id, site, host, url, what changed and when', () => {
  const d = digestOf([
    { source: SRC(), status: 'changed', from: 'old', to: 'new', link: 'https://blog.cloudflare.com/new/' },
    { source: SRC({ id: 'hf', name: 'Qwen on the Hub', url: 'https://huggingface.co/api/models?author=Qwen' }), status: 'new', from: 'a stray earlier title', to: 'Qwen/Qwen-Image' },
    { source: SRC({ id: 'dead', name: 'Dead feed', url: 'https://example.invalid/dead' }), status: 'error', error: 'HTTP 500', fails: 3 },
    { source: SRC({ id: 'quiet' }), status: 'same' },
  ]);
  const lines = d.text.split('\n');
  assert.ok(lines.includes(CHANGE_LIST_MARK), 'the marker line');
  assert.strictEqual(lines[lines.length - 2].startsWith('{'), true, 'the list is the last thing in the mail');
  const list = listOf(d);
  assert.deepStrictEqual(list.map((r) => [r.kind, r.id]), [['changed', 'cf-blog'], ['baselined', 'hf'], ['failing', 'dead']]);
  assert.deepStrictEqual(list[0], { v: 1, instance: 'kolwen', at: '2026-10-08T03:17:00.000Z', kind: 'changed', id: 'cf-blog', site: 'Cloudflare blog', host: 'blog.cloudflare.com', url: 'https://blog.cloudflare.com/rss/', link: 'https://blog.cloudflare.com/new/', from: 'old', to: 'new' });
  assert.deepStrictEqual([list[1].host, list[1].to, 'from' in list[1], 'link' in list[1]], ['huggingface.co', 'Qwen/Qwen-Image', false, false]);
  assert.deepStrictEqual([list[2].error, 'to' in list[2]], ['HTTP 500', false]);
  assert.deepStrictEqual(d.json.changes, list, 'digest:last carries the same list');
});

test('the change list is one line per record whatever the text holds: a newline, a quote or a very long link cannot split or break a line', () => {
  const d = digestOf([{ source: SRC(), status: 'changed', from: 'a\nb"c', to: 'x'.repeat(5000), link: 'https://example.invalid/' + 'y'.repeat(5000) }]);
  const body = d.text.split('\n').slice(d.text.split('\n').indexOf(CHANGE_LIST_MARK) + 1).filter(Boolean);
  assert.strictEqual(body.length, 1);
  const r = JSON.parse(body[0]);
  assert.strictEqual(r.from, 'a\nb"c');
  assert.ok(r.to.length <= 200 && r.link.length <= 500, [r.to.length, r.link.length].join(','));
  assert.doesNotMatch(body[0], /@/);
  const long = digestOf([{ source: SRC(), status: 'changed', from: 'f'.repeat(5000), to: 't' }]);
  assert.ok(listOf(long)[0].from.length <= 200, 'from is capped as well');
});

test('a run that reports nothing sends no list; a run that reports stores it in digest:last', async () => {
  const kv = fakeKv(); const sent = [];
  const routes = { 'https://example.invalid/s0': { body: atom('a1') }, 'https://example.invalid/s1': { body: atom('b1') } };
  await runWith({ kv, routes, send: async (m) => { sent.push(m); } });
  const first = JSON.parse(kv.store['digest:last']);
  assert.deepStrictEqual(first.changes.map((r) => r.kind), ['baselined', 'baselined']);
  assert.ok(sent[0].text.includes(CHANGE_LIST_MARK));
  sent.length = 0;
  await runWith({ kv, routes, send: async (m) => { sent.push(m); } });
  assert.strictEqual(sent.length, 0);
  const again = await runWith({ kv, routes: { ...routes, 'https://example.invalid/s1': { body: atom('b2', 'b1') } }, send: async (m) => { sent.push(m); } });
  assert.strictEqual(again.changed, 1);
  assert.deepStrictEqual(listOf({ text: sent[0].text }).map((r) => [r.kind, r.id, r.from, r.to]), [['changed', 's1', 'b1', 'b2']]);
});

// A JSON source (a status page, the Hugging Face API) used to digest as "? -> ?": its title is the newest incident name or the newest model id.
test('rawKey titles a status-page JSON with its newest incident and a Hugging Face list with its newest model id; an empty incident list has no title', async () => {
  const status = JSON.stringify({ page: { id: 'p', name: 'Cloudflare Status' }, incidents: [{ id: 'i1', name: 'Cloudflare One Clients are incorrectly challenged', status: 'identified' }, { id: 'i0', name: 'older' }] });
  assert.strictEqual((await rawKey(status)).title, 'Cloudflare One Clients are incorrectly challenged');
  assert.strictEqual((await rawKey(JSON.stringify({ page: { id: 'p', name: 'Groq Status' }, incidents: [] }))).title, '');
  const hf = JSON.stringify([{ _id: 'x', id: 'Qwen/Qwen-Image-2.1-PE-I2I', createdAt: '2026-09-20T08:46:47.000Z' }, { _id: 'y', id: 'Qwen/Other', createdAt: '2026-09-20T08:45:29.000Z' }]);
  assert.strictEqual((await rawKey(hf)).title, 'Qwen/Qwen-Image-2.1-PE-I2I');
  assert.strictEqual((await rawKey('{"name":"@openai/codex","version":"0.160.0"}')).title, '0.160.0', 'an npm manifest still titles by its version');
  assert.strictEqual((await rawKey('# Changelog\n\n## 1.2.0\n- x\n')).title, '1.2.0', 'a markdown file still titles by its heading');
  assert.notStrictEqual((await rawKey(status)).key, (await rawKey(status.replace('identified', 'resolved'))).key, 'the key is still the hash of the whole body');
});

// ---- Issues 39, 41, 42 (2026-10-08): the status source reads the incident HISTORY by id; the Cloudflare beat's gaps; the log volume ----
// A Statuspage v2 body in the shape of the two pages we read (cloudflarestatus.com, groqstatus.com): incident objects carry id, name, status, created_at first;
// the components inside one open the same way but carry a component status, and an incident update opens {"id","status","body"}.
const incident = (id, name, status, createdAt, extra = '') => `{"id":"${id}","name":"${name}","status":"${status}","created_at":"${createdAt}","updated_at":"${createdAt}","monitoring_at":null,"resolved_at":null,"impact":"minor","shortlink":"https://status.example.invalid/incidents/${id}","started_at":"${createdAt}","page_id":"p","incident_updates":[{"id":"u-${id}","status":"${status}","body":"We are looking into it","incident_id":"${id}"}],"components":[{"id":"c-${id}-1","name":"Network","status":"degraded_performance","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z","position":1}]${extra}}`;
const statusBody = (...incidents) => `{"page":{"id":"p","name":"Status","url":"https://status.example.invalid"},"incidents":[${incidents.join(',')}]}`;
const I3 = incident('aaa111aaa111', 'Network Performance Issues in Sofia', 'resolved', '2026-10-08T22:31:54.271Z');
const I2 = incident('bbb222bbb222', 'Elevated errors \\"R2\\" \\u00e9', 'identified', '2026-10-07T10:00:00.000Z');
const I1 = incident('ccc333ccc333', 'Dashboard login delays', 'resolved', '2026-10-06T09:00:00.000Z');

test('incidentsKey: the key is the ids of the newest incidents by created_at, components and updates are not incidents, and the order of the page does not matter', () => {
  const k = incidentsKey(statusBody(I3, I2, I1));
  assert.strictEqual(k.key, 'aaa111aaa111,bbb222bbb222,ccc333ccc333');
  assert.strictEqual(incidentsKey(statusBody(I1, I3, I2)).key, k.key, 'oldest-first or shuffled gives the same key');
  assert.strictEqual(k.link, 'https://status.example.invalid/incidents/aaa111aaa111');
  assert.strictEqual(k.title, 'Network Performance Issues in Sofia (resolved)');
  const ids = Array.from({ length: 8 }, (_, i) => incident('id' + i + 'xxxxxxxx', 'n' + i, 'resolved', `2026-09-0${i + 1}T00:00:00.000Z`));
  assert.strictEqual(incidentsKey(statusBody(...ids)).key.split(',').length, 5, 'the five newest');
});

test('incidentsKey: a name is JSON-decoded and tag-stripped; an update to an incident already seen moves nothing; a new incident moves the key', () => {
  assert.strictEqual(incidentsKey(statusBody(I2)).title, 'Elevated errors "R2" é (identified)');
  const before = incidentsKey(statusBody(I2, I1)).key;
  const flipped = incidentsKey(statusBody(incident('bbb222bbb222', 'Elevated errors \\"R2\\" \\u00e9', 'resolved', '2026-10-07T10:00:00.000Z'), I1)).key;
  assert.strictEqual(flipped, before, 'identified -> resolved is not a new incident');
  assert.notStrictEqual(incidentsKey(statusBody(I3, I2, I1)).key, before);
});

test('incidentsKey: how many are new since the last read is counted from the stored ids only; a first read, an empty list and a non-status body are handled', () => {
  const now = statusBody(I3, I2, I1);
  assert.strictEqual(incidentsKey(now, 'ccc333ccc333').title, 'Network Performance Issues in Sofia (resolved) +1 more new');
  assert.strictEqual(incidentsKey(now, 'bbb222bbb222,ccc333ccc333').title, 'Network Performance Issues in Sofia (resolved)', 'one new incident adds no suffix');
  assert.strictEqual(incidentsKey(now, 'a'.repeat(64)).title, 'Network Performance Issues in Sofia (resolved)', 'a hash from the raw kind is no id list');
  assert.strictEqual(incidentsKey(now).title, 'Network Performance Issues in Sofia (resolved)', 'a first read is a baseline, not "N new"');
  assert.deepStrictEqual(incidentsKey('{"page":{},"incidents":[]}'), { key: 'none', title: '', link: '', updated: '' });
  assert.strictEqual(incidentsKey('<html>maintenance</html>'), null);
  assert.strictEqual(incidentsKey('{"components":[{"id":"cccccc1","name":"x","status":"operational","created_at":"2026-01-01T00:00:00Z"}]}'), null, 'a component alone is no incident');
});

test('fetchSource, kind incidents: an incident that opened and closed between two reads is a change; a status update of a known one is quiet (Issue 39: the unresolved list forgot the first)', async () => {
  const src = { id: 'cloudflare-status', name: 'Cloudflare status', url: 'https://status.example.invalid/api/v2/incidents.json', kind: 'incidents', everyHours: 1 };
  const reply = (body) => async () => new Response(body, { status: 200 });
  const first = await fetchSource(src, undefined, reply(statusBody(I2, I1)));
  assert.strictEqual(first.status, 'new');
  const prev = { key: first.key, title: first.to, link: first.link };
  const quiet = await fetchSource(src, prev, reply(statusBody(incident('bbb222bbb222', 'Elevated errors \\"R2\\" \\u00e9', 'resolved', '2026-10-07T10:00:00.000Z'), I1)));
  assert.strictEqual(quiet.status, 'same');
  const missed = await fetchSource(src, prev, reply(statusBody(I3, I2, I1)));
  assert.strictEqual(missed.status, 'changed');
  assert.strictEqual(missed.to, 'Network Performance Issues in Sofia (resolved)');
  assert.strictEqual(missed.link, 'https://status.example.invalid/incidents/aaa111aaa111');
  const olderRead = await fetchSource(src, undefined, reply(statusBody(I1)));
  const two = await fetchSource(src, { key: olderRead.key, title: olderRead.to, link: olderRead.link }, reply(statusBody(I3, I2, I1)));
  assert.strictEqual(two.to, 'Network Performance Issues in Sofia (resolved) +1 more new', 'two incidents opened and closed between two reads: the digest says so');
  const none = await fetchSource(src, prev, reply('<html>503</html>'));
  assert.deepStrictEqual([none.status, none.error], ['error', 'no entry found']);
});

test('validateConfig accepts the incidents kind', () => {
  assert.strictEqual(validateConfig({ instance: 'x', maxPerRun: 5, sources: [{ id: 's', name: 'S', url: 'https://example.invalid/i.json', kind: 'incidents', everyHours: 1 }] }), null);
});

test('kolwen.mjs, Issues 41-42: the status row reads the incident history; the One Client feed, the four GitHub release feeds and the seven pages of Free-plan facts close the list, in that order', async () => {
  const c = await load('kolwen.mjs');
  const i = idsOf(c).indexOf('cloudflare-status');
  assert.ok(i > 0, 'the status row is in the list');
  assert.deepStrictEqual([c.sources[i].kind, c.sources[i].url, c.sources[i].everyHours], ['incidents', 'https://www.cloudflarestatus.com/api/v2/incidents.json', 1]);
  assert.strictEqual(c.sources[i + 1].id, 'groq-status');
  assert.deepStrictEqual([c.sources[i + 1].kind, c.sources[i + 1].card], ['incidents', 'status'], 'a card row gives away titles alone, so it is read as a list of incidents and not as a raw body');
  assert.deepStrictEqual(idsOf(c).slice(i + 2, i + 14), [
    'cloudflare-one-client', 'cloudflare-wrangler', 'cloudflare-mcp-servers', 'cloudflare-agents-sdk', 'cloudflare-sandbox-sdk',
    'cloudflare-doc-workers-limits', 'cloudflare-doc-workers-pricing', 'cloudflare-doc-kv-limits', 'cloudflare-doc-kv-pricing',
    'cloudflare-doc-observability-pricing', 'cloudflare-doc-r2-pricing', 'cloudflare-doc-email-service-limits',
  ]);
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  assert.strictEqual(byId['cloudflare-one-client'].url, 'https://developers.cloudflare.com/changelog/rss/cloudflare-one-client.xml');
  for (const id of ['cloudflare-wrangler', 'cloudflare-mcp-servers', 'cloudflare-agents-sdk', 'cloudflare-sandbox-sdk']) assert.match(byId[id].url, /^https:\/\/api\.github\.com\/repos\/cloudflare\/[a-z-]+\/releases\?per_page=10$/, id);
  const docs = c.sources.filter((s) => s.id.startsWith('cloudflare-doc-'));
  assert.strictEqual(docs.length, 7);
  for (const s of docs) { assert.match(s.url, /^https:\/\/developers\.cloudflare\.com\/[a-z0-9\/-]+\/index\.md$/, s.id); assert.strictEqual(s.kind, 'raw'); assert.strictEqual(s.everyHours, 24); }
  assert.ok(c.sources.length >= 60, 'later rows follow at the END (UMB3-155)');
});

// UMB3-155, the Article 50 interop beat: four sources appended at the END, every 24 hours; a new version in a fixture feed raises the change, the same feed does not.
test('kolwen.mjs, UMB3-155: the Article 50 interop beat closes the list (the Commission page, the C2PA specification, c2pa-rs, SynthID Text), daily, and a new version is a change -- RED before UMB3-155', async () => {
  const c = await load('kolwen.mjs');
  const ids = idsOf(c);
  const want = ['eu-code-ai-generated-content', 'c2pa-specification', 'c2pa-rs', 'synthid-text'];
  assert.deepStrictEqual(ids.slice(ids.indexOf(want[0]), ids.indexOf(want[0]) + want.length), want, 'the four rows stand together, in this order');
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  assert.deepStrictEqual(want.map((id) => [byId[id].kind, byId[id].everyHours]), [['raw', 24], ['github', 24], ['github', 24], ['github', 24]]);
  assert.strictEqual(byId['eu-code-ai-generated-content'].url, 'https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content');
  for (const id of want.slice(1)) assert.match(byId[id].url, /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases\?per_page=10$/, id);
  const pick = (id, ...titles) => parseFeed(atom(...titles), { ignoreTitle: byId[id].ignoreTitle })?.title;
  assert.strictEqual(pick('c2pa-rs', 'c2pa-c-ffi-v0.92.0', 'c2pa-v0.91.7'), 'c2pa-v0.91.7', 'a sibling crate is quiet');
  const v = (id, x) => (id === 'c2pa-rs' ? 'c2pa-v0.9' : 'v') + x;
  for (const id of want.slice(1)) {
    const prev = (await keyFor(byId[id], ghList(v(id, '1'), v(id, '0')))).key;
    assert.strictEqual((await keyFor(byId[id], ghList(v(id, '1'), v(id, '0')))).key, prev, id + ': the same list reads the same key');
    assert.notStrictEqual((await keyFor(byId[id], ghList(v(id, '2'), v(id, '1')))).key, prev, id + ': a new version moves the key');
  }
  const a = await keyFor(byId['eu-code-ai-generated-content'], '<main><h2>Timeline</h2><p>Last update 1 November 2026</p></main>');
  const b = await keyFor(byId['eu-code-ai-generated-content'], '<main><h2>Timeline</h2><p>Last update 2 February 2027</p></main>');
  assert.notStrictEqual(a.key, b.key, 'a changed page moves the hash');
  assert.strictEqual((await keyFor(byId['eu-code-ai-generated-content'], '<main><h2>Timeline</h2><p>Last update 1 November 2026</p></main>')).key, a.key, 'an unchanged page does not');
});

test('kolwen.mjs: the monorepo release feeds are filtered to the package the hub runs, and pre-releases are quiet', async () => {
  const c = await load('kolwen.mjs');
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  const pick = (id, ...titles) => parseFeed(atom(...titles), { ignoreTitle: byId[id].ignoreTitle })?.title;
  assert.strictEqual(pick('cloudflare-wrangler', 'miniflare@5.20261006.1-alpha', 'create-cloudflare@2.73.4', 'wrangler@4.149.0', 'wrangler@4.148.0'), 'wrangler@4.149.0');
  assert.strictEqual(pick('cloudflare-wrangler', 'wrangler@4.150.0-beta.1', 'wrangler@4.149.0'), 'wrangler@4.149.0');
  assert.strictEqual(pick('cloudflare-agents-sdk', '@cloudflare/worker-bundler@0.2.6', '@cloudflare/think@0.20.1', 'agents@0.27.0'), 'agents@0.27.0');
  assert.strictEqual(pick('cloudflare-sandbox-sdk', '@cloudflare/sandbox@1.0.1-rc.1', '@cloudflare/sandbox@1.0.0'), '@cloudflare/sandbox@1.0.0');
  assert.strictEqual(pick('cloudflare-mcp-servers', 'workers-observability@0.5.5'), 'workers-observability@0.5.5');
});

// Issue 39 (c) / Issue 41 (a): Workers Logs move to Observability pricing on 2026-12-01; the docs page (developers.cloudflare.com/observability/pricing, read
// 2026-10-09) lists Free as "0.5 GB per day" with seven-day retention and says that "On Free, Cloudflare stops ingesting new data when the account reaches its
// daily limit". The watcher Worker writes ONE console line per Cron run (worker.mjs). This measures that line in its largest shape, in bytes, with the real
// worker.mjs and the real Kolwen list, and holds the day's total to 1% of the allowance. The platform's own per-invocation record is NOT measured here: 4 KB per
// run is an allowance written down as an ASSUMPTION, and the margin (2,000x or more) is what carries the claim.
test('worker.mjs writes one small console line per run: a day of runs, with a 4 KB allowance for the platform record each, stays under 1% of the Free 0.5 GB a day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-logs-'));
  try {
    for (const f of ['worker.mjs', 'watcher.mjs']) fs.copyFileSync(path.join(HERE, f), path.join(dir, f));
    fs.copyFileSync(path.join(HERE, 'sources', 'kolwen.mjs'), path.join(dir, 'sources.mjs'));
    const probe = `
      import w from './worker.mjs';
      const lines = [];
      console.log = (s) => lines.push(String(s)); console.error = (s) => lines.push(String(s));
      // the largest summary: every due source changed AND baselined-looking, and a mail binding that fails with a long code
      const env = { STATE: { get: async () => null, put: async () => {} }, EMAIL: { send: async () => { const e = new Error('x'); e.code = 'E'.repeat(400); throw e; } }, DIGEST_TO: 't', DIGEST_FROM: 'f' };
      globalThis.fetch = async () => new Response('<feed><entry><id>1</id><title>v1</title></entry></feed>', { status: 200 });
      for (let h = 0; h < 24; h++) { const waits = []; await w.scheduled({ scheduledTime: Date.UTC(2026, 9, 4, h, 17) }, env, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); }
      console.info(JSON.stringify({ runs: 24, lines: lines.length, bytes: lines.reduce((n, l) => n + Buffer.byteLength(l), 0), widest: Math.max(...lines.map((l) => Buffer.byteLength(l))) }));
    `;
    fs.writeFileSync(path.join(dir, 'probe.mjs'), probe);
    const r = spawnSync(process.execPath, ['--max-old-space-size=256', path.join(dir, 'probe.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000, env: sandboxEnv(dir, {}, { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '' }) });
    assert.strictEqual(r.status, 0, r.stderr);
    const m = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.strictEqual(m.lines, m.runs, 'exactly one console line per run');
    assert.ok(m.widest <= 512, `the widest line is ${m.widest} bytes`);
    // 09g: deploy-payload.mjs turns the platform's invocation record OFF, so this allowance now only covers the platform's wrapper around the one console line; it stays at 4 KB as a margin, not as a cost
    const FREE_PER_DAY = 0.5e9; const PLATFORM_RECORD_ALLOWANCE = 4096;
    const day = m.bytes + m.runs * PLATFORM_RECORD_ALLOWANCE;
    assert.ok(day <= FREE_PER_DAY * 0.01, `a day is ${day} bytes against ${FREE_PER_DAY * 0.01}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Main's ruling 2026-10-09 (the .github deputy's 5 (b) proposal): the TheColliery instance carries the Cloudflare surfaces its own Workers run, appended at the END.
test('thecolliery.mjs: the Cloudflare family is read by Kolwen\'s account alone (16l, the owner 2026-11-10: one source, one account), and GitHub\'s general changelog and CodeRabbit\'s are TheColliery\'s', async () => {
  const c = await load('thecolliery.mjs');
  const kolwen = await load('kolwen.mjs');
  assert.deepStrictEqual(idsOf(c).filter((id) => id.startsWith('cloudflare-')), [], 'no Cloudflare row here: the general changelog feed on the other account contains the per-product ones');
  for (const id of ['cloudflare-status', 'cloudflare-changelog', 'cloudflare-doc-workers-limits', 'cloudflare-doc-kv-pricing', 'cloudflare-doc-r2-pricing', 'cloudflare-doc-email-service-limits']) assert.ok(idsOf(kolwen).includes(id), id + ' is Kolwen\'s');
  for (const id of ['github-changelog', 'coderabbit-changelog']) assert.ok(idsOf(c).includes(id) && !idsOf(kolwen).includes(id), id + ' serves the whole house: TheColliery');
});

// ---- order 09g, COURIER 2 (the Kolwen head's 09e item 26): ONE ITEM IS REPORTED ONCE -------------------------------------------------------------------
// The owner's rule 2026-10-09: if Cron Triggers repeat a notice, keep one. A plain missed hour already held; these are the three cases that did not (watcher.mjs at 5625734).
const DT0 = Date.UTC(2026, 9, 4, 12);
const HOUR = 3600000;
const S0 = 'https://example.invalid/s0';
const oneAtom = (...titles) => ({ [S0]: { body: atom(...titles) } });
const counted = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); return {}; } }; };
const baselined = async (kv, send) => runWith({ kv, routes: oneAtom('a1'), send, config: cfg(1) }); // the hello digest: one mail
const failOnce = (kv, key) => { const real = kv.put; let spent = false; kv.put = async (k, v) => { if (k === key && !spent) { spent = true; throw new Error('KV put failed: ' + k); } return real(k, v); }; };

test('dedupe case 1a, overlapping runs: two events that read the same old key at the same moment mail the change ONCE -- RED before 09g', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); sent.length = 0;
  const routes = oneAtom('a2', 'a1');
  const results = await Promise.all([
    runWith({ kv, routes, send, now: DT0 + HOUR, config: cfg(1) }),
    runWith({ kv, routes, send, now: DT0 + 2 * HOUR, config: cfg(1) }),
  ]);
  assert.strictEqual(sent.length, 1, 'one mail for one change');
  assert.deepStrictEqual(results.map((r) => r.emailed).sort(), [false, true]);
  assert.ok(results.some((r) => r.deduped === true), 'the run that gave way says so');
  assert.match(sent[0].text, /S0: a1 -> a2/);
  assert.strictEqual(JSON.parse(kv.store.state).sources.s0.title, 'a2');
});

test('dedupe case 1b, a slow run: a run that read the old key before another run mailed and committed it finds the commit and mails nothing -- RED before 09g', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); sent.length = 0;
  const routes = oneAtom('a2', 'a1');
  let release; const gate = new Promise((r) => { release = r; });
  const slow = runOnce({ config: cfg(1), kv, fetchFn: async (u, i) => { await gate; return fakeFetch(routes)(u, i); }, send, now: DT0 + 2 * HOUR, to: 't', from: 'f' });
  const fast = await runWith({ kv, routes, send, now: DT0 + HOUR, config: cfg(1) }); // reads the old key, mails, commits while the slow run waits on its fetch
  release();
  const late = await slow;
  assert.strictEqual(fast.emailed, true);
  assert.strictEqual(late.emailed, false);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(JSON.parse(kv.store.state).sources.s0.title, 'a2');
});

test('dedupe case 1c: the slow run keeps what only it found -- another source that it alone saw change is still reported and committed', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const both = (a, b) => ({ [S0]: { body: atom(...a) }, 'https://example.invalid/s1': { body: atom(...b) } });
  await runWith({ kv, routes: both(['a1'], ['b1']), send, config: cfg(2) }); sent.length = 0;
  const fastRoutes = { ...both(['a2', 'a1'], ['b1']) };
  let release; const gate = new Promise((r) => { release = r; });
  const slow = runOnce({ config: cfg(2), kv, fetchFn: async (u, i) => { await gate; return fakeFetch(both(['a2', 'a1'], ['b2', 'b1']))(u, i); }, send, now: DT0 + 2 * HOUR, to: 't', from: 'f' });
  await runWith({ kv, routes: fastRoutes, send, now: DT0 + HOUR, config: cfg(2) });
  release(); await slow;
  const mails = sent.map((m) => m.text).join('\n');
  assert.strictEqual((mails.match(/S0: a1 -> a2/g) || []).length, 1, 'a2 mailed once');
  assert.strictEqual((mails.match(/S1: b1 -> b2/g) || []).length, 1, 'b2 mailed once, by the slow run');
  const st = JSON.parse(kv.store.state).sources;
  assert.deepStrictEqual([st.s0.title, st.s1.title], ['a2', 'b2']);
});

test('dedupe case 2a: a KV failure AFTER the send (the record of the digest) does not mail the same change again next hour -- RED before 09g', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); sent.length = 0;
  failOnce(kv, 'digest:last');
  await runWith({ kv, routes: oneAtom('a2', 'a1'), send, now: DT0 + HOUR, config: cfg(1) }).catch(() => {});
  assert.strictEqual(sent.length, 1);
  await runWith({ kv, routes: oneAtom('a2', 'a1'), send, now: DT0 + 2 * HOUR, config: cfg(1) });
  assert.strictEqual(sent.length, 1, 'the next hour finds the change already recorded');
});

test('dedupe case 2b: a KV failure on the state write stops the mail BEFORE it is sent, and the next hour mails the change once -- RED before 09g', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); sent.length = 0;
  failOnce(kv, 'state');
  await assert.rejects(runWith({ kv, routes: oneAtom('a2', 'a1'), send, now: DT0 + HOUR, config: cfg(1) }), /KV put failed: state/);
  assert.strictEqual(sent.length, 0, 'no state, no mail');
  await runWith({ kv, routes: oneAtom('a2', 'a1'), send, now: DT0 + 2 * HOUR, config: cfg(1) });
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /S0: a1 -> a2/);
});

test('dedupe case 2c: a mail binding that fails after the state is written is NOT retried (at most once), and digest:last keeps the text with emailed false', async () => {
  const kv = fakeKv(); let tries = 0;
  const send = async () => { tries++; throw new Error('E_SENDER_NOT_VERIFIED'); };
  await runWith({ kv, routes: oneAtom('a1'), send, config: cfg(1) });
  assert.strictEqual(tries, 1);
  const last = JSON.parse(kv.store['digest:last']);
  assert.strictEqual(last.emailed, false);
  assert.match(last.text, /Baselined 1 source/);
  await runWith({ kv, routes: oneAtom('a1'), send, now: DT0 + HOUR, config: cfg(1) });
  assert.strictEqual(tries, 1);
});

test('dedupe case 3, a key that returns: A, B, A reports B once and A is not reported again while it is among the last eight keys; a key never seen is still reported -- RED before 09g', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send);
  const run = (n, ...titles) => runWith({ kv, routes: oneAtom(...titles), send, now: DT0 + n * HOUR, config: cfg(1) });
  await run(1, 'b1', 'a1');
  assert.strictEqual(sent.length, 2, 'hello, then B');
  const back = await run(2, 'a1');
  assert.deepStrictEqual([back.changed, back.emailed], [0, false]);
  assert.strictEqual(sent.length, 2, 'A returning is not news');
  assert.strictEqual(JSON.parse(kv.store.state).sources.s0.title, 'a1', 'the stored newest entry follows the feed');
  await run(3, 'c1', 'a1');
  assert.strictEqual(sent.length, 3, 'C was never seen');
  assert.match(sent[2].text, /S0: a1 -> c1/);
  await run(4, 'a1');
  assert.strictEqual(sent.length, 3);
});

test('dedupe case 3, the incident list: an incident that drops out of the history and comes back moves the key A, B, A and is reported once', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const U = 'https://example.invalid/status';
  const config = { instance: 'kolwen', maxPerRun: 5, sources: [{ id: 'st', name: 'Status', url: U, kind: 'incidents', everyHours: 1 }] };
  const I4 = incident('ddd444ddd444', 'New outage', 'investigating', '2026-10-09T01:00:00.000Z');
  const run = (n, body) => runWith({ kv, routes: { [U]: { body } }, send, now: DT0 + n * HOUR, config });
  await run(0, statusBody(I3, I2, I1)); sent.length = 0;
  await run(1, statusBody(I4, I3, I2, I1));
  assert.strictEqual(sent.length, 1);
  await run(2, statusBody(I3, I2, I1));
  assert.strictEqual(sent.length, 1, 'the history lost I4: the key returned to a value already reported');
  await run(3, statusBody(I4, I3, I2, I1));
  assert.strictEqual(sent.length, 1, 'and I4 returning is the same item');
});

test('dedupe case 3 is for feeds, incidents and raw rows with a keyPattern: a raw page WITHOUT a keyPattern that returns to an earlier content IS a change (its key is its content)', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const U = 'https://example.invalid/page';
  const config = { instance: 'kolwen', maxPerRun: 5, sources: [{ id: 'pg', name: 'Page', url: U, kind: 'raw', everyHours: 1 }] };
  const run = (n, body) => runWith({ kv, routes: { [U]: { body } }, send, now: DT0 + n * HOUR, config });
  await run(0, '# Limits\n10 ms\n');
  await run(1, '# Limits\n50 ms\n');
  await run(2, '# Limits\n10 ms\n');
  assert.strictEqual(sent.length, 3, 'hello, then both flips');
});

test('the recent-key memory is short: a feed that changes every hour keeps at most eight keys per source, and an unchanged run still writes nothing', async () => {
  const kv = fakeKv(); const { send } = counted();
  await baselined(kv, send);
  for (let n = 1; n <= 12; n++) await runWith({ kv, routes: oneAtom('v' + n, 'v' + (n - 1)), send, now: DT0 + n * HOUR, config: cfg(1) });
  const e = JSON.parse(kv.store.state).sources.s0;
  assert.ok(Array.isArray(e.seen) && e.seen.length <= 8 && e.seen.length >= 2, 'seen holds ' + JSON.stringify(e.seen && e.seen.length));
  kv.writes.length = 0;
  await runWith({ kv, routes: oneAtom('v12', 'v11'), send, now: DT0 + 13 * HOUR, config: cfg(1) });
  assert.deepStrictEqual(kv.writes, []);
});

test('dedupe, the claim only silences on SEEING another run: a finished run\'s old claim, and a read that shows nothing, never stop a report', async () => {
  const stale = fakeKv({ state: JSON.stringify({ v: 1, sources: {}, claim: { id: 'finished-run', t: Date.now() - 2 * HOUR } }) });
  const a = counted();
  await runWith({ kv: stale, routes: oneAtom('a1'), send: a.send, config: cfg(1) });
  assert.strictEqual(a.sent.length, 1, 'an hours-old claim is a finished run, not a contender');
  const blind = fakeKv(); const real = blind.get;
  blind.get = async (k, type) => (k === 'state' && blind.writes.includes('state') ? null : real(k, type)); // after the write, the read shows nothing at all
  const b = counted();
  const r = await runWith({ kv: blind, routes: oneAtom('a1'), send: b.send, config: cfg(1) });
  assert.strictEqual(b.sent.length, 1, 'no claim seen, so the run mails');
  assert.notStrictEqual(r.deduped, true);
});

test('a source whose stored key is another kind\'s (the old hash) is reported once as a change, and a source with no key is baselined silently: the README states exactly this', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const U = 'https://example.invalid/status';
  const config = { instance: 'kolwen', maxPerRun: 5, sources: [{ id: 'st', name: 'Status', url: U, kind: 'incidents', everyHours: 1 }, { id: 'later', name: 'Later', url: S0, kind: 'atom', everyHours: 1 }] };
  const state = { v: 1, sources: { st: { key: 'f'.repeat(16), title: 'old title' } } }; // a hash from the raw kind; `later` has no entry at all
  kv.store.state = JSON.stringify(state);
  const routes = { [U]: { body: statusBody(I3, I2, I1) }, [S0]: { body: atom('a1') } };
  const r = await runWith({ kv, routes, send, config });
  assert.deepStrictEqual([r.changed, r.baselined, r.emailed], [1, 1, true]);
  assert.match(sent[0].text, /Status: old title -> /);
  assert.doesNotMatch(sent[0].text, /Baselined/, 'the baseline report is for the first run of a fresh state only');
  assert.ok(JSON.parse(kv.store.state).sources.later.key, 'the keyless source was recorded');
});

// ---- the survivors of the first mutation table, each given the test that kills it ----------------------------------------------------------------------
test('dedupe case 3 on a state written before the memory existed (no seen list): the first change records the key it left, so A, B, A is still quiet', async () => {
  const kv = fakeKv({ state: JSON.stringify({ v: 1, sources: { s0: { key: parseFeed(atom('a1')).key, title: 'a1', link: 'https://example.invalid/r/a1' } } }) });
  const { sent, send } = counted();
  const run = (n, ...titles) => runWith({ kv, routes: oneAtom(...titles), send, now: DT0 + n * HOUR, config: cfg(1) });
  await run(1, 'b1', 'a1');
  assert.strictEqual(sent.length, 1);
  await run(2, 'a1');
  assert.strictEqual(sent.length, 1, 'A returned and was not mailed again');
});

test('the memory is kept in order of use: a key that returns is the newest of the memory, so the oldest one is what the ninth key pushes out', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); // a1
  const run = (n, t) => runWith({ kv, routes: oneAtom(t), send, now: DT0 + n * HOUR, config: cfg(1) });
  for (let n = 2; n <= 8; n++) await run(n, 'a' + n); // a1..a8: the memory is full
  await run(9, 'a1'); // a1 returns: quiet, and it becomes the newest of the memory
  await run(10, 'a9'); // a ninth distinct key pushes out the OLDEST (a2), not a1
  const before = sent.length;
  await run(11, 'a1');
  assert.strictEqual(sent.length, before, 'a1 is still remembered');
  await run(12, 'a2');
  assert.strictEqual(sent.length, before + 1, 'a2 was pushed out, so it is news again');
});

test('dedupe case 2a: a digest record that cannot be written is named in the summary and never unwinds the run', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  await baselined(kv, send); sent.length = 0;
  failOnce(kv, 'digest:last');
  const r = await runWith({ kv, routes: oneAtom('a2', 'a1'), send, now: DT0 + HOUR, config: cfg(1) });
  assert.strictEqual(r.emailed, true);
  assert.match(r.recordError, /KV put failed: digest:last/);
  assert.strictEqual(sent.length, 1);
});

test('dedupe case 1b names the run that gave way (deduped), and 1d: the slow run does not write back an older view of a source another run already moved', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const two = (a, b) => ({ [S0]: { body: atom(...a) }, 'https://example.invalid/s1': { body: atom(...b) } });
  await runWith({ kv, routes: two(['a1'], ['b1']), send, config: cfg(2) }); sent.length = 0;
  let release; const gate = new Promise((r) => { release = r; });
  // the slow run's upstream still shows a1 for s0 (a stale answer) and b2 for s1
  const slow = runOnce({ config: cfg(2), kv, fetchFn: async (u, i) => { await gate; return fakeFetch(two(['a1'], ['b2', 'b1']))(u, i); }, send, now: DT0 + 2 * HOUR, to: 't', from: 'f' });
  await runWith({ kv, routes: two(['a2', 'a1'], ['b1']), send, now: DT0 + HOUR, config: cfg(2) }); // the fast run moves s0 to a2
  release(); const late = await slow;
  const st = JSON.parse(kv.store.state).sources;
  assert.strictEqual(st.s0.title, 'a2', 'the slow run did not write s0 back to a1');
  assert.strictEqual(st.s1.title, 'b2');
  assert.strictEqual(sent.length, 2, 'a2 once, b2 once');
  assert.notStrictEqual(late.deduped, true, 'the slow run reported something of its own');
  // and a run with nothing of its own gives way and says so
  const kv2 = fakeKv(); const c2 = counted();
  await baselined(kv2, c2.send);
  let rel2; const gate2 = new Promise((r) => { rel2 = r; });
  const slow2 = runOnce({ config: cfg(1), kv: kv2, fetchFn: async (u, i) => { await gate2; return fakeFetch(oneAtom('a2', 'a1'))(u, i); }, send: c2.send, now: DT0 + 2 * HOUR, to: 't', from: 'f' });
  await runWith({ kv: kv2, routes: oneAtom('a2', 'a1'), send: c2.send, now: DT0 + HOUR, config: cfg(1) });
  rel2();
  assert.strictEqual((await slow2).deduped, true);
});

test('dedupe case 1e: a failure spell that another run already reported is not reported a second time by the slow run', async () => {
  const bad = { status: 500, body: '' };
  const seeded = () => fakeKv({ state: JSON.stringify({ v: 1, sources: { s0: { key: 'k', title: 't', fails: 2, hist: 'ff' } } }) }); // two failed runs in a row: the next one is the third, the report
  const kv = seeded(); const { sent, send } = counted();
  let release; const gate = new Promise((r) => { release = r; });
  const slow = runOnce({ config: cfg(1), kv, fetchFn: async () => { await gate; return new Response('', { status: 500 }); }, send, now: DT0 + 2 * HOUR, to: 't', from: 'f' });
  await runWith({ kv, routes: { [S0]: bad }, send, now: DT0 + HOUR, config: cfg(1) });
  release(); await slow;
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /Failing \(1\)/);
});

test('dedupe, the claim ignores an OLD claim that a stale read shows: only a recent one from another run gives way', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const old = JSON.stringify({ v: 1, sources: {}, claim: { id: 'finished-run', t: Date.now() - 2 * HOUR } });
  kv.store.state = old;
  const real = kv.get; let after = false; const realPut = kv.put;
  kv.put = async (k, v) => { await realPut(k, v); if (k === 'state') after = true; };
  kv.get = async (k, type) => (k === 'state' && after ? JSON.parse(old) : real(k, type)); // a stale location: the read after the write still shows the old claim
  await runWith({ kv, routes: oneAtom('a1'), send, config: cfg(1) });
  assert.strictEqual(sent.length, 1);
});

// ---- 2026-11-16l: ONE SOURCE, ONE ACCOUNT; hot and cold; the rows of the ledger's list --------------------------------------------------------------------
test('no URL is fetched by both accounts, and the busiest hour of the week of each stays under maxPerRun and the Free plan\'s 50 subrequests (the busiest run is in the failure message) -- RED before 16l, ten URLs were in both', async () => {
  const both = []; const seen = new Map(); const busiest = {};
  for (const name of ['kolwen.mjs', 'thecolliery.mjs']) {
    const c = await load(name);
    for (const s of c.sources) { const u = new URL(s.url).href; if (seen.has(u) && seen.get(u) !== c.instance) both.push(u); seen.set(u, c.instance); }
    busiest[c.instance] = Math.max(...Array.from({ length: 168 }, (_, h) => pickRun(c.sources, h, 1e9).run.length));
    assert.ok(busiest[c.instance] <= c.maxPerRun && busiest[c.instance] <= 45, `${c.instance}: the busiest hour asks for ${busiest[c.instance]} fetches, maxPerRun ${c.maxPerRun}, subrequest budget 50 (all: ${JSON.stringify(busiest)})`);
  }
  assert.deepStrictEqual(both, [], 'a URL read by both accounts');
});

test('a COLD source stays in the registry and never rides the cron; the tier and the key pattern are validated -- RED before 16l', () => {
  const src = (over) => ({ id: 'a', name: 'A', url: 'https://example.invalid/a', kind: 'raw', everyHours: 1, ...over });
  const list = [src({ id: 'hot' }), src({ id: 'cold', tier: 'cold' }), src({ id: 'warm', tier: 'hot' })];
  for (let h = 0; h < 24; h++) assert.ok(!pickRun(list, h, 99).run.some((s) => s.id === 'cold'), 'hour ' + h);
  assert.deepStrictEqual(pickRun(list, 3, 99).run.map((s) => s.id), ['hot', 'warm']);
  const bad = (o) => validateConfig({ instance: 'x', maxPerRun: 5, sources: [src(o)] });
  assert.match(bad({ tier: 'lukewarm' }), /tier must be one of hot, cold/);
  assert.match(bad({ kind: 'atom', keyPattern: 'x' }), /keyPattern belongs to a raw source/);
  assert.match(bad({ keyPattern: '(' }), /keyPattern is not a valid pattern/);
  assert.strictEqual(bad({ tier: 'cold', keyPattern: 'v\\d+' }), null);
});

test('windsurf: a page whose body moves on every render but whose newest release line holds still is NOT a change, and a new release line is -- RED before 16l (it was a hash: "? -> ?" in most digests)', async () => {
  const c = await load('thecolliery.mjs');
  const s = c.sources.find((x) => x.id === 'windsurf');
  assert.ok(s.keyPattern, 'the row reads its newest release line');
  const page = (build, ...versions) => `> ## Documentation Index\n\n# Devin Desktop changelog\n\nbuild ${build}\n\n${versions.map((v) => '**' + v + '**\n\nNovember 12, 2026\n').join('\n')}`;
  const a = await keyFor(s, page('aaa111', 'v3.12.59', 'v3.12.58'));
  const b = await keyFor(s, page('bbb222', 'v3.12.59', 'v3.12.58'));
  assert.strictEqual(a.key, b.key, 'two fetches of the same release list are one key');
  assert.strictEqual(a.title, '**v3.12.59**');
  const n = await keyFor(s, page('ccc333', 'v3.12.60', 'v3.12.59'));
  assert.notStrictEqual(n.key, a.key, 'a new release line moves the key');
  assert.strictEqual(await keyFor(s, 'no version here'), null, 'a page without the line is "no entry found", never a silent same');
  const was = await rawKey(page('aaa111', 'v3.12.59')); const now = await rawKey(page('bbb222', 'v3.12.59'));
  assert.notStrictEqual(was.key, now.key, 'positive control: the whole-page hash DID read the build id as news');
});

test('the ledger\'s registry list (WHATSNEW-LEDGER.md line 770): Goose and OpenCode at their new repositories with the flapping tags ignored; Cline, OpenHands and Kilo Code ignore theirs -- RED before 16l', async () => {
  const c = await load('thecolliery.mjs');
  const by = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  assert.strictEqual(by.goose.url, 'https://api.github.com/repos/aaif-goose/goose/releases?per_page=10');
  assert.strictEqual(by.opencode.url, 'https://api.github.com/repos/anomalyco/opencode/releases?per_page=10');
  const pick = (id, ...titles) => parseFeed(atom(...titles), { ignoreTitle: by[id].ignoreTitle })?.title;
  assert.strictEqual(pick('goose', 'gdk-1.0', 'windows-installer-test', 'v1.55.0'), 'v1.55.0');
  assert.strictEqual(pick('opencode', 'vscode-v0.3.0', 'github-v1.2.0', 'v2.1.0'), 'v2.1.0');
  assert.strictEqual(pick('cline', 'archive/old', 'v3.1.0'), 'v3.1.0');
  assert.strictEqual(pick('openhands', 'v1.23.0-r1', 'v1.28.1'), 'v1.28.1');
  assert.strictEqual(pick('kilo-code', 'kilo-v2-checkpoints-9', 'v7.8.15'), 'v7.8.15');
});

test('the eight readable sources of the nine of 2026-11-10 (Adobe refuses a bot and is dropped) are in the registries, each on one account, and the cold ones are cold; a program the daily updater installs is cold, its changelog is read at a day -- 16l', async () => {
  const k = await load('kolwen.mjs'); const t = await load('thecolliery.mjs');
  const K = Object.fromEntries(k.sources.map((s) => [s.id, s])); const T = Object.fromEntries(t.sources.map((s) => [s.id, s]));
  for (const [id, hours] of [['claude-dev-blog', 24], ['supabase-changelog', 12]]) assert.ok(K[id] && K[id].tier !== 'cold' && K[id].everyHours === hours, id);
  assert.deepStrictEqual([K['anthropic-engineering'].card, K['anthropic-engineering'].tier], ['news', undefined], 'the watcher alone reads a card row, so it left the cold read on 2026-12-25');
  for (const id of ['skillspector', 'git-for-windows', 'mcp-spec', 'nodejs-security', 'gitbook-changelog']) assert.strictEqual(T[id].tier, 'cold', id);
  for (const id of ['claude-code', 'codex', 'copilot-cli', 'mistral-vibe']) assert.strictEqual(T[id].tier, 'cold', id + ': the updater installs it');
  for (const id of ['antigravity', 'cursor']) assert.ok(T[id].tier !== 'cold' && T[id].everyHours >= 24, id + ': a changelog that says more than a version, at no shorter than a day');
  assert.strictEqual(K['claude-dev-blog'].url, 'https://claude.dev/rss.xml');
});

// 2026-11-17: a count of sources written in prose drifts the day a row moves (the 16l README said 41 and 63 against a live 37 and 64). The two docs and the two registries pin none; the check sees the
// shapes "41 sources", "(63 sources", "63 rows" and "sixty sources" is not a shape the house writes. Red-first: it fails on the 16l text.
test('no watcher doc or registry header pins a number of sources: a count in prose drifts silently -- RED before 2026-11-17', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const SHAPE = /\b\d+\s+(sources|rows|feeds)\b/i;
  const offenders = [];
  for (const f of ['README.md', 'sources/kolwen.mjs', 'sources/thecolliery.mjs']) {
    fs.readFileSync(path.join(here, f), 'utf8').split(/\r?\n/).forEach((l, i) => { if (!/^\s*\{ id: /.test(l) && SHAPE.test(l)) offenders.push(`${f}:${i + 1}`); });
  }
  assert.deepStrictEqual(offenders, [], 'a pinned count of sources');
  assert.ok(SHAPE.test('(63 sources; the chief deploys it)') && SHAPE.test('// 64 sources;') && !SHAPE.test('the sources of the week'), 'positive control: the check reads the shapes it is meant to');
});

// ---- 19c (UMB4-051 (d) (e), UMB4-052 (b)) ----
// A page keyed on its CONTENT (a raw page without keyPattern, a heading list) moves its key when anything in it moves, while the title the digest prints is its newest heading. When that heading
// held still the line read "X -> X", and when the page has no heading at all "? -> ?" (Windsurf before b015e83, Antigravity, Devin and Kiro since): a line that names nothing new. Such a change
// is still reported (an entry was edited or a section added below the newest heading), and its line now says what is known: the page changed, and its newest heading stayed.
test('a content-keyed change under the same newest heading says so, never "X -> X" or "? -> ?"; a real change keeps "from -> to" -- RED before 19c', async () => {
  const fetchOf = (body) => async () => new Response(body);
  const ag = await fetchSource({ id: 'antigravity', name: 'Google Antigravity', url: 'https://example.invalid/ag.md', kind: 'raw', everyHours: 1 }, { key: 'old', title: 'Antigravity App', link: '' }, fetchOf('# Changelog\n## Antigravity App\n- a new line\n'));
  const bare = await fetchSource({ id: 'bare', name: 'Bare page', url: 'https://example.invalid/bare.md', kind: 'raw', everyHours: 1 }, { key: 'old', title: '', link: '' }, fetchOf('no heading here, only text that moved\n'));
  const kiro = await fetchSource({ id: 'kiro', name: 'Kiro', url: 'https://example.invalid/kiro/', kind: 'headings', everyHours: 1 }, { key: 'Changelog | Terminal in Kiro Web | A', title: 'Terminal in Kiro Web', link: '' }, fetchOf('<h1>Changelog</h1><h2>Terminal in Kiro Web</h2><h2>B</h2>'));
  const real = await fetchSource({ id: 'devin', name: 'Devin', url: 'https://example.invalid/devin.md', kind: 'raw', everyHours: 1 }, { key: 'old', title: 'Sessions', link: '' }, fetchOf('## Security\n- x\n'));
  for (const r of [ag, bare, kiro, real]) assert.strictEqual(r.status, 'changed', r.source.id + ' is still reported');
  const d = buildDigest({ at: '2026-11-19T04:17:00.000Z', instance: 'thecolliery', results: [ag, bare, kiro, real] });
  assert.match(d.text, /^ {2}Google Antigravity: the page changed, its newest heading still "Antigravity App"$/m);
  assert.match(d.text, /^ {2}Bare page: the page changed \(no heading to name what is new\)$/m);
  assert.match(d.text, /^ {2}Kiro: the page changed, its newest heading still "Terminal in Kiro Web"$/m);
  assert.match(d.text, /^ {2}Devin: Sessions -> Security$/m, 'a heading that moved is still from -> to');
  assert.doesNotMatch(d.text, /\? -> \?|Antigravity App -> Antigravity App|Terminal in Kiro Web -> Terminal in Kiro Web/);
});

// The Coal* editor's survey (2026-11-19a): Jules leaves after 2026-12-31. The row carries the date (a dated drop, not a deletion today): pickRun stops picking a source the hour after its
// `until` day ends (UTC), and validateConfig takes only a real calendar date.
test('a source with until is picked through its last day (UTC) and never after; validateConfig refuses an until that is not a calendar date -- RED before 19c', () => {
  const s = { id: 'jules', name: 'Google Jules', url: 'https://example.invalid/j.md', kind: 'raw', everyHours: 1, until: '2026-12-31' };
  const hourOf = (iso) => Math.floor(Date.parse(iso) / 3600000);
  assert.deepStrictEqual(pickRun([s], hourOf('2026-12-31T23:00:00Z'), 10).run.map((x) => x.id), ['jules'], 'still read in the last hour of its day');
  assert.deepStrictEqual(pickRun([s], hourOf('2027-01-01T00:00:00Z'), 10).run, [], 'not read the hour after');
  const cfgOf = (until) => ({ instance: 'x', maxPerRun: 5, sources: [{ ...s, until }] });
  assert.strictEqual(validateConfig(cfgOf('2026-12-31')), null);
  for (const bad of ['soon', '2026-13-01', '2026-02-30', '2026-12-31T00:00:00Z', 20261231]) assert.match(validateConfig(cfgOf(bad)) ?? '', /until must be a calendar date/, String(bad));
});

test('thecolliery.mjs, the editor\'s survey of 2026-11-19: Claude Code\'s raw CHANGELOG keyed on its newest version heading; Jules dated out after 2026-12-31; OpenCode, Kilo Code and Goose drop their side tags -- RED before 19c', async () => {
  const c = await load('thecolliery.mjs');
  const by = (id) => c.sources.find((s) => s.id === id);
  const cc = by('claude-code-changelog');
  assert.ok(cc, 'the raw CHANGELOG row exists');
  assert.strictEqual(cc.url, 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md');
  assert.strictEqual(cc.kind, 'raw'); assert.notStrictEqual(cc.tier, 'cold', 'read by the cron: the releases feed (cold) omits the hook and -p lines');
  // 27e: this pinned "last" while it was the newest row; the SkillEvaluator row now follows it, so it pins the slot it was appended at, which no later row moves
  assert.strictEqual(idsOf(c).indexOf('claude-code-changelog'), 31, 'appended at the end of the list as it stood (the stagger rule), and no later row moved it');
  const k = await keyFor(cc, '# Changelog\n\n## 2.1.328\n\n- Added a hook line\n\n## 2.1.327\n- older\n');
  assert.strictEqual(k.title, '## 2.1.328');
  assert.strictEqual((await keyFor(cc, '# Changelog\n\n## 2.1.328\n\n- Added a hook line, edited\n')).key, k.key, 'an edit inside the newest entry is not a new version');
  assert.strictEqual(by('windsurf').url, 'https://docs.devin.ai/desktop/changelog.md', 'Devin Desktop is already read by its first bold version line (b015e83)');
  assert.strictEqual(by('jules').until, '2026-12-31');
  const skips = (id, title) => new RegExp(by(id).ignoreTitle, 'i').test(title);
  for (const title of ['process-daemon v0.6.0', 'process-daemon-v0.5.1']) assert.ok(skips('opencode', title), title);
  for (const title of ['JetBrains 7.2.1-rc.8', 'jetbrains/v7.2.1-rc.5: Merge pull request #16138 from Kilo-Org/glowing-badger']) assert.ok(skips('kilo-code', title), title);
  assert.ok(skips('goose', 'gdk-v0.1.0-alpha.14: chore(GDK): release v0.1.0-alpha.14 (#13468)'));
  for (const [id, title] of [['opencode', 'v2.3.2'], ['kilo-code', 'v7.8.27 (release)'], ['goose', 'v1.60.1']]) assert.ok(!skips(id, title), id + ' still reads ' + title);
});

// The house's new ground (2026-11-23): Google Cloud, Colab, the Gemini API's prices, the Open Source Initiative and the fully open model makers close the Kolwen list,
// appended at the END so no earlier slot moves; each at the address it serves from (no redirect hop), slow sources at 12 or 24 hours.
test('kolwen.mjs, 2026-11-23: the Google Cloud, Colab, Gemini pricing, OSI and fully open maker rows close the list, each read at its final address -- RED before 2026-11-23', async () => {
  const c = await load('kolwen.mjs');
  const want = ['gcp-compute-notes', 'gcp-run-notes', 'gcp-bigquery-notes', 'colab-blog', 'gemini-api-pricing', 'osi-news', 'hfapi-common-pile', 'hfapi-pleias', 'hfapi-huggingfacetb', 'hfapi-eleutherai', 'hfapi-marin', 'marin-releases'];
  // UMB4-383: these rows closed the list until the provider legal pages were appended after them, so the test pins the slots they were appended at (64 on), which no later row moves
  assert.deepStrictEqual(idsOf(c).slice(64, 64 + want.length), want);
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  for (const id of want) assert.ok([12, 24].includes(byId[id].everyHours), id);
  for (const id of ['gcp-compute-notes', 'gcp-run-notes', 'gcp-bigquery-notes']) assert.match(byId[id].url, /^https:\/\/docs\.cloud\.google\.com\/feeds\//, id + ' is read where cloud.google.com redirects');
  assert.strictEqual(byId['gemini-api-pricing'].url, 'https://aistudio.google.com/docs/pricing.md', 'the pricing page at the end of its two redirects');
  // 23b (the LLM chief's c221): the changelog row of the beat redirected the same way (ai.google.dev .md.txt -> aistudio .md.txt -> aistudio .md); its slot and kind stay
  assert.deepStrictEqual([byId['gemini-api-changelog'].url, byId['gemini-api-changelog'].kind, idsOf(c).indexOf('gemini-api-changelog')], ['https://aistudio.google.com/docs/changelog.md', 'raw', 10], 'the changelog at the end of its two redirects, same kind and slot');
  assert.strictEqual(byId['hfapi-swiss-ai'] && byId['hfapi-allenai'] ? 1 : 0, 1, 'swiss-ai and allenai were already rows, not added twice');
  assert.strictEqual(idsOf(c).indexOf('anthropic-engineering'), 63, 'no earlier slot moved');
});
// 27e (CWK3-020 (a), main's ruling 2026-11-27; the row as the umbrella auditor's 27f return gives it): the detector for the SkillEvaluator mover. The feed holds
// three kinds of entry today (read 2026-11-27): a release (`SkillEvaluator v1.2.1`), a `stable:` channel commit and a bare tag (`v1.1.0: feat...`). Only a
// release is news; the pattern ignores every title that does not open `SkillEvaluator v` and a digit.
test('thecolliery.mjs: the SkillEvaluator release watcher reads the releases feed once a day, reports a release and stays quiet on a stable: commit and a bare tag -- RED before 27e', async () => {
  const c = await load('thecolliery.mjs');
  const s = c.sources.find((x) => x.id === 'skillevaluator');
  assert.ok(s, 'the skillevaluator row is in the registry');
  assert.deepStrictEqual([s.name, s.url, s.kind, s.everyHours, s.tier], ['NVIDIA SkillEvaluator', 'https://api.github.com/repos/NVIDIA/SkillEvaluator/releases?per_page=10', 'github', 24, undefined]);
  // 29a: this pinned "last" while it was the newest row; the IANA tz row now follows it, so it pins the slot it was appended at, which no later row moves
  assert.strictEqual(idsOf(c).indexOf('skillevaluator'), 32, 'appended at the end of the list as it stood (the stagger rule)');
  assert.strictEqual(idsOf(c).indexOf('claude-code-changelog'), 31, 'no earlier slot moved');
  const pick = (...titles) => parseFeed(atom(...titles), { ignoreTitle: s.ignoreTitle })?.title;
  const STABLE = 'stable: chore(ci): pin the verified SkillEvaluator 1.2.1 bundle (#895)';
  const BARE = 'v1.1.0: feat(reporting): add a GitHub Actions annotations report format (#794)';
  assert.strictEqual(pick(STABLE, BARE, 'SkillEvaluator v1.2.1', 'SkillEvaluator v1.2.0'), 'SkillEvaluator v1.2.1', 'a release under a stable: commit and a bare tag is the one reported');
  assert.strictEqual(pick('SkillEvaluator v1.3.0', STABLE), 'SkillEvaluator v1.3.0', 'a release at the top is reported');
  assert.strictEqual(pick(STABLE, BARE), undefined, 'a feed whose entries are a stable: commit and a bare tag reports nothing');
  assert.strictEqual(pick('skillevaluator v2.0.0'), 'skillevaluator v2.0.0', 'the pattern is read case-blind, as the watcher builds it');
});
// ---- 29a (queue row UMB4-120, the owner 2026-11-28): the house watcher learns of a new IANA tz release the day it is published. A refund window at Kolwen ends at "the end of
// the customer's 14th day" in the customer's own zone, so a rule change inside an open window moves its end. The source is the tags of the maintainer's repository (eggert/tz), read since
// 2026-12-25 as a list of GitHub's REST API (that day: HTTP 200, ten entries, newest `2026f`, every name four digits and a letter). The mail list tz-announce and data.iana.org's releases directory carry
// no feed of their own. The names below are that list's first three.
const TZ_NAMES = ['2026f', '2026e', '2026d'];

test('thecolliery.mjs: the IANA tz release watcher reads the maintainer\'s tags once a day, reports the newest release tag and stays quiet on a tag that is not a release -- RED before 29a', async () => {
  const c = await load('thecolliery.mjs');
  const s = c.sources.find((x) => x.id === 'iana-tz');
  assert.ok(s, 'the iana-tz row is in the registry');
  assert.deepStrictEqual([s.name, s.url, s.kind, s.everyHours, s.tier], ['IANA tz database releases', 'https://api.github.com/repos/eggert/tz/tags?per_page=10', 'github', 24, undefined]);
  assert.strictEqual(idsOf(c).indexOf('iana-tz'), 33, 'appended at the end of the list as it stood (the stagger rule); 29d put the ScubaGear row after it, so this pins its slot');
  assert.strictEqual(idsOf(c).indexOf('skillevaluator'), 32, 'no earlier slot moved');
  const pick = async (...names) => keyFor(s, ghTags(...names));
  const r = await pick(...TZ_NAMES);
  assert.deepStrictEqual([r.title, r.link], ['2026f', 'https://github.com/eggert/tz/releases/tag/2026f'], 'the newest release tag of the saved list');
  const over = async (name) => (await pick(name, ...TZ_NAMES)).title;
  assert.strictEqual(await over('2026g-rc1'), '2026f', 'a tag that is not a release (a release candidate) is skipped, the release under it is the one reported');
  assert.strictEqual(await over('2026g'), '2026g', 'a new release at the top is reported');
  assert.strictEqual(await over('v1'), '2026f', 'a bare name is not a tz release');
  assert.strictEqual(await over('2026fx'), '2026fx', 'a tag of two letters is a release (29d, the auditor\'s LOW 6.1: the project may name a release past z)');
  assert.strictEqual(await over('2026fxy'), '2026f', 'the pattern is anchored at the end: a name of three letters is not a release');
  assert.strictEqual(await over('x2026g'), '2026f', 'the pattern is anchored at the start');
  assert.strictEqual(await pick('none'), null, 'a list whose only tag is not a release reports nothing');
});
// ---- 29d (queue row UMB4-122 part (a), the owner 2026-11-28 "ตกลง ลงแถวคิวทั้งสองอย่างเลย"): the house watcher learns of a new ScubaGear release the week it is published, because the M365 checklist is a snapshot of one
// baseline version (v2.0.0, 2026-10-22: the Defender baseline retired into the Security Suite baseline) and the tool does not announce itself. The source is the releases of CISA's repository
// (cisagov/ScubaGear), read since 2026-12-25 as a list of GitHub's REST API (that day: HTTP 200, ten entries, newest v2.0.0, every title a bare tag name). The names below are that list's first three.
const SCUBA_NAMES = ['v2.0.0', 'v1.8.0', 'v1.7.1'];

test('thecolliery.mjs: the ScubaGear release watcher reads CISA\'s releases once a day and reports the newest release -- RED before 29d (UMB4-122 (a))', async () => {
  const c = await load('thecolliery.mjs');
  const s = c.sources.find((x) => x.id === 'scubagear');
  assert.ok(s, 'the scubagear row is in the registry');
  assert.deepStrictEqual([s.name, s.url, s.kind, s.everyHours, s.tier, s.ignoreTitle], ['CISA ScubaGear releases (the SCuBA Microsoft 365 baselines)', 'https://api.github.com/repos/cisagov/ScubaGear/releases?per_page=10', 'github', 24, undefined, undefined]);
  // UMB4-230: this pinned "last" while it was the newest row; the Claude changelog row now follows it, so it pins the slot it was appended at, which no later row moves
  assert.strictEqual(idsOf(c).indexOf('scubagear'), 34, 'appended at the end of the list as it stood (the stagger rule)');
  assert.strictEqual(idsOf(c).indexOf('iana-tz'), 33, 'no earlier slot moved');
  assert.strictEqual((await keyFor(s, ghList(...SCUBA_NAMES))).title, 'v2.0.0', 'the newest release of the saved list');
  assert.strictEqual((await keyFor(s, ghList('v2.1.0', ...SCUBA_NAMES))).title, 'v2.1.0', 'a new release at the top is what the watcher reports, so a change of key reaches the digest');
});

// UMB4-230 (the owner 2026-12-06): Claude's product-wide changelog joins TheColliery's instance. The page is one HTML document of about 700 KB whose first entry link stands at about 78 KB (read 2026-12-06),
// past the 64 KB every source is read to, so the row carries its own `bodyCap`; the key is the newest entry's own slug (`/changelog/<slug>`), so an entry is news once while it is among the source's last eight keys, whatever its heading says.
const CLAUDE_KEY = '(?<=href="/changelog/)[a-z0-9][a-z0-9-]*(?=")';
const bigPage = (padBytes, ...slugs) => '<html><head>' + 'x'.repeat(padBytes) + '</head><body><a href="/changelog?stage=beta">Beta</a>' + slugs.map((s, i) => `<article data-post=""><span>Dec ${4 - i}, 2026</span><h2><a href="/changelog/${s}">Title of ${s}</a></h2></article>`).join('') + '</body></html>';

test('thecolliery.mjs: the Claude changelog row stands at slot 35, a raw page keyed on the newest entry\'s own slug, read past the 64 KB default; the earlier slots hold and the busiest hour grows by one at most, inside the budget -- RED before UMB4-230', async () => {
  const c = await load('thecolliery.mjs');
  const s = c.sources[35];
  assert.deepStrictEqual([s.id, s.url, s.kind, s.everyHours, s.keyPattern], ['claude-changelog', 'https://claude.com/changelog', 'raw', 24, CLAUDE_KEY]);
  const { BODY_CAP_MAX } = await import('./watcher.mjs');
  assert.ok(BODY_CAP_MAX > BODY_CAP && s.bodyCap > BODY_CAP && s.bodyCap <= BODY_CAP_MAX, `bodyCap ${s.bodyCap} reaches past ${BODY_CAP} and stays under the ceiling ${BODY_CAP_MAX}`);
  assert.ok(s.bodyCap >= 131072, 'the cap is well past the first entry link, which stood at about 78 KB on 2026-12-06 (a page that grows its head keeps its margin)');
  assert.strictEqual(idsOf(c)[34], 'scubagear', 'appended at the end: no earlier slot moved');
  assert.strictEqual(validateConfig(c), null);
  const busiest = (list) => Math.max(...Array.from({ length: 168 }, (_, h) => pickRun(list, h, 1e9).run.length));
  assert.ok(busiest(c.sources) <= c.maxPerRun && busiest(c.sources) <= 45, `the busiest hour asks for ${busiest(c.sources)} fetches against maxPerRun ${c.maxPerRun} and 50 subrequests`);
  assert.ok(busiest(c.sources.slice(0, 36)) - busiest(c.sources.slice(0, 35)) <= 1, 'one more source adds at most one fetch to the worst hour');
});

test('a source with a bodyCap is read that far and no further; the same page without one has no entry in its first 64 KB; the key is the newest slug, so a new entry is one change and a re-render is none -- RED before UMB4-230', async () => {
  const src = { id: 'claude-changelog', name: 'Claude', url: 'https://example.invalid/changelog', kind: 'raw', keyPattern: CLAUDE_KEY };
  const page = bigPage(77000, 'newest-entry', 'older-entry');
  const route = (body) => ({ [src.url]: { body } });
  const plain = await fetchSource(src, undefined, fakeFetch(route(page)));
  assert.strictEqual(plain.status, 'error');
  assert.match(plain.error, /no entry found/, 'past the default cap the entry is not seen, and the miss is loud');
  const capped = { ...src, bodyCap: 163840 };
  const first = await fetchSource(capped, undefined, fakeFetch(route(page)));
  assert.deepStrictEqual([first.status, first.key, first.to], ['new', 'newest-entry', 'newest-entry']);
  const same = await fetchSource(capped, { key: 'newest-entry', title: 'newest-entry' }, fakeFetch(route(bigPage(77100, 'newest-entry', 'older-entry'))));
  assert.strictEqual(same.status, 'same', 'a render whose head moved but whose first entry holds still is no news');
  const fresh = await fetchSource(capped, { key: 'newest-entry', title: 'newest-entry' }, fakeFetch(route(bigPage(77000, 'brand-new-entry', 'newest-entry'))));
  assert.deepStrictEqual([fresh.status, fresh.from, fresh.to], ['changed', 'newest-entry', 'brand-new-entry']);
  let pulled = 0;
  const chunk = new TextEncoder().encode('x'.repeat(16384));
  const stream = new ReadableStream({ pull(ctl) { pulled += chunk.length; ctl.enqueue(chunk); } });
  const endless = await fetchSource({ ...capped, kind: 'raw', keyPattern: undefined }, undefined, async () => new Response(stream, { status: 200 }));
  assert.strictEqual(endless.status, 'new');
  assert.ok(pulled > BODY_CAP + 2 * chunk.length && pulled <= 163840 + 2 * chunk.length, 'pulled ' + pulled);
});

test('validateConfig: bodyCap is an integer above the default read and at most the ceiling -- RED before UMB4-230', () => {
  const src = (over) => ({ id: 'a', name: 'A', url: 'https://example.invalid/a', kind: 'raw', everyHours: 1, ...over });
  const bad = (o) => validateConfig({ instance: 'x', maxPerRun: 5, sources: [src(o)] });
  assert.strictEqual(bad({ bodyCap: 163840 }), null);
  for (const v of ['163840', 1.5, 1000, 65536, 262145, -1]) assert.match(bad({ bodyCap: v }) ?? 'accepted', /bodyCap must be an integer above 65536 and at most 262144/, JSON.stringify(v));
});
test('the README and the antenna note carry the bodyCap field and the big-or-small rule: per vendor, equal coverage, the same instance, a state page never covered -- RED before UMB4-230', () => {
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(readme, /`bodyCap`\*\* \(bytes/);
  assert.match(readme, /Claude's product-wide changelog/);
  const note = fs.readFileSync(path.join(HERE, 'ANTENNA.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(note, /## 5\. Big feed or small feeds, per vendor/);
  assert.match(note, /covers it EQUALLY and the big source sits in the SAME instance/);
  assert.match(note, /A state page .* is a different kind of source and is never "covered" by a changelog/);
  assert.match(note, /`bodyCap` \(bytes, above the default 64 KB/);
});
test('the README no longer says GitHub is watched by label, and the antenna note records the first cut and why -- RED before the UMB4-230 cut', () => {
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  assert.doesNotMatch(readme, /by label/);
  assert.match(readme, /GitHub's own changelog,/);
  const note = fs.readFileSync(path.join(HERE, 'ANTENNA.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(note, /The first cut: GitHub's six label feeds/);
  assert.match(note, /each label URL answered 301 to `https:\/\/blog\.github\.com\/changelog\/feed\/`/);
  assert.doesNotMatch(note, /The two lists today: TheColliery 41 sources/);
});
// UMB4-230 third push (the auditor's 06s, main's rulings of 2026-12-06 13:1x): a raw row WITH a keyPattern keys on an item (a release line, an entry slug), so it keeps its recent keys like a feed and an item is news once while it is among the last eight keys; the exact edges of bodyCap; the docs say what the code and the sources say.
const rawPatternConfig = (row = {}) => ({ instance: 'thecolliery', maxPerRun: 5, sources: [{ id: 'pg', name: 'Page', url: 'https://example.invalid/page', kind: 'raw', keyPattern: CLAUDE_KEY, bodyCap: 163840, everyHours: 1, ...row }] });

test('a raw row WITH a keyPattern keeps its recent keys: A, B, A reports B once and A is not news again while it is among the last eight keys, and a slug never seen is still news -- RED before the 06s.5 ruling', async () => {
  const kv = fakeKv(); const { sent, send } = counted();
  const config = rawPatternConfig();
  const U = config.sources[0].url;
  const run = (n, ...slugs) => runWith({ kv, routes: { [U]: { body: bigPage(1000, ...slugs) } }, send, now: DT0 + n * HOUR, config });
  await run(0, 'entry-a', 'entry-0');
  assert.strictEqual(sent.length, 1, 'the hello digest');
  await run(1, 'entry-b', 'entry-a');
  assert.strictEqual(sent.length, 2, 'B is news');
  const back = await run(2, 'entry-a', 'entry-0');
  assert.deepStrictEqual([back.changed, back.emailed], [0, false]);
  assert.strictEqual(sent.length, 2, 'A, which was reported, is not news when it is the newest again');
  assert.strictEqual(JSON.parse(kv.store.state).sources.pg.key, 'entry-a', 'the stored newest follows the page');
  await run(3, 'entry-c', 'entry-a');
  assert.strictEqual(sent.length, 3, 'C was never seen');
  await run(4, 'entry-b', 'entry-c');
  assert.strictEqual(sent.length, 3, 'B was seen two reports ago: still no news');
});

test('Windsurf\'s real row: a new release line is reported once, a line that goes is quiet, and a body that moves on every render is no news', async () => {
  const row = (await load('thecolliery.mjs')).sources.find((s) => s.id === 'windsurf');
  assert.ok(row && row.kind === 'raw' && row.keyPattern, 'Windsurf is a raw row with a keyPattern');
  const kv = fakeKv(); const { sent, send } = counted();
  const config = { instance: 'thecolliery', maxPerRun: 5, sources: [{ ...row, everyHours: 1 }] };
  const page = (n, ...vs) => `# Changelog\n\nbuild ${n}\n` + vs.map((v) => `\n**${v}**\n- a line\n`).join('');
  const run = (n, ...vs) => runWith({ kv, routes: { [row.url]: { body: page(n, ...vs) } }, send, now: DT0 + n * 24 * HOUR, config });
  await run(0, 'v1.2.0', 'v1.1.0'); await run(1, 'v1.2.0', 'v1.1.0');
  assert.strictEqual(sent.length, 1, 'hello, and a new build under the same lines is quiet');
  await run(2, 'v1.3.0', 'v1.2.0', 'v1.1.0');
  assert.strictEqual(sent.length, 2); assert.ok(sent[1].text.includes('it now says "**v1.3.0**": 1 new heading') && sent[1].text.includes('\n| # **v1.3.0**\n') && !sent[1].text.includes('a line'), sent[1].text);
});

test('the Claude changelog row, end to end through its real configuration: a new entry is reported once with its slug and its heading', async () => {
  const row = (await load('thecolliery.mjs')).sources[35];
  assert.strictEqual(row.id, 'claude-changelog');
  const kv = fakeKv(); const { sent, send } = counted();
  const config = { instance: 'thecolliery', maxPerRun: 5, sources: [{ ...row, everyHours: 1 }] };
  const run = (n, ...slugs) => runWith({ kv, routes: { [row.url]: { body: bigPage(77000 + n, ...slugs) } }, send, now: DT0 + n * 24 * HOUR, config });
  await run(0, 'one', 'zero'); await run(1, 'two', 'one', 'zero'); await run(2, 'two', 'one', 'zero');
  assert.strictEqual(sent.length, 2, 'hello, then two'); assert.ok(sent[1].text.includes('it now says "two": 2 new headings') && sent[1].text.includes('\n| # two\n| # Title of two\n'), sent[1].text);
});

test('bodyCap\'s two exact edges are allowed: 65537 (one byte above the default) and 262144 (the ceiling itself); 65536 and 262145 are not', () => {
  const src = (o) => ({ id: 'pg', name: 'P', url: 'https://example.invalid/p', kind: 'raw', everyHours: 6, ...o });
  const check = (bodyCap) => validateConfig({ instance: 'x', maxPerRun: 5, sources: [src({ bodyCap })] });
  assert.strictEqual(check(65537), null);
  assert.strictEqual(check(262144), null);
  assert.notStrictEqual(check(65536), null);
  assert.notStrictEqual(check(262145), null);
});

test('the docs say what the sources and the code say: the owner\'s words verbatim with their times, "may move", the redirect as read, the depth comparison required again, a cut moves every later slot, the kinds table and the recall rule -- RED before the 06s fixes', () => {
  const read = (f) => fs.readFileSync(path.join(HERE, f), 'utf8').replace(/\s+/g, ' ');
  const note = read('ANTENNA.md');
  assert.match(note, /\(11:2x\)[^"]*"เพิ่ม แล้วก็ถ้ารายย่อย \+ รายใหญ่เท่ากัน เราอาจจะตัดรายย่อยทิ้งได้"/);
  assert.match(note, /\(11:3x\)[^"]*"ถ้าเป็นแบบที่ว่าใช้โปรดักซ์น้อย เราใช้ตัวย่อยไปก่อน แต่ถ้าเริ่มใช้โปรดักซ์เยอะขึ้น ก็อาจจะต้องขยับตัวใหญ่"/);
  assert.match(note, /and may move to the vendor's big changelog as its use widens/);
  assert.doesNotMatch(note, /and moves to the vendor's big changelog/);
  assert.doesNotMatch(note, /the same minute/);
  assert.match(note, /each label URL answered 301 to `https:\/\/blog\.github\.com\/changelog\/feed\/`/);
  assert.match(note, /the big row's own URL \(`github\.blog\/changelog\/feed\/`\) answered the same 301 to the same place/);
  assert.match(note, /justified by those identical bodies and by nothing more/);
  assert.match(note, /the depth-and-cadence comparison of this section is made again before the cut is trusted/);
  assert.doesNotMatch(note, /so the cut stands/);
  assert.match(note, /A cut moves every later slot/);
  assert.match(note, /`until` or `tier: 'cold'` drops a row from the cron without moving them/);
  const readme = read('README.md');
  assert.match(readme, /a hash of the first 64 KB \(the first `bodyCap` bytes when the source sets one\), or, with a `keyPattern`, the first match of the pattern/);
  assert.match(readme, /A `raw` source WITH a `keyPattern` keeps them too/);
  assert.doesNotMatch(readme, /A `raw` or `headings` source keeps none/);
  const reg = fs.readFileSync(path.join(HERE, 'sources', 'thecolliery.mjs'), 'utf8').replace(/\s+/g, ' ');
  assert.match(reg, /answered 301 to the unfiltered changelog feed at blog\.github\.com\/changelog\/feed\//);
  assert.match(reg, /an entry is news once/);
});

// UMB4-231 (the auditor's 06u.1, deferred from #330): "news once" is bounded by the keys a source keeps, the last SEEN_MAX = 8, so the words at the three sites carry the bound and the code is unchanged.
test('"news once" is bounded by the last eight keys at its three sites: the registry comment, the antenna note section 5 and this file\'s own test title -- RED before UMB4-231', () => {
  const read = (...p) => fs.readFileSync(path.join(HERE, ...p), 'utf8').replace(/\s+/g, ' ');
  const BOUND = 'news once while it is among the source\'s last eight keys';
  const bare = new RegExp('news ' + 'once(?! while it is among the source\'s last eight keys)', 'i');
  const reg = read('sources', 'thecolliery.mjs');
  const note = read('ANTENNA.md');
  const self = read('watcher.test.mjs');
  assert.ok(reg.includes('an entry is ' + BOUND), 'the registry comment names the bound');
  assert.ok(note.includes('an entry is ' + BOUND), 'section 5 of the antenna note names the bound');
  assert.doesNotMatch(reg, bare, 'no bare "news ' + 'once" left in the registry');
  assert.doesNotMatch(note, bare, 'no bare "news ' + 'once" left in the antenna note');
  assert.ok(self.includes('A, B, A reports B once and A is not news ' + 'again while it is among the last eight keys'), 'this file\'s test title says what the code keeps');
  assert.ok(!self.includes('reports B once and never A' + ' again'), 'the absolute title is gone');
  assert.ok(self.includes('a key that returns: A, B, A reports B once and A is not ' + 'reported again while it is among the last eight keys'), 'the feed twin\'s title says the same bound (06ac.1)');
  assert.ok(!self.includes('reports B once and never ' + 'reports A again'), 'the feed twin\'s absolute title is gone');
});

test('the bound those words state is the code\'s: a slug stays recalled through seven newer ones and is news again after eight (SEEN_MAX 8) -- UMB4-231', async () => {
  for (const [newer, news] of [[7, false], [8, true]]) {
    const kv = fakeKv(); const { sent, send } = counted();
    const config = rawPatternConfig();
    const U = config.sources[0].url;
    const run = (n, ...slugs) => runWith({ kv, routes: { [U]: { body: bigPage(1000, ...slugs) } }, send, now: DT0 + n * HOUR, config });
    await run(0, 'entry-a', 'entry-0');
    for (let i = 1; i <= newer; i++) await run(i, `entry-n${i}`, 'entry-0');
    const before = sent.length;
    await run(newer + 1, 'entry-a', 'entry-0');
    assert.strictEqual(sent.length - before, news ? 1 : 0, `A after ${newer} newer slugs ${news ? 'is news again' : 'is still recalled'}`);
  }
});
// UMB4-383 (the owner 2026-12-20): the provider legal pages sit at the slots they were appended at (76 on), so a later append moves none of them and re-pins
// nothing here; read once a day, a card row once a week. A row keys on the page's own date (or, where the page has none and
// two reads were byte-equal, a hash of the page; the GitHub site policy on its commits), so a new date is ONE change and a page that only re-renders is quiet.
test('kolwen.mjs, UMB4-383: the provider legal pages sit at slots 76 on, daily or, on a card, weekly; a moved date is one change, a re-render around the same date is quiet, a date past 64 KB is read -- RED before UMB4-383', async () => {
  const c = await load('kolwen.mjs');
  const want = ['terms-anthropic-consumer', 'terms-anthropic-commercial', 'terms-anthropic-aup', 'terms-anthropic-credit', 'terms-anthropic-directory-terms', 'terms-anthropic-directory-policy', 'terms-claude-code-legal', 'terms-resend-aup', 'terms-cloudflare', 'terms-cloudflare-devplatform', 'terms-mega', 'terms-coderabbit', 'terms-paddle-seller', 'terms-paddle-refund', 'terms-paddle-buyer', 'terms-paddle-prohibited', 'terms-runpod', 'terms-fourcorners', 'terms-google-apis', 'terms-google-antigravity', 'terms-gemini-api', 'terms-google-one', 'terms-cursor-aup', 'terms-groq', 'terms-nvidia-api-trial', 'terms-openrouter', 'terms-openrouter-privacy', 'terms-openrouter-dpa', 'terms-sealion', 'terms-gemma', 'terms-openai-usage', 'terms-openai-services', 'terms-thaillm', 'terms-github-site-policy'];
  assert.deepStrictEqual(idsOf(c).slice(76, 76 + want.length), want);
  assert.strictEqual(idsOf(c).indexOf('marin-releases'), 75, 'appended after the last row as it stood: no earlier slot moved');
  const byId = Object.fromEntries(c.sources.map((s) => [s.id, s]));
  const { BODY_CAP_MAX } = await import('./watcher.mjs');
  for (const id of want) {
    const s = byId[id];
    assert.strictEqual(s.everyHours, s.card && !['terms-mega', 'terms-runpod', 'terms-fourcorners'].includes(id) ? 168 : 24, id);
    assert.strictEqual(s.kind, id === 'terms-github-site-policy' ? 'github' : 'raw', id + ' kind');
    if (s.bodyCap !== undefined) assert.ok(s.bodyCap > BODY_CAP && s.bodyCap <= BODY_CAP_MAX, id + ' bodyCap inside the ceiling');
  }
  for (const gone of ['policies.google.com/terms', 'dev.meta.ai/', 'openai.com/policies/business-terms']) assert.ok(!c.sources.some((s) => s.url.includes(gone)), gone + ' is left out (no date in reach, or a redirect to another row)');
  assert.strictEqual(validateConfig(c), null);

  // end to end through a real row (a card row, so a read a day): baseline, a re-render with the same date, then a new date
  const row = byId['terms-openrouter'];
  const page = (noise, date) => '<html><head><meta name="build" content="' + 'x'.repeat(47000) + noise + '"></head><body><h1>Terms of Service</h1><p><em>Last Updated: ' + date + '</em></p><p>Welcome.</p></body></html>';
  const kv = fakeKv(); const { sent, send } = counted();
  const config = { instance: 'kolwen', maxPerRun: 5, sources: [{ ...row, everyHours: 1 }] };
  const run = (n, noise, date) => runWith({ kv, routes: { [row.url]: { body: page(noise, date) } }, send, now: DT0 + n * 24 * HOUR, config });
  await run(0, 'build-a', 'August 31, 2026');
  const base = sent.length;
  await run(1, 'build-b', 'August 31, 2026');
  assert.strictEqual(sent.length, base, 'a re-render around the same date is quiet');
  await run(2, 'build-c', 'September 9, 2026');
  assert.strictEqual(sent.length, base + 1, 'a new date is one change');
  assert.ok(sent.at(-1).text.includes('the page changed, it now says "Last Updated: September 9, 2026"'), sent.at(-1).text);

  // a date that stands past the default 64 KB is read through the row's own bodyCap
  const one = byId['terms-google-one'];
  const far = 'y'.repeat(221000) + '<h1>Additional Terms of Service</h1><span>Last Modified: October 1, 2026 |</span>';
  const r = await fetchSource(one, null, fakeFetch({ [one.url]: { body: far } }));
  assert.deepStrictEqual([r.status, r.to], ['new', 'Last Modified: October 1, 2026']);

  // the two Paddle rows key on the date that closes the article, so a bold date added higher up the page does not take the key
  for (const id of ['terms-paddle-refund', 'terms-paddle-buyer']) {
    const paddle = (top) => '<main><div><div><div><p><strong>' + top + '</strong></p><p>Terms text.</p><p><strong>31 March 2026</strong></p></div></div></div></main><footer></footer>';
    const k = await keyFor(byId[id], paddle('1 January 2027'), null);
    assert.strictEqual(k?.key, '31 March 2026', id + ' keys on the closing date, not the first bold date');
  }
});

test('a row with `text` keys on the words of that part of its page: what the site builds around it is quiet, a changed word is not, and a page without the part is no entry', async () => {
  const byId = Object.fromEntries((await load('kolwen.mjs')).sources.map((s) => [s.id, s]));
  const page = (build, menu, words) => `<!DOCTYPE html><html><head><script src="/app.${build}.js"></script></head><body class="v-${build}"><main data-id="${build}"><header>${menu}</header><section><h1 class="c-${build}">Additional<br class="c-${build}">Terms of Service</h1></div><section class="c-${build}"><p id="view-${build}">${words}</p></section></section></main><footer>${menu}</footer></body></html>`;
  const key = async (id, ...p) => (await keyFor(byId[id], page(...p)))?.key;
  const ag = 'terms-google-antigravity', eu = 'eu-code-ai-generated-content', was = 'You agree to these terms.';
  for (const id of [ag, eu]) {
    assert.strictEqual(await key(id, 'b2', 'Menu', was), await key(id, 'a1', 'Menu', was), id + ': another build, the same words');
    assert.notStrictEqual(await key(id, 'a1', 'Menu', 'You agree to these new terms.'), await key(id, 'a1', 'Menu', was), id + ': another word');
    assert.strictEqual(await keyFor(byId[id], '<html><body><p>Be right back.</p></body></html>'), null, id + ': the part is not there');
  }
  assert.strictEqual(await key(ag, 'a1', 'A new menu', was), await key(ag, 'a1', 'Menu', was), 'the menu is no part of the article');
  assert.match((await keyFor(byId[ag], page('a1', 'Menu', was))).title, /^Additional ?Terms of Service$/);
  const parts = (inside, below, after) => '<html><body><main><section><h1>Terms</h1><section><p>' + inside + '</p></section><p>' + below + '</p></section><section><p>' + after + '</p></section></main><footer>Menu</footer></body></html>';
  for (const id of [ag, eu]) {
    const first = (await keyFor(byId[id], parts('one', 'two', 'three'))).key;
    for (const changed of [['ONE', 'two', 'three'], ['one', 'TWO', 'three'], ['one', 'two', 'THREE']]) assert.notStrictEqual((await keyFor(byId[id], parts(...changed))).key, first, id + ': a word in a section inside the article, below it, or in a section after it: ' + changed);
  }
  const inner = { kind: 'raw', text: '(?<=<main>)[\\s\\S]*(?=</main>)' }, html = (build) => '<html><main>Terms <h2 class="' + build + '">apply</h2> &amp; bind.</main></html>';
  assert.deepStrictEqual(await keyFor(inner, html('b2')), await keyFor(inner, html('a1')), 'a part that begins with a word is still a part of an HTML page'); assert.strictEqual((await keyFor(inner, html('a1'))).title, 'apply');
  const plain = { kind: 'raw', text: '<[\\s\\S]*' };
  assert.notStrictEqual((await keyFor(plain, 'a < b\n<c> one')).key, (await keyFor(plain, 'a < b\n<d> one')).key, 'a plain page whose part begins with "<" is still plain');
  const check = (over) => { const c = cfg(1); c.sources[0] = { id: 'x', name: 'x', url: 'https://example.invalid/', kind: 'raw', everyHours: 24, ...over }; return validateConfig(c) ?? ''; };
  assert.match(check({ text: '(' }), /text is not a valid pattern/); assert.match(check({ text: 'a', kind: 'rss' }), /text belongs to a raw source/); assert.match(check({ text: 'a', keyPattern: 'b' }), /text and keyPattern/); assert.match(check({ text: 'a', card: 'terms' }), /text belongs to a raw source/);
  assert.strictEqual(check({ text: 'a' }), '');
});
