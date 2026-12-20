#!/usr/bin/env node
// Hermetic tests for scripts/watcher/deploy-payload.mjs: the generated `execute` body is run against a fake Cloudflare client (no network, no account),
// and the CLI is spawned for real. node builtins only.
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
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-deploy-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
import { buildPayload, gitBlobId, loadInstance, INSTANCES } from './deploy-payload.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'deploy-payload.mjs');
const ADDRESS = 'owner-address-fixture@example.invalid';
const ARGS = { name: 'demo-change-watcher', from: 'watcher@example.invalid', cron: '17 * * * *' };
const FILES = { 'worker.mjs': 'export default { async scheduled() {} };\n', 'watcher.mjs': 'export const x = `a${1}b\\n`;\n// back\\slash "quotes" \'single\'\n', 'sources.mjs': 'export default { instance: "demo", maxPerRun: 1, sources: [] };\n' };

// A fake Cloudflare client: records every request, answers the few the payload makes. `existing` = KV namespaces already on the account.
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

function fakeCloudflare({ existing = [], addresses = [{ email: ADDRESS, verified: true }], uploadOk = true } = {}) {
  const calls = [];
  const cloudflare = {
    async request(o) {
      calls.push(o);
      const key = `${o.method} ${o.path.replace(/^\/accounts\/[^/]+/, '')}`;
      if (key === 'GET /storage/kv/namespaces') return { success: true, status: 200, result: existing };
      if (key === 'POST /storage/kv/namespaces') return { success: true, status: 200, result: { id: 'a'.repeat(32), title: o.body.title } };
      if (key === 'GET /email/routing/addresses') return addressPage(addresses, o.query);
      if (o.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(o.path)) return { success: uploadOk, status: uploadOk ? 200 : 400, errors: uploadOk ? [] : [{ code: 1, message: 'bad' }], result: {} };
      if (o.method === 'PUT' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: o.body.map((s) => ({ cron: s.cron })) } };
      if (o.method === 'POST' && o.path.endsWith('/subdomain')) return { success: true, status: 200, result: o.body };
      if (o.method === 'GET' && o.path.endsWith('/settings')) return { success: true, status: 200, result: { bindings: [{ name: 'STATE', type: 'kv_namespace' }, { name: 'DIGEST_TO', type: 'secret_text' }] } };
      if (o.method === 'GET' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: [{ cron: ARGS.cron }] } };
      return { success: false, status: 404, errors: [{ message: 'unexpected ' + key }], result: null };
    },
  };
  return { cloudflare, calls };
}
const runPayload = async (code, fake) => new Function('cloudflare', 'accountId', 'crypto', 'TextEncoder', `return (${code})();`)(fake.cloudflare, 'acct', crypto.webcrypto, TextEncoder);

