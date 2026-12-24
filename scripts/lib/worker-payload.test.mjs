// Hermetic rows for the half the three deploy payloads share (worker-payload.mjs), run through the three generators themselves and for the two MCP servers: every row below holds for
// scripts/inbox, scripts/mirror and scripts/watcher alike, whatever server runs the payload. No network and no account: the generated body runs against a stand-in client.
import test from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from '../lib/sandbox-env.mjs';
import { buildPayload as inbox, SECRET_KEY } from '../inbox/deploy-payload.mjs';
import { buildPayload as mirror } from '../mirror/deploy-payload.mjs';
import { buildPayload as watcher } from '../watcher/deploy-payload.mjs';

const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// made-up addresses at a reserved test domain; the plus and the capitals are there to be escaped and folded
const BOUND = 'Planted.Owner+tag@example.invalid';
const OTHER = 'second.person@example.invalid';
const NAME = 'demo-worker';
const FROM = 'antenna@sender.example';
const FILES = { 'worker.mjs': 'export default { a: `x${1}y\\n` };\n', 'part.mjs': '// back\\slash "quotes" \'single\' \u0e01\n' };
const GENERATORS = {
  inbox: (o) => inbox({ files: FILES, name: NAME, from: FROM, org: 'DemoOrg', ...o }),
  mirror: (o) => mirror({ files: FILES, name: NAME, from: FROM, bucket: 'demo-releases', domain: 'dl.demo.example', zone: 'demo.example', ...o }),
  watcher: (o) => watcher({ files: FILES, name: NAME, from: FROM, ...o }),
};
const SERVERS = ['claude-ai', 'cloudflare-api'];
const UPLOAD = 'PUT /workers/scripts/' + NAME;
const SETTINGS = 'GET /workers/scripts/' + NAME + '/settings';
const ADDRESSES = 'GET /email/routing/addresses';
const KEY_PUT = 'PUT /storage/kv/namespaces/' + 'a'.repeat(32) + '/values/' + encodeURIComponent(SECRET_KEY);
const ok = (result) => ({ success: true, status: 200, errors: [], result });
const no = (message, code = 9000) => ({ success: false, status: 400, errors: [{ code, message }], result: null });
// What the Cloudflare API MCP server throws for a refused request: a line about the request, a blank line, the API's own answer (its published source, cloudflare/mcp src/tools/execute.ts,
// apiError(), read 2026-12-24), then a hint for some.
const thrown = (answer, method = 'GET', status = 404) => Object.assign(new Error(`Cloudflare API error: ${method} /accounts/acct/workers/scripts/${NAME}/settings returned HTTP ${status} (Ray ID 8f00aa11bb22cc33).\n\n${JSON.stringify(answer, null, 2)}\n\na hint`), { apiStatus: status });
const boundTo = (address) => [{ type: 'kv_namespace', name: 'STATE' }, { type: 'secret_text', name: 'WEBHOOK_SECRET' }, { type: 'send_email', name: 'EMAIL', destination_address: address }];

