// What the mirror may take away by itself, and what it never does: each rule of README.md, "What it takes away", played over made-up days. No request leaves this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as mirror from './mirror.mjs';
import worker from './worker.mjs';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000, T0 = Date.parse('2027-01-01T03:23:00Z'), API = 'https://api.github.com/repos/DemoOrg/';
const ZIP = 'a.zip', SUMS = 'SHA256SUMS.txt', NOTES = '.mirror/notes.json';
const day = (n) => new Date(T0 + n * DAY).toISOString().slice(0, 10);

// One GitHub, one bucket, one mailbox and a calendar. `w.daily()` is the next day's run with its mail, `w.event(repo)` a webhook delivery's run on the same day.
// `w.answer(what, repo, name)` may give another answer than GitHub's own; `w.fault(op, key)` may make the bucket fail.
function world(tools = ['alpha', 'beta', 'gamma']) {
  const hub = new Map(tools.map((t) => [t, new Map()])), bytes = new Map(), objects = new Map(); let ids = 100, tick = 0;
  const w = { now: T0 - DAY, mails: [], deleted: [], puts: [], asked: [], tools, hub, objects, answer: () => undefined, fault: () => false, sendFails: false };
  const asset = (repo, name, body) => { const id = ids++; bytes.set(id, body); return { name, state: 'uploaded', size: Buffer.byteLength(body), url: `${API}${repo}/releases/assets/${id}`, digest: 'sha256:' + sha(body) }; };
  w.publish = (repo, tag, { files = [ZIP, SUMS], pre = tag.includes('-'), salt = '' } = {}) => { hub.get(repo).set(tag, { id: ids++, tag_name: tag, draft: false, prerelease: pre, published_at: new Date(w.now + 1000 * tick++).toISOString(), assets: files.map((f) => asset(repo, f, repo + tag + f + salt)) }); };
  w.withdraw = (repo, tag) => hub.get(repo).delete(tag);
  w.takeOut = (repo, tag, ...files) => { const r = hub.get(repo).get(tag); for (const a of r.assets.filter((x) => files.includes(x.name))) bytes.delete(Number(a.url.split('/').pop())); r.assets = r.assets.filter((x) => !files.includes(x.name)); };
  w.reload = (repo, tag, file, body) => { w.takeOut(repo, tag, file); hub.get(repo).get(tag).assets.push(asset(repo, file, body)); };
  // the house's own move of its one pre-release: the same Release, emptied, under the new tag, with new files
  w.move = (repo, from, to, over = {}) => { const r = hub.get(repo).get(from); w.takeOut(repo, from, ...r.assets.map((a) => a.name)); hub.get(repo).delete(from); hub.get(repo).set(to, { ...r, tag_name: to, published_at: new Date(w.now).toISOString(), assets: [ZIP, SUMS].map((f) => asset(repo, f, repo + to + f)), ...over }); };
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status });
  const fetchFn = async (url, init) => {
    w.asked.push(url);
    const file = /^https:\/\/release-assets\.githubusercontent\.com\/(\d+)$/.exec(url);
    if (file) { const b = w.answer('bytes', '', Number(file[1])) ?? bytes.get(Number(file[1])); return b instanceof Response ? b : new Response(b, { headers: { 'content-length': String(Buffer.byteLength(b)) } }); }
    assert.ok(url.startsWith(API), url);
    const [repo, , what, ...rest] = url.slice(API.length).split(/[/?]/), name = decodeURIComponent(rest.join('/'));
    const all = [...hub.get(repo).values()], kind = what.startsWith('per_page') ? 'list' : what === 'tags' ? 'tag' : what === 'assets' ? 'asset' : 'id';
    const other = w.answer(kind, repo, kind === 'id' ? Number(what) : kind === 'asset' ? Number(name) : name); if (other) return other;
    if (kind === 'list') { assert.equal(what, 'per_page=10'); return J(all.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)).slice(0, 10)); }
    if (kind === 'tag') { const r = hub.get(repo).get(name); return r && !r.draft ? J(r) : J({}, 404); }
    if (kind === 'id') { const r = all.find((x) => x.id === Number(what)); return r ? J(r) : J({}, 404); }
    if (!bytes.has(Number(name))) return J({}, 404);
    return init.headers.accept === 'application/octet-stream' ? new Response(null, { status: 302, headers: { location: `https://release-assets.githubusercontent.com/${name}` } }) : J({ id: Number(name) });
  };
  const bad = (op, key) => { if (w.fault(op, key)) throw new Error('made-up fault of the bucket'); };
  const bucket = {
    async head(k) { bad('head', k); const o = objects.get(k); return o ? { key: k, size: o.body.length, customMetadata: o.customMetadata, uploaded: o.uploaded } : null; },
    async get(k) { bad('get', k); const o = objects.get(k); return o ? { text: async () => o.body.toString('utf8') } : null; },
    async put(k, v, opts = {}) {
      bad('put', k); const body = Buffer.from(typeof v === 'string' ? v : await new Response(v).arrayBuffer());
      if (opts.sha256 && sha(body) !== opts.sha256) throw new Error('checksum mismatch');
      const o = { body, customMetadata: opts.customMetadata, uploaded: new Date(w.now + 1000 * (1 + (tick++ % 600))) }; objects.set(k, o); w.puts.push(k); return { key: k, size: body.length, uploaded: o.uploaded };
    },
    async delete(ks) { for (const k of [].concat(ks)) { bad('delete', k); if (objects.delete(k) && !k.startsWith('.mirror/')) w.deleted.push(k); } },
    async list({ prefix = '', cursor, include } = {}) {
      bad('list', prefix); const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort(), from = Number(cursor ?? 0);
      return { objects: all.slice(from, from + 7).map((k) => ({ key: k, size: objects.get(k).body.length, uploaded: objects.get(k).uploaded, ...(include?.includes('customMetadata') ? { customMetadata: objects.get(k).customMetadata } : {}) })), truncated: from + 7 < all.length, cursor: String(from + 7) };
    },
  };
  w.bucket = bucket; w.fetchFn = fetchFn;
  const run = async (over, now = w.now) => {
    const config = { org: 'DemoOrg', keep: 2, repos: tools, ...over.config }, sent = []; w.deleted = []; w.puts = []; w.asked = [];
    w.out = await mirror.runOnce({ config, bucket, fetchFn, now, token: 'made-up-key', adds: over.adds });
    if (over.adds) return w.out;
    w.settled = await mirror.settle({ bucket, run: w.out, to: 't', from: 'f', site: 'dl.demo.example', org: 'DemoOrg', send: async (m) => { if (w.sendFails) throw new Error('the mail service is down'); sent.push(m); } });
    w.failure = sent.filter((m) => /failed run/.test(m.subject)); w.mail = sent.find((m) => !w.failure.includes(m)); w.text = w.mail?.text ?? ''; w.subject = w.mail?.subject ?? ''; return w.out;
  };
  w.daily = async (n = 1) => { for (let i = 0; i < n; i++) { w.now += DAY; await run({}); } return w; };
  w.event = (repo) => run({ adds: true, config: { repos: [repo] } }, w.now + 3600_000);
  w.has = (repo, tag, file = ZIP) => objects.has(`${repo}/${tag}/${file}`);
  w.hold = (...kv) => { for (const k of kv) objects.set(k, { body: Buffer.from('by hand'), customMetadata: undefined, uploaded: new Date(w.now) }); };
  w.line = (word) => w.text.split('\n').find((l) => l.startsWith('  ') && l.includes(word)) ?? '';
  return w;
}
// three tools with two stable versions each, copied, and a first quiet day behind them
async function settledWorld(tools) { const w = world(tools); for (const t of w.tools) for (const v of ['v1.0.0', 'v1.1.0']) w.publish(t, v); await w.daily(2); assert.equal(w.mail, undefined, w.text); assert.equal(w.out.errors, 0); return w; }

// ---- a: withdrawn ----
test('a withdrawn version stays after the first look and goes at the second, with one mail that names its files, both days and the addresses for the cache', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0');
  await w.daily(); assert.ok(w.has('alpha', 'v1.1.0')); assert.equal(w.mail, undefined, 'the first look is not mailed');
  await w.daily(); assert.deepEqual(w.deleted.sort(), [`alpha/v1.1.0/${SUMS}`, `alpha/v1.1.0/${ZIP}`]); assert.ok(!w.objects.has('.mirror/alpha/v1.1.0.json'));
  assert.match(w.subject, /^\[DemoOrg mirror\] 1 withdrawn, 0 waits for you, 0 refused, 0 not looked at$/);
  assert.match(w.line('alpha/v1.1.0, withdrawn'), new RegExp(`${day(2)} and ${day(3)}$`));
  for (const f of [ZIP, SUMS]) assert.ok(w.text.includes(`https://dl.demo.example/alpha/v1.1.0/${f}`), f);
  assert.match(w.text, /Deleted from the bucket\. The zone's cache can still give it out\. If it was withdrawn for harm, clear these addresses now and open one in a private window\./);
  await w.daily(); assert.equal(w.mail, undefined, 'one mail, and no second'); assert.ok(w.has('alpha', 'v1.0.0'));
});

