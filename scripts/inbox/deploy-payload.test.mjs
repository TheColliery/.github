#!/usr/bin/env node
// Hermetic tests for scripts/inbox/deploy-payload.mjs: the generated `execute` body runs against a fake Cloudflare client (no network, no account) and the
// CLI is spawned for real. node builtins only.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxEnv } from '../lib/sandbox-env.mjs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
import { buildPayload, printed, loadFiles, SECRET_KEY, SECRET_PENDING_KEY, SECRET_TTL } from './deploy-payload.mjs';
import { MAX_CALL, gitBlobId } from '../lib/worker-payload.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'deploy-payload.mjs');
const ADDRESS = 'owner-address-fixture@example.invalid';
const ARGS = { name: 'demo-github-inbox', from: 'inbox@example.invalid', org: 'DemoOrg', cron: '41 * * * *' };
const FILES = { 'worker.mjs': 'export default {};\n', 'inbox.mjs': 'export const x = `a${1}b\\n`;\n// back\\slash "quotes"\n' };

// The Email Routing addresses list as Cloudflare pages it: `page` from 1, `per_page` default 20 and at most `clamp` (the API's own max is 50), and result_info.
const addressPage = (all, q = {}, clamp = 50) => {
  const per = Math.min(q.per_page ?? 20, clamp); const page = q.page ?? 1;
  const result = all.slice((page - 1) * per, page * per);
  return { success: true, status: 200, result, result_info: { page, per_page: per, count: result.length, total_count: all.length } };
};
const many = (n, verified = true) => Array.from({ length: n }, (_, i) => ({ email: `filler-${i}@example.invalid`, verified: verified ? '2026-01-01T00:00:00Z' : null }));

// `existing` = the Worker's current bindings (null = no such Worker yet).
function fakeCloudflare({ existing = null, addresses = [{ email: ADDRESS, verified: true }], uploadOk = true } = {}) {
  const calls = [];
  const cloudflare = {
    async request(o) {
      calls.push(o);
      const key = `${o.method} ${o.path.replace(/^\/accounts\/[^/]+/, '')}`;
      if (key === 'GET /storage/kv/namespaces') return { success: true, status: 200, result: [] };
      if (key === 'POST /storage/kv/namespaces') return { success: true, status: 200, result: { id: 'b'.repeat(32), title: o.body.title } };
      if (key === 'GET /email/routing/addresses') return addressPage(addresses, o.query);
      if (o.method === 'GET' && o.path.endsWith('/settings')) {
        if (existing === null && !calls.some((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path))) throw new Error('Cloudflare API error: 10007: not found');
        return { success: true, status: 200, result: { bindings: (existing ?? ['STATE', 'EMAIL', 'DIGEST_TO', 'DIGEST_FROM', 'ORG', 'WEBHOOK_SECRET']).map((n) => ({ name: n, type: 'x' })) } };
      }
      if (o.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(o.path)) return { success: uploadOk, status: uploadOk ? 200 : 400, errors: uploadOk ? [] : [{ code: 1, message: 'bad' }], result: {} };
      if (['PUT', 'DELETE'].includes(o.method) && o.path.includes('/storage/kv/namespaces/')) return { success: true, status: 200, result: null };
      if (o.method === 'PUT' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: o.body } };
      if (o.method === 'POST' && o.path.endsWith('/subdomain')) return { success: true, status: 200, result: o.body };
      if (key === 'GET /workers/subdomain') return { success: true, status: 200, result: { subdomain: 'acme' } };
      if (o.method === 'GET' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: [{ cron: ARGS.cron }] } };
      return { success: false, status: 404, errors: [{ message: 'unexpected ' + key }], result: null };
    },
  };
  return { cloudflare, calls };
}
const fakeFetch = async (url, init) => ({ status: init.method === 'POST' ? 401 : 405 });
const runPayload = async (code, fake, f = fakeFetch) => new Function('cloudflare', 'accountId', 'crypto', 'TextEncoder', 'fetch', 'AbortSignal', `return (${code})();`)(fake.cloudflare, 'acct', crypto.webcrypto, TextEncoder, f, AbortSignal);
const metadataOf = async (calls) => JSON.parse(await calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path)).body.get('metadata').text());