/** A stand-in client. `bindings` = those of the Worker that runs now (null = no such Worker), `on` = answers by "METHOD path": a value, a function of the request, or an Error to throw. */
function world({ bindings = boundTo(BOUND), verified = [BOUND], on = {} } = {}) {
  const calls = [];
  const uploaded = () => calls.some((c) => c.key === UPLOAD);
  const base = {
    [SETTINGS]: () => { if (bindings === null && !uploaded()) throw new Error('Cloudflare API error: 10007: This Worker does not exist on your account.'); return ok({ bindings: bindings ?? boundTo(BOUND) }); },
    [ADDRESSES]: () => ({ ...ok(verified.map((email) => ({ email, verified: '2026-01-01T00:00:00Z' }))), result_info: { per_page: 50 } }),
    'GET /storage/kv/namespaces': ok([{ id: 'a'.repeat(32), title: NAME + '-state' }]),
    'GET /zones': ok([{ id: 'z'.repeat(32) }]),
    'GET /r2/buckets': ok({ buckets: [{ name: 'demo-releases' }] }),
    'GET /r2/buckets/demo-releases/domains/custom': ok({ domains: [] }),
    'POST /r2/buckets/demo-releases/domains/custom': ok({}),
    [KEY_PUT]: ok(null),
    [UPLOAD]: ok({}),
    [`PUT /workers/scripts/${NAME}/schedules`]: ok({}),
    [`POST /workers/scripts/${NAME}/subdomain`]: (o) => ok(o.body),
    'GET /workers/subdomain': ok({ subdomain: 'acme' }),
    [`GET /workers/scripts/${NAME}/schedules`]: ok({ schedules: [{ cron: '1 * * * *' }] }),
    ...on,
  };
  const cloudflare = {
    async request(o) {
      const key = `${o.method} ${o.path.replace('/accounts/acct', '')}`;
      calls.push({ ...o, key });
      const a = Object.hasOwn(base, key) ? base[key] : no('unexpected ' + key); // a null here is an answer too
      if (a instanceof Error) throw a;
      return typeof a === 'function' ? a(o) : a;
    },
  };
  return { cloudflare, calls, keys: () => calls.map((c) => c.key), wrote: () => calls.filter((c) => c.method !== 'GET').map((c) => c.key), upload: () => calls.find((c) => c.key === UPLOAD) };
}
const AsyncFunction = (async () => {}).constructor;
const run = (code, w) => new AsyncFunction('cloudflare', 'accountId', 'crypto', 'fetch', `return (${code})();`)(w.cloudflare, 'acct', webcrypto, async (_, init) => ({ status: init.method === 'POST' ? 401 : 405 }));
// The upload as the server would read it: each part's name, type, file name and text.
async function partsOf({ body, headers }) {
  const form = body instanceof FormData ? body : await new Response(body, { headers }).formData();
  return Promise.all([...form].map(async ([name, v]) => (typeof v === 'string' ? { name, text: v } : { name, type: v.type, file: v.name, text: await v.text() })));
}
const bindingsOf = async (w) => JSON.parse((await partsOf(w.upload())).find((p) => p.name === 'metadata').text).bindings;
const destOf = async (w) => (await bindingsOf(w)).find((b) => b.type === 'send_email').destination_address;
// No planted name and no planted domain is in what comes back, in any spelling: both are plain letters and dots, which no escaping changes.
const staysIn = (out, why) => assert.doesNotMatch(JSON.stringify(out), /planted|person|example\.invalid/i, why);

/** One row for each generator and each server. */
const each = (name, fn, generators = Object.keys(GENERATORS)) => {
  for (const g of generators) for (const server of SERVERS) test(`${g} on ${server}: ${name}`, () => fn((o) => GENERATORS[g]({ server, ...o }), { g, server }));
};

each('the upload has the shape that server takes, and both read as the same parts', async (build, { g, server }) => {
  const w = world(); const out = await run(build(), w);
  assert.strictEqual(out.upload.ok, true, JSON.stringify(out));
  const u = w.upload();
  if (server === 'claude-ai') {
    assert.ok(u.body instanceof FormData, 'the claude.ai connector refuses a string-built body');
    assert.deepStrictEqual([u.contentType, u.headers, u.rawBody], [undefined, undefined, undefined], 'a FormData carries its own boundary');
  } else {
    assert.strictEqual(typeof u.body, 'string');
    assert.match(u.contentType, /^multipart\/form-data; boundary=/);
    assert.deepStrictEqual([u.headers, u.rawBody], [{ 'Content-Type': u.contentType }, true]);
  }
  const parts = await partsOf(u);
  assert.deepStrictEqual(parts.map((p) => p.name), ['metadata', ...Object.keys(FILES)]);
  for (const p of parts.slice(1)) assert.deepStrictEqual([p.type, p.file, p.text], ['application/javascript+module', p.name, FILES[p.name]]);
  const other = world(); await run(GENERATORS[g]({ server: SERVERS.find((s) => s !== server) }), other);
  assert.deepStrictEqual(parts[0].text, (await partsOf(other.upload()))[0].text, 'one metadata for both servers');
});

each('without --to a redeploy keeps the running Worker\'s own destination, however many verified addresses the account has', async (build) => {
  for (const verified of [[OTHER, BOUND], [BOUND.toLowerCase()]]) {
    const w = world({ verified }); const out = await run(build(), w);
    assert.strictEqual((await destOf(w)).toLowerCase(), BOUND.toLowerCase());
    staysIn(out);
  }
  const gone = world({ verified: [OTHER] });
  const out = await run(build(), gone);
  assert.match(out.stage, /destination of the running Worker is not a verified .* nothing written$/);
  assert.deepStrictEqual(gone.wrote(), []); staysIn(out);
});

