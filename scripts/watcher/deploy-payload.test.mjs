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
import * as tool from './deploy-payload.mjs';
import { buildPayload, loadInstance, INSTANCES } from './deploy-payload.mjs';
import { gitBlobId } from '../lib/worker-payload.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'deploy-payload.mjs');
const ADDRESS = 'owner-address-fixture@example.invalid';
const ARGS = { name: 'demo-change-watcher', from: 'watcher@example.invalid', cron: '17 * * * *' };
// What --running takes when the Worker runs the committed files: their blob ids, which every clone holds, a shallow one too. Null where git is absent, and those tests are skipped by name.
const committed = (instance) => {
  const ids = ['worker.mjs', 'watcher.mjs', 'sources/' + instance + '.mjs'].map((f) => spawnSync('git', ['rev-parse', 'HEAD:./' + f], { cwd: HERE, encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 }).stdout?.trim());
  return ids.every((id) => /^[0-9a-f]{40}$/.test(id ?? '')) ? `worker.mjs=${ids[0]},watcher.mjs=${ids[1]},sources.mjs=${ids[2]}` : null;
};
const NO_GIT = committed('thecolliery') === null && 'git not available';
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
const uploadOf = (fake) => fake.calls.find((c) => c.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(c.path));
// the upload's parts by name, { type, filename, text }, read from a FormData or cut out of the string-built body
const partsOf = async (fake) => {
  const put = uploadOf(fake);
  const byName = (parts) => { assert.strictEqual(new Set(parts.map(([name]) => name)).size, parts.length, 'two parts of one name'); return Object.fromEntries(parts); };
  if (put.body instanceof FormData) return byName(await Promise.all([...put.body].map(async ([name, v]) => [name, { type: v.type, filename: v.name, text: await v.text() }])));
  return byName(put.body.split('--' + /boundary=(.+)$/.exec(put.contentType)[1]).filter((p) => /name="/.test(p)).map((p) => {
    const cut = p.indexOf('\r\n\r\n'); const head = p.slice(0, cut);
    return [/name="([^"]+)"/.exec(head)[1], { type: /Content-Type: (.+)/.exec(head)[1].trim(), filename: /filename="([^"]+)"/.exec(head)?.[1], text: p.slice(cut + 4).replace(/\r\n$/, '') }];
  }));
};
const metaOf = async (fake) => JSON.parse((await partsOf(fake)).metadata.text);
const destOf = async (fake) => (await metaOf(fake)).bindings.find((x) => x.name === 'EMAIL').destination_address;

// `running` = the bindings of the Worker already deployed under the name (null = no such Worker yet, which the connector answers by throwing).
function fakeCloudflare({ existing = [], addresses = [{ email: ADDRESS, verified: true }], uploadOk = true, running = null, content = null } = {}) {
  const calls = [];
  const cloudflare = {
    async request(o) {
      calls.push(o);
      const key = `${o.method} ${o.path.replace(/^\/accounts\/[^/]+/, '')}`;
      if (o.method === 'GET' && o.path.endsWith('/content/v2')) { if (content instanceof Error) throw content; return content; }
      if (key === 'GET /storage/kv/namespaces') return { success: true, status: 200, result: existing };
      if (key === 'POST /storage/kv/namespaces') return { success: true, status: 200, result: { id: 'a'.repeat(32), title: o.body.title } };
      if (key === 'GET /email/routing/addresses') return addressPage(addresses, o.query);
      // the claude.ai connector refuses a string-built multipart body (2026-12-21 and 2026-12-24); the call that names its Content-Type in headers is the Cloudflare API server's
      if (o.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(o.path) && !(o.body instanceof FormData) && !o.headers) return { success: false, status: 400, errors: [{ code: 2, message: 'string-built body refused' }], result: null };
      if (o.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(o.path)) return { success: uploadOk, status: uploadOk ? 200 : 400, errors: uploadOk ? [] : [{ code: 1, message: 'bad' }], result: {} };
      if (o.method === 'PUT' && o.path.endsWith('/schedules')) return { success: true, status: 200, result: { schedules: o.body.map((s) => ({ cron: s.cron })) } };
      if (o.method === 'POST' && o.path.endsWith('/subdomain')) return { success: true, status: 200, result: o.body };
      if (o.method === 'GET' && o.path.endsWith('/settings')) {
        if (running === null && !uploadOf({ calls })) throw new Error('Cloudflare API error: 10007: This Worker does not exist on your account.');
        return { success: true, status: 200, result: { bindings: running ?? [{ name: 'STATE', type: 'kv_namespace' }, { name: 'DIGEST_TO', type: 'secret_text' }] } };
      }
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
    'GET /workers/scripts/demo-change-watcher/settings', 'GET /email/routing/addresses', 'GET /storage/kv/namespaces', 'POST /storage/kv/namespaces',
    'PUT /workers/scripts/demo-change-watcher', 'PUT /workers/scripts/demo-change-watcher/schedules',
    'POST /workers/scripts/demo-change-watcher/subdomain', 'GET /workers/scripts/demo-change-watcher/settings', 'GET /workers/scripts/demo-change-watcher/schedules',
  ]);
  assert.strictEqual(fake.calls[3].body.title, 'demo-change-watcher-state');
  assert.deepStrictEqual(fake.calls[5].body, [{ cron: ARGS.cron }]);
  assert.deepStrictEqual(fake.calls[6].body, { enabled: false, previews_enabled: false });
  assert.deepStrictEqual([out.upload.ok, out.crons], [true, [ARGS.cron]]);
  assert.deepStrictEqual(out.blobs, { 'worker.mjs': gitBlobId(FILES['worker.mjs']), 'watcher.mjs': gitBlobId(FILES['watcher.mjs']), 'sources.mjs': gitBlobId(FILES['sources.mjs']) });
});