test('two looks are at least 20 hours apart, and another answer between them throws the first away', async () => {
  const w = await settledWorld(); const kept = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0');
  await w.daily(); w.now += 19 * 3600_000 - DAY; await w.daily(); assert.ok(w.has('alpha', 'v1.1.0'), '19 hours');
  w.hub.get('alpha').set('v1.1.0', kept); await w.daily(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); assert.ok(w.has('alpha', 'v1.1.0'), 'the first look anew');
  await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0'));
});

test('only the daily run deletes: an event adds what is not there, writes over nothing, deletes nothing and leaves the looks alone', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.0.0'); w.reload('alpha', 'v1.1.0', ZIP, 'another'); w.publish('alpha', 'v1.2.0'); w.publish('alpha', 'v1.3.0');
  const notes = w.objects.get(NOTES).body.toString();
  for (let i = 0; i < 3; i++) { await w.event('alpha'); assert.deepEqual(w.deleted, []); }
  assert.ok(['v1.0.0', 'v1.1.0', 'v1.2.0', 'v1.3.0'].every((t) => w.has('alpha', t))); assert.equal(w.objects.get(`alpha/v1.1.0/${ZIP}`).body.toString(), `alphav1.1.0${ZIP}`);
  assert.equal(w.objects.get(NOTES).body.toString(), notes);
});

test('a day without an answer, and a file that is not fully uploaded, neither count nor throw the first look away', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? status(503)() : undefined); await w.daily(); assert.ok(w.has('alpha', 'v1.1.0')); w.answer = () => undefined; await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0')); assert.match(w.line('withdrawn'), new RegExp(`${day(2)} and ${day(4)}$`));
  const v = await settledWorld(); v.reload('alpha', 'v1.1.0', ZIP, 'mended'); const a = v.hub.get('alpha').get('v1.1.0').assets.at(-1); await v.daily(); a.state = 'starter'; await v.daily(); a.state = 'uploaded'; await v.daily(); assert.match(v.subject, /1 replaced/);
});
test('a file that was stored after the daily run began is another run\'s: its version waits for the next day', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); const o = w.objects.get(`alpha/v1.1.0/${ZIP}`); o.uploaded = new Date(w.now + DAY + 5000); await w.daily(); assert.deepEqual(w.deleted, []); await w.daily(); assert.equal(w.deleted.length, 2);
});
test('a version that its own name gives as a draft is withdrawn', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); w.answer = (kind, repo, name) => (kind === 'tag' && name === 'v1.1.0' ? Response.json({ ...r, draft: true }) : undefined); await w.daily(2); assert.ok(!w.has('alpha', 'v1.1.0')); assert.match(w.subject, /1 withdrawn/);
});

// ---- b: the rows of the answers that can be wrong ----
const nineDays = async (w, each = () => {}) => { const all = []; for (let i = 0; i < 9; i++) { await w.daily(); all.push(...w.deleted); each(i); } return all; };
const status = (s, body = '{}') => () => new Response(body, { status: s, ...(s > 300 && s < 400 ? { headers: { location: 'https://elsewhere.example/' } } : {}) });
for (const [row, what, answer, said] of [
  ['1', 'an error', status(503), /HTTP 503/], ['1', 'a limit', status(429), /HTTP 429/], ['2', 'the key refused', status(401), /HTTP 401.*refused/], ['2', 'a 403', status(403), /HTTP 403/],
  ['4', 'another address', status(301), /HTTP 301/], ['4', 'an answer that is no list', status(200, '{"message":"x"}'), /no list of releases/], ['4', 'an answer that is no JSON', status(200, '<html>'), /JSON/],
]) test(`row ${row}: ${what} in place of a tool's list is no look for nine days: nothing goes, nowhere, and it is named every day`, async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); w.withdraw('beta', 'v1.1.0'); await w.daily(); w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? answer() : undefined);
  assert.deepEqual(await nineDays(w, () => { assert.match(w.line('alpha:'), said); assert.match(w.line('alpha:'), new RegExp(`since ${day(3)}$`)); assert.match(w.subject, /1 not looked at$/); }), []);
});
for (const [row, what, change] of [['3', 'a 404', (w) => { w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? status(404)() : undefined); }], ['5', 'an empty list', (w) => w.hub.get('alpha').clear()]])
  test(`row ${row}: ${what} for a tool deletes nothing of it for nine days, and it is named every day`, async () => {
    const w = await settledWorld(); change(w);
    assert.deepEqual(await nineDays(w, () => { assert.match(w.line('alpha'), /alpha \(v1\.0\.0, v1\.1\.0\): GitHub .*since 2027-01-03$/); assert.match(w.subject, /1 waits for you/); }), []);
    await w.daily(); assert.match(w.subject, /0 withdrawn/);
  });
test('row 6: a version that the list lacks and its own name still gives is not missing', async () => {
  const w = await settledWorld(); w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? Response.json([w.hub.get('alpha').get('v1.0.0')]) : undefined);
  assert.deepEqual(await nineDays(w, () => assert.equal(w.mail, undefined, w.text)), []);
});
test('row 7: a version that GitHub loses at both addresses goes at the second look, and comes back on the day GitHub names it again', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); await w.daily(2); assert.ok(!w.has('alpha', 'v1.1.0'));
  w.hub.get('alpha').set('v1.1.0', r); await w.daily(); assert.ok(w.has('alpha', 'v1.1.0')); assert.equal(w.mail, undefined);
});
test('row 8: two versions of one tool gone on one day both wait for a person, named every day, until GitHub names them again', async () => {
  const w = await settledWorld(['alpha', 'beta']); w.publish('alpha', 'v1.2.0'); w.publish('alpha', 'v1.3.0'); await w.daily(3); const was = new Map(w.hub.get('alpha'));
  w.publish('alpha', 'v1.1.1'); w.withdraw('alpha', 'v1.2.0'); w.withdraw('alpha', 'v1.3.0');
  assert.deepEqual(await nineDays(w, () => { for (const v of ['v1.2.0', 'v1.3.0']) assert.match(w.line(`alpha/${v}`), /same days as something else/); assert.match(w.subject, /0 withdrawn, 2 waits for you/); }), []);
  for (const [t, r] of was) w.hub.get('alpha').set(t, r); await w.daily(); assert.equal(w.mail, undefined, w.text);
});
test('row 8: when one of the two comes back, the other still waits: a hand ends it', async () => {
  const w = await settledWorld(), r = w.hub.get('beta').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); w.withdraw('beta', 'v1.1.0'); await w.daily(); w.hub.get('beta').set('v1.1.0', r);
  assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha/v1.1.0'), /same days/)), []);
  for (const f of [ZIP, SUMS]) w.objects.delete(`alpha/v1.1.0/${f}`); await w.daily(); assert.equal(w.mail, undefined, 'deleted by a person'); assert.ok(!w.objects.has('.mirror/alpha/v1.1.0.json'), 'its record goes too');
});
test('rows 9 and 10: answers that change from day to day, and a renamed file, delete nothing; the net names each from the third run on', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0');
  for (let i = 0; i < 6; i++) { if (i % 2) w.hub.get('alpha').set('v1.1.0', r); else w.withdraw('alpha', 'v1.1.0'); await w.daily(); assert.deepEqual(w.deleted, []); if (i >= 2) assert.match(w.line('alpha/v1.1.0'), /change from day to day; since 2027-01-03$/); else assert.equal(w.line('alpha/v1.1.0'), ''); }
  const v = await settledWorld(); v.hub.get('alpha').get('v1.1.0').assets[0].name = 'b.zip';
  await v.daily(2); assert.equal(v.mail, undefined, v.text); await v.daily(); assert.match(v.line(`alpha/v1.1.0/${ZIP}`), /renamed\?; since 2027-01-03$/); assert.ok(v.has('alpha', 'v1.1.0') && v.has('alpha', 'v1.1.0', 'b.zip'));
});
test('row 11: every archive and the checksum list gone together, as the prune of the house does it, waits for a person; so it does when they go one by one', async () => {
  for (const steps of [[[ZIP, 'b.zip', SUMS]], [[ZIP], ['b.zip', SUMS]]]) {
    const w = world(); for (const t of w.tools) for (const v of ['v1.0.0', 'v1.1.0']) w.publish(t, v, { files: [ZIP, 'b.zip', SUMS, 'NOTES.md'] }); await w.daily(2);
    for (const s of steps) { w.takeOut('alpha', 'v1.1.0', ...s); await w.daily(); assert.deepEqual(w.deleted, []); }
    assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha/v1.1.0'), /every archive is gone/)), []);
  }
});
test('row 12: a file with another checksum is put in the old one\'s place at the second look, with one mail', async () => {
  const w = await settledWorld(), at = () => w.objects.get(`alpha/v1.1.0/${ZIP}`).body.toString(); w.reload('alpha', 'v1.1.0', ZIP, 'mended');
  await w.daily(); assert.equal(at(), `alphav1.1.0${ZIP}`); assert.equal(w.mail, undefined);
  await w.daily(); assert.equal(at(), 'mended'); assert.match(w.subject, /0 withdrawn, 1 replaced, 0 waits/); assert.match(w.line('alpha/v1.1.0, replaced'), new RegExp(`${day(2)} and ${day(3)}$`)); assert.ok(w.text.includes(`https://dl.demo.example/alpha/v1.1.0/${ZIP}`));
  await w.daily(); assert.equal(w.mail, undefined); assert.equal(w.out.copied, 0);
});
test('row 13: a folder with a file without a checksum, here or at GitHub, loses nothing, and is named from the first day', async () => {
  const w = await settledWorld(); w.hub.get('alpha').get('v1.1.0').assets[1].digest = null; w.takeOut('alpha', 'v1.1.0', ZIP); w.objects.get(`beta/v1.1.0/${SUMS}`).customMetadata = undefined; w.withdraw('beta', 'v1.1.0');
  assert.deepEqual(await nineDays(w, () => { for (const t of ['alpha', 'beta']) assert.match(w.line(`${t}/v1.1.0`), /no checksum on record for SHA256SUMS\.txt/); }), []);
});
test('a folder with a file without a checksum says what GitHub no longer names of it, and what it names with another checksum', async () => {
  const before = async () => { const w = await settledWorld(); w.hold('alpha/v1.1.0/by-hand.txt'); await w.daily(3); assert.doesNotMatch(w.line('alpha/v1.1.0'), /a\.zip|the version/); return w; };
  const w = await before(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); assert.match(w.line('alpha/v1.1.0'), /GitHub does not name the version/); await w.daily(3); assert.match(w.line('alpha/v1.1.0'), /GitHub does not name the version/); assert.deepEqual(w.deleted, []);
  const x = await settledWorld(); x.publish('alpha', 'v2.0.0', { pre: true }); x.hold('alpha/v2.0.0/a.txt'); x.objects.set('alpha/v2.0.0/b.zip', x.objects.get('alpha/v1.1.0/' + ZIP)); await x.daily(); assert.match(x.line('alpha/v2.0.0'), /no checksum on record for a\.txt.*does not name a\.txt, b\.zip/);
  const y = await before(); y.takeOut('alpha', 'v1.1.0', ZIP, SUMS); await y.daily(); assert.match(y.line('alpha/v1.1.0'), /no checksum on record for by-hand.*does not name .*a\.zip/);
  const v = await before(); v.takeOut('alpha', 'v1.1.0', ZIP); await v.daily(); assert.match(v.line('alpha/v1.1.0'), /GitHub does not name .*a\.zip/); assert.ok(v.has('alpha', 'v1.1.0'));
  const u = await before(); u.reload('alpha', 'v1.1.0', ZIP, 'mended'); await u.daily(); assert.match(u.line('alpha/v1.1.0'), /another checksum for a\.zip/); assert.ok(u.has('alpha', 'v1.1.0'));
});
test('rows 14 and 15: a file not fully uploaded, and an answer about another version, are no look', async () => {
  const w = await settledWorld(); w.reload('alpha', 'v1.1.0', ZIP, 'half'); w.hub.get('alpha').get('v1.1.0').assets.at(-1).state = 'starter';
  assert.deepEqual(await nineDays(w, () => assert.equal(w.objects.get(`alpha/v1.1.0/${ZIP}`).body.toString(), `alphav1.1.0${ZIP}`)), []); assert.match(w.line(`alpha/v1.1.0/${ZIP}`), /not fully uploaded/);
  const v = await settledWorld(); v.withdraw('alpha', 'v1.1.0'); v.answer = (kind, repo) => (kind === 'tag' && repo === 'alpha' ? Response.json(v.hub.get('alpha').get('v1.0.0')) : undefined);
  assert.deepEqual(await nineDays(v, () => assert.match(v.line('alpha'), /answered for another release/)), []);
});