test('a first deploy draws the secret in the sandbox, binds it, leaves the same value in a short-lived KV key, and returns neither it nor the address', async () => {
  const fake = fakeCloudflare();
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const bound = (await metadataOf(fake.calls)).bindings.find((b) => b.name === 'WEBHOOK_SECRET');
  assert.strictEqual(bound.type, 'secret_text');
  assert.match(bound.text, /^[0-9a-f]{64}$/);
  const puts = fake.calls.filter((c) => c.method === 'PUT' && c.path.includes('/storage/kv/namespaces/'));
  assert.deepStrictEqual(puts.map((c) => decodeURIComponent(c.path.split('/values/')[1]).replace(/-[0-9a-f]{16}$/, '-<id>')), [SECRET_PENDING_KEY + '-<id>', SECRET_KEY]);
  for (const put of puts) assert.deepStrictEqual([put.query, put.body, put.rawBody], [{ expiration_ttl: SECRET_TTL }, bound.text, true]);
  const returned = JSON.stringify(out);
  assert.ok(!returned.includes(bound.text)); assert.ok(!returned.includes(ADDRESS));
  assert.deepStrictEqual(out.secret, { mode: 'generated', kvKey: SECRET_KEY, ttlSeconds: SECRET_TTL, kvWritten: true });
});

test('a redeploy keeps the existing secret with an inherit binding and writes no new key', async () => {
  const fake = fakeCloudflare({ existing: ['STATE', 'WEBHOOK_SECRET'] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.deepStrictEqual((await metadataOf(fake.calls)).bindings.find((b) => b.name === 'WEBHOOK_SECRET'), { type: 'inherit', name: 'WEBHOOK_SECRET' });
  assert.ok(!fake.calls.some((c) => c.method === 'PUT' && c.path.includes('/storage/kv/namespaces/')));
  assert.strictEqual(out.secret.mode, 'kept');
});

test('a settings read that fails for any reason but "no such Worker" writes nothing, so a blip never rotates the secret', async () => {
  const fake = fakeCloudflare({ existing: ['STATE', 'WEBHOOK_SECRET'] });
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => { if (o.method === 'GET' && o.path.endsWith('/settings')) throw new Error('Cloudflare API error: 10000: temporarily unavailable'); return real(o); };
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.match(out.stage, /settings could not be read, nothing written/);
  assert.ok(!fake.calls.some((c) => c.method === 'PUT' || c.method === 'POST'));
});

test('--rotate draws a new secret even when one exists', async () => {
  const fake = fakeCloudflare({ existing: ['STATE', 'WEBHOOK_SECRET'] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, rotate: true }), fake);
  assert.strictEqual((await metadataOf(fake.calls)).bindings.find((b) => b.name === 'WEBHOOK_SECRET').type, 'secret_text');
  assert.strictEqual(out.secret.mode, 'generated');
});

test('the Worker gets the five named bindings, a public workers.dev route, the schedule, and both probes are read back', async () => {
  const fake = fakeCloudflare();
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const b = (await metadataOf(fake.calls)).bindings;
  assert.deepStrictEqual(b.map((x) => x.name + ':' + x.type), ['STATE:kv_namespace', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text', 'ORG:plain_text', 'WEBHOOK_SECRET:secret_text']);
  assert.strictEqual(b[1].destination_address, ADDRESS);
  assert.strictEqual(b[4].text, 'DemoOrg');
  assert.deepStrictEqual(fake.calls.find((c) => c.path.endsWith('/subdomain')).body, { enabled: true, previews_enabled: false });
  assert.deepStrictEqual(fake.calls.find((c) => c.method === 'PUT' && c.path.endsWith('/schedules')).body, [{ cron: '41 * * * *' }]);
  assert.strictEqual(out.url, 'https://demo-github-inbox.acme.workers.dev/');
  assert.deepStrictEqual(out.probe, { getStatus: 405, unsignedPostStatus: 401 });
  assert.deepStrictEqual(out.crons, ['41 * * * *']);
});

test('a deploy keeps the Worker\'s own log lines and leaves no record of a request with the platform, on a first deploy, a redeploy and a rotation', async () => {
  for (const [args, existing] of [[{}, undefined], [{}, ['STATE', 'WEBHOOK_SECRET']], [{ rotate: true }, ['STATE', 'WEBHOOK_SECRET']]]) {
    const fake = fakeCloudflare(existing ? { existing } : {});
    await runPayload(buildPayload({ files: FILES, ...ARGS, ...args }), fake);
    assert.deepStrictEqual((await metadataOf(fake.calls)).observability, { enabled: true, logs: { enabled: true, invocation_logs: false } });
  }
});

test('an unreachable probe is recorded, not thrown', async () => {
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fakeCloudflare(), async () => { throw new Error('blocked'); });
  assert.match(out.probe.getStatus, /^unreachable: blocked/);
  assert.deepStrictEqual(out.failed, ['probe getStatus', 'probe unsignedPostStatus']);
});

test('a module that differs from the embedded blob id writes nothing', async () => {
  const code = buildPayload({ files: FILES, ...ARGS }).replace(gitBlobId(FILES['inbox.mjs']), '0'.repeat(40));
  const fake = fakeCloudflare();
  const out = await runPayload(code, fake);
  assert.match(out.stage, /blob mismatch/);
  assert.deepStrictEqual(out.mismatch, ['inbox.mjs']);
  assert.strictEqual(fake.calls.length, 0);
});

test('no verified destination address writes nothing', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: false }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.match(out.stage, /no verified destination/);
  assert.ok(!fake.calls.some((c) => c.method === 'PUT' || c.method === 'POST'));
});