test('the uploaded multipart carries each module byte for byte, and the metadata binds STATE, EMAIL, DIGEST_TO and DIGEST_FROM by name and type', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  const parts = await partsOf(fake);
  for (const [name, text] of Object.entries(FILES)) assert.strictEqual(parts[name].text, text, name);
  const meta = JSON.parse(parts.metadata.text);
  assert.strictEqual(meta.main_module, 'worker.mjs');
  assert.deepStrictEqual(meta.bindings.map((b) => `${b.name}:${b.type}`), ['STATE:kv_namespace', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text']);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'DIGEST_FROM').text, ARGS.from);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'DIGEST_TO').text, ADDRESS);
  assert.strictEqual(meta.bindings.find((b) => b.name === 'EMAIL').destination_address, ADDRESS);
});

// Cloudflare sets a Worker's bindings anew at each upload: what it holds after one is what the metadata names, and of what it held before only the types in `keep_bindings`
// (cloudflare/cloudflare-docs, workers/configuration/multipart-upload-metadata.mdx, read 2026-12-25). The fake below answers as that page says.
test('a secret set by hand on the running Worker, which the payload cannot name, is still there after a deploy; the payload never carries it and never re-creates a binding of another type', async () => {
  const byHand = [{ name: 'STATE', type: 'kv_namespace' }, { name: 'EMAIL', type: 'send_email', destination_address: ADDRESS }, { name: 'DIGEST_TO', type: 'secret_text' }, { name: 'GITHUB_PUBLIC_READ_TOKEN', type: 'secret_text' }, { name: 'OLD_VAR', type: 'plain_text', text: 'x' }];
  const fake = fakeCloudflare({ running: byHand }); const ask = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => {
    const up = uploadOf(fake); if (!up || o.method !== 'GET' || !o.path.endsWith('/settings')) return ask(o);
    const { bindings, keep_bindings: keep = [] } = await metaOf(fake); const named = new Set(bindings.map((b) => b.name));
    fake.calls.push(o); return { success: true, status: 200, result: { bindings: [...bindings.map(({ name, type }) => ({ name, type })), ...byHand.filter((b) => keep.includes(b.type) && !named.has(b.name))] } };
  };
  const code = buildPayload({ files: FILES, ...ARGS, createKv: true }); const out = await runPayload(code, fake);
  assert.deepStrictEqual((await metaOf(fake)).keep_bindings, ['secret_text']); assert.ok(!code.includes('GITHUB_PUBLIC_READ_TOKEN'), 'the payload does not name it');
  assert.deepStrictEqual(out.bindings, ['STATE:kv_namespace', 'EMAIL:send_email', 'DIGEST_TO:secret_text', 'DIGEST_FROM:plain_text', 'GITHUB_PUBLIC_READ_TOKEN:secret_text']);
});

// 09g COURIER 1 (the Kolwen head's 09e item 26): one log event per tick, not two. Cloudflare's schema workers_observability-2 requires logs.enabled and logs.invocation_logs together once logs is sent,
// so a change that drops either one makes the upload fail or turns the platform's invocation record back on.
test('the metadata sets observability on, every run kept, and the platform invocation record OFF with the pair the API requires', async () => {
  const fake = fakeCloudflare();
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  const meta = await metaOf(fake);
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
  const meta = await metaOf(fake);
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

test('CLI: the payload goes to stdout by default and to --out when given; the real thecolliery payload carries the shipped blob ids', { skip: NO_GIT }, () => {
  const r = cli(['thecolliery', '--from', 'watcher@example.invalid', '--running', committed('thecolliery')]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^async \(\) => \{/);
  const f = loadInstance('thecolliery');
  for (const text of Object.values(f)) assert.ok(r.stdout.includes(gitBlobId(text)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-out-'));
  try {
    const out = path.join(tmp, 'p.js');
    const w = cli(['kolwen', '--from', 'watcher@example.invalid', '--running', committed('kolwen'), '--out', out]);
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

// 20a, 24l: the upload call has one shape for each server. The claude.ai Cloudflare connector refuses a string-built multipart body and takes a FormData (main's deploys of 2026-12-21 and
// 2026-12-24, both after a hand change); the Cloudflare API MCP server took the string-built body with its Content-Type in headers as well (the LLM chief's Kolwen redeploy). Whether one shape
// serves both servers is unmeasured, so the generator takes the server by name
// (server: 'claude-ai', the default, or 'cloudflare-api'). And a namespace is created only when asked: a missing KV namespace answers "nothing written" by default, so a payload run on
// the wrong account, or with a name that drifted, cannot mint an empty state store beside the real one.
test('the upload call takes the server\'s shape: claude-ai sends a FormData with one typed part each and names no Content-Type of its own (RED before 24l), cloudflare-api the string-built body with its Content-Type in headers', async () => {
  const plain = fakeCloudflare({ existing: [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }] });
  await runPayload(buildPayload({ files: FILES, ...ARGS }), plain);
  const a = uploadOf(plain);
  assert.ok(a.body instanceof FormData, 'the claude.ai connector refuses a string-built body');
  assert.deepStrictEqual([a.contentType, a.rawBody, a.headers], [undefined, undefined, undefined], 'a FormData carries its own boundary, so the call names no Content-Type');
  const shape = (parts) => Object.entries(parts).map(([name, p]) => [name, p.type, p.filename]);
  const modules = Object.keys(FILES).map((f) => [f, 'application/javascript+module', f]);
  assert.deepStrictEqual(shape(await partsOf(plain)), [['metadata', 'application/json', 'metadata.json'], ...modules]);
  const api = fakeCloudflare({ existing: [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }] });
  await runPayload(buildPayload({ files: FILES, ...ARGS, server: 'cloudflare-api' }), api);
  const b = uploadOf(api);
  assert.deepStrictEqual(b.headers, { 'Content-Type': b.contentType }, 'the Cloudflare API MCP shape names the same Content-Type in headers');
  assert.match(b.contentType, /^multipart\/form-data; boundary=/);
  assert.strictEqual(b.rawBody, true);
  assert.deepStrictEqual(shape(await partsOf(api)), [['metadata', 'application/json', undefined], ...modules]);
  for (const [name, text] of Object.entries(FILES)) assert.strictEqual((await partsOf(api))[name].text, text, name);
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

test('CLI: --server takes claude-ai or cloudflare-api and --create-kv asks for the create; any other server is exit 1 naming the flag -- RED before 20a', { skip: NO_GIT }, () => {
  const cliRun = (...a) => spawnSync(process.execPath, ['--max-old-space-size=256', SCRIPT, 'thecolliery', '--from', 'antenna-coal@thecolliery.org', '--running', committed('thecolliery'), ...a], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(BOX, {}, { PATH: process.env.PATH }) });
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
  assert.strictEqual(await destOf(fake), ADDRESS, JSON.stringify(out.stage ?? ''));
  assert.ok(!JSON.stringify(out).toLowerCase().includes(ADDRESS), 'the chosen destination is never returned');
});

test('two verified destinations, no --to and no Worker running yet writes nothing, even when the second sits on a later page', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, ...many(60), { email: OTHER, verified: VERIFIED }] });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes(ADDRESS) && !JSON.stringify(out).includes(OTHER), 'neither address is returned');
});

// 24l: a redeploy without --to keeps the destination of the Worker it replaces. Before it the account's count of verified addresses decided, and an account with more than one refused every redeploy.
const TWO = [{ email: ADDRESS, verified: VERIFIED }, ...many(57), { email: OTHER, verified: VERIFIED }];
const boundTo = (address) => [{ name: 'STATE', type: 'kv_namespace' }, { name: 'EMAIL', type: 'send_email', destination_address: address }];
const settingsReads = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path.endsWith('/settings')).map((c) => c.path);

test('without --to the destination is the running Worker\'s own send_email binding, and it is never returned -- RED before 24l', async () => {
  const fake = fakeCloudflare({ addresses: TWO, running: boundTo(OTHER) });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  assert.strictEqual(out.stage, undefined);
  assert.strictEqual(await destOf(fake), OTHER);
  assert.strictEqual((await metaOf(fake)).bindings.find((x) => x.name === 'DIGEST_TO').text, OTHER);
  assert.strictEqual(settingsReads(fake)[0], '/accounts/acct/workers/scripts/demo-change-watcher/settings');
  assert.ok(!JSON.stringify(out).includes('example.invalid'), 'no address is returned');
});

test('--to wins over the running Worker\'s binding', async () => {
  const fake = fakeCloudflare({ addresses: TWO, running: boundTo(OTHER) });
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true, to: ADDRESS }), fake);
  assert.strictEqual(await destOf(fake), ADDRESS);
});