test('a file that the list lacks and the version\'s own name still gives is not taken out, whatever its own address answers', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.answer = (kind, repo) => (repo !== 'alpha' ? undefined : kind === 'list' ? Response.json([{ ...r, assets: r.assets.slice(1) }, w.hub.get('alpha').get('v1.0.0')]) : kind === 'asset' ? status(404)() : undefined);
  assert.deepEqual(await nineDays(w), []); assert.match(w.line(`alpha/v1.1.0/${ZIP}`), /do not agree/);
});

// ---- c: one file ----
test('a file taken out of a version that stands goes at the second look, when its own address answers 404 too, and the rest of the version stays', async () => {
  const w = world(); for (const t of w.tools) for (const v of ['v1.0.0', 'v1.1.0']) w.publish(t, v, { files: [ZIP, 'b.zip', SUMS] }); await w.daily(2); w.takeOut('alpha', 'v1.1.0', 'b.zip');
  await w.daily(); assert.deepEqual(w.deleted, []); await w.daily(); assert.deepEqual(w.deleted, ['alpha/v1.1.0/b.zip']); assert.match(w.subject, /1 withdrawn/); assert.match(w.line('alpha/v1.1.0, taken out'), /answered 404, on/);
  await w.daily(3); assert.equal(w.mail, undefined, w.text); assert.ok(w.has('alpha', 'v1.1.0')); assert.ok(!JSON.parse(w.objects.get('.mirror/alpha/v1.1.0.json').body.toString()).files.some((f) => f.name === 'b.zip'));
});

// ---- d, o: the last one that stands ----
test('when every version of a tool is withdrawn one by one, the last one stands and is named every day', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(4); assert.ok(!w.has('alpha', 'v1.1.0')); w.publish('alpha', 'v1.2.0', { files: [] }); w.withdraw('alpha', 'v1.0.0');
  await w.daily(); assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha/v1.0.0'), /the last one that stands here with an archive; since/)), []);
  w.withdraw('alpha', 'v1.2.0'); assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha (v1.0.0)'), /names no release/)), []);
});

test('a version that goes as an old one is none that the last one can lean on', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); for (const v of ['v2.0.0', 'v2.1.0']) w.publish('alpha', v, { files: [] });
  await w.daily(4); assert.ok(w.has('alpha', 'v1.1.0')); assert.match(w.line('alpha/v1.1.0'), /the last one/); assert.match(w.subject, /0 withdrawn, 2 waits for you/); assert.match(w.line('alpha/v1.0.0'), /not here whole with an archive/);
});

// ---- what stands here: a version leans only on one that GitHub names with an archive and that is here with each of GitHub's checksums ----
for (const [what, files] of [['without files', []], ['with a text file only', ['notes.txt']]])
  test(`two new versions ${what} take no old one away: the good ones stay, are named from the third run on, and go once archives stand here`, async () => {
    const w = await settledWorld(); w.publish('alpha', 'v1.2.0', { files }); w.publish('alpha', 'v1.3.0', { files });
    for (let i = 1; i <= 6; i++) { await w.daily(); assert.ok(w.has('alpha', 'v1.0.0') && w.has('alpha', 'v1.1.0'), `day ${i}`); for (const v of ['v1.0.0', 'v1.1.0']) assert.equal(/not here whole with an archive/.test(w.line(`alpha/${v}`)), i >= 3, `day ${i}`); }
    w.publish('alpha', 'v1.3.0'); await w.daily(3); assert.ok(w.has('alpha', 'v1.0.0') && w.has('alpha', 'v1.3.0'), 'one of the two is not enough'); w.publish('alpha', 'v1.2.0'); await w.daily(3); assert.ok(!w.has('alpha', 'v1.0.0') && !w.has('alpha', 'v1.1.0'));
  });
test('a first stable version without files takes the pre-release before it away only once it has an archive here', async () => {
  const w = world(); for (const t of w.tools) w.publish(t, t === 'alpha' ? 'v1.0.0-beta.1' : 'v1.0.0'); await w.daily(2); w.publish('alpha', 'v1.0.0', { files: [] });
  await w.daily(5); assert.ok(w.has('alpha', 'v1.0.0-beta.1')); assert.match(w.line('alpha/v1.0.0-beta.1'), /not here whole with an archive/); w.publish('alpha', 'v1.0.0'); await w.daily(3); assert.ok(!w.has('alpha', 'v1.0.0-beta.1'));
});
test('a version whose archive has no checksum at GitHub is none to lean on: neither an old, a withdrawn nor a moved one goes for its sake', async () => {
  const bare = (w, repo, tag) => { for (const a of w.hub.get(repo).get(tag).assets) a.digest = null; };
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); bare(w, 'alpha', 'v1.2.0'); await w.daily(4); assert.ok(w.has('alpha', 'v1.2.0') && w.has('alpha', 'v1.0.0'));
  const v = world(); for (const t of v.tools) v.publish(t, 'v1.0.0'); bare(v, 'alpha', 'v1.0.0'); v.publish('alpha', 'v1.1.0'); await v.daily(2); v.withdraw('alpha', 'v1.1.0'); await v.daily(4); assert.ok(v.has('alpha', 'v1.1.0')); assert.match(v.line('alpha/v1.1.0'), /the last one/);
  const u = world(); for (const t of u.tools) u.publish(t, 'v1.0.0-beta.1'); await u.daily(2); u.move('alpha', 'v1.0.0-beta.1', 'v1.0.0-beta.2'); bare(u, 'alpha', 'v1.0.0-beta.2'); await u.daily(4); assert.ok(u.has('alpha', 'v1.0.0-beta.1') && u.has('alpha', 'v1.0.0-beta.2'));
});