test('gitBlobId equals git hash-object for the same bytes (probed: skipped visibly where git is absent)', (t) => {
  const git = spawnSync('git', ['--version'], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  if (git.status !== 0) return t.skip('git not available');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blobid-'));
  try {
    const f = path.join(tmp, 'x.txt'); const text = 'line one\nline two กข\n';
    fs.writeFileSync(f, text, 'utf8');
    const r = spawnSync('git', ['hash-object', '--no-filters', f], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
    assert.strictEqual(gitBlobId(text), r.stdout.trim());
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the payload is one async arrow function that finds-or-creates the KV namespace (create only with createKv), uploads the three modules, sets the schedule, switches workers.dev off and reads back', async () => {
  const code = buildPayload({ files: FILES, ...ARGS, createKv: true });
  const fake = fakeCloudflare();
  const out = await runPayload(code, fake);
  const seq = fake.calls.map((c) => `${c.method} ${c.path.replace(/^\/accounts\/acct/, '')}`);
  assert.deepStrictEqual(seq, [
    'GET /email/routing/addresses', 'GET /storage/kv/namespaces', 'POST /storage/kv/namespaces',
    'PUT /workers/scripts/demo-change-watcher', 'PUT /workers/scripts/demo-change-watcher/schedules',
    'POST /workers/scripts/demo-change-watcher/subdomain', 'GET /workers/scripts/demo-change-watcher/settings', 'GET /workers/scripts/demo-change-watcher/schedules',
  ]);
  assert.strictEqual(fake.calls[2].body.title, 'demo-change-watcher-state');
  assert.deepStrictEqual(fake.calls[4].body, [{ cron: ARGS.cron }]);
  assert.deepStrictEqual(fake.calls[5].body, { enabled: false, previews_enabled: false });
  assert.deepStrictEqual([out.upload.ok, out.crons], [true, [ARGS.cron]]);
  assert.deepStrictEqual(out.blobs, { 'worker.mjs': gitBlobId(FILES['worker.mjs']), 'watcher.mjs': gitBlobId(FILES['watcher.mjs']), 'sources.mjs': gitBlobId(FILES['sources.mjs']) });
});

test('the uploaded multipart carries each module byte for byte, and the metadata binds STATE, EMAIL, DIGEST_TO and DIGEST_FROM by name and type', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  const put = fake.calls.find((c) => c.method === 'PUT' && /scripts\/demo-change-watcher$/.test(c.path));
  assert.strictEqual(put.rawBody, true);
  const boundary = /boundary=(.+)$/.exec(put.contentType)[1];
  const parts = put.body.split('--' + boundary).filter((p) => /name="/.test(p));
  const body = (name) => { const p = parts.find((x) => x.includes(`name="${name}"`)); return p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''); };
  for (const [name, text] of Object.entries(FILES)) assert.strictEqual(body(name), text, name);
  const meta = JSON.parse(body('metadata'));
  assert.strictEqual(meta.main_module, 'worker.mjs');
  assert.deepStrictEqual(meta.bindings.map((b) => `${b.name}:${b.type}`), ['STATE:kv_namespace', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text']);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'DIGEST_FROM').text, ARGS.from);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'DIGEST_TO').text, ADDRESS);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'EMAIL').destination_address, ADDRESS);
});

// 09g COURIER 1 (the Kolwen head's 09e item 26): one log event per tick, not two. Cloudflare's schema workers_observability-2 requires logs.enabled and logs.invocation_logs together once logs is sent,
// so a change that drops either one makes the upload fail or turns the platform's invocation record back on.
test('the metadata sets observability on, every run kept, and the platform invocation record OFF with the pair the API requires', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  const put = fake.calls.find((c) => c.method === 'PUT' && /scripts\/demo-change-watcher$/.test(c.path));
  const boundary = /boundary=(.+)$/.exec(put.contentType)[1];
  const part = put.body.split('--' + boundary).find((p) => p.includes('name="metadata"'));
  const meta = JSON.parse(part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''));
  assert.deepStrictEqual(meta.observability, { enabled: true, head_sampling_rate: 1, logs: { enabled: true, invocation_logs: false } });
});

test('the destination address never appears in what the payload returns', async () => {
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fakeCloudflare());
  assert.ok(!JSON.stringify(out).includes(ADDRESS));
  assert.ok(!JSON.stringify(out).includes('example.invalid'));
});

test('an existing KV namespace of the same title is reused, never created twice', async () => {
  const fake = fakeCloudflare({ existing: [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.ok(!fake.calls.some((c) => c.method === 'POST' && c.path.endsWith('/kv/namespaces')));
  const meta = JSON.parse(fake.calls.find((c) => c.method === 'PUT' && /scripts\/demo-change-watcher$/.test(c.path)).body.split('Content-Type: application/json\r\n\r\n')[1].split('\r\n')[0]);
  assert.strictEqual(meta.bindings[0].namespace_id, 'b'.repeat(32));
  assert.strictEqual(out.kv.reused, true);
});

test('the blob guard: a module changed after the payload was built is refused BEFORE any write', async () => {
  const code = buildPayload({ files: FILES, ...ARGS }).replace('export default { async scheduled() {} };', 'export default { async scheduled() { /* tampered */ } };');
  const fake = fakeCloudflare();
  const out = await runPayload(code, fake);
  assert.match(out.stage, /blob mismatch/);
  assert.deepStrictEqual(out.mismatch, ['worker.mjs']);
  assert.deepStrictEqual(fake.calls, [], 'no request of any kind was sent');
});

test('no verified destination address stops before the upload, and a failed upload stops before the schedule', async () => {
  const none = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: false }] });
  const a = await runPayload(buildPayload({ files: FILES, ...ARGS }), none);
  assert.match(a.stage, /no verified destination/);
  assert.ok(!none.calls.some((c) => c.method === 'PUT' || c.method === 'POST'), 'a missing precondition writes nothing, not even the KV namespace');
  const bad = fakeCloudflare({ uploadOk: false });
  const b = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), bad);
  assert.strictEqual(b.upload.ok, false);
  assert.ok(!bad.calls.some((c) => c.path.endsWith('/schedules') || c.path.endsWith('/subdomain')));
});

