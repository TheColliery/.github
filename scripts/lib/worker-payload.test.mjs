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
import { buildPayload as inbox, SECRET_KEY, SECRET_PENDING_KEY } from '../inbox/deploy-payload.mjs';
import { buildPayload as mirror } from '../mirror/deploy-payload.mjs';
import { buildPayload as watcher } from '../watcher/deploy-payload.mjs';
import { gitBlobId, sealed, workerKit } from './worker-payload.mjs';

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
const VALUES = '/storage/kv/namespaces/' + 'a'.repeat(32) + '/values/';
const KEY_PUT = 'PUT ' + VALUES + encodeURIComponent(SECRET_KEY);
// a run's own pending key: its id is drawn in the run, so the stand-in client writes it as <id>
const PENDING_PUT = 'PUT ' + VALUES + encodeURIComponent(SECRET_PENDING_KEY) + '-<id>';
const PENDING_GONE = 'DELETE ' + VALUES + encodeURIComponent(SECRET_PENDING_KEY) + '-<id>';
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
    [KEY_PUT]: ok(null), [PENDING_PUT]: ok(null), [PENDING_GONE]: ok(null),
    [UPLOAD]: ok({}),
    [`PUT /workers/scripts/${NAME}/schedules`]: ok({}),
    [`POST /workers/scripts/${NAME}/subdomain`]: (o) => ok(o.body),
    'GET /workers/subdomain': ok({ subdomain: 'acme' }),
    [`GET /workers/scripts/${NAME}/schedules`]: ok({ schedules: [{ cron: '1 * * * *' }] }),
    ...on,
  };
  const cloudflare = {
    async request(o) {
      const key = `${o.method} ${o.path.replace('/accounts/acct', '')}`.replace(/(-pending-)[0-9a-f]{16}$/, '$1<id>');
      calls.push({ ...o, key });
      const a = on['*'] && o.path.includes('/values/') ? on['*'](o) : Object.hasOwn(base, key) ? base[key] : no('unexpected ' + key); // a null here is an answer too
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
  BOUND.replace('@', '&#64;').replace('+', '&#x2B;'), BOUND.replace('@', '&commat;'), BOUND.replace('@', '&amp;#64;'), BOUND.replace('@', '&amp;#x40;'), BOUND.replace('@', '&#00000064;'), BOUND.replace('@', '&#x000000040;'), BOUND.replace('@', '\\u{000000040}'), BOUND.replace('@', '&amp;amp;commat;'), BOUND.replace('@', '&#38;#64;'), BOUND.replace('+', '\\+').replace('@', '\\@'), BOUND.replace('@', '\uff20'), OTHER, `mailto:${OTHER}?x=1`,
  // a quoted local part (RFC 5321 section 4.1.2), with a space or a quote inside it, and the quotes themselves escaped
  ...['"Planted.Owner+tag"', '"person of the planted"', '"person \\"planted\\" person"', '"person, planted; <planted> @ person"'].flatMap((local) => [local, local.replaceAll('"', '&quot;'), local.replaceAll('"', '&amp;quot;'), local.replaceAll('"', '&#34;'), local.replaceAll('"', '\\"'), local.replaceAll('"', '\\u0022'), encodeURIComponent(local)].map((l) => l + '@example.invalid')),
  // a numeric reference with no semicolon, before a letter that is a hex digit too; a space at the @
  ...['&#64', '&#x40', '&#0064', '&#x00040', '&amp;#64', '&amp;#x40', ' @', '@ ', ' @ ', '  @', '\t@'].map((at) => BOUND.replace('@', at)), '&#34person planted&#34@example.invalid', '&#x22person planted&#x22&#x40example.invalid'];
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

test('an error text is read to its first 10,000 characters, its runs of white space made one', () => {
  const { say } = workerKit({ cloudflare: {}, acct: '/a', NAME, TO: null, SERVER: 'claude-ai' });
  assert.deepStrictEqual([say(' '.repeat(9996) + 'tail'), say(' '.repeat(9998) + 'tail'), say('a \n\t b')], [' tail', '', 'a b']);
  // of a text that was cut, what stands in its last 320 characters may be the first part of an address, so it is not given back, nor is a word that reaches into them
  assert.deepStrictEqual([say(' '.repeat(9600) + 'ab '.repeat(200)), say('ab '.repeat(5000))], [' ' + 'ab '.repeat(26), 'ab '.repeat(100)]);
});

test('a quoted name with a space, before an @ written in a long form, leaves nothing of itself wherever the first 10,000 characters end', () => {
  const { say } = workerKit({ cloudflare: {}, acct: '/a', NAME, TO: null, SERVER: 'claude-ai' }); const zeros = '0'.repeat(400);
  for (const name of ['"Planted Owner"', '"Pla\\"nted Owner"']) for (const at of ['&' + 'amp;'.repeat(100) + '#64;', '&' + 'AMP;'.repeat(100) + '#64;', `&#X${zeros}40;`, `\\u{${zeros}40}`, `&#x${zeros}40;`, `&#${zeros}64;`]) {
    const s = `${name}${at}example.invalid`; assert.equal(say(`to ${s} ref`), 'to <address> ref');
    for (let n = 1; n <= s.length; n++) { const out = say(' '.repeat(9996 - n) + 'ref ' + s + ' ref'); assert.ok(!/pla|nted|owner/i.test(out), `${name}${at.slice(0, 8)} cut after ${n}: ${out}`); }
  }
  // an @ behind backslashes, as in a JSON text that stands inside another one: the quoted name still belongs to it, in a short text too
  const B = '\\';
  for (const name of ['"Planted Owner"', '"Pla\\"nted Owner"', '\\"Planted Owner\\"']) for (const at of [...[1, 2, 400].map((n) => B.repeat(n) + 'u0040'), B.repeat(2) + 'x40', B + '@', B.repeat(2) + '@']) {
    const s = `${name}${at}example.invalid`; assert.ok(!/pla|nted|owner/i.test(say(`to ${s} ref`)), say(`to ${s} ref`));
    for (let n = 1; n <= s.length; n++) { const out = say(' '.repeat(9996 - n) + 'ref ' + s + ' ref'); assert.ok(!/pla|nted|owner/i.test(out), `${name}${at.slice(-8)} cut after ${n}: ${out}`); }
  }
  // a quoted name that holds an @, a backslash or an escaped quote of its own: nothing is left that the one-pass rule (the module's until 2026-12-25) took away
  assert.equal(say(`to "Planted ${B}"${B}@@ Owner"@example.invalid ref`), 'to <address> ref');
  const piece = ['Planted', 'Owner', ' ', '@', `${B}@`, `${B}"`, B + B, `${B}"${B}@`, ` ${B}@ `, ',', '"'];
  const before = (t) => t.replace(/(?:"(?:[^"]|\\")*?"|[^\s"<>,;]*) ?@ ?[^\s"<>,;]*/g, '<address>'); const left = (t) => (t.match(/Planted|Owner/g) ?? []).length; let less = 0;
  for (const x of piece) for (const y of piece) for (const z of piece) for (const end of ['"', `${B}"`, `"${B}`]) {
    const s = `to "Planted ${x}${y}${z}Owner${end}@example.invalid ref`; const [was, is] = [left(before(s.replace(/\\{2,}/g, '\\').replace(/\s+/g, ' '))), left(say(s))]; assert.ok(is <= was, `${s}: ${say(s)}`); if (is < was) less++;
  }
  assert.ok(less > 0, 'the second pass takes away more somewhere');
  // a text with no address in it comes back as the words it says
  assert.equal(say('R&amp;amp;D at 100 &#x00025; of &#0007 and A&B'), 'R&D at 100 % of and A&B');
});

test('an address that the first 10,000 characters hold only in part leaves nothing of itself, wherever in it they end', () => {
  const { say } = workerKit({ cloudflare: {}, acct: '/a', NAME, TO: null, SERVER: 'claude-ai' });
  for (const s of [...SPELLINGS, `Planted.Owner${'&' + 'amp;'.repeat(100)}#64;example.invalid`]) for (const fill of [' ', '%20'])
    for (let n = 1; n <= s.length; n++) { const lead = fill.repeat(Math.ceil((10000 - n) / fill.length)).slice(-(10000 - n)); const out = say(lead + s + ' ref'); assert.ok(!/planted|owner|person|second/i.test(out), `${JSON.stringify(s)} cut after ${n}: ${out}`); }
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

each('the KV namespace is looked for on every page: found on a later one it is reused, and it is missing only after the last', async (build, { g }) => {
  const filler = (n) => Array.from({ length: n }, (_, i) => ({ id: 'c'.repeat(32), title: 'other-' + i })); const mine = { id: 'a'.repeat(32), title: NAME + '-state' };
  const paged = (pages) => (o) => ({ ...ok(pages[o.query.page - 1] ?? []), result_info: { page: o.query.page, per_page: 3 } });
  const KV = 'GET /storage/kv/namespaces';
  const later = world({ on: { [KV]: paged([filler(3), filler(3), [mine]]) } }); const out = await run(build(), later);
  assert.deepStrictEqual([out.upload?.ok, out.kv?.reused], [true, true], JSON.stringify(out));
  const none = world({ on: { [KV]: paged([filler(3), filler(2)]), 'POST /storage/kv/namespaces': ok(mine) } }); const made = await run(build(), none);
  assert.strictEqual(none.keys().filter((k) => k === KV).length, 2);
  if (g === 'inbox') assert.strictEqual(made.kv.reused, false); else { assert.match(made.stage, /^no KV namespace/); assert.deepStrictEqual(none.wrote(), []); }
  for (const [page2, stage] of [[no(`for ${BOUND}`), 'the KV namespaces could not be read, nothing written'], [{ ...ok(filler(3)), result_info: { per_page: 3 } }, 'the list of KV namespaces was still full at the page limit (20 pages), nothing written']]) {
    const w = world({ on: { [KV]: (o) => (o.query.page === 1 ? { ...ok(filler(3)), result_info: { per_page: 3 } } : page2) } }); const cut = await run(build(), w);
    assert.strictEqual(cut.stage, stage); assert.deepStrictEqual(w.wrote(), []); staysIn(cut);
  }
}, ['inbox', 'watcher']);

const AFTER = { scheduleSet: `PUT /workers/scripts/${NAME}/schedules`, subdomain: `POST /workers/scripts/${NAME}/subdomain`, crons: `GET /workers/scripts/${NAME}/schedules` };
const EXTRA = { inbox: { url: 'GET /workers/subdomain' }, mirror: { domainAttach: 'POST /r2/buckets/demo-releases/domains/custom' }, watcher: {} };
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
const drawn = (w) => w.calls.find((c) => c.key === PENDING_PUT)?.body;
const secretCalls = (w) => w.keys().filter((k) => k === UPLOAD || k.includes('/values/'));
each('a new secret waits under the pending key, and moves to the key the owner reads only once the upload is confirmed', async (build) => {
  for (const o of [{}, { rotate: true }]) {
    const r = world({ bindings: o.rotate ? undefined : null }); await run(build(o), r);
    assert.deepStrictEqual(secretCalls(r), [PENDING_PUT, UPLOAD, KEY_PUT, PENDING_GONE]);
  }
  const w = world({ bindings: null }); const out = await run(build(), w);
  assert.match(drawn(w), /^[0-9a-f]{64}$/);
  assert.strictEqual(w.calls.find((c) => c.key === KEY_PUT).body, drawn(w));
  for (const k of [KEY_PUT, PENDING_PUT]) assert.deepStrictEqual(w.calls.find((c) => c.key === k).query, { expiration_ttl: 259200 }, k);
  assert.deepStrictEqual(out.secret, { mode: 'generated', kvKey: SECRET_KEY, ttlSeconds: 259200, kvWritten: true });
  assert.strictEqual((await bindingsOf(w)).find((b) => b.name === 'WEBHOOK_SECRET').text, drawn(w));
  assert.ok(!JSON.stringify(out).includes(drawn(w)));
}, ['inbox']);

each('a secret that cannot be written to the pending key uploads no Worker, leaves the owner\'s key alone, and is not in the answer', async (build) => {
  const quoting = (o) => no(`value ${o.body} refused`);
  for (const answer of [quoting, (o) => { throw new Error(`value ${o.body} lost`); }, null]) {
    for (const o of [{}, { rotate: true }]) {
      const w = world({ bindings: o.rotate ? undefined : null, on: { [PENDING_PUT]: answer } }); const out = await run(build(o), w);
      assert.match(out.stage, /no Worker was uploaded and the key the owner reads was not touched: run the same command again$/);
      assert.deepStrictEqual(w.wrote(), [PENDING_PUT]);
      assert.ok(!JSON.stringify(out).includes(drawn(w)));
    }
  }
}, ['inbox']);

each('an upload that is not confirmed leaves the key the owner reads as it was, and says to copy neither value', async (build) => {
  for (const answer of [new Error('socket closed'), no('refused')]) {
    const w = world({ on: { [UPLOAD]: answer } }); const out = await run(build({ rotate: true }), w);
    assert.deepStrictEqual(secretCalls(w), [PENDING_PUT, UPLOAD]);
    assert.strictEqual(out.secret.kvWritten, false);
    assert.match(out.secret.next, /copy neither, run again with --rotate$/);
  }
}, ['inbox']);

each('after a confirmed upload, a new value that cannot be moved stays under the pending key, and the answer says so and goes on', async (build) => {
  const quoting = (o) => no(`value ${o.body} refused`);
  const w = world({ on: { [KEY_PUT]: quoting } }); const out = await run(build({ rotate: true }), w);
  assert.deepStrictEqual(secretCalls(w), [PENDING_PUT, UPLOAD, KEY_PUT], 'the one readable copy is not deleted');
  assert.deepStrictEqual([out.failed, out.secret.kvWritten, out.crons], [['secretKey'], false, ['1 * * * *']]);
  assert.ok(out.secret.next.includes(SECRET_PENDING_KEY)); assert.ok(!JSON.stringify(out).includes(drawn(w)));
  const left = world({ on: { [PENDING_GONE]: no('busy') } }); const o2 = await run(build({ rotate: true }), left);
  assert.deepStrictEqual([o2.failed, o2.secret.kvWritten, o2.secret.next], [['secretPendingGone'], true, undefined]);
}, ['inbox']);

each('a write that was stored and whose answer was lost is told as not confirmed, never as not written', async (build) => {
  for (const [key, told] of [[SECRET_KEY, (o) => o.secret.next], [SECRET_PENDING_KEY, (o) => o.stage]]) {
    const kv = new Map(); const w = world({ on: { '*': (o) => {
      const k = decodeURIComponent(o.path.split('/values/')[1]); if (o.method === 'DELETE') { kv.delete(k); return ok(null); }
      kv.set(k, o.body); return k === key || (key !== SECRET_KEY && k !== SECRET_KEY) ? new Error('socket closed') : ok(null);
    } } });
    const out = await run(build({ rotate: true }), w); const pending = [...kv.keys()].find((k) => k !== SECRET_KEY);
    assert.ok(kv.get(pending), 'the pending key holds the value'); assert.match(told(out), /was not confirmed/); assert.doesNotMatch(told(out), /not written|could not be written/);
    if (key === SECRET_KEY) assert.deepStrictEqual([kv.get(SECRET_KEY) === kv.get(pending), out.secret.next.endsWith('copy the value from ' + pending)], [true, true], 'the value stands under both, so the advice is right either way');
    else assert.ok(!w.keys().includes(UPLOAD) && !kv.has(SECRET_KEY), 'no Worker was uploaded and the key the owner reads was not touched');
  }
}, ['inbox']);

// One account over several runs: its KV store and the secret its Worker holds.
const account = (build) => { const kv = new Map(); const me = { kv, holds: null, async deploy({ upload = true, move = true } = {}) {
  const w = world({ on: { ...(upload ? {} : { [UPLOAD]: no('refused') }), '*': (o) => {
    const k = decodeURIComponent(o.path.split('/values/')[1]);
    if (o.method === 'DELETE') { kv.delete(k); return ok(null); }
    if (k === SECRET_KEY && !move) return no('busy');
    kv.set(k, o.body); return ok(null);
  } } });
  const out = await run(build({ rotate: true }), w); const text = (await bindingsOf(w)).find((b) => b.name === 'WEBHOOK_SECRET').text;
  if (upload) me.holds = text;
  return { out, text, wrote: w.calls.filter((c) => c.path.includes('/values/')).map((c) => [c.method, decodeURIComponent(c.path.split('/values/')[1])]) };
} }; return me; };
each('a pending key is the run\'s own: a later rotation that is refused takes nothing from the value the Worker holds, and a run deletes only its own key', async (build) => {
  const a = account(build);
  const one = await a.deploy({ move: false }); // the Worker holds the new value, the owner's key was not written
  const k1 = [...a.kv.keys()].find((k) => a.kv.get(k) === a.holds); assert.ok(one.out.secret.next.endsWith('copy the value from ' + k1), one.out.secret.next);
  const two = await a.deploy({ upload: false });
  assert.strictEqual(a.kv.get(k1), a.holds, 'the value the Worker holds can still be read where the first run said');
  const k2 = [...a.kv.keys()].find((k) => a.kv.get(k) === two.text); assert.ok(two.out.secret.next.includes(`the value under ${k2} `) && !two.out.secret.next.includes(k1), two.out.secret.next);
  const three = await a.deploy(); const k3 = three.wrote[0][1];
  assert.deepStrictEqual(three.wrote, [['PUT', k3], ['PUT', SECRET_KEY], ['DELETE', k3]]);
  assert.deepStrictEqual([a.kv.get(SECRET_KEY), a.kv.has(k1), a.kv.has(k2), a.kv.has(k3)], [a.holds, true, true, false], 'the older ones leave by their three days');
  const ids = [k1, k2, k3].map((k) => { assert.match(k, new RegExp('^' + SECRET_PENDING_KEY + '-[0-9a-f]{16}$')); return k.slice(-16); });
  assert.strictEqual(new Set(ids).size, 3);
  for (const id of ids) for (const s of [one.text, two.text, three.text]) assert.ok(!s.includes(id), 'a key\'s name tells nothing of a value');
}, ['inbox']);

each('a secret in use is kept: no settings answer that failed draws a new one, and a cut upload after a new one says --rotate', async (build) => {
  const kept = world(); const out = await run(build(), kept);
  assert.deepStrictEqual((await bindingsOf(kept)).find((b) => b.name === 'WEBHOOK_SECRET'), { type: 'inherit', name: 'WEBHOOK_SECRET' });
  assert.deepStrictEqual([drawn(kept), out.secret.mode], [undefined, 'kept']);
  const failed = world({ on: { [SETTINGS]: no('try again', 10000) } }); await run(build({ to: BOUND }), failed);
  assert.deepStrictEqual(failed.wrote(), []);
  const cut = await run(build({ rotate: true }), world({ on: { [UPLOAD]: new Error('socket closed') } }));
  assert.match(cut.secret.next, /run again with --rotate/);
  const cutKept = await run(build(), world({ on: { [UPLOAD]: new Error('socket closed') } }));
  assert.deepStrictEqual([cutKept.secret.mode, cutKept.secret.next], ['kept', undefined]);
}, ['inbox']);

each('a probe that gets no answer is named in `failed`, and the next one still runs', async (build) => {
  const w = world(); const out = await new AsyncFunction('cloudflare', 'accountId', 'crypto', 'fetch', `return (${build()})();`)(w.cloudflare, 'acct', webcrypto, async (_, init) => { if (init.method === 'GET') throw new Error('blocked'); return { status: 401 }; });
  assert.deepStrictEqual([out.failed, out.probe.unsignedPostStatus], [['probe getStatus'], 401]); assert.match(out.probe.getStatus, /^unreachable: blocked/);
}, ['inbox']);

each('a domain lookup that holds no list is a failed line of its own, and nothing is attached on it', async (build) => {
  for (const answer of [ok({}), ok(null), no('try again')]) {
    const w = world({ on: { 'GET /r2/buckets/demo-releases/domains/custom': answer } }); const out = await run(build(), w);
    assert.deepStrictEqual([out.failed, out.domainAttach], [['domain'], undefined]);
    assert.ok(!w.keys().includes('POST /r2/buckets/demo-releases/domains/custom')); assert.deepStrictEqual(out.crons, ['1 * * * *']);
  }
  const refused = await run(build(), world({ on: { 'POST /r2/buckets/demo-releases/domains/custom': no('taken') } }));
  assert.deepStrictEqual([refused.failed, refused.domain], [['domainAttach'], { name: 'dl.demo.example', alreadyAttached: false }]);
}, ['mirror']);

each('the bucket is asked for by its name, so one past the first page of the account\'s list is found', async (build) => {
  const w = world(); await run(build(), w);
  assert.deepStrictEqual(w.calls.find((c) => c.key === 'GET /r2/buckets').query, { name_contains: 'demo-releases', per_page: 1000 });
}, ['mirror']);

test('mirror: zones and buckets that could not be read stop the deploy before any write, and name no address', async () => {
  for (const [key, stage] of [['GET /zones', /^the zones could not be read, nothing written$/], ['GET /r2/buckets', /^the R2 buckets could not be read, nothing written$/]]) {
    for (const answer of [no(`for ${BOUND}`), new Error(`for ${BOUND}`), ok(null), ok({})]) {
      if (key === 'GET /zones' && answer.success) continue; // no zone in the answer has its own refusal
      const w = world({ on: { [key]: answer } }); const out = await run(GENERATORS.mirror(), w);
      assert.match(out.stage, stage); assert.deepStrictEqual(w.wrote(), []); staysIn(out);
    }
  }
});

// The watcher's prints a deploy as the difference to what runs: here, to the committed files. Where git does not give their blob ids, its row is skipped by name and the other two still run.
const COMMITTED = ['worker', 'watcher', 'sources/thecolliery'].map((f) => spawnSync('git', ['rev-parse', 'HEAD:./scripts/watcher/' + f + '.mjs'], { cwd: ROOT, encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 }).stdout?.trim() ?? '');
const NO_IDS = !COMMITTED.every((id) => /^[0-9a-f]{40}$/.test(id)) && 'git does not give the committed files here';
const CLI_ARGS = { inbox: ['--org', 'DemoOrg'], mirror: ['--bucket', 'demo-releases', '--domain', 'dl.demo.example', '--zone', 'demo.example'], watcher: ['thecolliery', '--running', ['worker', 'watcher', 'sources'].map((p, i) => p + '.mjs=' + COMMITTED[i]).join(',')] };
for (const [g, own] of Object.entries(CLI_ARGS)) {
  test('the CLI of the ' + g + ' generator takes --server and refuses another one by name', { skip: g === 'watcher' && NO_IDS }, () => {
    const cli = (...a) => spawnSync(process.execPath, ['--max-old-space-size=256', path.join(ROOT, 'scripts', g, 'deploy-payload.mjs'), ...own, '--from', FROM, ...a], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(BOX) });
    assert.match(cli().stdout, /const SERVER = "claude-ai";/, g);
    assert.match(cli('--server', 'cloudflare-api').stdout, /const SERVER = "cloudflare-api";/, g);
    const bad = cli('--server', 'nope');
    assert.deepStrictEqual([bad.status, bad.stdout], [1, ''], g);
    assert.match(bad.stderr, /server must be claude-ai or cloudflare-api/);
  });
}

test('sealed gives the same text, letter for letter, as when the watcher\'s tool alone had it', () => {
  assert.strictEqual(gitBlobId(sealed("async (blobOf) => {\n  // a comment line goes\n  return 'x' + typeof blobOf;\n}", '')), '1ed9055de30787c89ff31318f871c6dee1bac387');
});