// ---- what one look is ----
const bodyOf = (w, key) => w.objects.get(key).body.toString();
// a day on which GitHub's list for alpha leaves out v1.0.0 and the question for it by its own name fails: the tool counts as silent, and what the list names is named all the same
const halfDay = (w) => { w.answer = (kind, repo, name) => (repo !== 'alpha' ? undefined : kind === 'list' ? Response.json([...w.hub.get('alpha').values()].filter((r) => r.tag_name !== 'v1.0.0')) : kind === 'tag' && name === 'v1.0.0' ? status(503)() : undefined); };
const silentAlpha = (kind, repo) => (repo === 'alpha' ? status(503)() : undefined);
test('a replaced file goes in only after two looks at the same checksum: another one is a first look, on a day that answers and on one that answers in part', async () => {
  const key = `alpha/v1.1.0/${ZIP}`, old = `alphav1.1.0${ZIP}`; const w = await settledWorld(); w.reload('alpha', 'v1.1.0', ZIP, 'second'); await w.daily(); w.reload('alpha', 'v1.1.0', ZIP, 'third'); await w.daily(); assert.equal(bodyOf(w, key), old); assert.equal(w.mail, undefined);
  await w.daily(); assert.equal(bodyOf(w, key), 'third'); assert.match(w.line('replaced'), new RegExp(`${day(3)} and ${day(4)}$`));
  const v = await settledWorld(); v.reload('alpha', 'v1.1.0', ZIP, 'second'); await v.daily(); v.reload('alpha', 'v1.1.0', ZIP, 'third'); halfDay(v); await v.daily(); v.answer = () => undefined; v.reload('alpha', 'v1.1.0', ZIP, 'second'); await v.daily(); assert.equal(bodyOf(v, key), old); await v.daily(); assert.equal(bodyOf(v, key), 'second');
  const x = await settledWorld(); x.reload('alpha', 'v1.1.0', ZIP, 'second'); const a = x.hub.get('alpha').get('v1.1.0').assets.at(-1); await x.daily(); halfDay(x); a.state = 'starter'; await x.daily(); x.answer = () => undefined; a.state = 'uploaded'; await x.daily(); assert.equal(bodyOf(x, key), 'second', 'the same checksum, not uploaded for a day, throws nothing away');
  const u = await settledWorld(); for (let i = 0; i < 6; i++) { u.reload('alpha', 'v1.1.0', ZIP, `text ${i}`); await u.daily(); assert.equal(bodyOf(u, key), old); } assert.match(u.line(key), /another checksum/);
});
test('a day whose notes fail and a silent day after it are no look: what was back between them begins anew', async () => {
  for (const op of ['get', 'put']) {
    const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.hub.get('alpha').set('v1.1.0', r); w.fault = (o, key) => o === op && key === NOTES; await w.daily(); w.fault = () => false; w.withdraw('alpha', 'v1.1.0');
    w.answer = (kind, repo) => (repo === 'alpha' ? status(503)() : undefined); await w.daily(); w.answer = () => undefined; await w.daily(); assert.ok(w.has('alpha', 'v1.1.0'), op); assert.deepEqual(w.deleted, [], op); await w.daily(); assert.equal(w.deleted.length, 2, op);
  }
});
test('what GitHub names again on a day on which another question of the same tool fails begins anew: a version, a file, and an old version that is kept again or loses a file', async () => {
  const lives = {
    version: [(w) => w.withdraw('alpha', 'v1.1.0'), (w) => w.publish('alpha', 'v1.1.0'), (w) => w.withdraw('alpha', 'v1.1.0'), 'alpha/v1.1.0/' + ZIP],
    file: [(w) => w.takeOut('alpha', 'v1.1.0', SUMS), (w) => w.reload('alpha', 'v1.1.0', SUMS, `alphav1.1.0${SUMS}`), (w) => w.takeOut('alpha', 'v1.1.0', SUMS), 'alpha/v1.1.0/' + SUMS],
    'file, the whole version lost': [(w) => { w.publish('alpha', 'v0.5.0'); w.takeOut('alpha', 'v1.1.0', SUMS); }, (w) => { w.was = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); }, (w) => w.hub.get('alpha').set('v1.1.0', w.was), 'alpha/v1.1.0/' + SUMS],
    'old, withdrawn': [(w) => w.publish('alpha', 'v1.3.0'), (w) => { w.was = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); }, (w) => w.hub.get('alpha').set('v1.1.0', w.was), 'alpha/v1.1.0/' + ZIP, 'v1.2.0'],
    'old, a file lost': [(w) => w.publish('alpha', 'v1.3.0'), (w) => { w.was = w.hub.get('alpha').get('v1.1.0').assets; w.hub.get('alpha').get('v1.1.0').assets = w.was.slice(0, 1); }, (w) => { w.hub.get('alpha').get('v1.1.0').assets = w.was; }, 'alpha/v1.1.0/' + ZIP, 'v1.2.0'],
    'old, kept again': [(w) => w.publish('alpha', 'v1.3.0'), (w) => { w.was = w.hub.get('alpha').get('v1.3.0'); w.withdraw('alpha', 'v1.3.0'); }, (w) => w.hub.get('alpha').set('v1.3.0', w.was), 'alpha/v1.1.0/' + ZIP, 'v1.2.0'],
  };
  for (const [what, [go, back, again, key, more]] of Object.entries(lives)) {
    const w = await settledWorld(); if (more) { w.publish('alpha', more); await w.daily(); w.objects.set(`alpha/v1.0.0/${ZIP}`, w.objects.get(`alpha/v1.1.0/${ZIP}`)); }
    go(w); await w.daily(); back(w); halfDay(w); await w.daily(); assert.match(w.subject, /1 not looked at/, what); w.answer = () => undefined; again(w); await w.daily(); assert.ok(w.objects.has(key), what); await w.daily(); assert.ok(!w.objects.has(key), what + ', the second look');
  }
});
test('another answer on a day that failed in part begins anew too: a file whose own address answers again, and a version whose Release is found moved, or no longer', async () => {
  const w = await settledWorld(); w.takeOut('alpha', 'v1.1.0', SUMS); await w.daily(); halfDay(w); const half = w.answer; w.answer = (kind, repo, name) => half(kind, repo, name) ?? (kind === 'asset' && repo === 'alpha' ? Response.json({}) : undefined); await w.daily(); w.answer = () => undefined; await w.daily(); assert.ok(w.has('alpha', 'v1.1.0', SUMS)); await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0', SUMS));
  for (const first of ['gone', 'moved']) {
    const v = world(), beta = 'v1.0.0-beta.1'; for (const t of v.tools) v.publish(t, t === 'alpha' ? beta : 'v1.0.0'); await v.daily(); const { id } = v.hub.get('alpha').get(beta); v.publish('alpha', 'v0.5.0'); v.publish('alpha', 'v0.1.0'); v.hold('alpha/v0.1.0/by-hand.txt'); await v.daily(2); assert.ok(v.has('alpha', beta) && v.has('alpha', 'v0.5.0'));
    v.withdraw('alpha', beta); const next = v.publish; next('alpha', 'v1.0.0-beta.2'); v.objects.set(`alpha/v1.0.0-beta.2/${ZIP}`, v.objects.get(`alpha/${beta}/${ZIP}`));
    const say = (moved, part) => { v.answer = (kind, repo, name) => (repo !== 'alpha' ? undefined : kind === 'id' ? (moved ? Response.json({ id, draft: false, prerelease: true, tag_name: 'v1.0.0-beta.2' }) : status(404)()) : !part ? undefined : kind === 'list' ? Response.json([...v.hub.get('alpha').values()].filter((r) => r.tag_name !== 'v0.1.0')) : kind === 'tag' && name === 'v0.1.0' ? status(503)() : undefined); };
    for (const o of ['alpha/v1.0.0-beta.2/' + ZIP]) { const a = v.hub.get('alpha').get('v1.0.0-beta.2').assets; a.splice(1); a[0].digest = 'sha256:' + sha(v.objects.get(o).body); }
    say(first === 'moved'); await v.daily(); say(first !== 'moved', true); await v.daily(); assert.match(v.subject, /1 not looked at/); say(first === 'moved'); await v.daily(); assert.ok(v.has('alpha', beta), first); await v.daily(); assert.ok(!v.has('alpha', beta), first + ', the second look');
  }
});
test('when the number of a Release cannot be asked for, a moved version keeps its first look, and nothing elsewhere waits for a person for it', async () => {
  const w = world(), beta = 'v1.0.0-beta.1', next = 'v1.0.0-beta.2'; for (const t of w.tools) w.publish(t, t === 'alpha' ? beta : 'v1.0.0'); w.publish('beta', 'v1.1.0'); await w.daily(2);
  w.move('alpha', beta, next); await w.daily(); w.answer = (kind, repo) => (kind === 'id' ? status(503)() : undefined); w.withdraw('beta', 'v1.1.0'); await w.daily(); assert.match(w.subject, /1 not looked at/); w.answer = () => undefined; await w.daily(); assert.ok(!w.has('alpha', beta) && !w.has('beta', 'v1.1.0'), w.text); assert.match(w.subject, /1 withdrawn, 0 waits/); assert.ok(w.has('alpha', next));
});
test('a folder that a hand empties ends no run, also on a day that fails in part', async () => {
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); w.publish('alpha', 'v1.3.0'); await w.daily(); for (const f of [ZIP, SUMS]) w.objects.delete(`alpha/v1.1.0/${f}`); halfDay(w); await w.daily(); assert.match(w.subject, /1 not looked at/);
});
test('a version that only waits keeps no first look of another kind: an old one or a moved one that is withdrawn again begins anew', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.0.0'); w.publish('alpha', 'v1.2.0', { files: [] }); w.withdraw('alpha', 'v1.0.0'); await w.daily(); w.hub.get('alpha').set('v1.0.0', r); await w.daily(2);
  w.withdraw('alpha', 'v1.0.0'); await w.daily(); assert.ok(w.has('alpha', 'v1.0.0'), 'old'); await w.daily(); assert.match(w.line('alpha/v1.0.0, withdrawn'), new RegExp(`${day(5)} and ${day(6)}$`));
  const b = 'v1.2.0-beta.1', n = 'v1.2.0-beta.2', v = await settledWorld(), g = v.hub.get('alpha'); g.clear(); v.publish('alpha', b); await v.daily(); v.publish('alpha', 'v1.1.0'); await v.daily(); const p = g.get(b);
  g.delete(b); await v.daily(); g.set(n, { ...p, tag_name: n, assets: [] }); await v.daily(2); g.delete(n); await v.daily(); assert.ok(v.has('alpha', b), 'moved'); await v.daily(); assert.match(v.line(`alpha/${b}, withdrawn`), new RegExp(`${day(7)} and ${day(8)}$`));
});
test('a day on which an old or a moved version only waits keeps a first look of its own kind', async () => {
  const w = await betaWorld(); w.publish('alpha', 'v1.2.0'); w.move('gamma', 'v0.1.0-beta.9', 'v0.1.0-beta.10'); await w.daily();
  const news = [w.hub.get('alpha').get('v1.2.0'), w.hub.get('gamma').get('v0.1.0-beta.10')], files = news.map((r) => r.assets); for (const r of news) r.assets = [];
  await w.daily(); assert.deepEqual(w.deleted, []); news.forEach((r, i) => { r.assets = files[i]; }); await w.daily(); assert.ok(!w.has('alpha', 'v1.0.0'), 'old'); assert.ok(!w.has('gamma', 'v0.1.0-beta.9'), 'moved');
});
test('a file that was missing and is named again while its upload runs begins anew', async () => {
  const w = await settledWorld(); w.takeOut('alpha', 'v1.1.0', SUMS); await w.daily(); w.reload('alpha', 'v1.1.0', SUMS, 'mended'); w.hub.get('alpha').get('v1.1.0').assets.at(-1).state = 'starter'; await w.daily(); w.takeOut('alpha', 'v1.1.0', SUMS); await w.daily(); assert.ok(w.has('alpha', 'v1.1.0', SUMS)); await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0', SUMS));
});
test('what happened elsewhere while a tool was silent is remembered until it answers, also when it was over by then or was seen on a day that failed in part', async () => {
  for (const life of ['list', 'version']) {
    const w = await settledWorld(), r = w.hub.get('beta').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); const silent = silentAlpha; w.answer = silent; await w.daily();
    if (life === 'list') w.answer = (kind, repo) => silent(kind, repo) ?? (kind === 'list' && repo === 'beta' ? Response.json([]) : undefined); else w.withdraw('beta', 'v1.1.0'); await w.daily();
    w.answer = silent; w.hub.get('beta').set('v1.1.0', r); await w.daily(2); w.answer = () => undefined; await w.daily(4); assert.ok(w.has('alpha', 'v1.1.0'), life); assert.match(w.line('alpha/v1.1.0'), /same days/, life);
  }
  const v = await settledWorld(), r = v.hub.get('alpha').get('v1.1.0'); v.publish('alpha', 'v0.5.0'); v.withdraw('beta', 'v1.1.0'); v.withdraw('alpha', 'v1.1.0'); halfDay(v); await v.daily(); v.answer = () => undefined; v.hub.get('alpha').set('v1.1.0', r); await v.daily(4); assert.ok(v.has('beta', 'v1.1.0')); assert.match(v.line('beta/v1.1.0'), /same days/);
  const u = await settledWorld(); u.withdraw('alpha', 'v1.1.0'); u.withdraw('beta', 'v1.1.0'); await u.daily(); assert.match(u.subject, /2 waits/); for (const t of ['alpha', 'beta']) u.publish(t, 'v1.1.0'); await u.daily(2); assert.deepEqual(JSON.parse(bodyOf(u, NOTES)).seen, [], 'what every tool has answered after is let go');
  const x = await settledWorld(); x.takeOut('alpha', 'v1.1.0', SUMS); x.withdraw('beta', 'v1.1.0'); halfDay(x); await x.daily(); x.answer = () => undefined; x.reload('alpha', 'v1.1.0', SUMS, `alphav1.1.0${SUMS}`); await x.daily(4); assert.ok(x.has('beta', 'v1.1.0'), 'a file'); assert.match(x.line('beta/v1.1.0'), /same days/);
  const y = await settledWorld(); for (const text of ['second', 'third', 'fourth']) { y.reload('alpha', 'v1.1.0', ZIP, text); if (text === 'fourth') y.withdraw('beta', 'v1.1.0'); await y.daily(); } await y.daily(3); assert.ok(y.has('beta', 'v1.1.0'), 'another checksum happened on its own day');
  const z = world(), b = z.publish('beta', 'v1.0.0') ?? z.hub.get('beta').get('v1.0.0'); for (const t of ['alpha', 'gamma', 'beta']) z.publish(t, 'v1.1.0'); z.publish('alpha', 'v1.0.0'); await z.event('alpha'); z.answer = silentAlpha; await z.daily(); z.withdraw('beta', 'v1.0.0'); await z.daily(); z.hub.get('beta').set('v1.0.0', b); await z.daily(); z.answer = () => undefined; z.withdraw('alpha', 'v1.1.0'); await z.daily(4); assert.ok(z.has('alpha', 'v1.1.0'), 'silent from its first day on');
});
test('an error without words is no answer, like every other error', async () => {
  for (const e of [new Error(''), '', undefined]) { const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); w.answer = (kind, repo) => { if (repo === 'beta') throw e; }; await w.daily(4); assert.ok(w.has('alpha', 'v1.1.0')); assert.match(w.subject, /1 not looked at/); assert.match(w.line('beta:'), /beta: \S/); }
});