// The destination is NAMED when the account holds more than one verified address: "the first" is no choice once a second one is verified.
const OTHER = 'second-fixture@example.invalid';
const writes = (calls) => calls.filter((c) => c.method === 'PUT' || c.method === 'POST');

test('--to picks the verified destination whose email matches, compared without case, and the binding carries the account\'s own spelling', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: OTHER, verified: true }, { email: ADDRESS, verified: true }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS.toUpperCase() }), fake);
  const b = (await metadataOf(fake.calls)).bindings;
  assert.strictEqual(b.find((x) => x.name === 'EMAIL').destination_address, ADDRESS);
  assert.strictEqual(b.find((x) => x.name === 'DIGEST_TO').text, ADDRESS);
  assert.ok(!JSON.stringify(out).toLowerCase().includes(ADDRESS), 'the chosen destination is never returned');
});

test('--to naming no verified address writes nothing and says which address it could not find', async () => {
  for (const addresses of [[{ email: ADDRESS, verified: true }], [{ email: ADDRESS, verified: true }, { email: OTHER, verified: false }]]) {
    const fake = fakeCloudflare({ addresses });
    const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: OTHER }), fake);
    assert.strictEqual(out.stage, `destination ${OTHER} is not a verified Email Routing address, nothing written`);
    assert.deepStrictEqual(writes(fake.calls), []);
    assert.ok(!JSON.stringify(out).includes(ADDRESS), 'the addresses the account does hold are never returned');
  }
});

test('two verified destinations and no --to writes nothing and asks for one by name', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: true }, { email: OTHER, verified: true }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS) && !JSON.stringify(out).includes(OTHER), 'neither address is returned');
});

test('one verified destination and no --to keeps the old behaviour: that address, whatever unverified ones sit beside it', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: OTHER, verified: false }, { email: ADDRESS, verified: true }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.upload.ok, true);
  assert.strictEqual((await metadataOf(fake.calls)).bindings.find((x) => x.name === 'EMAIL').destination_address, ADDRESS);
});

test('the CLI takes --to and refuses a malformed one', () => {
  const run = (a) => spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, ...a], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  const ok = run(['--from', 'inbox@example.invalid', '--org', 'DemoOrg', '--to', ADDRESS]);
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(JSON.stringify(ADDRESS)), 'the named address travels in the payload as data');
  const bad = run(['--from', 'inbox@example.invalid', '--org', 'DemoOrg', '--to', 'not-an-address']);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /to must be/);
});