test('a running Worker with no destination in a send_email binding, no --to and two verified addresses writes nothing', async () => {
  for (const running of [[{ name: 'STATE', type: 'kv_namespace' }], [{ name: 'EMAIL', type: 'send_email' }], [{ name: 'OTHER', type: 'plain_text', destination_address: OTHER }]]) {
    const fake = fakeCloudflare({ addresses: TWO, running });
    const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
    assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
    assert.deepStrictEqual(writes(fake.calls), []);
  }
});

test('a running Worker whose destination is no longer verified writes nothing, and the refusal does not name the address', async () => {
  const fake = fakeCloudflare({ addresses: [{ email: ADDRESS, verified: VERIFIED }, { email: OTHER, verified: null }], running: boundTo(OTHER) });
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  assert.strictEqual(out.stage, 'the destination of the running Worker is not a verified Email Routing address, name one with --to, nothing written');
  assert.deepStrictEqual(writes(fake.calls), []);
  assert.ok(!JSON.stringify(out).includes('example.invalid'), 'no address is returned');
});

test('a settings read that fails for any reason but "no such Worker" writes nothing and answers with the codes alone, never the provider\'s text', async () => {
  const answers = (...errors) => () => ({ success: false, status: 400, errors, result: null }); const throws = (message, more = {}) => () => { throw Object.assign(new Error(message), more); };
  const quoted = `the binding to ${OTHER} is unreadable`;
  for (const [fail, codes] of [
    [throws('Cloudflare API error: 10000: ' + quoted), ['10000']], [throws(quoted), []], [answers({ code: 7003, message: quoted }), ['7003']], [answers({ message: quoted }), []], [answers({ code: quoted }), []], [() => null, []], [() => ({ success: false, errors: [{ code: 7003 }], result: { bindings: boundTo(OTHER) } }), ['7003']],
    // no failure and no list of bindings: nothing was read, so it is not a Worker without a destination
    [() => ({}), []], [() => ({ success: true, result: null }), []], [() => ({ success: true, result: {} }), []],
    // the number 10007 in a text is not the code: a wrong first deploy replaces the running destination by the account's one verified address
    [answers({ code: 7003, message: 'request 10007 timed out' }), ['7003']], [throws('request 10007 timed out'), []], [throws('Cloudflare API error: 7003: request 10007 timed out'), ['7003']],
    [throws('Cloudflare API error: 10007: no such Worker', { code: 7003 }), ['7003']], [answers({ code: 10007 }, { code: 10000 }), ['10007', '10000']],
  ]) {
    const fake = fakeCloudflare({ running: boundTo(OTHER) }); const real = fake.cloudflare.request;
    fake.cloudflare.request = async (o) => (o.path.endsWith('/settings') ? fail() : real(o));
    const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
    delete out.blobs;
    assert.deepStrictEqual(out, { stage: 'the running Worker\'s settings could not be read, nothing written', codes });
    assert.deepStrictEqual(writes(fake.calls), []);
  }
});