// ---- e: refused ----
test('a delete that the bucket refuses, or does in part, is tried every day and named every day until nothing is left; what went is mailed', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.fault = (op, key) => op === 'delete' && key.endsWith(ZIP);
  await w.daily(); assert.deepEqual(w.deleted, [`alpha/v1.1.0/${SUMS}`]); assert.match(w.subject, /1 withdrawn, 0 waits for you, 1 refused/); assert.match(w.line(`(${ZIP})`), new RegExp(`since ${day(3)}$`)); assert.ok(!w.line('dl.demo.example').includes(ZIP));
  for (let i = 0; i < 2; i++) { await w.daily(); assert.match(w.subject, /0 withdrawn, 0 waits for you, 1 refused/); assert.match(w.line(`(${ZIP})`), new RegExp(`since ${day(3)}$`)); }
  w.fault = (op) => op === 'list'; await w.daily(); assert.match(w.subject, /0 withdrawn, 0 waits for you, 1 refused/, 'a bucket that cannot be listed proves no delete');
  w.fault = () => false; await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0')); assert.match(w.subject, /1 withdrawn, 0 waits for you, 0 refused/); await w.daily(); assert.equal(w.mail, undefined);
});

// ---- f: a run that is cut ----
test('a run cut after the names, after the delete or after the mail tells each delete at least once, and never one that did not happen', async () => {
  for (const at of ['names', 'delete', 'mail']) {
    const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); let notes = 0;
    w.fault = (op, key) => (at === 'names' ? op === 'delete' : op === 'put' && key === NOTES && ++notes === (at === 'mail' ? 3 : 2));
    if (at === 'delete') w.sendFails = true;
    await w.daily(); assert.equal(w.has('alpha', 'v1.1.0'), at === 'names', at); assert.equal(/1 withdrawn/.test(w.subject), at === 'mail', at);
    w.fault = () => false; w.sendFails = false; await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0')); assert.match(w.subject, /1 withdrawn/, at); await w.daily(); assert.equal(w.mail, undefined, at);
  }
});
test('what was deleted and copied again before its mail was taken is still told', async () => {
  const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.sendFails = true; await w.daily(); w.hub.get('alpha').set('v1.1.0', r); await w.event('alpha'); w.sendFails = false;
  await w.daily(); assert.match(w.subject, /1 withdrawn/); assert.ok(w.has('alpha', 'v1.1.0'));
});