// CodeRabbit on the --to change: an address list longer than one page lost its tail, so --to could miss a destination on page 2 and the "more than one"
// count could see one where the account holds two. The sandbox now reads every page before it matches or counts.
test('--to finds a verified destination past the first page of the addresses list', async () => {
  const fake = fakeCloudflare({ addresses: [...many(57, false), { email: ADDRESS, verified: '2026-01-01T00:00:00Z' }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS }), fake);
  assert.strictEqual(out.upload.ok, true, JSON.stringify(out.stage ?? ''));
  assert.strictEqual((await metadataOf(fake.calls)).bindings.find((x) => x.name === 'EMAIL').destination_address, ADDRESS);
  assert.deepStrictEqual(fake.calls.filter((c) => c.path.endsWith('/email/routing/addresses')).map((c) => c.query?.page), [1, 2]);
});

test('a second verified destination on a later page is counted, so no --to writes nothing', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: '2026-01-01T00:00:00Z' }, ...many(60, false), { email: OTHER, verified: '2026-01-01T00:00:00Z' }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
});

// Main measured the live endpoint (2026-12-20): a requested per_page of 2 came back as 5 in result_info. A server that clamps the page size is read whole,
// because the reader ends on a page shorter than the size the SERVER reports, never the size it asked for.
test('a server that clamps the page size is read whole: pages of 5 reported in result_info are read on to the last', async () => {
  const addresses = [...many(12, false), { email: ADDRESS, verified: '2026-01-01T00:00:00Z' }];
  const fake = fakeCloudflare({ addresses });
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? (fake.calls.push(o), addressPage(addresses, o.query, 5)) : real(o));
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS }), fake);
  assert.strictEqual(out.upload.ok, true, JSON.stringify(out.stage ?? ''));
  assert.deepStrictEqual(fake.calls.filter((c) => c.path.endsWith('/email/routing/addresses')).map((c) => c.query?.page), [1, 2, 3]);
});

test('an answer with no result_info is read on until an empty page, never assumed to be 50 a page', async () => {
  const addresses = [{ email: OTHER, verified: '2026-01-01T00:00:00Z' }, ...many(19, false), { email: ADDRESS, verified: '2026-01-01T00:00:00Z' }];
  const bare = (q = {}) => { const { result_info, ...rest } = addressPage(addresses, q, 20); return rest; };
  for (const to of [ADDRESS, null]) {
    const fake = fakeCloudflare({ addresses });
    const real = fake.cloudflare.request;
    fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? (fake.calls.push(o), bare(o.query)) : real(o));
    const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to }), fake);
    if (to) assert.strictEqual(out.upload.ok, true, 'a --to on page 2 is found: ' + JSON.stringify(out.stage ?? ''));
    else assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
    assert.deepStrictEqual(fake.calls.filter((c) => c.path.endsWith('/email/routing/addresses')).map((c) => c.query?.page), [1, 2, 3]);
  }
});

test('a page shorter than asked ends the read only when the API used that page size: a clamped page of 20 still reads on', async () => {
  const addresses = [...many(20, false), { email: ADDRESS, verified: '2026-01-01T00:00:00Z' }];
  const fake = fakeCloudflare({ addresses });
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? (fake.calls.push(o), addressPage(addresses, o.query, 20)) : real(o));
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS }), fake);
  assert.strictEqual(out.upload.ok, true, JSON.stringify(out.stage ?? ''));
});

test('a list that is still full at the page cap is refused as unread, never matched on a part', async () => {
  const fake = fakeCloudflare({ addresses: many(1000, false) });
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? (fake.calls.push(o), { ...addressPage(many(5000, false), o.query) }) : real(o));
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS }), fake);
  assert.strictEqual(out.stage, CAP_STAGE);
  assert.deepStrictEqual(writes(fake.calls), []);
});