test('with --to no settings are read before the upload, so a Worker whose settings cannot be read is deployed again by naming the destination', async () => {
  const fake = fakeCloudflare({ addresses: TWO, running: boundTo(OTHER) }); const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => { if (o.path.endsWith('/settings') && !uploadOf(fake)) throw new Error('settings were read'); return real(o); };
  const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true, to: ADDRESS }), fake);
  assert.strictEqual(out.upload?.ok, true, out.stage);
  assert.strictEqual(await destOf(fake), ADDRESS);
});

test('of two send_email bindings the one named EMAIL is kept, whichever comes first', async () => {
  const two = [{ name: 'ALERTS', type: 'send_email', destination_address: ADDRESS }, ...boundTo(OTHER)];
  for (const running of [two, two.toReversed()]) {
    const fake = fakeCloudflare({ addresses: TWO, running });
    await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
    assert.strictEqual(await destOf(fake), OTHER);
  }
});

test('an upload that is refused or throws with the destination in its text answers without the address -- RED before 24l', async () => {
  const lower = 'second+fixture@example.invalid', Spelt = 'Second+Fixture@Example.invalid'; const text = `binding EMAIL: ${lower} is not allowed`; // Spelt: the account's record has capitals, the refusal has none
  const answers = async () => ({ success: false, status: 400, errors: [{ code: 3, message: text }] });
  const throws = () => { throw new Error('Cloudflare API error: ' + text); }; // before there is a promise
  for (const [refuse, email] of [[answers, lower], [answers, Spelt], [async () => throws(), lower], [throws, lower]]) {
    const fake = fakeCloudflare({ addresses: [TWO[0], { email, verified: VERIFIED }], running: boundTo(lower) }); const real = fake.cloudflare.request;
    fake.cloudflare.request = (o) => (o.method === 'PUT' && o.path.endsWith('/demo-change-watcher') ? refuse() : real(o));
    const out = await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
    assert.strictEqual(out.upload.ok, false);
    assert.match(out.upload.errors[0].message, /binding EMAIL: <destination> is not allowed/);
    assert.ok(!JSON.stringify(out).includes('example.invalid'));
    assert.ok(!fake.calls.some((c) => c.path.endsWith('/schedules')), 'nothing follows a refused upload');
  }
});