// ---- g: the notes ----
test('without its notes the mirror deletes nothing: when they cannot be written, cannot be read, or hold another text, which it leaves as it is', async () => {
  for (const [how, fault, torn] of [['written', (op, key) => op === 'put' && key === NOTES], ['read', (op, key) => op === 'get' && key === NOTES], ['torn', () => false, '{"looks":'], ['not its own', () => false, '{}']]) {
    const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.fault = fault; if (torn) w.objects.get(NOTES).body = Buffer.from(torn);
    assert.deepEqual(await nineDays(w, () => { assert.match(w.line('every delete'), /its own notes \(\.mirror\/notes\.json\)/, how); assert.match(w.subject, /1 waits for you/); }), [], how);
    if (torn) assert.equal(w.objects.get(NOTES).body.toString(), torn);
  }
});

test('when the notes cannot be written, the record of a version without files stays as well, and goes on the first day on which they can', async () => {
  const w = await settledWorld(), record = '.mirror/alpha/v1.1.0.json'; for (const f of [ZIP, SUMS]) w.objects.delete(`alpha/v1.1.0/${f}`); w.withdraw('alpha', 'v1.1.0');
  w.fault = (op, key) => op === 'put' && key === NOTES; await w.daily(); assert.match(w.line('every delete'), /could not be written/); assert.ok(w.objects.has(record)); w.fault = () => false; await w.daily(); assert.ok(!w.objects.has(record));
});

// ---- h: several ----
test('one version each of two tools, a day apart, all wait; so do a version here and a file there; three days apart each goes by itself', async () => {
  for (const second of [(w) => w.withdraw('beta', 'v1.1.0'), (w) => w.takeOut('beta', 'v1.1.0', SUMS), (w) => w.reload('beta', 'v1.1.0', ZIP, 'another')]) {
    const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); second(w);
    assert.deepEqual(await nineDays(w, () => assert.match(w.subject, /0 withdrawn, 2 waits for you/)), []);
  }
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(3); w.withdraw('beta', 'v1.1.0'); await w.daily(2); assert.ok(!w.has('alpha', 'v1.1.0') && !w.has('beta', 'v1.1.0'));
});
test('what a tool did in the days in which it could not be seen counts on the day it is seen again', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.withdraw('beta', 'v1.1.0'); w.answer = (kind, repo) => (kind === 'list' && repo === 'beta' ? status(503)() : undefined); await w.daily(2); assert.ok(w.has('alpha', 'v1.1.0'));
  w.answer = () => undefined; assert.deepEqual(await nineDays(w, () => assert.match(w.subject, /2 waits for you/)), []);
});

test('a tool whose list turns to a 404 on the day after is something that happened, and what waits for a person goes on waiting after it', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.answer = (kind, repo) => (kind === 'list' && repo === 'beta' ? status(404)() : undefined); await w.daily(); assert.deepEqual(w.deleted, []); assert.match(w.line('alpha/v1.1.0'), /same days/);
  w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? status(404)() : undefined); await w.daily(4); w.answer = () => undefined; assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha/v1.1.0'), /same days/)), []);
});
test('a version that waits for a person for the sake of one file goes on waiting when GitHub drops the whole version', async () => {
  const w = await settledWorld(); w.takeOut('alpha', 'v1.1.0', SUMS); w.withdraw('beta', 'v1.1.0'); await w.daily(5); w.withdraw('alpha', 'v1.1.0'); assert.deepEqual(await nineDays(w, () => assert.match(w.line('alpha/v1.1.0'), /same days/)), []);
});
test('an old version that is withdrawn on its way out makes no version that we keep wait; itself it waits for the others like any other', async () => {
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); await w.daily(); w.withdraw('alpha', 'v1.0.0'); w.withdraw('beta', 'v1.1.0'); await w.daily(); assert.deepEqual(w.deleted, []); await w.daily(); assert.match(w.subject, /1 withdrawn, 1 waits for you/); assert.ok(!w.has('beta', 'v1.1.0')); assert.match(w.line('alpha/v1.0.0'), /same days/);
});

test('versions that only an event\'s run had copied count like any other that we keep: three of them pulled back before the next daily run all wait', async () => {
  const w = await settledWorld(); for (const t of w.tools) { w.publish(t, 'v1.2.0'); await w.event(t); } for (const t of w.tools) w.withdraw(t, 'v1.2.0');
  assert.deepEqual(await nineDays(w, () => assert.match(w.subject, /0 withdrawn, 3 waits for you/)), []);
});
test('what waits is named on a day without an answer too, in the words of the last one with an answer, and when the bucket cannot be listed', async () => {
  const w = await settledWorld(); w.hold('gamma/v1.1.0/by-hand.txt', 'retired/v9/a.zip'); w.withdraw('alpha', 'v1.1.0'); w.withdraw('beta', 'v1.1.0'); await w.daily(2); const { subject } = w; assert.match(subject, /4 waits for you/);
  w.answer = () => status(401)(); await w.daily(3); assert.match(w.subject, /4 waits for you, 0 refused, 3 not looked at/); assert.match(w.line('alpha/v1.1.0'), /same days .*since 2027-01-03$/); assert.match(w.line('gamma/v1.1.0'), /by-hand\.txt/);
  w.answer = () => undefined; w.fault = (op) => op === 'list'; await w.daily(3); assert.match(w.subject, /4 waits for you, 0 refused, 3 not looked at/); assert.match(w.line('alpha:'), /could not be listed/); assert.deepEqual(w.deleted, []);
  w.fault = () => false; await w.daily(); assert.equal(w.subject, subject);
});
test('a daily run that left no notes may have seen another answer: every first look begins anew', async () => {
  for (const op of ['get', 'put']) {
    const w = await settledWorld(), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.hub.get('alpha').set('v1.1.0', r); w.fault = (o, key) => o === op && key === NOTES; await w.daily();
    w.fault = () => false; w.withdraw('alpha', 'v1.1.0'); await w.daily(); assert.deepEqual(w.deleted, [], op); await w.daily(); assert.equal(w.deleted.length, 2, op);
  }
});
test('a delete is told only when the file is gone, also when its tool has left the list', async () => {
  for (const gone of [false, true]) {
    const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); let notes = 0; w.fault = gone ? (op, key) => op === 'put' && key === NOTES && ++notes === 2 : (op) => op === 'delete'; w.sendFails = true; await w.daily(); w.fault = () => false; w.sendFails = false; w.tools.shift();
    await w.daily(); assert.match(w.subject, gone ? /1 withdrawn/ : /0 withdrawn/); assert.match(w.line('alpha/'), gone ? /withdrawn/ : /not on the list/);
  }
});

// ---- i: old versions ----
test('an old version goes after two looks and with no mail of its own; the next mail that goes names it last', async () => {
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); await w.daily(); assert.deepEqual(w.deleted, []); await w.daily(); assert.deepEqual(w.deleted.sort(), [`alpha/v1.0.0/${SUMS}`, `alpha/v1.0.0/${ZIP}`]); assert.equal(w.mail, undefined);
  w.withdraw('beta', 'v1.1.0'); await w.daily(2); assert.match(w.subject, /1 withdrawn/); assert.match(w.text.trimEnd().split('\n').at(-1), new RegExp(`^ {2}alpha/v1\\.0\\.0: newer ones are kept, on ${day(3)}$`)); w.withdraw('gamma', 'v1.1.0'); await w.daily(4); assert.ok(!w.text.includes('v1.0.0: newer'));
});
test('an old version is cleaned only while GitHub still has each of its files with our checksum and the kept ones are here whole; it holds up nothing else', async () => {
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); w.takeOut('alpha', 'v1.0.0', ZIP); w.withdraw('beta', 'v1.1.0'); await w.daily(2); assert.ok(w.has('alpha', 'v1.0.0') && !w.has('beta', 'v1.1.0')); await w.daily(); assert.match(w.line('alpha/v1.0.0'), /may be the last copy; since/);
  const u = await settledWorld(); u.publish('alpha', 'v1.2.0'); u.takeOut('alpha', 'v1.0.0', ZIP, SUMS); await u.daily(5); u.withdraw('alpha', 'v1.2.0'); await u.daily(2); assert.match(u.subject, /1 withdrawn/, u.text); assert.ok(u.has('alpha', 'v1.0.0'));
  const v = await settledWorld(); v.publish('alpha', 'v1.2.0'); v.hub.get('alpha').get('v1.2.0').assets[0].state = 'starter'; assert.deepEqual(await nineDays(v), []); assert.match(v.line('alpha/v1.0.0'), /is not here whole/); v.hub.get('alpha').get('v1.2.0').assets[0].state = 'uploaded'; await v.daily(2); assert.ok(!v.has('alpha', 'v1.0.0'));
});