// The refusal names the page limit, never an address count: a server paging at 20 stops at 400 rows, not 1,000, so a count would be false.
const CAP_STAGE = 'the destination address list was still full at the page limit (20 pages), so it could not be confirmed complete, nothing written';
test('a server paging at 20 past the page limit gets the page-limit refusal, with no address count', async () => {
  const all = many(450, false);
  const fake = fakeCloudflare({ addresses: all });
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? (fake.calls.push(o), addressPage(all, o.query, 20)) : real(o));
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS }), fake);
  assert.strictEqual(out.stage, CAP_STAGE);
  assert.doesNotMatch(out.stage, /\d{3,}/, 'no address count in the refusal');
  assert.strictEqual(fake.calls.filter((c) => c.path.endsWith('/email/routing/addresses')).length, 20);
  assert.deepStrictEqual(writes(fake.calls), []);
});

test('an addresses read the API refuses writes nothing', async () => {
  const fake = fakeCloudflare();
  const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/email/routing/addresses') ? { success: false, status: 403, errors: [{ code: 10000, message: 'Authentication error' }], result: null } : real(o));
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.stage, 'destination addresses could not be read, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
});

// CodeRabbit on the --to change: the old shape let malformed domain labels through. Each shape below is refused for --to and for --from alike.
const MALFORMED = ['a@-x.com', 'a@x-.com', 'a@.x.com', 'a@x.com.', 'a@x..com', 'a@.com', 'a@x', 'a@x.c_m'];
const WELL_FORMED = ['a@x.com', 'inbox@example.invalid', 'security@example.com', 'antenna-coal@thecolliery.org', 'a@sub.x-y.co', 'a@xn--bcher-kva.example'];
test('buildPayload refuses an empty label, a hyphen at either end of a label, a dot at either end and two dots together, for --to and --from', () => {
  for (const bad of MALFORMED) {
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, to: bad }), /to must be/, `to ${bad}`);
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, from: bad }), /from must be/, `from ${bad}`);
  }
  for (const good of WELL_FORMED) {
    assert.doesNotThrow(() => buildPayload({ files: FILES, ...ARGS, to: good }), `to ${good}`);
    assert.doesNotThrow(() => buildPayload({ files: FILES, ...ARGS, from: good }), `from ${good}`);
  }
});

// the secret is written before the upload now (its own row: ../lib/worker-payload.test.mjs), so a refused upload no longer comes before it
test('a refused upload stops before the schedule is set', async () => {
  const fake = fakeCloudflare({ uploadOk: false });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.upload.ok, false);
  assert.ok(!fake.calls.some((c) => c.path.endsWith('/schedules')));
});

test('buildPayload refuses a bad name, cron, sender or org', () => {
  for (const bad of [{ name: 'Bad Name' }, { cron: '* *' }, { cron: '1 2 3 4 5;rm' }, { from: 'not-an-address' }, { org: 'bad org' }, { org: '' }, { to: 'not-an-address' }, { to: 'a@b.c"' }]) {
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, ...bad }));
  }
});

test('the shipped modules embed whole and verbatim, and the payload carries no credential-looking text', () => {
  const files = loadFiles();
  const code = buildPayload({ files, ...ARGS });
  for (const [k, t] of Object.entries(files)) assert.ok(code.includes(JSON.stringify(t)), k);
  assert.ok(!/Bearer |ghp_|github_pat_|-----BEGIN/.test(code));
});