test('a first deploy is taken as one when the server answers "no such Worker" with success false', async () => {
  const fake = fakeCloudflare(); const real = fake.cloudflare.request;
  fake.cloudflare.request = async (o) => (o.path.endsWith('/settings') && !uploadOf(fake) ? { success: false, status: 404, errors: [{ code: 10007, message: 'This Worker does not exist on your account.' }], result: null } : real(o));
  await runPayload(buildPayload({ files: FILES, ...ARGS, createKv: true }), fake);
  assert.strictEqual(await destOf(fake), ADDRESS);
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

test('the CLI takes --to and carries it into the payload as data; a malformed one is exit 1', { skip: NO_GIT }, () => {
  const ok = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, 'thecolliery', '--from', 'antenna-coal@example.invalid', '--running', committed('thecolliery'), '--to', ADDRESS], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(JSON.stringify(ADDRESS)));
  const bad = spawnSync(process.execPath, ['--max-old-space-size=512', SCRIPT, 'thecolliery', '--from', 'antenna-coal@example.invalid', '--running', committed('thecolliery'), '--to', 'a@x..com'], { encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /to must be/);
});

// ---- 2026-12-31c: a deploy that fits one call. The payload carries the difference to the Worker that runs, compares its own text first, and is not printed over a stated length.
// What the content endpoint answers: one multipart text, a part for each module (the shape seats of this house read on both servers, 2026-11-23 to 2026-12-24).
const contentOf = (files) => {
  const parts = Object.entries(files).map(([n, t], i) => `--mark0123\r\nContent-Disposition: form-data; ${i % 2 ? `filename="x-${n}"; name="${n}"` : `name="${n}"; filename="${n}"`}\r\nContent-Type: application/javascript+module\r\n\r\n${t}\r\n`);
  return parts.join('') + '--mark0123--\r\n';
};
const long = (n, word) => Array.from({ length: n }, (_, i) => `const ${word}${i} = 'a line of the module, number ${i}, long enough to be a piece of its own';`).join('\n') + '\n';
const OLD = { 'worker.mjs': FILES['worker.mjs'], 'watcher.mjs': long(60, 'kept') + FILES['watcher.mjs'], 'sources.mjs': FILES['sources.mjs'] };
const NEW = { ...OLD, 'watcher.mjs': OLD['watcher.mjs'].replace("kept30 = 'a line", "kept30 = 'กข another ${line}\\u0041").replace('// back', '  // a comment line of the module\n// back'), 'sources.mjs': 'export default { instance: "new", maxPerRun: 2, sources: [] };\n' };
const idsOf = (files) => Object.fromEntries(Object.entries(files).map(([k, t]) => [k, gitBlobId(t)]));
const textOf = (id) => Object.values(OLD).find((t) => gitBlobId(t) === id);
const changed = (o = {}) => tool.differencePayload({ files: NEW, ...ARGS, running: idsOf(OLD), textOf, ...o });
const KV = [{ id: 'b'.repeat(32), title: 'demo-change-watcher-state' }];

test('the difference put on the base is the new text, exactly, for texts with moved, repeated, cut and new pieces and for empty ones -- RED before 31c', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const joined = (base, d) => d.map((c) => (typeof c === 'string' ? c : base.slice(c[0], c[0] + c[1]))).join('');
  for (let round = 0; round < 300; round++) {
    const line = () => ['ab'.repeat(1 + rnd(40)), 'กข "q" \\ ' + rnd(1e6), '', 'const value = ' + rnd(50) + '; // the same words again and again'][rnd(4)];
    const base = Array.from({ length: rnd(40) }, line); const text = base.flatMap((l) => [[l], [], [l, l], [line()], [l.slice(rnd(9))]][rnd(5)]);
    if (rnd(3) === 0) text.push(...base.slice(0, rnd(9)));
    const [a, b] = [base.join('\n'), text.join('\n')]; const d = tool.difference(a, b);
    assert.strictEqual(joined(a, d), b, 'round ' + round); assert.ok(d.every((c) => typeof c === 'string' || (c[0] >= 0 && c[0] + c[1] <= a.length)));
  }
  assert.deepStrictEqual(tool.difference('x', ''), []); assert.deepStrictEqual(tool.difference('', 'new'), ['new']);
  const big = long(300, 'word'); assert.deepStrictEqual(tool.difference(big, big), [[0, big.length]], 'an unchanged module costs one pair');
});