test('buildPayload refuses a bad name, cron, sender or namespace id', () => {
  assert.throws(() => buildPayload({ files: FILES, ...ARGS, name: 'Bad Name' }), /name/);
  assert.throws(() => buildPayload({ files: FILES, ...ARGS, cron: '* * *' }), /cron/);
  assert.throws(() => buildPayload({ files: FILES, ...ARGS, from: 'not-an-address' }), /from/);
  assert.throws(() => buildPayload({ files: FILES, ...ARGS, kvId: 'xyz' }), /kvId/);
});

test('loadInstance reads the shipped modules and the named list, normalised to LF; an unknown instance names the real ones', () => {
  assert.ok(INSTANCES.includes('thecolliery') && INSTANCES.includes('kolwen'), INSTANCES.join(','));
  const f = loadInstance('thecolliery');
  assert.deepStrictEqual(Object.keys(f), ['worker.mjs', 'watcher.mjs', 'sources.mjs']);
  assert.ok(Object.values(f).every((t) => !t.includes('\r')));
  assert.match(f['sources.mjs'], /instance: 'thecolliery'/);
  assert.throws(() => loadInstance('nope'), /thecolliery/);
});

test('loadInstance normalises CRLF to LF, so the blob ids match what git stores whatever the checkout\'s line endings (a Windows working copy may be CRLF)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crlf-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sources'));
    for (const f of ['worker.mjs', 'watcher.mjs']) fs.writeFileSync(path.join(tmp, f), `// ${f}\r\nexport const x = 1;\r\n`);
    fs.writeFileSync(path.join(tmp, 'sources', 'demo.mjs'), 'export default {\r\n  instance: \'demo\',\r\n};\r\n');
    const f = loadInstance('demo', tmp);
    assert.ok(Object.values(f).every((t) => !t.includes('\r') && t.endsWith('\n')));
    assert.strictEqual(gitBlobId(f['worker.mjs']), gitBlobId('// worker.mjs\nexport const x = 1;\n'));
    assert.throws(() => loadInstance('other', tmp), /demo/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

const cli = (args) => spawnSync(process.execPath, ['--max-old-space-size=256', SCRIPT, ...args], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(BOX, {}, { PATH: process.env.PATH || '', SystemRoot: process.env.SystemRoot || '' }) });

test('CLI: -h exits 0 with usage and an example; an unknown flag and a missing required flag are exit 1 naming the flag, never a stack trace', () => {
  const h = cli(['-h']);
  assert.strictEqual(h.status, 0);
  assert.match(h.stdout, /example:/);
  const unknown = cli(['thecolliery', '--from', 'a@b.co', '--wat']);
  assert.strictEqual(unknown.status, 1);
  assert.match(unknown.stderr, /--wat/);
  const missing = cli(['thecolliery']);
  assert.strictEqual(missing.status, 1);
  assert.match(missing.stderr, /--from/);
  assert.doesNotMatch(missing.stderr, /\bat .*\.mjs:\d+/);
});

