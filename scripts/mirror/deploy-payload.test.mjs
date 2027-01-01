#!/usr/bin/env node
// Hermetic tests for scripts/mirror/deploy-payload.mjs: the generated `execute` body runs against a fake Cloudflare client (no network, no account) and the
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
import { buildPayload, printed, loadFiles } from './deploy-payload.mjs';
import { MAX_CALL, gitBlobId } from '../lib/worker-payload.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'deploy-payload.mjs');
const ADDRESS = 'owner-address-fixture@example.invalid';
const ARGS = { name: 'demo-release-mirror', bucket: 'demo-releases', domain: 'dl.example.org', zone: 'example.org', cron: '23 3 * * *', from: 'antenna@example.invalid' };
const SECRETS = ['GITHUB_PUBLIC_READ_TOKEN', 'GITHUB_WEBHOOK_SECRET'];
const FILES = { 'worker.mjs': 'export default {};\n', 'mirror.mjs': 'export const x = `a${1}b\\n`;\n', 'config.mjs': 'export default { org: "O" };\n' };

// The Email Routing addresses list as Cloudflare pages it: `page` from 1, `per_page` default 20 and at most 50, and result_info.
const addressPage = (all, q = {}) => {
  const per = Math.min(q.per_page ?? 20, 50); const page = q.page ?? 1;
  const result = all.slice((page - 1) * per, page * per);
  return { success: true, status: 200, result, result_info: { page, per_page: per, count: result.length, total_count: all.length } };
};
const many = (n) => Array.from({ length: n }, (_, i) => ({ email: `filler-${i}@example.invalid`, verified: null }));
const OTHER = 'second-fixture@example.invalid';
const VERIFIED = '2026-01-01T00:00:00Z';
const writes = (calls) => calls.filter((c) => c.method === 'PUT' || c.method === 'POST');
const destOf = async (calls) => (await metadataOf(calls)).bindings.find((x) => x.name === 'EMAIL').destination_address;

function fakeCloudflare({ buckets = [], zones = [{ id: 'z'.repeat(32), name: 'example.org' }], domains = [], uploadOk = true, addresses = [{ email: ADDRESS, verified: true }], secrets = [] } = {}) {
  const calls = [];
  const cloudflare = {
    async request(o) {
      calls.push(o);
      const key = `${o.method} ${o.path.replace(/^\/accounts\/[^/]+/, '')}`;
      if (key === 'GET /zones') return { success: true, status: 200, result: zones };
      if (key === 'GET /email/routing/addresses') return addressPage(addresses, o.query);
      if (key === 'GET /r2/buckets') return { success: true, status: 200, result: { buckets: buckets.map((name) => ({ name })) } };
      if (key === 'POST /r2/buckets') return { success: true, status: 200, result: { name: o.body.name } };
      if (o.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(o.path)) return { success: uploadOk, status: uploadOk ? 200 : 400, errors: uploadOk ? [] : [{ code: 1, message: 'bad' }], result: {} };
      if (o.method === 'PUT' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: {} };
      if (o.method === 'POST' && o.path.endsWith('/subdomain')) return { success: true, status: 200, result: o.body };
      if (o.method === 'GET' && o.path.endsWith('/domains/custom')) return { success: true, status: 200, result: { domains: domains.map((domain) => ({ domain })) } };
      if (o.method === 'POST' && o.path.endsWith('/domains/custom')) return { success: true, status: 200, result: {} };
      if (o.method === 'GET' && o.path.endsWith('/settings')) return { success: true, status: 200, result: { bindings: [{ name: 'BUCKET', type: 'r2_bucket' }, { name: 'EMAIL', type: 'send_email' }, { name: 'DIGEST_TO', type: 'secret_text' }, { name: 'DIGEST_FROM', type: 'plain_text' }, ...secrets.map((name) => ({ name, type: 'secret_text' }))] } };
      if (key === 'GET /workers/subdomain') return { success: true, status: 200, result: { subdomain: 'demo-account' } };
      if (o.method === 'GET' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: [{ cron: ARGS.cron }] } };
      return { success: false, status: 404, errors: [{ message: 'unexpected ' + key }], result: null };
    },
  };
  return { cloudflare, calls };
}
const runPayload = async (code, fake) => new Function('cloudflare', 'accountId', 'crypto', 'TextEncoder', `return (${code})();`)(fake.cloudflare, 'acct', crypto.webcrypto, TextEncoder);
const metadataOf = async (calls) => JSON.parse(await calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path)).body.get('metadata').text());