test('--read: a small payload that asks once, writes nothing, and answers with the line for --running and no text of a module -- RED before 31c', async () => {
  const code = tool.sealed(tool.readPayload({ name: ARGS.name }), ''); assert.ok(code.length < 2500, String(code.length));
  const fake = fakeCloudflare({ content: contentOf(OLD) }); const out = await runPayload(code, fake);
  assert.deepStrictEqual(out, { worker: ARGS.name, running: Object.entries(idsOf(OLD)).map(([k, v]) => k + '=' + v).join(',') });
  assert.deepStrictEqual(fake.calls.map((c) => c.method + ' ' + c.path), ['GET /accounts/acct/workers/scripts/demo-change-watcher/content/v2']);
  assert.deepStrictEqual(tool.runningIds(out.running, Object.keys(OLD)), idsOf(OLD));
  assert.throws(() => tool.readPayload({ name: "x'y" }), /name must be/);
  const r = cli(['kolwen', '--read']); assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /kolwen-change-watcher/); assert.ok(!/PUT|POST/.test(r.stdout));
  for (const more of [['--from', 'a@b.co'], ['--running', 'x'], ['--create-kv']]) { const no = cli(['kolwen', '--read', ...more]); assert.deepStrictEqual([no.status, no.stdout], [1, '']); assert.ok(no.stderr.includes('and not ' + more[0]), 'a flag of the deploy is named, not passed over'); }
});