each('a first deploy takes the account\'s one verified address and refuses to choose between two', async (build) => {
  for (const settings of [undefined, no('no such Worker', 10007), thrown(no('no such Worker', 10007))]) {
    const on = settings ? { [SETTINGS]: settings } : {};
    const one = world({ bindings: null, on }); await run(build(), one);
    assert.ok(one.upload(), String(settings?.message));
    assert.strictEqual(await destOf(one), BOUND);
    const two = world({ bindings: null, on, verified: [BOUND, OTHER] }); const out = await run(build(), two);
    assert.strictEqual(out.stage, '2 verified destination addresses, name one with --to, nothing written');
    assert.deepStrictEqual(two.wrote(), []);
  }
});

const UNREAD = {
  'success beside the code, an empty result': { success: true, result: {}, errors: [{ code: 10007 }] },
  'success beside the code, no result': { success: true, result: null, errors: [{ code: 10007 }] },
  'the code with no word on success': { errors: [{ code: 10007 }] },
  'a failure with no code': { success: false, errors: [], result: null },
  'the code beside another one': { success: false, errors: [{ code: 10007 }, { code: 10000 }], result: null },
  'bindings that are no list': ok({ bindings: 'none' }),
  'an empty answer': null,
  'a thrown refusal of another code': new Error(`Cloudflare API error: 10000: refused for ${BOUND}`),
  'a thrown answer of another code that quotes this one': thrown(no('Cloudflare API error: 10007', 10000)),
  'a thrown answer with this code and another': thrown({ success: false, errors: [{ code: 10007 }, { code: 10000 }], result: null }),
  'a thrown answer with this code that says success': thrown({ success: true, errors: [{ code: 10007 }], result: null }),
  'a thrown answer that was cut': new Error(`Cloudflare API error: GET /x returned HTTP 404.\n\n${JSON.stringify(no('no such Worker', 10007)).slice(0, -9)}`),
  'a thrown answer behind another line': new Error(`request not sent.\n\n${JSON.stringify(no('no such Worker', 10007))}`),
  'a thrown text that holds the code further on': new Error('request 7 failed: Cloudflare API error: 10007: not found'),
};
each('settings that were not read stop the deploy before any write: they are never "no such Worker"', async (build) => {
  for (const [what, answer] of Object.entries(UNREAD)) {
    const w = world({ verified: [OTHER], on: { [SETTINGS]: answer } }); const out = await run(build(), w);
    assert.strictEqual(out.stage, "the running Worker's settings could not be read, nothing written", what);
    assert.deepStrictEqual(w.wrote(), [], what); staysIn(out, what);
  }
});

// Each way a provider could write the address back: as it is, in another case, percent-encoded once and twice, JSON-, JavaScript- and HTML-escaped, and with the wide @.
const SPELLINGS = [BOUND, BOUND.toUpperCase(), encodeURIComponent(BOUND), encodeURIComponent(encodeURIComponent(BOUND)), BOUND.replace('@', '\\u0040').replace('+', '\\u002b'), BOUND.replace('@', '\\x40'),
  BOUND.replace('@', '&#64;').replace('+', '&#x2B;'), BOUND.replace('@', '&commat;'), BOUND.replace('@', '&amp;#64;'), BOUND.replace('@', '&amp;#x40;'), BOUND.replace('@', '&amp;amp;commat;'), BOUND.replace('@', '&#38;#64;'), BOUND.replace('+', '\\+').replace('@', '\\@'), BOUND.replace('@', '\uff20'), OTHER, `mailto:${OTHER}?x=1`];
each('a refused or cut upload answers with the provider\'s code and words, never with an address in any spelling', async (build) => {
  for (const s of SPELLINGS) {
    for (const answer of [no(`binding EMAIL: "${s}" is not allowed`), new Error(`Cloudflare API error: 9000: binding EMAIL to ${s} is not allowed`), thrown(no(`binding EMAIL to ${s} is not allowed`), 'PUT', 400)]) {
      const w = world({ on: { [UPLOAD]: answer } }); const out = await run(build(), w);
      assert.strictEqual(out.upload.ok, false, s);
      assert.strictEqual(out.upload.errors[0].code, 9000);
      assert.match(out.upload.errors[0].message, /binding EMAIL.*is not allowed/);
      staysIn(out, s);
      assert.strictEqual(w.keys().at(-1), UPLOAD, 'nothing runs after an upload that failed');
    }
  }
});