test('the CLI prints help, refuses missing flags, and writes a payload file with one summary line', () => {
  const run = (a) => spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, ...a], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(run(['--help']).status, 0);
  assert.strictEqual(run([]).status, 1);
  assert.strictEqual(run(['--bogus']).status, 1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-payload-'));
  try {
    const out = path.join(tmp, 'p.js');
    const r = run(['--from', 'inbox@example.invalid', '--org', 'DemoOrg', '--out', out]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(fs.statSync(out).size > 1000);
    assert.match(r.stdout, /blob ids worker\.mjs=[0-9a-f]{40} inbox\.mjs=[0-9a-f]{40}/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// 2026-11-16l: started through a junction (or a symlink) to its folder the script runs and says its usage; with an entry guard that compares the path as typed it exits 0 in silence.
test('deploy-payload.mjs started through a link to its folder runs instead of exiting 0 in silence', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-link-'));
  try {
    const link = path.join(dir, 'via');
    try { fs.symlinkSync(path.dirname(fileURLToPath(import.meta.url)), link, 'junction'); } catch (e) { t.skip('no link can be made here: ' + e.code); return; }
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(link, 'deploy-payload.mjs')], { cwd: dir, encoding: 'utf8', env: sandboxEnv(dir), timeout: 60000 });
    assert.match(r.stdout + r.stderr, /deploy-payload: /, 'a run through a link did nothing and said nothing: exit ' + r.status);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 2026-11-16m: the entry guard FAILS CLOSED. Imported where process.argv[1] is a path that does not exist, realpath throws; a guard that answers true there runs the script on import
// (verify-landing would run its gate, update-readme would rewrite the READMEs of the working folder). The compare falls back to file identity and then to the plain paths.
test('deploy-payload.mjs imported with an argv path that does not exist does not run: the entry guard fails closed -- RED before 16m', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-probe-'));
  try {
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', `await import(${JSON.stringify(new URL('./deploy-payload.mjs', import.meta.url).href)})`, 'nosuchfile'], { encoding: 'utf8', timeout: 60000, cwd: dir, env: sandboxEnv(dir, { PAT_TOKEN: '' }) });
    assert.strictEqual(r.stdout + r.stderr, '', 'the import ran the script: ' + (r.stdout + r.stderr).slice(0, 120));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('what the tool prints is sealed: it deploys as the plain payload does, and one changed character stops it before its first request', async () => {
  const shipped = loadFiles(); const code = printed({ ...ARGS, files: shipped }); const plain = buildPayload({ ...ARGS, files: shipped });
  const told = async (c) => { const fake = fakeCloudflare(); const out = await runPayload(c, fake); return [Object.keys(out), out.failed, fake.calls.map((x) => `${x.method} ${x.path}`.replace(/pending-[0-9a-f]+/, 'pending-<random>'))]; };
  const all = await told(code); assert.deepStrictEqual(all, await told(plain)); assert.ok(all[2].length > 5);
  assert.ok(code.includes(plain.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')), 'it holds the plain payload, less its comment lines');
  const run = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, '--from', ARGS.from, '--org', ARGS.org], { encoding: 'utf8', timeout: 20000, env: sandboxEnv(BOX) });
  assert.strictEqual(run.status, 0, run.stderr); assert.ok(run.stdout.includes('nothing read, nothing written') && run.stdout.startsWith('async () => {\n  const body = async'), 'the tool prints the sealed one');
  const end = code.indexOf('\n  const blobOf = '); assert.ok(end > 10000);
  for (let i = code.indexOf('async () =>', 20); i < end - 1; i += 997) {
    const fake = fakeCloudflare(); let out; try { out = await runPayload(code.slice(0, i) + (code[i] === 'x' ? 'y' : 'x') + code.slice(i + 1), fake); } catch (e) { assert.ok(e instanceof SyntaxError, `at ${i}: ${e}`); }
    if (out) assert.match(out.stage, /not the one that was made: nothing read, nothing written/, 'at ' + i);
    assert.deepStrictEqual(fake.calls, [], 'at ' + i);
  }
});

test('a payload over the length one call carries is refused with the way on; a module line that begins with two slashes is carried whole', () => {
  const over = { ...FILES, 'worker.mjs': '// ' + 'x'.repeat(MAX_CALL) + '\n' };
  assert.throws(() => printed({ ...ARGS, files: over }), (e) => e.message.includes('one call carries at most ' + MAX_CALL) && /difference to the running Worker, as scripts\/watcher\/deploy-payload\.mjs does\.$/.test(e.message));
  const text = 'export default {};\n// a comment line\n  // and another\n'; assert.ok(printed({ ...ARGS, files: { ...FILES, 'worker.mjs': text } }).includes(JSON.stringify(text)));
  assert.ok(fs.readFileSync(path.join(path.dirname(SCRIPT), 'README.md'), 'utf8').includes('One call holds at most ' + MAX_CALL.toLocaleString('en-US') + ' characters'), 'the README states the bound the tool holds');
});