test('a first deploy creates the bucket, uploads the Worker with the BUCKET binding, sets the schedule, switches workers.dev on, attaches the domain and reads back', async () => {
  const fake = fakeCloudflare();
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const seq = fake.calls.map((c) => `${c.method} ${c.path.replace(/^\/accounts\/acct/, '')}`);
  assert.deepStrictEqual(seq, ['GET /zones', 'GET /workers/scripts/demo-release-mirror/settings', 'GET /email/routing/addresses', 'GET /r2/buckets', 'POST /r2/buckets', 'PUT /workers/scripts/demo-release-mirror', 'PUT /workers/scripts/demo-release-mirror/schedules', 'POST /workers/scripts/demo-release-mirror/subdomain', 'GET /workers/subdomain', 'GET /r2/buckets/demo-releases/domains/custom', 'POST /r2/buckets/demo-releases/domains/custom', 'GET /workers/scripts/demo-release-mirror/settings', 'GET /workers/scripts/demo-release-mirror/schedules']);
  assert.deepStrictEqual(fake.calls[0].query, { name: 'example.org', status: 'active' });
  assert.deepStrictEqual((await metadataOf(fake.calls)).bindings, [
    { type: 'r2_bucket', name: 'BUCKET', bucket_name: 'demo-releases' },
    { type: 'send_email', name: 'EMAIL', destination_address: ADDRESS },
    { type: 'secret_text', name: 'DIGEST_TO', text: ADDRESS },
    { type: 'plain_text', name: 'DIGEST_FROM', text: 'antenna@example.invalid' }, { type: 'plain_text', name: 'DOMAIN', text: 'dl.example.org' },
  ]);
  assert.ok(!JSON.stringify(out).includes(ADDRESS), 'the destination address is read in the sandbox and never returned');
  assert.deepStrictEqual(fake.calls[6].body, [{ cron: '23 3 * * *' }]);
  assert.deepStrictEqual(fake.calls[7].body, { enabled: true, previews_enabled: false });
  assert.deepStrictEqual(fake.calls[10].body, { domain: 'dl.example.org', zoneId: 'z'.repeat(32), enabled: true, minTLS: '1.2' });
  assert.deepStrictEqual([out.url, out.secretsNotSet], ['https://demo-release-mirror.demo-account.workers.dev/', SECRETS]);
  assert.deepStrictEqual([out.bucket.reused, out.domainAttach, out.crons, out.bindings], [false, true, ['23 3 * * *'], ['BUCKET:r2_bucket', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text']]);
});

test('a deploy keeps the secrets a person set by hand, says by name which of the two is not set, and leaves no record of a request with the platform', async () => {
  const fake = fakeCloudflare({ secrets: SECRETS.slice(0, 1) });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const meta = await metadataOf(fake.calls);
  assert.deepStrictEqual(meta.keep_bindings, ['secret_text']);
  assert.ok(!meta.bindings.some((b) => SECRETS.includes(b.name)), 'no value of either is ever in a payload');
  assert.deepStrictEqual(meta.observability, { enabled: true, logs: { enabled: true, invocation_logs: false } });
  assert.deepStrictEqual(out.secretsNotSet, SECRETS.slice(1));
  assert.deepStrictEqual((await runPayload(buildPayload({ files: FILES, ...ARGS }), fakeCloudflare({ secrets: SECRETS }))).secretsNotSet, []);
});

test('the compatibility date is yesterday UTC, never a future date the API refuses (it refused a date one day ahead of its own clock)', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const d = (await metadataOf(fake.calls)).compatibility_date;
  assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(d < new Date().toISOString().slice(0, 10), d);
});

test('a redeploy reuses the bucket and the attached domain', async () => {
  const fake = fakeCloudflare({ buckets: ['demo-releases'], domains: ['dl.example.org'] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.ok(!fake.calls.some((c) => c.method === 'POST' && (c.path.endsWith('/r2/buckets') || c.path.endsWith('/domains/custom'))));
  assert.deepStrictEqual([out.bucket.reused, out.domain.alreadyAttached], [true, true]);
});

test('no verified destination address writes nothing: the failure mail has nowhere to go, so the Worker is not deployed half-wired', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: false }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.match(out.stage, /no verified destination/);
  assert.ok(!fake.calls.some((c) => c.method !== 'GET'));
});

test('no active zone by that name writes nothing', async () => {
  const fake = fakeCloudflare({ zones: [] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.match(out.stage, /no active zone/);
  assert.ok(!fake.calls.some((c) => c.method !== 'GET'));
});

test('a module that differs from the embedded blob id writes nothing, not even a read', async () => {
  const code = buildPayload({ files: FILES, ...ARGS }).replace(gitBlobId(FILES['mirror.mjs']), '0'.repeat(40));
  const fake = fakeCloudflare();
  const out = await runPayload(code, fake);
  assert.deepStrictEqual(out.mismatch, ['mirror.mjs']);
  assert.strictEqual(fake.calls.length, 0);
});

test('a refused upload stops before the schedule or the domain', async () => {
  const fake = fakeCloudflare({ uploadOk: false });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.upload.ok, false);
  assert.ok(!fake.calls.some((c) => c.path.endsWith('/schedules') || c.path.endsWith('/domains/custom')));
});

test('buildPayload refuses a bad name, bucket, domain outside its zone, or cron', () => {
  for (const bad of [{ from: 'not-an-address' }, { from: undefined }, { name: 'Bad Name' }, { bucket: 'X' }, { bucket: 'a' }, { domain: 'dl.other.org' }, { domain: 'evilexample.org' }, { domain: 'not a host' }, { cron: '1 2' }, { cron: '1 2 3 4 5;x' }]) assert.throws(() => buildPayload({ files: FILES, ...ARGS, ...bad }), JSON.stringify(bad));
});

test('the shipped modules embed whole and verbatim, and the payload carries no credential-looking text', () => {
  const files = loadFiles(); const code = buildPayload({ files, ...ARGS });
  for (const [k, t] of Object.entries(files)) assert.ok(code.includes(JSON.stringify(t)), k);
  assert.ok(!/Bearer [A-Za-z0-9]|ghp_|github_pat_|-----BEGIN/.test(code));
});

test('the CLI prints help, refuses missing flags, and writes a payload file with one summary line', () => {
  const run = (a) => spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, ...a], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(run(['--help']).status, 0);
  assert.strictEqual(run([]).status, 1);
  assert.strictEqual(run(['--bogus']).status, 1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-payload-'));
  try {
    const out = path.join(tmp, 'p.js');
    const noFrom = run(['--bucket', 'demo-releases', '--domain', 'dl.example.org', '--zone', 'example.org']);
    assert.strictEqual(noFrom.status, 1, 'no --from, no deploy');
    assert.match(noFrom.stderr, /--from/, 'and the refusal names the flag');
    const r = run(['--bucket', 'demo-releases', '--domain', 'dl.example.org', '--zone', 'example.org', '--from', 'antenna@example.invalid', '--out', out]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /blob ids worker\.mjs=[0-9a-f]{40} mirror\.mjs=[0-9a-f]{40} hook\.mjs=[0-9a-f]{40} config\.mjs=[0-9a-f]{40}/);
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

// One flock, one color with the inbox (CodeRabbit on the inbox's --to change): an account with more than one verified Email Routing address has no "first"
// to pick, so the destination is named with --to or nothing is written, and every page of the addresses list is read before the match or the count.
test('--to picks the named verified destination, compared without case, even past the first page of the list', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: OTHER, verified: VERIFIED }, ...many(57), { email: ADDRESS, verified: VERIFIED }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: ADDRESS.toUpperCase() }), fake);
  assert.strictEqual(await destOf(fake.calls), ADDRESS, JSON.stringify(out.stage ?? ''));
  assert.ok(!JSON.stringify(out).toLowerCase().includes(ADDRESS), 'the chosen destination is never returned');
});

test('two verified destinations and no --to writes nothing, even when the second sits on a later page', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, ...many(60), { email: OTHER, verified: VERIFIED }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS) && !JSON.stringify(out).includes(OTHER), 'neither address is returned');
});