test('old versions go on being cleaned in the tools that answer while another gives no answer, and one that is kept again and old again is no line', async () => {
  const w = await settledWorld(); w.publish('alpha', 'v1.2.0'); w.answer = (kind, repo) => (kind === 'list' && repo === 'gamma' ? status(503)() : undefined); await w.daily(2); assert.ok(!w.has('alpha', 'v1.0.0'));
  const v = await settledWorld(); v.publish('alpha', 'v1.2.0'); await v.daily(); v.withdraw('alpha', 'v1.2.0'); await v.daily(); v.publish('alpha', 'v1.3.0'); await v.daily(); assert.match(v.subject, /1 withdrawn, 0 waits for you/, v.text); await v.daily(); assert.equal(v.mail, undefined, v.text); assert.ok(!v.has('alpha', 'v1.0.0'));
});

// ---- j: what a person put there ----
test('a file put in by hand, the folder of a tool off the list and the folder withdrawn/ are never touched; the first two are named from the first day', async () => {
  const w = await settledWorld(); w.hold('alpha/v1.1.0/by-hand.txt', 'beta/v1.1.0/sub/deeper.txt', 'retired/v9/a.zip', 'withdrawn/alpha/v1/a.zip', 'top.txt', 'alpha/loose.txt'); w.withdraw('alpha', 'v1.1.0'); await w.daily(3); w.withdraw('beta', 'v1.1.0');
  assert.deepEqual(await nineDays(w, () => { assert.match(w.line('alpha/v1.1.0'), /by-hand\.txt/); assert.match(w.line('beta/v1.1.0'), /sub\/deeper\.txt/); assert.match(w.line('retired/'), /not on the list/); assert.match(w.line('alpha/loose.txt'), /not in the folder of a version/); assert.ok(w.line('top.txt') && !w.text.includes('withdrawn/')); }), []);
});

test('a file put in by hand today makes nothing else wait, and things off the list are named without the notes too', async () => {
  const w = await settledWorld(); w.hold('beta/v1.1.0/by-hand.txt', 'retired/v9/a.zip'); w.withdraw('alpha', 'v1.1.0'); await w.daily(2); assert.match(w.subject, /1 withdrawn, 2 waits for you/); w.fault = (op, key) => op === 'get' && key === NOTES; await w.daily(); assert.ok(w.line('retired/'));
});

// ---- k: two runs at once ----
test('an event\'s run that meets the daily run, at any step of it, leaves every version that GitHub names whole after the next daily run', async () => {
  let met = true, step = 1;
  for (; met; step++) {
    const w = await settledWorld(['alpha', 'beta']), r = w.hub.get('alpha').get('v1.1.0'); w.withdraw('alpha', 'v1.1.0'); await w.daily(); let n = 0; met = false; const inner = { ...w.bucket }, { event } = w;
    for (const op of ['get', 'put', 'delete', 'list']) w.bucket[op] = async (...args) => { if (++n === step && !met) { met = true; const now = w.now, out = w.out; w.hub.get('alpha').set('v1.1.0', r); await event('alpha'); w.now = now; w.out = out; } return inner[op](...args); };
    await w.daily(); Object.assign(w.bucket, inner); if (!met) break; await w.daily();
    for (const v of ['v1.0.0', 'v1.1.0']) for (const f of [ZIP, SUMS]) assert.ok(w.has('alpha', v, f), `step ${step}: ${v}/${f}`);
  }
  assert.ok(step > 12, `${step} steps`);
});

// ---- l: the moved Release ----
const betaWorld = async () => { const w = world(); for (const t of ['alpha', 'beta']) for (const v of ['v1.0.0', 'v1.1.0']) w.publish(t, v); w.publish('gamma', 'v0.1.0-beta.9'); await w.daily(2); assert.equal(w.mail, undefined, w.text); return w; };
test('the one pre-release that the house moves to a newer tag makes its old version old, once or twice in two days, and a true withdrawal elsewhere still goes by itself', async () => {
  const w = await betaWorld(); w.withdraw('alpha', 'v1.1.0'); w.move('gamma', 'v0.1.0-beta.9', 'v0.1.0-beta.10'); await w.daily(); w.move('gamma', 'v0.1.0-beta.10', 'v0.1.0-beta.11'); await w.daily();
  assert.ok(!w.has('alpha', 'v1.1.0') && !w.has('gamma', 'v0.1.0-beta.9') && w.has('gamma', 'v0.1.0-beta.11')); assert.match(w.subject, /1 withdrawn, 0 waits for you/); assert.match(w.line('gamma/v0.1.0-beta.9'), /moved, and GitHub no longer has its files, on/);
  await w.daily(); assert.ok(!w.has('gamma', 'v0.1.0-beta.10')); assert.equal(w.mail, undefined);
});
test('a moved Release counts as withdrawn when the old version was stable, when its tag or its record does not say pre-release, when its number is unknown, and when the tag is not newer', async () => {
  const stable = world(['alpha', 'beta']); for (const v of ['v1.0.0', 'v1.1.0']) { stable.publish('alpha', v); stable.publish('beta', v); } await stable.daily(2); stable.move('alpha', 'v1.1.0', 'v1.2.0-beta.1', { prerelease: true }); await stable.daily(2);
  assert.match(stable.subject, /1 withdrawn/); assert.match(stable.line('alpha/v1.1.0'), /withdrawn/);
  const record = (w, change) => { const o = w.objects.get('.mirror/gamma/v0.1.0-beta.9.json'), r = JSON.parse(o.body.toString()); change(r); o.body = Buffer.from(JSON.stringify(r)); };
  for (const [what, before, to] of [['its record says stable', (w) => record(w, (r) => { r.pre = false; })], ['no mark', (w) => record(w, (r) => { delete r.pre; })], ['no number', (w) => record(w, (r) => { delete r.id; })], ['an older tag', () => {}, 'v0.1.0-beta.8'], ['a stable version', () => {}, 'v0.1.0'], ['a tag without a rank', () => {}, 'next']]) {
    const w = await betaWorld(); before(w); w.move('gamma', 'v0.1.0-beta.9', to ?? 'v0.1.0-beta.10', { prerelease: to !== 'v0.1.0' }); await w.daily(2); assert.match(w.line('gamma/v0.1.0-beta.9'), /withdrawn/, what); assert.match(w.subject, /1 withdrawn/, what);
  }
  const ticked = world(['gamma']); ticked.publish('gamma', 'v1.0.0', { pre: true }); await ticked.daily(2); ticked.move('gamma', 'v1.0.0', 'v1.1.0-beta.1'); await ticked.daily(2); assert.match(ticked.line('gamma/v1.0.0'), /withdrawn/, 'its tag is a stable one');
  const late = world(['gamma', 'beta']); for (const v of ['v1.0.0-beta.1']) { late.publish('gamma', v, { pre: false }); late.publish('beta', v); } await late.daily(); late.hub.get('gamma').get('v1.0.0-beta.1').prerelease = true; await late.daily(); late.move('gamma', 'v1.0.0-beta.1', 'v1.0.0-beta.2'); await late.daily(2); assert.match(late.line('gamma/v1.0.0-beta.1'), /withdrawn/, 'the mark is of the day it was copied');
});
test('a move to a version that is not here whole with an archive is no look, and is named from the third run on', async () => {
  const w = await betaWorld(); w.move('gamma', 'v0.1.0-beta.9', 'v0.1.0-beta.10'); w.hub.get('gamma').get('v0.1.0-beta.10').assets = []; assert.deepEqual(await nineDays(w, (i) => assert.equal(/moved to v0\.1\.0-beta\.10/.test(w.line('gamma/v0.1.0-beta.9')), i >= 2)), []);
});

// ---- m: a tool that gives no answer ----
test('while one tool gives no answer, what is due in another waits and says so, and goes on the first day on which all answer', async () => {
  const w = await settledWorld(); w.withdraw('alpha', 'v1.1.0'); await w.daily(); w.answer = (kind, repo) => (kind === 'list' && repo === 'gamma' ? status(503)() : undefined);
  for (let i = 0; i < 3; i++) { await w.daily(); assert.deepEqual(w.deleted, []); assert.match(w.line('alpha/v1.1.0'), /waits until every repository answers; since 2027-01-03$/); assert.match(w.subject, /0 waits for you, 0 refused, 1 not looked at/); }
  w.answer = () => undefined; await w.daily(); assert.ok(!w.has('alpha', 'v1.1.0'));
});

// ---- n: the net ----
test('the net names from the third run on what no other line names: a file without an address on record, a version that ranks above the kept ones, a tag without a rank', async () => {
  const w = await settledWorld(); const o = w.objects.get('.mirror/alpha/v1.1.0.json'), r = JSON.parse(o.body.toString()); for (const f of r.files) delete f.address; o.body = Buffer.from(JSON.stringify(r)); w.takeOut('alpha', 'v1.1.0', ZIP);
  w.publish('beta', 'v9.0.0-beta.1'); w.publish('beta', 'nightly', { pre: true }); for (const v of ['v9.0.0-beta.1', 'nightly']) await w.bucket.put(`beta/${v}/${ZIP}`, `beta${v}${ZIP}`, { customMetadata: { sha256: sha(`beta${v}${ZIP}`) } });
  for (let i = 0; i < 5; i++) { await w.daily(); assert.deepEqual(w.deleted, []); for (const [what, said] of [[`alpha/v1.1.0/${ZIP}`, /not on record here; since 2027-01-03$/], ['beta/v9.0.0-beta.1', /does not rank below each of those; since/], ['beta/nightly', /no version that can be ranked/]]) assert.equal(said.test(w.line(what)), i >= 2, `${what} on day ${i + 1}: ${w.text}`); }
});
test('a day on which its tool could not be looked at is not counted by the net', async () => {
  const w = await settledWorld(); w.hub.get('alpha').get('v1.1.0').assets[0].name = 'b.zip'; await w.daily(2); w.answer = (kind, repo) => (kind === 'list' && repo === 'alpha' ? status(503)() : undefined); await w.daily(3); assert.equal(w.line(ZIP), ''); w.answer = () => undefined; await w.daily(); assert.match(w.line(ZIP), /renamed/);
});