each('an upload whose answer does not say it worked is not called done', async (build) => {
  for (const answer of [null, {}, { result: {} }, thrown({ success: true, result: {} }, 'PUT', 500)]) assert.strictEqual((await run(build(), world({ on: { [UPLOAD]: answer } }))).upload.ok, false, JSON.stringify(answer));
});

each('an address list that fails, by an answer or by a throw, writes nothing and names no address', async (build) => {
  for (const answer of [no(`while reading ${OTHER}`), new Error(`connection lost while reading ${OTHER}`)]) {
    const w = world({ on: { [ADDRESSES]: answer } }); const out = await run(build(), w);
    assert.strictEqual(out.stage, 'destination addresses could not be read, nothing written');
    assert.deepStrictEqual(w.wrote(), []); staysIn(out);
  }
});

each('a page of addresses that is no list, the first or a later one, writes nothing: a part of the list is never matched or counted', async (build) => {
  for (const [first, result] of [[1, null], [1, { email: BOUND }], [2, null], [2, undefined]]) {
    const w = world({ on: { [ADDRESSES]: (o) => ({ success: true, result: o.query.page < first ? [{ email: BOUND, verified: true }] : result }) } });
    const out = await run(build(), w);
    assert.strictEqual(out.stage, 'destination addresses could not be read, nothing written', `page ${first}`);
    assert.deepStrictEqual(w.wrote(), []); staysIn(out);
  }
});

each('a read is taken when it holds its list, whether or not it also says success', async (build) => {
  const w = world({ verified: [OTHER, BOUND], on: { [SETTINGS]: { result: { bindings: boundTo(BOUND) } }, [ADDRESSES]: { result: [OTHER, BOUND].map((email) => ({ email, verified: true })), result_info: { per_page: 50 } } } });
  assert.strictEqual((await run(build(), w)).failed, undefined);
  assert.strictEqual(await destOf(w), BOUND);
});

each('a list of KV namespaces that was not read is never "none": nothing is made and nothing uploaded', async (build) => {
  for (const answer of [no(`for ${BOUND}`), new Error(`for ${BOUND}`), ok(null)]) {
    const w = world({ on: { 'GET /storage/kv/namespaces': answer } }); const out = await run(build(), w);
    assert.strictEqual(out.stage, 'the KV namespaces could not be read, nothing written');
    assert.deepStrictEqual(w.wrote(), []); staysIn(out);
  }
}, ['inbox', 'watcher']);

const AFTER = { scheduleSet: `PUT /workers/scripts/${NAME}/schedules`, subdomain: `POST /workers/scripts/${NAME}/subdomain`, crons: `GET /workers/scripts/${NAME}/schedules` };
const EXTRA = { inbox: { url: 'GET /workers/subdomain' }, mirror: { domain: 'POST /r2/buckets/demo-releases/domains/custom' }, watcher: {} };
each('a step that fails after the upload has its own line, names no address, and the steps behind it still run', async (build, { g }) => {
  const steps = { ...AFTER, ...EXTRA[g] };
  const clean = world(); const done = await run(build(), clean);
  assert.strictEqual(done.failed, undefined, JSON.stringify(done));
  for (const [line, key] of Object.entries(steps)) {
    for (const answer of [no(`worker bound to ${BOUND}`), new Error(`worker bound to ${BOUND}`), ...(key.startsWith('GET') ? [ok({}), ok(null)] : [])]) {
      const w = world({ on: { [key]: answer } }); const out = await run(build(), w);
      assert.strictEqual(out.upload.ok, true);
      assert.deepStrictEqual(out.failed, [line], `${line}: ${JSON.stringify(out)}`);
      assert.ok(out[line].failed, line); staysIn(out, line);
      assert.deepStrictEqual(w.keys(), clean.keys(), 'the same calls as a clean run');
    }
  }
});

each('with --to a settings read-back that fails is a line in the answer, and the upload stands', async (build) => {
  const w = world({ on: { [SETTINGS]: () => (w.upload() ? no(`binding EMAIL to ${BOUND}`) : ok({ bindings: boundTo(OTHER) })) } });
  const out = await run(build({ to: BOUND }), w);
  assert.strictEqual(await destOf(w), BOUND);
  assert.deepStrictEqual([out.upload.ok, out.failed], [true, ['bindings']]); staysIn(out);
});