test('the deploy with a difference uploads what the whole one uploads, byte for byte, with the same calls behind one read, and does not carry the unchanged text -- RED before 31c', async () => {
  for (const server of ['claude-ai', 'cloudflare-api']) {
    const bound = [{ name: 'EMAIL', type: 'send_email', destination_address: ADDRESS }];
    const a = fakeCloudflare({ existing: KV, running: bound }); const whole = await runPayload(tool.sealed(buildPayload({ files: NEW, ...ARGS, server }), ''), a);
    const b = fakeCloudflare({ existing: KV, running: bound, content: contentOf(OLD) }); const code = tool.sealed(changed({ server }), ''); const cut = await runPayload(code, b);
    assert.deepStrictEqual(cut, whole); assert.strictEqual(cut.upload.ok, true); assert.deepStrictEqual(cut.blobs, idsOf(NEW));
    assert.deepStrictEqual(await partsOf(b), await partsOf(a)); assert.strictEqual((await partsOf(b))['watcher.mjs'].text, NEW['watcher.mjs']);
    const seq = (f) => f.calls.map((c) => c.method + ' ' + c.path); assert.deepStrictEqual(seq(b), ['GET /accounts/acct/workers/scripts/demo-change-watcher/content/v2', ...seq(a)]);
    assert.ok(!code.includes('number 12,') && code.includes('another ${line}'), 'the changed text is in the call and the unchanged text is not');
    assert.ok(!JSON.stringify(cut).includes(ADDRESS) && !code.includes(ADDRESS));
  }
});

test('a Worker that runs other modules than the ones the difference was made for, or whose modules cannot be read, is not written to -- RED before 31c', async () => {
  const code = tool.sealed(changed(), '');
  const other = { ...OLD, 'sources.mjs': OLD['sources.mjs'] + '\n' }; const { 'worker.mjs': gone, ...less } = OLD; assert.ok(gone);
  for (const [content, part] of [[contentOf(other), 'sources.mjs'], [contentOf(NEW), 'watcher.mjs'], [contentOf(less), 'worker.mjs']]) {
    const fake = fakeCloudflare({ existing: KV, content }); const out = await runPayload(code, fake);
    assert.match(out.stage, /is not the one this payload was made for, nothing written/); assert.deepStrictEqual([out.part, out.expected], [part, idsOf(OLD)[part]]); assert.strictEqual(fake.calls.length, 1);
  }
  const refused = Object.assign(new Error(`Cloudflare API error: GET /x returned HTTP 404.\n\nfor ${ADDRESS}`), { apiStatus: 404 });
  for (const [content, status] of [[refused, 404], [{ success: false, status: 403, errors: [{ message: ADDRESS }] }, 403], [null, undefined], ['', undefined], [{ base64: 'AAAA', byteLength: 3 }, undefined]]) {
    for (const payload of [code, tool.sealed(tool.readPayload({ name: ARGS.name }), '')]) {
      const fake = fakeCloudflare({ existing: KV, content }); const out = await runPayload(payload, fake);
      assert.match(out.stage, /modules could not be read, nothing written/); assert.strictEqual(out.status, status); assert.strictEqual(fake.calls.length, 1); assert.ok(!JSON.stringify(out).includes(ADDRESS), 'the provider\'s text stays inside');
    }
  }
});

test('a difference that does not give the new module is caught by the blob ids before any write, with the check of the payload\'s own text passed -- RED before 31c', async () => {
  const bad = changed().replace('another ${line}', 'another ${lime}'); assert.notStrictEqual(bad, changed());
  const fake = fakeCloudflare({ existing: KV, content: contentOf(OLD) }); const out = await runPayload(tool.sealed(bad, ''), fake);
  assert.match(out.stage, /blob mismatch, nothing written/); assert.deepStrictEqual(out.mismatch, ['watcher.mjs']); assert.deepStrictEqual(writes(fake.calls), []);
});