test('CLI: the payload goes to stdout by default and to --out when given; the real thecolliery payload carries the shipped blob ids', () => {
  const r = cli(['thecolliery', '--from', 'watcher@example.invalid']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^async \(\) => \{/);
  const f = loadInstance('thecolliery');
  for (const text of Object.values(f)) assert.ok(r.stdout.includes(gitBlobId(text)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-out-'));
  try {
    const out = path.join(tmp, 'p.js');
    const w = cli(['kolwen', '--from', 'watcher@example.invalid', '--out', out]);
    assert.strictEqual(w.status, 0, w.stderr);
    assert.strictEqual(w.stdout.trim().split('\n').length, 1, 'stdout carries only the summary line');
    assert.match(fs.readFileSync(out, 'utf8'), /kolwen-change-watcher/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// UMB-453 (BB-45): the beat's digest goes from the beat's own antenna address. The retired sender must not survive in the text a redeploy is copied from,
// or the next redeploy undoes the cutover (main moved TheColliery's Worker to antenna-coal@ on 2026-10-07; a copy of the old README line would move it back).
test('the README and the generator\'s own usage name the antenna senders, never the retired watcher@ addresses', () => {
  // Compared whole (extracted, then strictEqual), never by substring or regex over a host name (CodeQL js/incomplete-url-substring-sanitization, 24-27).
  const senderOf = (line) => line.split('--from ')[1].split('`')[0].split(' ')[0];
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8');
  assert.ok(!readme.split('\n').some((l) => l.includes('watcher@')), 'no line of the README names a watcher@ sender');
  const rows = readme.split('\n').filter((l) => l.startsWith('| `thecolliery` | `node scripts/watcher/deploy-payload.mjs') || l.startsWith('| `kolwen` | `node scripts/watcher/deploy-payload.mjs'));
  assert.deepStrictEqual(rows.map(senderOf), ['antenna-coal@thecolliery.org', 'antenna-llm@kolwen.com']);
  const help = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, '--help'], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.ok(!help.stdout.includes('watcher@'));
  const example = help.stdout.split('\n').find((l) => l.trim().startsWith('example:'));
  assert.strictEqual(senderOf(example), 'antenna-llm@kolwen.com');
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

// 20a: two readings of the upload call to reconcile. The claude.ai Cloudflare connector took the call with contentType and rawBody (main's Coal redeploy, 2026-11-20); the Cloudflare
// API MCP server needed a Content-Type in headers as well (the LLM chief's Kolwen redeploy). Whether one shape serves both servers is unmeasured, so the generator takes the server by name
// (server: 'claude-ai', the default, or 'cloudflare-api'). And a namespace is created only when asked: a missing KV namespace answers "nothing written" by default, so a payload run on
// the wrong account, or with a name that drifted, cannot mint an empty state store beside the real one.
const uploadOf = (fake) => fake.calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path));
test('the upload call takes the server\'s shape: claude-ai sends contentType and rawBody and no headers, cloudflare-api adds the same Content-Type in headers -- RED before 20a', async () => {
  const plain = fakeCloudflare({ existing: [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }] });
  await runPayload(buildPayload({ files: FILES, ...ARGS }), plain);
  const a = uploadOf(plain);
  assert.match(a.contentType, /^multipart\/form-data; boundary=/);
  assert.strictEqual(a.rawBody, true);
  assert.strictEqual(a.headers, undefined, 'the claude.ai shape carries no headers');
  const api = fakeCloudflare({ existing: [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }] });
  await runPayload(buildPayload({ files: FILES, ...ARGS, server: 'cloudflare-api' }), api);
  const b = uploadOf(api);
  assert.deepStrictEqual(b.headers, { 'Content-Type': b.contentType }, 'the Cloudflare API MCP shape names the same Content-Type in headers');
  assert.strictEqual(b.rawBody, true);
  assert.throws(() => buildPayload({ files: FILES, ...ARGS, server: 'other' }), /server must be claude-ai or cloudflare-api/);
});

test('a KV namespace is created only when asked: by default a missing one answers "nothing written" before any write -- RED before 20a', async () => {
  const fake = fakeCloudflare();
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS }), fake);
  assert.match(out.stage, /no KV namespace "demo-change-watcher-state" on this account, and createKv was not given: nothing written/);
  assert.deepStrictEqual(fake.calls.map((c) => c.method).filter((m) => m !== 'GET'), [], 'no POST and no PUT');
  const made = fakeCloudflare();
  const ok = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), made);
  assert.strictEqual(ok.kv.reused, false);
  assert.ok(made.calls.some((c) => c.method === 'POST' && c.path.endsWith('/storage/kv/namespaces')));
});

