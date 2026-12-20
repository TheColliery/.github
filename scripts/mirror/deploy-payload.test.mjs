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
import { buildPayload, loadFiles } from './deploy-payload.mjs';
import { gitBlobId } from '../watcher/deploy-payload.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'deploy-payload.mjs');
const ADDRESS = 'owner-address-fixture@example.invalid';
const ARGS = { name: 'demo-release-mirror', bucket: 'demo-releases', domain: 'dl.example.org', zone: 'example.org', cron: '23 * * * *', from: 'antenna@example.invalid' };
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
const destOf = (calls) => {
  const body = calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path)).body;
  const text = typeof body === 'string' ? body : String(body);
  const lines = text.split('\r\n');
  return JSON.parse(lines[lines.indexOf('Content-Type: application/json') + 2]).bindings.find((x) => x.name === 'EMAIL').destination_address;
};

function fakeCloudflare({ buckets = [], zones = [{ id: 'z'.repeat(32), name: 'example.org' }], domains = [], uploadOk = true, addresses = [{ email: ADDRESS, verified: true }] } = {}) {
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
      if (o.method === 'GET' && o.path.endsWith('/settings')) return { success: true, status: 200, result: { bindings: [{ name: 'BUCKET', type: 'r2_bucket' }, { name: 'EMAIL', type: 'send_email' }, { name: 'DIGEST_TO', type: 'secret_text' }, { name: 'DIGEST_FROM', type: 'plain_text' }] } };
      if (o.method === 'GET' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: [{ cron: ARGS.cron }] } };
      return { success: false, status: 404, errors: [{ message: 'unexpected ' + key }], result: null };
    },
  };
  return { cloudflare, calls };
}
const runPayload = async (code, fake) => new Function('cloudflare', 'accountId', 'crypto', 'TextEncoder', `return (${code})();`)(fake.cloudflare, 'acct', crypto.webcrypto, TextEncoder);
const metadataOf = (calls) => { const body = calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path)).body.split('\r\n'); return JSON.parse(body[body.indexOf('Content-Type: application/json') + 2]); };

test('a first deploy creates the bucket, uploads the Worker with the BUCKET binding, sets the schedule, switches workers.dev off, attaches the domain and reads back', async () => {
  const fake = fakeCloudflare();
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const seq = fake.calls.map((c) => `${c.method} ${c.path.replace(/^\/accounts\/acct/, '')}`);
  assert.deepStrictEqual(seq, ['GET /zones', 'GET /email/routing/addresses', 'GET /r2/buckets', 'POST /r2/buckets', 'PUT /workers/scripts/demo-release-mirror', 'PUT /workers/scripts/demo-release-mirror/schedules', 'POST /workers/scripts/demo-release-mirror/subdomain', 'GET /r2/buckets/demo-releases/domains/custom', 'POST /r2/buckets/demo-releases/domains/custom', 'GET /workers/scripts/demo-release-mirror/settings', 'GET /workers/scripts/demo-release-mirror/schedules']);
  assert.deepStrictEqual(fake.calls[0].query, { name: 'example.org', status: 'active' });
  assert.deepStrictEqual(metadataOf(fake.calls).bindings, [
    { type: 'r2_bucket', name: 'BUCKET', bucket_name: 'demo-releases' },
    { type: 'send_email', name: 'EMAIL', destination_address: ADDRESS },
    { type: 'secret_text', name: 'DIGEST_TO', text: ADDRESS },
    { type: 'plain_text', name: 'DIGEST_FROM', text: 'antenna@example.invalid' },
  ]);
  assert.ok(!JSON.stringify(out).includes(ADDRESS), 'the destination address is read in the sandbox and never returned');
  assert.deepStrictEqual(fake.calls[5].body, [{ cron: '23 * * * *' }]);
  assert.deepStrictEqual(fake.calls[6].body, { enabled: false, previews_enabled: false });
  assert.deepStrictEqual(fake.calls[8].body, { domain: 'dl.example.org', zoneId: 'z'.repeat(32), enabled: true, minTLS: '1.2' });
  assert.deepStrictEqual([out.bucket.reused, out.domain.attached, out.crons, out.bindings], [false, true, ['23 * * * *'], ['BUCKET:r2_bucket', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text']]);
});

test('the compatibility date is yesterday UTC, never a future date the API refuses (it refused a date one day ahead of its own clock)', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  const d = metadataOf(fake.calls).compatibility_date;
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
  assert.ok(!/Bearer |ghp_|github_pat_|-----BEGIN/.test(code));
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
    assert.match(r.stdout, /blob ids worker\.mjs=[0-9a-f]{40} mirror\.mjs=[0-9a-f]{40} config\.mjs=[0-9a-f]{40}/);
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
  assert.strictEqual(destOf(fake.calls), ADDRESS, JSON.stringify(out.stage ?? ''));
  assert.ok(!JSON.stringify(out).toLowerCase().includes(ADDRESS), 'the chosen destination is never returned');
});

test('two verified destinations and no --to writes nothing, even when the second sits on a later page', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, ...many(30), { email: OTHER, verified: VERIFIED }] });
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