test('one changed character anywhere in what a payload does stops it before its first request, or it does not run at all -- RED before 31c', async () => {
  const code = tool.sealed(changed(), ''); const end = code.indexOf('\n  const blobOf = '); assert.ok(end > 10000);
  let stopped = 0; let broken = 0;
  for (let i = code.indexOf('async (blobOf)'); i < end - 1; i += 41) {
    const fake = fakeCloudflare({ existing: KV, content: contentOf(OLD) }); const slip = code.slice(0, i) + (code[i] === 'x' ? 'y' : 'x') + code.slice(i + 1);
    let out; try { out = await runPayload(slip, fake); } catch (e) { assert.ok(e instanceof SyntaxError, `at ${i}: ${e}`); broken++; }
    if (out) { assert.match(out.stage, /not the one that was made: nothing read, nothing written/, 'at ' + i); assert.strictEqual(out.characters[0], out.characters[1]); stopped++; }
    assert.deepStrictEqual(fake.calls, [], 'at ' + i);
  }
  assert.ok(stopped > 100 && broken > 0, `${stopped} stopped, ${broken} did not parse`);
  const cut = await runPayload(code.replace("keep_bindings: ['secret_text'],", ''), fakeCloudflare({ existing: KV, content: contentOf(OLD) })); assert.ok(cut.characters[0] < cut.characters[1], 'a line left out shows in the count');
});

test('a payload over the length one call carries is refused with both numbers and the way on, and one at that length is printed -- RED before 31c', () => {
  const pad = (n) => `async () => { return '${'x'.repeat(n)}'; }`; const frame = tool.sealed(pad(10000), '').length - 10000; const most = tool.MAX_CALL - frame;
  assert.strictEqual(tool.sealed(pad(most), '').length, tool.MAX_CALL);
  assert.throws(() => tool.sealed(pad(most + 1), 'THE WAY ON'), (e) => e.message.includes(String(tool.MAX_CALL + 1)) && e.message.includes('at most ' + tool.MAX_CALL) && e.message.endsWith('THE WAY ON'));
  const tmp = fs.mkdtempSync(path.join(BOX, 'over-'));
  for (const instance of INSTANCES) {
    const out = path.join(tmp, instance + '.js'); const r = cli([instance, '--from', 'watcher@example.invalid', '--out', out]);
    assert.deepStrictEqual([r.status, r.stdout, fs.existsSync(out)], [1, '', false], instance); assert.match(r.stderr, /characters and one call carries at most \d+, so it is not printed\. .*--read.*--running/);
  }
  const readme = fs.readFileSync(path.join(HERE, 'README.md'), 'utf8'); assert.ok(readme.includes('One call holds at most ' + tool.MAX_CALL.toLocaleString('en-US') + ' characters'), 'the README states the bound the tool holds');
});

test('--running takes the three modules, each once, with a full blob id; one that is not in the history prints nothing and names it -- RED before 31c', { skip: NO_GIT }, () => {
  const good = committed('thecolliery'); const [w, m, s] = good.split(','); const run = (line) => cli(['thecolliery', '--from', 'watcher@example.invalid', '--running', line]);
  for (const line of ['x', `${w},${m}`, `${w},${m},${m}`, `${good},${w}`, `${w},${m},other.mjs=${'a'.repeat(40)}`, `${w},${m},sources.mjs=abc`, good.toUpperCase()]) { const r = run(line); assert.deepStrictEqual([r.status, r.stdout], [1, ''], line); assert.match(r.stderr, /--running takes the line/); }
  const lost = run(`${w},${m},sources.mjs=${'0'.repeat(40)}`); assert.deepStrictEqual([lost.status, lost.stdout], [1, '']); assert.match(lost.stderr, /sources\.mjs runs as blob 0{40}, which is not in this repository's history/);
  const any = run([s, w, m].join(',')); assert.strictEqual(any.status, 0, any.stderr); // in any order
});