test('CLI: --server takes claude-ai or cloudflare-api and --create-kv asks for the create; any other server is exit 1 naming the flag -- RED before 20a', () => {
  const cliRun = (...a) => spawnSync(process.execPath, ['--max-old-space-size=256', SCRIPT, 'thecolliery', '--from', 'antenna-coal@thecolliery.org', ...a], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(BOX, {}, { PATH: process.env.PATH }) });
  const api = cliRun('--server', 'cloudflare-api', '--create-kv');
  assert.strictEqual(api.status, 0, api.stderr);
  assert.match(api.stdout, /const SERVER = "cloudflare-api";/);
  assert.match(api.stdout, /const CREATE_KV = true;/);
  const plain = cliRun();
  assert.match(plain.stdout, /const SERVER = "claude-ai";/);
  assert.match(plain.stdout, /const CREATE_KV = false;/);
  const bad = cliRun('--server', 'nope');
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /server must be claude-ai or cloudflare-api/);
});

// One flock, one color with the inbox (CodeRabbit on the inbox's --to change): an account with more than one verified Email Routing address has no "first"
// to pick, so the destination is named with --to or nothing is written, and every page of the addresses list is read before the match or the count.
test('--to picks the named verified destination, compared without case, even past the first page of the list', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: OTHER, verified: VERIFIED }, ...many(57), { email: ADDRESS, verified: VERIFIED }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true, to: ADDRESS.toUpperCase() }), fake);
  assert.strictEqual(destOf(fake.calls), ADDRESS, JSON.stringify(out.stage ?? ''));
  assert.ok(!JSON.stringify(out).toLowerCase().includes(ADDRESS), 'the chosen destination is never returned');
});

test('two verified destinations and no --to writes nothing, even when the second sits on a later page', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, ...many(30), { email: OTHER, verified: VERIFIED }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS) && !JSON.stringify(out).includes(OTHER), 'neither address is returned');
});

test('--to naming no verified address writes nothing and names only the address asked for', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, { email: OTHER, verified: null }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true, to: OTHER }), fake);
  assert.strictEqual(out.stage, `destination ${OTHER} is not a verified Email Routing address, nothing written`);
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS));
});

test('buildPayload refuses a malformed --to or --from: an empty label, a hyphen at either end of a label, a dot at either end, two dots together', () => {
  for (const bad of ['a@-x.com', 'a@x-.com', 'a@.x.com', 'a@x.com.', 'a@x..com', 'a@x']) {
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, createKv: true, to: bad }), /to must be/, bad);
    assert.throws(() => buildPayload({ files: FILES, ...ARGS, createKv: true, from: bad }), /from must be/, bad);
  }
});

test('the CLI takes --to and carries it into the payload as data; a malformed one is exit 1', () => {
  const ok = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, 'thecolliery', '--from', 'antenna-coal@example.invalid', '--to', ADDRESS], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(JSON.stringify(ADDRESS)));
  const bad = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, 'thecolliery', '--from', 'antenna-coal@example.invalid', '--to', 'a@x..com'], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /to must be/);
});