// ---- p: the order ----
test('versions are ordered as Semantic Versioning 2.0.0 orders them, and a tag that is none has no rank', () => {
  const up = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.9.0', 'v1.10.0', 'v2.0.0-0', 'v2.0.0', 'v99999999999999999999.0.0', 'v100000000000000000000.0.0'];
  for (let i = 0; i < up.length; i++) for (let j = 0; j < up.length; j++) assert.equal(Math.sign(mirror.compareVersions(up[i], up[j])), Math.sign(i - j), `${up[i]} and ${up[j]}`);
  assert.equal(mirror.compareVersions('v1.0.0+one', '1.0.0+two'), 0);
  for (const t of ['v1.0.0+.', 'v1.0.0+.a', 'v1.0.0+a..b', 'v1.0.0+', 'v1.2', 'nightly', 'v01.0.0', 'v1.0.0-', 'v1.0.0-01', 'v1.0.0-a..b', '1.0.0.0', '']) { assert.equal(mirror.readVersion(t), null, t); assert.ok(Number.isNaN(mirror.compareVersions(t, 'v1.0.0')), t); }
  const r = (tag, pre = false) => ({ tag, pre }); const of = (l) => mirror.choose(l, 2).map((x) => x.tag);
  assert.deepEqual(of([r('v1.9.0'), r('v1.10.0'), r('v2.0.0-beta.1', true), r('nightly'), r('v1.2.0')]), ['v1.10.0', 'v1.9.0']); assert.deepEqual(of([r('v1.0.0-beta.9', true), r('v1.0.0-beta.10', true), r('next', true)]), ['v1.0.0-beta.10']);
});
test('a Release made today for an old tag, a fix for an older line, and eleven old ones made later push out neither of the two newest', async () => {
  for (const late of [['v0.9.0'], ['v1.0.1'], Array.from({ length: 11 }, (_, i) => `v0.${i + 1}.0`)]) {
    const w = world(['alpha', 'beta']); w.publish('beta', 'v1.0.0'); for (const v of ['v2.0.0', 'v1.1.0', 'v1.0.0']) { w.publish('alpha', v); w.now += 1000; } await w.daily(2); w.now += 5000; for (const v of late) w.publish('alpha', v);
    for (let i = 0; i < 5; i++) { await w.daily(); await w.event('alpha'); } assert.ok(w.has('alpha', 'v2.0.0') && w.has('alpha', 'v1.1.0'), late[0]); assert.ok(!late.some((v) => w.has('alpha', v))); assert.equal(w.mail, undefined, w.text);
  }
});

test('a kept version that could not be asked for keeps its place: no third one is copied in its stead', async () => {
  const w = world(['alpha', 'beta']); w.publish('beta', 'v1.0.0'); for (const v of ['v2.0.0', 'v1.1.0']) { w.publish('alpha', v); w.now += 1000; } await w.daily(); for (let i = 1; i < 12; i++) w.publish('alpha', `v0.${i}.0`);
  w.answer = (kind, repo) => (kind === 'tag' && repo === 'alpha' ? status(503)() : undefined); await w.daily(3); assert.ok(![...w.objects.keys()].some((k) => k.startsWith('alpha/v0.'))); assert.match(w.subject, /1 not looked at/); assert.deepEqual(w.deleted, []);
});

// ---- q: the copy step ----
test('a new file that fails at its download, its length or its checksum leaves the old one byte for byte, and the delete of the old one is told as refused', async () => {
  const cut = (body, length) => new Response(body, { headers: { 'content-length': String(length) } });
  for (const [what, bytes] of [['download', () => new Response('no', { status: 503 })], ['length', () => cut('mended', 7)], ['checksum', () => cut('MENDED', 6)]]) {
    const w = await settledWorld(); w.reload('alpha', 'v1.1.0', ZIP, 'mended'); await w.daily(); w.answer = (kind) => (kind === 'bytes' ? bytes() : undefined);
    for (let i = 0; i < 2; i++) { await w.daily(); assert.equal(w.objects.get(`alpha/v1.1.0/${ZIP}`).body.toString(), `alphav1.1.0${ZIP}`, what); assert.match(w.line(`alpha/v1.1.0/${ZIP}`), /the old one stands/, what); assert.match(w.subject, /0 withdrawn, 0 waits for you, 1 refused/); }
    w.answer = () => undefined; await w.daily(); assert.equal(w.objects.get(`alpha/v1.1.0/${ZIP}`).body.toString(), 'mended'); assert.match(w.subject, /1 replaced/);
  }
});

test('a version that has no file here needs no delete, gets no note and no line', async () => {
  const w = world(['alpha', 'beta']); for (const v of ['v1.0.0', 'v1.1.0']) { w.publish('alpha', v); w.publish('beta', v, { files: [] }); } await w.daily(2); w.withdraw('beta', 'v1.1.0');
  for (let i = 0; i < 4; i++) { await w.daily(); assert.equal(w.mail, undefined, w.text); assert.deepEqual(Object.keys(JSON.parse(w.objects.get(NOTES).body.toString()).looks), []); } assert.ok(![...w.objects.keys()].some((k) => k.startsWith('.mirror/beta/')));
});

test('the Worker gives an event\'s run no right to delete, and the daily run its own mail, and no line of the log holds the notes', async () => {
  const w = world(['CoalMine']), lines = []; const real = globalThis.fetch, { log } = console; console.log = (l) => lines.push(l); const mails = []; await w.bucket.put('CoalMine/v1/a.zip', 'x');
  globalThis.fetch = async () => Response.json([]);
  try { for (const go of [(ctx) => worker.scheduled({ scheduledTime: T0 }, { BUCKET: w.bucket, GITHUB_PUBLIC_READ_TOKEN: 'k', DOMAIN: 'dl.demo.example', DIGEST_TO: 't', DIGEST_FROM: 'f', EMAIL: { send: async (m) => mails.push(m) } }, ctx)]) { const waits = []; await go({ waitUntil: (p) => waits.push(p) }); await Promise.all(waits); } } finally { globalThis.fetch = real; console.log = log; }
  assert.match(mails[0]?.subject ?? '', /1 waits for you/); assert.ok(lines.length && !lines.join('').includes('owed'));
});

test('a signed delivery through the Worker takes nothing away and leaves the notes as they are, also while a delete is due; the daily run after it deletes', async () => {
  const names = ['CoalMine', 'CoalTipple', 'CoalBoard', 'CoalHearth', 'CoalFace', 'CoalWash', 'CoalLedger', 'CoalGob'], w = await settledWorld(names), real = globalThis.fetch, { now } = Date, { log } = console, at = w.now + 2 * DAY, secret = 'made-up-secret';
  w.withdraw('CoalMine', 'v1.1.0'); w.publish('CoalMine', 'v1.2.0'); await w.daily(); w.deleted = []; w.puts = []; const notes = bodyOf(w, NOTES);
  const env = { BUCKET: w.bucket, GITHUB_PUBLIC_READ_TOKEN: 'k', GITHUB_WEBHOOK_SECRET: secret }, body = JSON.stringify({ action: 'published', repository: { full_name: 'TheColliery/CoalMine' } }), waits = [], ctx = { waitUntil: (p) => waits.push(p) };
  const swap = (s, a, b) => s.replaceAll(`/repos/${a}/`, `/repos/${b}/`); globalThis.fetch = async (url, init) => { const r = await w.fetchFn(swap(url, 'TheColliery', 'DemoOrg'), init); return url.startsWith('https://api.') && r.status === 200 ? new Response(swap(await r.text(), 'DemoOrg', 'TheColliery')) : r; };
  Date.now = () => at; console.log = () => {};
  try {
    const answer = await worker.fetch(new Request('https://door.demo.example/', { method: 'POST', body, headers: { 'x-github-event': 'release', 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex') } }), env, ctx); await Promise.all(waits);
    assert.equal(answer.status, 202); assert.ok(w.asked.some((u) => u.includes('/CoalMine/'))); assert.deepEqual(w.deleted, []); assert.ok(w.has('CoalMine', 'v1.1.0')); assert.equal(bodyOf(w, NOTES), notes);
    await worker.scheduled({ scheduledTime: at }, env, ctx); await Promise.all(waits); assert.deepEqual(w.deleted, ['CoalMine/v1.1.0/' + SUMS, 'CoalMine/v1.1.0/' + ZIP], 'a delete was due');
  } finally { globalThis.fetch = real; Date.now = now; console.log = log; }
});