// ---- the inbox's webhook secret
const drawn = (w) => w.calls.find((c) => c.key === KEY_PUT)?.body;
each('the new secret is written where the owner reads it BEFORE the Worker that holds it is uploaded', async (build) => {
  const w = world({ bindings: null }); const out = await run(build(), w);
  assert.match(drawn(w), /^[0-9a-f]{64}$/);
  assert.ok(w.keys().indexOf(KEY_PUT) < w.keys().indexOf(UPLOAD), w.keys().join(', '));
  assert.strictEqual((await bindingsOf(w)).find((b) => b.name === 'WEBHOOK_SECRET').text, drawn(w));
  assert.ok(!JSON.stringify(out).includes(drawn(w)));
}, ['inbox']);

each('a secret that cannot be written where the owner reads it uploads no Worker, says --rotate, and is not in the answer', async (build) => {
  const quoting = (o) => no(`value ${o.body} refused`);
  for (const answer of [quoting, (o) => { throw new Error(`value ${o.body} lost`); }, null]) {
    for (const o of [{}, { rotate: true }]) {
      const w = world({ bindings: o.rotate ? undefined : null, on: { [KEY_PUT]: answer } }); const out = await run(build(o), w);
      assert.match(out.stage, /no Worker was uploaded: run again with --rotate/);
      assert.deepStrictEqual(w.wrote(), [KEY_PUT]);
      assert.ok(!JSON.stringify(out).includes(drawn(w)));
    }
  }
}, ['inbox']);

each('a secret in use is kept: no settings answer that failed draws a new one, and a cut upload after a new one says --rotate', async (build) => {
  const kept = world(); const out = await run(build(), kept);
  assert.deepStrictEqual((await bindingsOf(kept)).find((b) => b.name === 'WEBHOOK_SECRET'), { type: 'inherit', name: 'WEBHOOK_SECRET' });
  assert.deepStrictEqual([drawn(kept), out.secret.mode], [undefined, 'kept']);
  const failed = world({ on: { [SETTINGS]: no('try again', 10000) } }); await run(build({ to: BOUND }), failed);
  assert.deepStrictEqual(failed.wrote(), []);
  const cut = await run(build({ rotate: true }), world({ on: { [UPLOAD]: new Error('socket closed') } }));
  assert.match(cut.secret.next, /do not use the value in that key, run again with --rotate/);
  const cutKept = await run(build(), world({ on: { [UPLOAD]: new Error('socket closed') } }));
  assert.deepStrictEqual([cutKept.secret.mode, cutKept.secret.next], ['kept', undefined]);
}, ['inbox']);

test('mirror: zones and buckets that could not be read stop the deploy before any write, and name no address', async () => {
  for (const [key, stage] of [['GET /zones', /^the zones could not be read, nothing written$/], ['GET /r2/buckets', /^the R2 buckets could not be read, nothing written$/]]) {
    for (const answer of [no(`for ${BOUND}`), new Error(`for ${BOUND}`), ok(null), ok({})]) {
      if (key === 'GET /zones' && answer.success) continue; // no zone in the answer has its own refusal
      const w = world({ on: { [key]: answer } }); const out = await run(GENERATORS.mirror(), w);
      assert.match(out.stage, stage); assert.deepStrictEqual(w.wrote(), []); staysIn(out);
    }
  }
});

test('the CLI of each generator takes --server and refuses another one by name', () => {
  const args = { inbox: ['--org', 'DemoOrg'], mirror: ['--bucket', 'demo-releases', '--domain', 'dl.demo.example', '--zone', 'demo.example'], watcher: ['thecolliery'] };
  for (const [g, own] of Object.entries(args)) {
    const cli = (...a) => spawnSync(process.execPath, ['--max-old-space-size=256', path.join(ROOT, 'scripts', g, 'deploy-payload.mjs'), ...own, '--from', FROM, ...a], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(BOX) });
    assert.match(cli().stdout, /const SERVER = "claude-ai";/, g);
    assert.match(cli('--server', 'cloudflare-api').stdout, /const SERVER = "cloudflare-api";/, g);
    const bad = cli('--server', 'nope');
    assert.deepStrictEqual([bad.status, bad.stdout], [1, ''], g);
    assert.match(bad.stderr, /server must be claude-ai or cloudflare-api/);
  }
});