test('--to naming no verified address writes nothing and names only the address asked for', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, { email: OTHER, verified: null }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, to: OTHER }), fake);
  assert.strictEqual(out.stage, `destination ${OTHER} is not a verified Email Routing address, nothing written`);
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS));
});

test('buildPayload refuses a malformed --to or --from: an empty label, a hyphen at either end of a label, a dot at either end, two dots together', () => {
  for (const bad of ['a@-x.com', 'a@x-.com', 'a@.x.com', 'a@x.com.', 'a@x..com', 'a@x']) {
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, to: bad }), /to must be/, bad);
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, from: bad }), /from must be/, bad);
  }
});

test('the CLI takes --to and carries it into the payload as data; a malformed one is exit 1', () => {
  const ok = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, '--from', 'antenna-coal@example.invalid', '--bucket', 'demo-bucket', '--domain', 'dl.example.org', '--zone', 'example.org', '--to', ADDRESS], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(JSON.stringify(ADDRESS)));
  const bad = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, '--from', 'antenna-coal@example.invalid', '--bucket', 'demo-bucket', '--domain', 'dl.example.org', '--zone', 'example.org', '--to', 'a@x..com'], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /to must be/);
});

test('what the tool prints is sealed: it deploys as the plain payload does, and one changed character stops it before its first request', async () => {
  const shipped = loadFiles(); const code = printed({ ...ARGS, files: shipped }); const plain = buildPayload({ ...ARGS, files: shipped });
  const told = async (c) => { const fake = fakeCloudflare(); const out = await runPayload(c, fake); return [Object.keys(out), out.failed, fake.calls.map((x) => `${x.method} ${x.path}`)]; };
  const all = await told(code); assert.deepStrictEqual(all, await told(plain)); assert.ok(all[2].length > 5);
  assert.ok(code.includes(plain.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')), 'it holds the plain payload, less its comment lines');
  const run = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, '--bucket', ARGS.bucket, '--domain', ARGS.domain, '--zone', ARGS.zone, '--from', ARGS.from], { encoding: 'utf8', timeout: 20000, env: sandboxEnv(BOX) });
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
