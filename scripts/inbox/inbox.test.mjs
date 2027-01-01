import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { EVENTS, IGNORED_TTL, KEPT_TTL, SINCE, MAX_BODY, MAX_PARTS, BATCH, MAX_LIST_PAGES, verifySignature, classify, buildDigest, handleRequest, runDigest } from './inbox.mjs';
import worker from './worker.mjs';

const SECRET = 'test-secret-not-real';
const enc = new TextEncoder();
async function sign(secret, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  return 'sha256=' + [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k).value : null; },
    async put(k, value, opts = {}) { store.set(k, { value, metadata: opts.metadata, opts }); },
    async delete(k) { store.delete(k); },
    lists: 0,
    async list({ prefix = '', limit = 1000, cursor } = {}) {
      this.lists++;
      const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const from = cursor ? Number(cursor) : 0;
      const keys = all.slice(from, from + Math.min(limit, 1000)).map((name) => ({ name, metadata: store.get(name).metadata }));
      const done = from + keys.length >= all.length;
      return done ? { keys, list_complete: true } : { keys, list_complete: false, cursor: String(from + keys.length) };
    },
  };
}

async function post({ kv, event = 'repository', body, id = ID(1), secret = SECRET, sig, headers = {}, method = 'POST', env = {} }) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const h = { 'x-github-event': event, 'x-github-delivery': id, ...headers };
  if (sig !== null) h['x-hub-signature-256'] = sig ?? (await sign(secret, text));
  const req = new Request('https://inbox.example/', { method, headers: h, body: method === 'POST' ? text : undefined });
  return handleRequest(req, { kv, secret: SECRET, ...env }, 1_700_000_000_000);
}

const repoCreated = { action: 'created', repository: { full_name: 'TheColliery/NewRepo' }, sender: { login: 'HetCreep' } };

test('verifySignature accepts the right MAC and refuses a wrong secret', async () => {
  const body = '{"a":1}';
  assert.equal(await verifySignature(SECRET, body, await sign(SECRET, body)), true);
  assert.equal(await verifySignature(SECRET, body, await sign('other', body)), false);
});

test('verifySignature refuses a tampered body, a missing header and a malformed header', async () => {
  const sig = await sign(SECRET, '{"a":1}');
  assert.equal(await verifySignature(SECRET, '{"a":2}', sig), false);
  assert.equal(await verifySignature(SECRET, '{"a":1}', null), false);
  assert.equal(await verifySignature(SECRET, '{"a":1}', ''), false);
  assert.equal(await verifySignature(SECRET, '{"a":1}', 'sha1=' + sig.slice(7)), false);
  assert.equal(await verifySignature(SECRET, '{"a":1}', 'sha256=zz' + sig.slice(9)), false);
  assert.equal(await verifySignature(SECRET, '{"a":1}', sig.slice(0, -2)), false);
  assert.equal(await verifySignature('', '{"a":1}', sig), false);
});

test('verifySignature refuses a valid MAC with anything around it', async () => {
  const sig = await sign(SECRET, '{}');
  assert.equal(await verifySignature(SECRET, '{}', sig), true);
  assert.equal(await verifySignature(SECRET, '{}', 'x ' + sig), false);
  assert.equal(await verifySignature(SECRET, '{}', sig + 'ab'), false);
});

test('classify strips C0 and C1 control characters, not only line breaks', () => {
  const r = classify('team', { action: 'created', organization: { login: 'O' }, team: { slug: 'a' + String.fromCharCode(0, 7, 0x85) + 'b' } });
  assert.equal(r.detail, 'a b');
});

test('runDigest ignores a stray key that has no record and does not delete it', async () => {
  const kv = fakeKv(); let mails = 0;
  await kv.put('ev:stray', '1');
  const out = await runDigest({ kv, send: async () => { mails++; }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(mails, 0); assert.equal(out.pending, 0);
  assert.ok(kv.store.has('ev:stray'));
});

test('the subscribed event list is the eighteen events the org webhook subscribes to, as nineteen names: the bypass event under its subscription and its header spelling', () => {
  assert.deepEqual([...EVENTS].sort(), ['branch_protection_configuration', 'branch_protection_rule', 'bypass_request_secret_scanning', 'dependabot_alert', 'deploy_key', 'exemption_request_push_ruleset', 'exemption_request_secret_scanning', 'member', 'membership', 'meta', 'org_block', 'organization', 'personal_access_token_request', 'repository', 'repository_advisory', 'repository_ruleset', 'secret_scanning_alert', 'security_and_analysis', 'team']);
});

// Every name in EVENTS is one GitHub uses, checked against GitHub's own lists, never against our memory of them (UMB4-381). Three sources, each read
// 2026-12-21; each list is pinned below by its count and a SHA-256 of its sorted names, so changing a list is a second, visible act (moving its pin),
// never a side effect of a replace-all.
// GITHUB_DOCS_EVENTS: the event headings of GitHub's "Webhook events and payloads" page, https://docs.github.com/en/webhooks/webhook-events-and-payloads,
// read through https://docs.github.com/api/article/body?pathname=/en/webhooks/webhook-events-and-payloads (78 event headings; the page's other two
// headings, "About webhook events and payloads" and "Common payload parameters", are not events).
const GITHUB_DOCS_EVENTS = [
  'branch_protection_configuration', 'branch_protection_rule', 'check_run', 'check_suite', 'code_scanning_alert', 'code_scanning_analysis', 'commit_comment', 'create',
  'custom_property', 'custom_property_values', 'delete', 'dependabot_alert', 'deploy_key', 'deployment', 'deployment_protection_rule', 'deployment_review',
  'deployment_status', 'discussion', 'discussion_comment', 'fork', 'github_app_authorization', 'gollum', 'installation', 'installation_repositories',
  'installation_target', 'issue_comment', 'issue_dependencies', 'issue_relates_to', 'issues', 'label', 'marketplace_purchase', 'member',
  'membership', 'merge_group', 'meta', 'milestone', 'org_block', 'organization', 'package', 'page_build',
  'personal_access_token_request', 'ping', 'project', 'project_card', 'project_column', 'projects_v2', 'projects_v2_item', 'projects_v2_status_update',
  'public', 'pull_request', 'pull_request_review', 'pull_request_review_comment', 'pull_request_review_thread', 'push', 'registry_package', 'release',
  'repository', 'repository_advisory', 'repository_dispatch', 'repository_import', 'repository_ruleset', 'repository_vulnerability_alert', 'secret_scanning_alert', 'secret_scanning_alert_location',
  'secret_scanning_custom_pattern', 'secret_scanning_scan', 'security_advisory', 'security_and_analysis', 'sponsorship', 'star', 'status', 'sub_issues',
  'team', 'team_add', 'watch', 'workflow_dispatch', 'workflow_job', 'workflow_run',
];
// GITHUB_GHEC_EVENTS: event headings the page above does not carry and its Enterprise Cloud version does, read through
// https://docs.github.com/api/article/body?pathname=/en/enterprise-cloud@latest/webhooks/webhook-events-and-payloads. Each one's X-GitHub-Event in GitHub's
// REST description (github/rest-api-description, descriptions/ghec/ghec.json, x-webhooks) is the same name: the header a delivery carries.
// GITHUB_HOOK_EVENTS: the names GitHub's API returns in the Kolwen-AI org hook's event list that this inbox reads (GET /orgs/Kolwen-AI/hooks/716527745,
// 200, active, 18 events, read by main 2026-12-21 16:1x). `exemption_request_secret_scanning` is on neither page: it is the subscription spelling of
// the event whose deliveries carry `bypass_request_secret_scanning`. When the events page adds a name, it moves to GITHUB_DOCS_EVENTS (the test says so).
const GITHUB_GHEC_EVENTS = ['bypass_request_secret_scanning', 'exemption_request_push_ruleset'];
const GITHUB_HOOK_EVENTS = ['exemption_request_push_ruleset', 'exemption_request_secret_scanning'];
const listPin = (names) => `${names.length}:${createHash('sha256').update([...names].sort().join('\n')).digest('hex').slice(0, 16)}`;
test('every name in EVENTS is on GitHub\'s own event lists: its webhook events page, the page\'s Enterprise Cloud version, or the org hook\'s event list as GitHub\'s API returns it', () => {
  assert.equal(listPin(GITHUB_DOCS_EVENTS), '78:7928ae2d5ea0e9c0', 'the events page list changed: re-read the page and move this pin in the same edit');
  assert.equal(listPin(GITHUB_GHEC_EVENTS), '2:de2780daae4bd587', 'the Enterprise Cloud list changed: re-read the page and move this pin in the same edit');
  assert.equal(listPin(GITHUB_HOOK_EVENTS), '2:b0dda49609f673c9', 'the hook list changed: re-read the hook and move this pin in the same edit');
  for (const n of [...GITHUB_GHEC_EVENTS, ...GITHUB_HOOK_EVENTS]) assert.ok(!GITHUB_DOCS_EVENTS.includes(n), `${n} is on the events page now: move it to GITHUB_DOCS_EVENTS`);
  const known = new Set([...GITHUB_DOCS_EVENTS, ...GITHUB_GHEC_EVENTS, ...GITHUB_HOOK_EVENTS]);
  assert.deepEqual(EVENTS.filter((n) => !known.has(n)), [], 'a name in EVENTS that GitHub does not use: its deliveries would be answered ignored');
  for (const n of EVENTS) assert.notEqual(classify(n, { action: 'created', repository: { full_name: 'a/b' } }), null, `${n} is read by classify`);
});

test('a secret scanning bypass delivery is read under its header spelling and its subscription spelling alike', () => {
  const body = { action: 'created', repository: { full_name: 'a/b' }, sender: { login: 'u' }, exemption_request: { id: 1002, number: 8, status: 'pending' } };
  for (const name of ['bypass_request_secret_scanning', 'exemption_request_secret_scanning']) assert.equal(classify(name, body).detail, '#8, pending', name);
});

// The eight security and access events (the owner 2026-12-20). Each fixture is a delivery trimmed from GitHub's documented shape (the docs' payload table; the
// octokit/webhooks example where one exists), with PLANT written into every field that can carry a secret's value, an advisory's private text, a free-text
// comment or an address. The line names the event, its action, the repository or org, the actor and the named detail; PLANT never reaches the record or the mail.
const PLANT = 'PLANTED-VALUE-MUST-NOT-LEAK';
const SECURITY_FIXTURES = [
  { event: 'repository_advisory', detail: 'GHSA-abcd-1234-wxyz, high, published', body: { action: 'published', repository: { full_name: 'TheColliery/Demo', private: false }, organization: { login: 'TheColliery' }, sender: { login: 'reporter1' }, repository_advisory: { ghsa_id: 'GHSA-abcd-1234-wxyz', cve_id: null, summary: PLANT, description: PLANT, severity: 'high', state: 'published', credits: [{ login: PLANT }], vulnerabilities: [{ package: { name: PLANT }, vulnerable_version_range: PLANT }], private_fork: { full_name: PLANT } } } },
  { event: 'secret_scanning_alert', detail: '#191, adafruit_io_key', body: { action: 'created', repository: { full_name: 'TheColliery/Demo' }, organization: { login: 'TheColliery' }, sender: { login: 'github' }, alert: { number: 191, secret_type: 'adafruit_io_key', secret: PLANT, state: 'open', resolution: null, resolution_comment: PLANT, push_protection_bypass_request_comment: PLANT } } },
  { event: 'exemption_request_push_ruleset', detail: '#7, pending', body: { action: 'created', repository: { full_name: 'TheColliery/Demo' }, organization: { login: 'TheColliery' }, sender: { login: 'dev1' }, exemption_request: { id: 1001, number: 7, status: 'pending', requester_login: 'dev1', requester_comment: PLANT, exemption_request_data: { type: 'push_ruleset_bypass', data: [{ ruleset_name: PLANT, total_violations: 1 }] } } } },
  { event: 'exemption_request_secret_scanning', detail: '#8, pending', body: { action: 'created', repository: { full_name: 'TheColliery/Demo' }, organization: { login: 'TheColliery' }, sender: { login: 'dev2' }, exemption_request: { id: 1002, number: 8, status: 'pending', requester_comment: PLANT, exemption_request_data: { type: 'secret_scanning', data: [{ secret_type: 'x', locations: [{ path: PLANT }], commit: PLANT }] } }, exemption_response: { reviewer_login: 'admin', comment: PLANT } } },
  { event: 'dependabot_alert', detail: '#20, medium, GHSA-c2qf-rxjj-qqgw', body: { action: 'created', repository: { full_name: 'TheColliery/Demo' }, organization: { login: 'TheColliery' }, sender: { login: 'dependabot[bot]' }, alert: { number: 20, state: 'open', dependency: { package: { name: PLANT } }, security_advisory: { ghsa_id: 'GHSA-c2qf-rxjj-qqgw', severity: 'medium', summary: PLANT, description: PLANT }, security_vulnerability: { severity: 'medium' }, dismissed_comment: PLANT } } },
  { event: 'org_block', detail: 'hacktocat', body: { action: 'blocked', organization: { login: 'TheColliery' }, sender: { login: 'admin' }, blocked_user: { login: 'hacktocat', id: 39652351, type: 'User', email: PLANT, name: PLANT } } },
  { event: 'personal_access_token_request', detail: '#42, zed', body: { action: 'created', organization: { login: 'TheColliery' }, sender: { login: 'zed' }, personal_access_token_request: { id: 42, owner: { login: 'zed', email: PLANT }, token_name: PLANT, permissions_added: { repository: { contents: PLANT } }, repository_selection: 'subset' } } },
  { event: 'meta', detail: 'hook 101047067', body: { action: 'deleted', hook_id: 101047067, hook: { type: 'Organization', id: 101047067, name: 'web', active: true, events: ['meta'], config: { content_type: 'json', insecure_ssl: '0', secret: PLANT, url: PLANT } }, organization: { login: 'TheColliery' }, sender: { login: 'admin' } } },
];
test('an id or number field that arrives as text is dropped from the detail, never carried past the number guard', () => {
  const forged = '7 FAKE: PASS';
  const s = classify('secret_scanning_alert', { action: 'created', repository: { full_name: 'a/b' }, alert: { number: forged, secret_type: 'x' } });
  assert.strictEqual(s.detail, 'x');
  const e = classify('exemption_request_push_ruleset', { action: 'created', repository: { full_name: 'a/b' }, exemption_request: { number: forged, id: forged, status: 'pending' } });
  assert.strictEqual(e.detail, 'pending');
  const t = classify('personal_access_token_request', { action: 'created', organization: { login: 'O' }, personal_access_token_request: { id: forged, owner: { login: 'zed' } } });
  assert.strictEqual(t.detail, 'zed');
  assert.strictEqual(classify('meta', { action: 'deleted', organization: { login: 'O' }, hook_id: forged }).detail, '');
  assert.strictEqual(classify('dependabot_alert', { action: 'created', repository: { full_name: 'a/b' }, alert: { number: 1.5 } }).detail, '', 'a non-integer is not an id either');
});

async function deliverAndDigest(f, n) {
  const kv = fakeKv(); const mails = [];
  const res = await post({ kv, event: f.event, body: f.body, id: ID(900 + n) });
  const stored = [...kv.store.values()].map((v) => v.value + JSON.stringify(v.metadata));
  await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1_700_000_100_000, to: 'dest', from: 'src', org: 'TheColliery' });
  return { status: res.status, said: await res.text(), stored, mails, last: kv.store.get('digest:last')?.value ?? '' };
}
for (const [n, f] of SECURITY_FIXTURES.entries()) {
  const scope = f.body.repository?.full_name ?? f.body.organization.login;
  test(`${f.event}: a delivery is kept and its digest line names the event, its action, the ${f.body.repository ? 'repository' : 'org'}, the actor and the detail`, async () => {
    const r = await deliverAndDigest(f, n);
    assert.equal(r.status, 202); assert.equal(r.said, 'kept');
    assert.equal(r.mails.length, 1);
    assert.ok(r.mails[0].text.includes(`${f.event}.${f.body.action} ${scope}`), r.mails[0].text);
    assert.ok(r.mails[0].text.includes(`(${f.detail}) by ${f.body.sender.login}`), r.mails[0].text);
  });
  test(`${f.event}: no field that can carry a secret, private text or an address reaches the record, the mail or the stored digest`, async () => {
    const r = await deliverAndDigest(f, n);
    assert.equal(r.said, 'kept', 'the event must be kept for this test to mean anything');
    for (const where of [...r.stored, r.mails[0]?.text ?? '', r.mails[0]?.subject ?? '', r.last]) assert.ok(!where.includes(PLANT), 'a planted field reached the digest: ' + where.slice(0, 200));
  });
}

test('classify keeps repository created, deleted, renamed, transferred, publicized, privatized, archived and unarchived', () => {
  for (const action of ['created', 'deleted', 'renamed', 'transferred', 'publicized', 'privatized', 'archived', 'unarchived']) {
    const r = classify('repository', { action, repository: { full_name: 'TheColliery/X' }, sender: { login: 'u' } });
    assert.equal(r.event, 'repository'); assert.equal(r.action, action); assert.equal(r.scope, 'TheColliery/X'); assert.equal(r.sender, 'u');
  }
});

test('classify drops a repository edit, an unknown event and a payload that is not an object', () => {
  assert.equal(classify('repository', { action: 'edited', repository: { full_name: 'a/b' } }), null);
  assert.equal(classify('issues', { action: 'opened' }), null);
  assert.equal(classify('repository', null), null);
  assert.equal(classify('repository', []), null);
  assert.equal(classify('repository', 'x'), null);
});

test('classify keeps every action of rulesets, branch protection, deploy keys, teams and security settings', () => {
  assert.equal(classify('repository_ruleset', { action: 'edited', repository: { full_name: 'a/b' }, repository_ruleset: { name: 'main-guard' } }).detail, 'main-guard');
  assert.equal(classify('branch_protection_rule', { action: 'deleted', repository: { full_name: 'a/b' }, rule: { name: 'main' } }).detail, 'main');
  assert.equal(classify('branch_protection_configuration', { action: 'disabled', repository: { full_name: 'a/b' } }).action, 'disabled');
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b' }, key: { title: 'ci', read_only: false } }).detail, 'ci, read-write');
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b' }, key: { title: 'ci', read_only: true } }).detail, 'ci, read-only');
  assert.equal(classify('team', { action: 'created', organization: { login: 'TheColliery' }, team: { slug: 'coal' } }).detail, 'coal');
  assert.equal(classify('security_and_analysis', { repository: { full_name: 'a/b' }, changes: {} }).event, 'security_and_analysis');
});

test('classify names the member of a membership, member and organization event; the scope falls back to the org', () => {
  assert.equal(classify('member', { action: 'added', repository: { full_name: 'a/b' }, member: { login: 'zed' } }).detail, 'zed');
  assert.equal(classify('membership', { action: 'added', organization: { login: 'TheColliery' }, member: { login: 'zed' }, team: { slug: 'coal' } }).detail, 'zed, coal');
  const o = classify('organization', { action: 'member_invited', organization: { login: 'TheColliery' }, invitation: { login: 'zed' } });
  assert.equal(o.scope, 'TheColliery'); assert.equal(o.detail, 'zed');
  assert.equal(classify('organization', { action: 'renamed', organization: { login: 'New' }, changes: { login: { from: 'Old' } } }).detail, 'from Old');
});

test('classify records the old name of a renamed repository and the old owner of a transferred one', () => {
  assert.equal(classify('repository', { action: 'renamed', repository: { full_name: 'a/new' }, changes: { repository: { name: { from: 'old' } } } }).detail, 'from old');
  assert.equal(classify('repository', { action: 'transferred', repository: { full_name: 'b/x' }, changes: { owner: { from: { user: { login: 'a' } } } } }).detail, 'from a');
});

test('classify cleans hostile text: control characters and newlines go, length is capped, no email-shaped field is read', () => {
  const LS = String.fromCharCode(0x2028);
  const r = classify('repository_ruleset', { action: 'created', repository: { full_name: 'a/b' }, sender: { login: 'u\nFAKE: PASS', email: 'x@y.z' }, repository_ruleset: { name: 'n\r\nSubject: forged' + LS + 'x'.repeat(500) } });
  assert.ok(!/[\r\n]/.test(r.detail) && !r.detail.includes(LS)); assert.ok(!/[\r\n]/.test(r.sender));
  assert.ok(r.detail.length <= 100);
  assert.ok(!JSON.stringify(r).includes('x@y.z'));
});

test('buildDigest lists every record in time order under one subject', () => {
  const recs = [
    { event: 'repository', action: 'deleted', scope: 'a/old', sender: 'u', detail: '', at: '2026-10-04T10:05:00.000Z' },
    { event: 'deploy_key', action: 'created', scope: 'a/b', sender: 'v', detail: 'ci, read-only', at: '2026-10-04T10:01:00.000Z' },
  ];
  const d = buildDigest({ at: '2026-10-04T11:00:00.000Z', org: 'TheColliery', records: recs, more: 0 });
  assert.equal(d.subject, '[TheColliery inbox] 2 org events');
  assert.ok(d.text.indexOf('deploy_key') < d.text.indexOf('repository'));
  assert.ok(d.text.includes('a/old') && d.text.includes('ci, read-only') && d.text.includes('by v'));
  assert.equal(d.json.records.length, 2);
  assert.equal(buildDigest({ at: 'x', org: 'O', records: [recs[0]], more: 0 }).subject, '[O inbox] 1 org event');
});

test('buildDigest says how many more are waiting when the batch was capped', () => {
  const d = buildDigest({ at: 'x', org: 'O', records: [{ event: 'team', action: 'created', scope: 'O', sender: 'u', detail: 't', at: '2026-10-04T10:00:00.000Z' }], more: 7 });
  assert.ok(d.text.includes('7 more'));
});

test('handleRequest stores a kept event under its delivery id and answers 202', async () => {
  const kv = fakeKv();
  const res = await post({ kv, body: repoCreated, id: ID(5) });
  assert.equal(res.status, 202);
  assert.deepEqual([...kv.store.keys()], ['ev:' + ID(5), SINCE]); assert.equal(kv.store.get(SINCE).value, '2023-11-14T22:13:20.000Z');
  const m = kv.store.get('ev:' + ID(5)).metadata;
  assert.equal(m.event, 'repository'); assert.equal(m.action, 'created'); assert.equal(m.scope, 'TheColliery/NewRepo'); assert.equal(m.at, '2023-11-14T22:13:20.000Z');
});

test('handleRequest refuses a bad signature with 401 and stores nothing', async () => {
  const kv = fakeKv();
  assert.equal((await post({ kv, body: repoCreated, sig: await sign('wrong', JSON.stringify(repoCreated)) })).status, 401);
  assert.equal((await post({ kv, body: repoCreated, sig: null })).status, 401);
  assert.equal(kv.store.size, 0);
});

test('handleRequest fails closed with 500 when no secret is configured', async () => {
  const kv = fakeKv();
  const text = JSON.stringify(repoCreated);
  const req = new Request('https://inbox.example/', { method: 'POST', headers: { 'x-github-event': 'repository', 'x-github-delivery': ID(1), 'x-hub-signature-256': await sign(SECRET, text) }, body: text });
  assert.equal((await handleRequest(req, { kv, secret: '' }, 0)).status, 500);
  assert.equal(kv.store.size, 0);
});

test('handleRequest takes POST only', async () => {
  const kv = fakeKv();
  assert.equal((await post({ kv, body: '', method: 'GET', sig: null })).status, 405);
});

test('handleRequest refuses an oversized body with 413 before any work', async () => {
  const kv = fakeKv();
  const res = await post({ kv, body: 'x'.repeat(MAX_BODY + 1), sig: 'sha256=' + '0'.repeat(64) });
  assert.equal(res.status, 413);
  const lied = await post({ kv, body: '{}', sig: 'sha256=' + '0'.repeat(64), headers: { 'content-length': String(MAX_BODY + 1) } });
  assert.equal(lied.status, 413);
});

test('handleRequest answers a ping 200 and stores nothing', async () => {
  const kv = fakeKv();
  assert.equal((await post({ kv, event: 'ping', body: { zen: 'x' } })).status, 200);
  assert.equal(kv.store.size, 0);
});

test('handleRequest accepts but does not keep an event the inbox does not keep; a name outside EVENTS is counted by name alone, a known event\'s filter is not', async () => {
  const kv = fakeKv();
  assert.equal((await post({ kv, event: 'issues', body: { action: 'opened', issue: { title: 'PLANTED-TITLE' } } })).status, 202);
  assert.equal((await post({ kv, event: 'repository', id: ID(2), body: { action: 'edited', repository: { full_name: 'a/b' } } })).status, 202);
  assert.deepEqual([...kv.store.keys()], ['ig:' + ID(1)], 'only the unknown name is counted; nothing is kept as an event');
  assert.deepEqual(kv.store.get('ig:' + ID(1)).metadata, { event: 'issues', at: '2023-11-14T22:13:20.000Z' }, 'the name and the time, never the payload');
  assert.equal(kv.store.get('ig:' + ID(1)).opts.expirationTtl, 7 * 24 * 3600, 'the key expires on its own after seven days');
  assert.equal(IGNORED_TTL, 7 * 24 * 3600);
  await post({ kv, event: 'issues', body: { action: 'opened' } });
  assert.equal([...kv.store.keys()].length, 1, 'a redelivery is the same key');
  await post({ kv, event: 'x\t' + 'y'.repeat(80), id: ID(3), body: {} });
  assert.equal(kv.store.get('ig:' + ID(3)).metadata.event, 'x?' + 'y'.repeat(58), 'a control character is written ? and the name capped');
  await post({ kv, event: 'push \u00d79, team', id: ID(5), body: {} });
  assert.equal(kv.store.get('ig:' + ID(5)).metadata.event, 'push??9??team', 'the digest line\'s own punctuation is written ?, so one name never reads as two entries');
  assert.equal((await post({ kv, event: 'issues', id: ID(4), sig: 'sha256=' + '0'.repeat(64), body: {} })).status, 401);
  assert.ok(!kv.store.has('ig:' + ID(4)), 'a delivery that fails the MAC is never counted');
});

test('handleRequest refuses a signed body that is not JSON, and a malformed delivery id, with 400', async () => {
  const kv = fakeKv();
  assert.equal((await post({ kv, body: 'not json' })).status, 400);
  assert.equal((await post({ kv, body: repoCreated, id: 'x/../y' })).status, 400);
  assert.equal(kv.store.size, 0);
});

test('a redelivery of the same delivery id is one record', async () => {
  const kv = fakeKv();
  await post({ kv, body: repoCreated, id: ID(9) });
  await post({ kv, body: repoCreated, id: ID(9) });
  assert.deepEqual([...kv.store.keys()], ['ev:' + ID(9), SINCE]);
});

async function seed(kv, n) {
  for (let i = 1; i <= n; i++) await kv.put('ev:' + ID(i), '1', { metadata: { event: 'repository', action: 'created', scope: 'a/r' + i, sender: 'u', detail: '', at: new Date(1_700_000_000_000 + i * 1000).toISOString() } });
}

test('buildDigest carries one ignored-events line, names and counts only, and none when nothing was ignored', () => {
  const rec = { event: 'team', action: 'created', scope: 'O', sender: 'u', detail: 't', at: '2026-10-04T10:00:00.000Z' };
  const d = buildDigest({ at: 'x', org: 'O', records: [rec], more: 0, ignored: [['issues', 2], ['push', 1]] });
  assert.ok(d.text.includes('\nignored events: issues \u00d72, push \u00d71\n'), d.text);
  assert.equal(d.subject, '[O inbox] 1 org event, 3 ignored');
  const plain = buildDigest({ at: 'x', org: 'O', records: [rec], more: 0 });
  assert.ok(!plain.text.includes('ignored'));
  assert.equal(plain.subject, '[O inbox] 1 org event');
});

test('runDigest sends a digest for ignored deliveries alone, counts them by name, deletes them with the batch, and keeps them when the email fails', async () => {
  const kv = fakeKv();
  for (const [i, event] of [[1, 'issues'], [2, 'bypass_request_secret_scanning'], [3, 'issues']]) kv.store.set('ig:' + ID(i), { value: '1', metadata: { event, at: '2026-12-21T00:00:00.000Z' } });
  const fail = await runDigest({ kv, send: async () => { throw new Error('down'); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(fail.emailed, false); assert.equal(fail.ignored, 3);
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ig:')).length, 3, 'a failed send deletes nothing');
  const mails = [];
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(mails.length, 1); assert.equal(out.emailed, true); assert.equal(out.sent, 0); assert.equal(out.ignored, 3);
  assert.ok(mails[0].text.includes('ignored events: bypass_request_secret_scanning \u00d71, issues \u00d72'), mails[0].text);
  assert.deepEqual([...kv.store.keys()], ['digest:last']);
  await seed(kv, 2);
  kv.store.set('ig:' + ID(9), { value: '1', metadata: { event: 'push', at: '2026-12-21T00:00:00.000Z' } });
  const both = [];
  await runDigest({ kv, send: async (m) => { both.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.ok(both[0].subject.includes('2 org events, 1 ignored') && both[0].text.includes('ignored events: push \u00d71'));
  assert.deepEqual([...kv.store.keys()], ['digest:last']);
});

test('runDigest walks past an empty ignored-keys page that says the list goes on, within the page cap', async () => {
  const kv = fakeKv();
  kv.store.set('ig:' + ID(1), { value: '1', metadata: { event: 'issues', at: '2026-12-21T00:00:00.000Z' } });
  const list = kv.list.bind(kv);
  let first = true;
  kv.list = async (opts) => { if (opts.prefix === 'ig:' && first) { first = false; kv.lists++; return { keys: [], list_complete: false, cursor: '0' }; } return list(opts); };
  const mails = [];
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(out.ignored, 1); assert.equal(mails.length, 1);
  assert.ok(mails[0].text.includes('ignored events: issues \u00d71'));
});

test('runDigest reads at most BATCH ignored keys a tick and deletes only those; the rest wait for the next tick', async () => {
  const kv = fakeKv();
  const N = 1205;
  for (let i = 1; i <= N; i++) kv.store.set('ig:' + ID(i), { value: '1', metadata: { event: 'issues', at: '2026-12-21T00:00:00.000Z' } });
  const mails = [];
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(out.ignored, BATCH);
  assert.ok(mails[0].text.includes(`ignored events: issues \u00d7${BATCH}`), mails[0].text);
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ig:')).length, N - BATCH);
});

test('runDigest stops the ignored-keys walk at the page cap when every page is empty and says the list goes on', async () => {
  const kv = fakeKv();
  const list = kv.list.bind(kv);
  let igCalls = 0;
  // bounded: with the cap gone the walk would never end, so the fake fails the test at 50 calls instead of hanging it
  kv.list = async (opts) => { if (opts.prefix === 'ig:') { if (++igCalls > 50) throw new Error('the ignored-keys walk did not stop at its page cap'); return { keys: [], list_complete: false, cursor: String(igCalls) }; } return list(opts); };
  const out = await runDigest({ kv, send: async () => {}, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(igCalls, MAX_LIST_PAGES, 'stopped at the page cap: ' + igCalls + ' list calls');
  assert.equal(out.emailed, false);
});

test('runDigest asks a page that follows a short one only for what is left of the 50, and reads 50 ignored keys in all', async () => {
  const kv = fakeKv();
  for (let i = 1; i <= 120; i++) kv.store.set('ig:' + ID(i), { value: '1', metadata: { event: 'issues', at: '2026-12-21T00:00:00.000Z' } });
  const list = kv.list.bind(kv);
  const limits = [];
  let first = true;
  kv.list = async (opts) => {
    if (opts.prefix !== 'ig:') return list(opts);
    limits.push(opts.limit);
    if (first) { first = false; const page = await list({ ...opts, limit: 30 }); return { ...page, list_complete: false, cursor: page.cursor }; } // KV may return a short page
    return list(opts);
  };
  const out = await runDigest({ kv, send: async () => {}, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.deepStrictEqual(limits, [BATCH, BATCH - 30]);
  assert.equal(out.ignored, BATCH);
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ig:')).length, 120 - BATCH);
});

test('a delivery with no event header is counted as (none), and a name stored by an older write is cleaned when it is read', async () => {
  const kv = fakeKv();
  await post({ kv, event: '', id: ID(1), body: {} });
  assert.equal(kv.store.get('ig:' + ID(1)).metadata.event, '(none)');
  kv.store.set('ig:' + ID(2), { value: '1', metadata: { event: 'push \u00d79, team', at: '2026-12-21T00:00:00.000Z' } });
  const mails = [];
  await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.ok(mails[0].text.includes('ignored events: (none) \u00d71, push??9??team \u00d71'), mails[0].text);
});

test('runDigest still deletes a sent batch when the stored digest cannot be written, and reports it', async () => {
  const kv = fakeKv();
  await seed(kv, 2);
  kv.store.set('ig:' + ID(9), { value: '1', metadata: { event: 'push', at: '2026-12-21T00:00:00.000Z' } });
  const put = kv.put.bind(kv);
  kv.put = async (k, v, o) => { if (k === 'digest:last') throw Object.assign(new Error('kv down'), { code: 'E_KV' }); return put(k, v, o); };
  const out = await runDigest({ kv, send: async () => {}, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(out.emailed, true); assert.equal(out.recordError, 'E_KV');
  assert.deepEqual([...kv.store.keys()], [], 'the sent records and the counted names are gone, so the next tick does not email them again');
});

test('runDigest with nothing pending sends nothing', async () => {
  const kv = fakeKv(); let sent = 0;
  const out = await runDigest({ kv, send: async () => { sent++; }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(sent, 0); assert.equal(out.pending, 0); assert.equal(out.emailed, false);
});

test('runDigest sends ONE email for the whole batch, then deletes exactly those keys and keeps the digest readable', async () => {
  const kv = fakeKv(); const mails = [];
  await seed(kv, 3);
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1_700_000_100_000, clock: () => 1_700_000_100_000, to: 'dest', from: 'src', org: 'O' });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'dest'); assert.equal(mails[0].from, 'src');
  assert.ok(mails[0].subject.includes('3 org events'));
  assert.equal(out.emailed, true); assert.equal(out.sent, 3);
  assert.deepEqual([...kv.store.keys()], ['digest:last']);
  const last = JSON.parse(kv.store.get('digest:last').value);
  assert.equal(last.emailed, true); assert.equal(last.records.length, 3);
  assert.ok(!JSON.stringify(last).includes('dest'));
});

test('runDigest keeps every record when the email fails, and says so in the stored digest', async () => {
  const kv = fakeKv();
  await seed(kv, 2);
  const err = Object.assign(new Error('nope'), { code: 'E_SEND' });
  const out = await runDigest({ kv, send: async () => { throw err; }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(out.emailed, false); assert.equal(out.emailError, 'E_SEND');
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ev:')).length, 2);
  assert.equal(JSON.parse(kv.store.get('digest:last').value).emailed, false);
});

test('runDigest caps a batch and leaves the rest for the next run', async () => {
  const kv = fakeKv(); const mails = [];
  await seed(kv, BATCH + 4);
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(out.sent, BATCH); assert.equal(out.more, 4);
  assert.ok(mails[0].text.includes('4 more'));
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ev:')).length, 4);
});

test('the Worker entry wires fetch and scheduled to the same logic', async () => {
  const kv = fakeKv(); const mails = [];
  const env = { STATE: kv, WEBHOOK_SECRET: SECRET, DIGEST_TO: 'dest', DIGEST_FROM: 'src', ORG: 'O', EMAIL: { send: async (m) => { mails.push(m); } } };
  const text = JSON.stringify(repoCreated);
  const res = await worker.fetch(new Request('https://i.example/', { method: 'POST', headers: { 'x-github-event': 'repository', 'x-github-delivery': ID(2), 'x-hub-signature-256': await sign(SECRET, text) }, body: text }), env, { waitUntil() {} });
  assert.equal(res.status, 202);
  await worker.scheduled({ scheduledTime: 1_700_000_100_000 }, env, { waitUntil: () => assert.fail('the run is handed to nobody') });
  assert.equal(mails.length, 1);
});

test('the scheduled handler returns its run: its promise is open while the mail is on its way, and settles after the last key is deleted', async () => {
  const kv = queueOf(3); let taken; const env = { STATE: kv, DIGEST_TO: 'dest', DIGEST_FROM: 'src', ORG: 'O', EMAIL: { send: () => new Promise((yes) => { taken = yes; }) } };
  let settled = false; const run = worker.scheduled({ scheduledTime: Date.UTC(2026, 11, 2) }, env, { waitUntil() {} }).then(() => { settled = true; });
  for (let i = 0; i < 20; i++) await new Promise((yes) => setImmediate(yes));
  assert.ok(taken, 'the mail is on its way'); assert.equal(settled, false, 'the handler still waits for it'); assert.equal(keysOf(kv, 'ev:').length, 3);
  const del = kv.delete; let last; kv.delete = (key) => new Promise((yes) => { last = async () => { await del(key); yes(); }; setImmediate(last); }); taken(); await run;
  assert.ok(last); assert.deepEqual(keysOf(kv, 'ev:'), [], 'the run is whole when the handler ends');
});

test('a run that throws is the handler\'s rejection, with the same short text as its one log line; a refused mail is none', async () => {
  const kv = queueOf(1); const env = { STATE: { ...kv, list: async () => { throw new Error('the store is away ' + 'x'.repeat(400)); } }, DIGEST_TO: 'dest', DIGEST_FROM: 'src', ORG: 'O', EMAIL: { send: async () => { throw new Error('no'); } } };
  const lines = []; const { error, log } = console; console.error = console.log = (l) => lines.push(l); let e;
  try { e = await worker.scheduled({ scheduledTime: 1_700_000_100_000 }, env, { waitUntil() {} }).then(() => null, (x) => x); await worker.scheduled({ scheduledTime: 1_700_000_100_000 }, { ...env, STATE: kv }, { waitUntil() {} }); } finally { Object.assign(console, { error, log }); }
  assert.ok(e instanceof Error); assert.match(e.message, /^the store is away x+$/); assert.equal(e.message.length, 200); assert.deepEqual([lines.length, JSON.parse(lines[0])], [2, { inbox: 'O', error: e.message }]);
});

// ---- the auditor's pass 18 LOWs, B-1 to B-4 (UMB-452), each in the probe shape the auditor named ----

// B-1: the MAC is over the RAW bytes. A body that is not valid UTF-8, signed over its bytes, used to fail the MAC (decoded, then re-encoded).
test('B-1: a delivery whose bytes are not valid UTF-8 passes the MAC over the raw bytes and is then refused as bad JSON (400), never as a bad signature (401)', async () => {
  const kv = fakeKv();
  const bytes = Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d]);
  const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes));
  const sig = 'sha256=' + [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const req = new Request('https://inbox.example/', { method: 'POST', headers: { 'x-github-event': 'repository', 'x-github-delivery': ID(1), 'x-hub-signature-256': sig }, body: bytes });
  assert.equal((await handleRequest(req, { kv, secret: SECRET }, 0)).status, 400);
  assert.equal(await verifySignature(SECRET, bytes, sig), true, 'verifySignature takes bytes');
  assert.equal(await verifySignature(SECRET, '{}', await sign(SECRET, '{}')), true, 'and still a string');
  assert.equal(kv.store.size, 0);
});

// B-2: a private repository's line says so.
test('B-2: repository.private rides the record and the digest line carries [private]; a public repository carries nothing', async () => {
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b', private: true }, key: { title: 'k' } }).private, true);
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b', private: false }, key: { title: 'k' } }).private, undefined);
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b' }, key: { title: 'k' } }).private, undefined);
  assert.equal(classify('deploy_key', { action: 'created', repository: { full_name: 'a/b', private: 'yes' }, key: { title: 'k' } }).private, undefined, 'only the boolean true');
  const recs = [
    { event: 'deploy_key', action: 'created', scope: 'a/secret', sender: 'u', detail: 'ci, read-only', private: true, at: '2026-10-04T10:01:00.000Z' },
    { event: 'deploy_key', action: 'created', scope: 'a/open', sender: 'u', detail: 'ci, read-only', at: '2026-10-04T10:02:00.000Z' },
  ];
  const d = buildDigest({ at: 'x', org: 'O', records: recs, more: 0 });
  const lines = d.text.split('\n');
  assert.match(lines.find((l) => l.includes('a/secret')), /a\/secret \[private\] /);
  assert.doesNotMatch(lines.find((l) => l.includes('a/open')), /\[private\]/);
  const kv = fakeKv();
  const body = { action: 'created', repository: { full_name: 'a/secret', private: true }, key: { title: 'k', read_only: true }, sender: { login: 'u' } };
  await post({ kv, event: 'deploy_key', body });
  assert.equal([...kv.store.values()][0].metadata.private, true);
});

// B-3: more than 1,000 pending records are all counted, and the oldest 50 go first.
test('B-3: a backlog past one KV list page (1,000) is paged to its end, counted whole, and the batch is the 50 OLDEST', async () => {
  const kv = fakeKv(); const mails = [];
  const N = 1205;
  for (let i = 1; i <= N; i++) kv.store.set('ev:' + ID(i), { value: '1', metadata: { event: 'team', action: 'created', scope: 'O', sender: 'u', detail: 'n' + i, at: new Date(1_700_000_000_000 + (N - i) * 1000).toISOString() } });
  const out = await runDigest({ kv, send: async (m) => { mails.push(m); }, now: 1_800_000_000_000, to: 't', from: 'f', org: 'O' });
  assert.equal(out.pending, N); assert.equal(out.sent, BATCH); assert.equal(out.more, N - BATCH);
  assert.ok(kv.lists >= 2, 'it asked for the next page: ' + kv.lists);
  const first = mails[0].text.split('\n').filter((l) => /^2023-/.test(l));
  assert.equal(first.length, BATCH);
  const times = first.map((l) => l.slice(0, 24));
  const oldest = Array.from({ length: BATCH }, (_, k) => new Date(1_700_000_000_000 + k * 1000).toISOString());
  assert.deepEqual(times, oldest, 'the 50 oldest records, in order');
  assert.equal([...kv.store.keys()].filter((k) => k.startsWith('ev:')).length, N - BATCH);
});

test('B-3: paging stops at the cap, so a runaway backlog cannot spend the tick on list calls', async () => {
  const kv = fakeKv();
  for (let i = 1; i <= 5300; i++) kv.store.set('ev:' + ID(i), { value: '1', metadata: { event: 'team', action: 'created', scope: 'O', sender: 'u', detail: 'n', at: '2026-10-04T10:00:00.000Z' } });
  const out = await runDigest({ kv, send: async () => {}, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(kv.lists, MAX_LIST_PAGES + 1, 'stopped at the cap, plus the one list call for the ignored names: ' + kv.lists + ' list calls');
  assert.equal(out.pending, MAX_LIST_PAGES * 1000);
  assert.equal(out.sent, BATCH);
});

test('the head of inbox.mjs says how the records are read: by list calls alone, as many as a tick makes, and no record is read by itself -- RED before', async () => {
  const kv = fakeKv(), pages = [], read = []; const list = kv.list.bind(kv), get = kv.get.bind(kv);
  kv.list = (o) => { if (o.prefix === 'ev:') pages.push(o.cursor); return list(o); }; kv.get = (k) => { read.push(k); return get(k); };
  for (let i = 1; i <= 5300; i++) kv.store.set('ev:' + ID(i), { value: '1', metadata: { event: 'team', action: 'created', scope: 'O', sender: 'u', detail: 'n', at: '2026-10-04T10:00:00.000Z' } });
  await runDigest({ kv, send: async () => {}, now: 1, clock: () => 1, to: 't', from: 'f', org: 'O' });
  assert.equal(pages.length, MAX_LIST_PAGES); assert.deepEqual(read.filter((k) => k.startsWith('ev:')), []);
  const head = fs.readFileSync(new URL('./inbox.mjs', import.meta.url), 'utf8').split('export const')[0].replace(/\s*\n\/\/ ?/g, ' ');
  assert.ok(head.includes(`the digest run reads the records by list calls alone, at most ${pages.length} of them`), head);
});

// B-4: the window the setup key is readable in is named where the owner reads about it.
test('B-4: the README names the three-day window, who can read the key in it, and that the key expires on its own', () => {
  const readme = fs.readFileSync(new URL('./README.md', import.meta.url), 'utf8');
  assert.match(readme, /three days/);
  assert.match(readme, /read token/i);
  assert.match(readme, /expires on its own/);
  assert.match(readme, /delete/i);
});

// ---- a digest that the mail service refuses (2026-12-31): one text must not hold back the events behind it, and no cut halves a sign ----
const FACE = String.fromCodePoint(0x1f600);
const at = (n) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();
const queueOf = (n, bad = []) => { const kv = fakeKv(); for (let i = 1; i <= n; i++) kv.store.set('ev:' + ID(i), { value: '1', metadata: { event: i % 2 ? 'member' : 'deploy_key', action: 'added', scope: 'O/r', sender: 'u', detail: bad.includes(i) ? 'BADTEXT' : 'd' + i, at: at(i) } }); return kv; };
const sender = (refuse) => { const mails = [], tried = []; return { mails, tried, send: async (m) => { tried.push(m); const code = refuse(m, tried.length); if (code) throw Object.assign(new Error('no'), { code }); mails.push(m); } }; };
const tick = (kv, s, now = Date.UTC(2026, 11, 2)) => runDigest({ kv, send: s.send, now, to: 't', from: 'f', org: 'O', clock: () => kv.now ?? now });
const keysOf = (kv, prefix) => [...kv.store.keys()].filter((k) => k.startsWith(prefix));
const onBadText = (m) => (m.text.includes('BADTEXT') ? 'E_DELIVERY_FAILED' : '');

test('one event whose text is refused holds nothing back: a notice in our own words, the rest in parts, that one by its kind and time -- RED before 2026-12-31', async () => {
  const kv = queueOf(119, [7]); kv.store.set('ig:' + ID(900), { value: '1', metadata: { event: 'push', at: at(1) } });
  const s = sender(onBadText); const out = await tick(kv, s);
  assert.equal(s.mails[0].subject, '[O inbox] a digest was refused, 119 events waiting');
  assert.ok(s.mails[0].text.includes(`Waiting: 119 events, the oldest since ${at(1)}: deploy_key \u00d759, member \u00d760.`), s.mails[0].text);
  assert.ok(s.mails[0].text.includes('oldest 50 events (E_DELIVERY_FAILED)') && s.mails[0].text.includes('ignored events: push \u00d71'), s.mails[0].text);
  const last = s.mails.at(-1); assert.equal(last.subject, '[O inbox] 1 event refused when sent alone');
  assert.ok(last.text.includes(`${at(7)} member, delivery ${ID(7)}`) && last.text.includes('\nEach record that had a minute or more left should be in the store under rf:<delivery id>, until 30 days after it arrived.\n'), last.text);
  assert.ok(s.tried.length <= 2 + 12 + 1, `${s.tried.length} mails tried`);
  assert.deepEqual([out.emailed, out.noticed, out.sent, out.refused, out.more, out.emailError], [false, true, 49, 1, 69, 'E_DELIVERY_FAILED']);
  assert.ok(s.mails[0].text.includes('The oldest 50 follow in smaller mails.') && last.text.includes('The mail service refused each of these, sent alone:'), last.text);
  for (const m of [s.mails[0], last]) assert.ok(!/\btexts?\b/.test(m.subject + m.text), `no mail names a text as the reason: ${m.text}`);
  const text = s.mails.map((m) => m.text).join(''); for (let i = 1; i <= 50; i++) assert.equal(text.split(`(d${i})`).length - 1, i === 7 ? 0 : 1, `event ${i} told once`);
  assert.equal(keysOf(kv, 'ev:').length, 69); assert.deepEqual(keysOf(kv, 'ig:'), []);
  const kept = kv.store.get('rf:' + ID(7)); assert.deepEqual([kept.metadata.detail, kept.opts.expiration], ['BADTEXT', Date.parse(at(7)) / 1000 + KEPT_TTL], '30 days from its arrival, never 30 new ones');
  await tick(kv, s); await tick(kv, s); assert.deepEqual(keysOf(kv, 'ev:'), []);
});

test('a sender that takes nothing: the digest and the notice are tried, every key stays, and the first good tick sends one digest', async () => {
  const kv = queueOf(3); kv.store.set('ig:' + ID(900), { value: '1', metadata: { event: 'push', at: at(1) } });
  const down = sender(() => 'E_INTERNAL_SERVER_ERROR'); const out = await tick(kv, down);
  assert.deepEqual([down.tried.length, out.emailed, out.sent, out.noticed], [2, false, 0, undefined]);
  assert.deepEqual([keysOf(kv, 'ev:').length, keysOf(kv, 'ig:').length, keysOf(kv, 'rf:').length], [3, 1, 0]);
  const up = sender(() => ''); await tick(kv, up); assert.deepEqual([up.mails.length, up.mails[0].subject], [1, '[O inbox] 3 org events, 1 ignored']);
});

test('a refusal by a limit says nothing of a text: the parts end there, and no event is called refused', async () => {
  for (const code of ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']) {
    const kv = queueOf(8, [1]); const s = sender((m, n) => (n > 3 ? code : onBadText(m))); await tick(kv, s);
    assert.deepEqual([s.mails.length, s.tried.length, keysOf(kv, 'ev:').length, keysOf(kv, 'rf:').length], [1, 4, 8, 0], code);
  }
});

test('a sender that takes four mails an hour still empties the queue behind one refused text: the good half goes first', async () => {
  const kv = queueOf(119, [7]); let ticks = 0;
  while (keysOf(kv, 'ev:').length) { await tick(kv, sender((m, n) => (n > 4 ? 'E_RATE_LIMIT_EXCEEDED' : onBadText(m)))); assert.ok(++ticks < 15, `${keysOf(kv, 'ev:').length} events still wait after ${ticks} ticks`); }
  assert.deepEqual(keysOf(kv, 'rf:'), ['rf:' + ID(7)]);
});

test('one stumble of the sender: a batch of one is tried again alone, and is told as it is', async () => {
  const kv = queueOf(1); const s = sender((m, n) => (n === 1 ? 'E_INTERNAL_SERVER_ERROR' : '')); const out = await tick(kv, s);
  assert.deepEqual(s.mails.map((m) => m.subject), ['[O inbox] a digest was refused, 1 event waiting', '[O inbox] 1 org event']);
  assert.deepEqual([out.sent, out.refused, keysOf(kv, 'ev:').length, keysOf(kv, 'rf:').length], [1, undefined, 0, 0]);
});

test('a batch of nothing but refused texts ends in later ticks, each within its number of mails; a refused event stays until its own mail went', async () => {
  const all = Array.from({ length: BATCH }, (_, i) => i + 1); const kv = queueOf(BATCH, all); let ticks = 0;
  while (keysOf(kv, 'ev:').length) { const s = sender(onBadText); await tick(kv, s); assert.ok(s.tried.length <= MAX_PARTS + 3, `${s.tried.length} mails tried`); assert.ok(++ticks < 10, 'it ends'); }
  assert.equal(keysOf(kv, 'rf:').length, BATCH);
  const held = queueOf(2, [1]); const mute = sender((m) => onBadText(m) || (m.subject.includes('refused when sent alone') ? 'E_X' : '')); await tick(held, mute);
  assert.deepEqual([keysOf(held, 'ev:'), keysOf(held, 'rf:')], [['ev:' + ID(1)], []]);
});

test('no cut halves a sign: a face at the end of a long title leaves whole, or stays whole -- RED before 2026-12-31', () => {
  const title = (s) => classify('repository_ruleset', { action: 'created', repository_ruleset: { name: s } }).detail;
  assert.equal(title('a'.repeat(99) + FACE), 'a'.repeat(99)); assert.equal(title('a'.repeat(98) + FACE + 'b'), 'a'.repeat(98) + FACE);
  assert.equal(title('a'.repeat(120)), 'a'.repeat(100)); assert.equal(title(FACE), FACE); assert.equal(title(''), '');
});

test('a notice of one event says that it follows alone; the sender\'s code is printed only in the shape of a code', async () => {
  const notice = async (error) => { const mails = []; let n = 0; await runDigest({ kv: queueOf(1), send: async (m) => { if (n++ === 0) throw error; mails.push(m); }, now: Date.UTC(2026, 11, 2), to: 't', from: 'f', org: 'O' }); return mails[0].text; };
  const coded = (code) => Object.assign(new Error('x'), { code });
  const good = await notice(coded('E_X')); assert.ok(good.includes('the oldest 1 event (E_X).\n') && good.includes('The oldest one follows in a mail of its own.'), good);
  for (const said of ['a text of theirs', 'e_x', 'E_X <b>', 'E_X\nPASS', 'E_' + 'X'.repeat(60)]) for (const e of [coded(said), new Error(said)]) assert.ok((await notice(e)).includes('refused the digest of the oldest 1 event.\n'), JSON.stringify(said));
});

test('a limit that comes as the message of an error without a code ends the parts too', async () => {
  for (const limit of ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']) {
    const kv = queueOf(8, [1]); let n = 0;
    await runDigest({ kv, send: async (m) => { if (++n > 3) throw new Error(limit); if (onBadText(m)) throw Object.assign(new Error('no'), { code: 'E_X' }); }, now: Date.UTC(2026, 11, 2), to: 't', from: 'f', org: 'O' });
    assert.deepEqual([n, keysOf(kv, 'ev:').length, keysOf(kv, 'rf:').length], [4, 8, 0], limit);
  }
});

// a store with a clock: a key is gone once its end has passed, and an end nearer than 60 seconds is refused, as Workers KV does
const DAY = 24 * 3600 * 1000, T0 = Date.UTC(2026, 11, 1);
function timedKv() {
  const kv = fakeKv(), { put, get, list } = kv; kv.now = T0;
  const sweep = () => { for (const [k, v] of kv.store) if (v.end <= kv.now) kv.store.delete(k); };
  kv.put = async (k, v, o = {}) => { const end = o.expiration !== undefined ? o.expiration * 1000 : o.expirationTtl !== undefined ? kv.now + o.expirationTtl * 1000 : Infinity; if (!(end - kv.now >= 60000)) throw new Error('KV PUT failed: 400 Invalid expiration'); await put.call(kv, k, v, o); kv.store.get(k).end = end; };
  kv.get = async (k) => { sweep(); return get.call(kv, k); }; kv.list = async (o) => { sweep(); return list.call(kv, o); };
  return kv;
}
const arrive = async (kv, i, when) => { kv.now = when; const body = JSON.stringify({ action: 'added', member: { login: 'd' + i }, repository: { full_name: 'O/r' }, sender: { login: 'u' } });
  return handleRequest(new Request('https://inbox.example/', { method: 'POST', body, headers: { 'x-github-event': 'member', 'x-github-delivery': ID(i), 'x-hub-signature-256': await sign(SECRET, body) } }), { kv, secret: SECRET }, when); };
const run = (kv, s, when) => { kv.now = when; return tick(kv, s, when); };
const LATE_LINE = 'Older events may have ended unread: no record is kept longer than 30 days.';

test('no record outlives the 30th day after it arrived, whatever the mails do: the queue, the last digest and an event refused alone -- RED before the bound', async () => {
  assert.equal(KEPT_TTL, 30 * 24 * 3600);
  const down = sender(() => 'E_X'), kv = timedKv(); await arrive(kv, 1, T0); await arrive(kv, 2, T0 + 10 * DAY);
  for (const day of [1, 11, 25, 29]) await run(kv, down, T0 + day * DAY);
  assert.equal(kv.store.get('digest:last').end, T0 + 30 * DAY, 'the last digest ends with its oldest record'); assert.equal(kv.store.get('ev:' + ID(1)).end, T0 + 30 * DAY);
  await run(kv, down, T0 + 31 * DAY); assert.deepEqual(keysOf(kv, 'ev:'), ['ev:' + ID(2)]); assert.ok(!kv.store.get('digest:last').value.includes('(d1)'));
  // refused alone on day 25: five days are left. In its last half minute no copy is written, because the store takes no end so near, and the event leaves the queue all the same
  for (const [when, end] of [[T0 + 25 * DAY, T0 + 30 * DAY], [T0 + 30 * DAY - 60000, T0 + 30 * DAY], [T0 + 30 * DAY - 30000, undefined]]) {
    const bad = timedKv(); await arrive(bad, 3, T0); const out = await run(bad, sender((m) => (m.text.includes('(d3)') ? 'E_X' : '')), when);
    assert.equal(out.refused, 1); assert.deepEqual(keysOf(bad, 'ev:'), []); assert.deepEqual([bad.store.get('rf:' + ID(3))?.end, bad.store.get('digest:last')?.end, out.recordError, out.storeFaults], [end, end, undefined, undefined]);
  }
  // made in good time: 30 days from the oldest record; a digest that tells an ignored name ends with that name's 30 days, where the name is the oldest thing in it
  const good = timedKv(); await arrive(good, 4, T0); await run(good, sender(() => ''), T0 + 3600 * 1000); assert.equal(good.store.get('digest:last').end, T0 + 30 * DAY);
  const names = timedKv(); names.store.set('ig:' + ID(9), { value: '1', metadata: { event: 'push', at: at(1) } }); await run(names, sender(() => ''), T0 + 6 * DAY); assert.equal(names.store.get('digest:last').end, Date.parse(at(1)) + 30 * DAY);
  const both = timedKv(); both.store.set('ig:' + ID(9), { value: '1', metadata: { event: 'push', at: at(1) } }); await arrive(both, 7, T0 + 6 * DAY); await run(both, sender(() => ''), T0 + 6 * DAY); assert.equal(both.store.get('digest:last').end, Date.parse(at(1)) + 30 * DAY);
  // the store takes five seconds to answer the look before the write: the end is counted from the arrival
  const late = timedKv(), look = late.get; late.get = async (k) => { late.now += 5000; return look(k); }; await arrive(late, 8, T0); assert.equal(late.store.get('ev:' + ID(8)).end, T0 + 30 * DAY);
  // a record that an earlier version kept has no end: refused alone after its 30 days it is told once and is gone
  const old = timedKv(); old.store.set('ev:' + ID(10), { value: '1', end: Infinity, metadata: { event: 'member', action: 'added', scope: 'O/r', sender: 'u', detail: 'd10', at: at(1) } }); const o = sender((m) => (m.text.includes('(d10)') ? 'E_X' : ''));
  for (const day of [40, 41, 42]) await run(old, o, T0 + day * DAY); assert.deepEqual([o.mails.filter((m) => m.text.includes(ID(10))).length, keysOf(old, 'ev:'), keysOf(old, 'rf:')], [1, [], []]);
  // the mails take two minutes: no end moves by it
  const slow = timedKv(); await arrive(slow, 6, T0); slow.now = T0 + 25 * DAY; const s = sender((m) => { slow.now += 60000; return m.text.includes('(d6)') ? 'E_X' : ''; }); await tick(slow, s, T0 + 25 * DAY); assert.deepEqual([slow.store.get('digest:last').end, slow.store.get('rf:' + ID(6)).end], [T0 + 30 * DAY, T0 + 30 * DAY]);
  const ahead = timedKv(); await arrive(ahead, 5, T0 + DAY); await run(ahead, sender(() => ''), T0); assert.equal(ahead.store.get('digest:last').end, T0 + 30 * DAY, 'a record from a clock ahead of ours wins no longer end');
});

test('a redelivery does not start the 30 days again, and a store that cannot be asked keeps the delivery', async () => {
  const kv = timedKv(); await arrive(kv, 1, T0); const first = kv.store.get('ev:' + ID(1)); assert.equal((await arrive(kv, 1, T0 + 2 * DAY)).status, 202);
  assert.deepEqual([kv.store.get('ev:' + ID(1)).end, kv.store.get('ev:' + ID(1)).metadata.at], [T0 + 30 * DAY, first.metadata.at]);
  const deaf = timedKv(); deaf.get = async () => { throw new Error('KV get failed'); }; assert.equal((await arrive(deaf, 1, T0)).status, 202); assert.equal(keysOf(deaf, 'ev:').length, 1);
});

test('the first mail that goes again says that older events may have ended unread: by its oldest record, or by the mark when the old ones are gone', async () => {
  const down = sender(() => 'E_X'), said = (s) => s.mails.map((m) => m.text.includes(LATE_LINE));
  for (const [age, told] of [[29 * DAY - 1000, false], [29 * DAY, true]]) { const kv = timedKv(), s = sender(() => ''); await arrive(kv, 1, T0); await run(kv, s, T0 + age); assert.deepEqual(said(s), [told], String(age)); assert.deepEqual(keysOf(kv, SINCE), []); }
  // the old one ends while the mail is down, a young one waits: only the mark knows
  const kv = timedKv(); await arrive(kv, 1, T0); await run(kv, down, T0 + 29.5 * DAY); assert.deepEqual([kv.store.get(SINCE).value, kv.store.get(SINCE).metadata], [new Date(T0).toISOString(), undefined], 'an hour, and nothing of the event');
  await arrive(kv, 2, T0 + 33 * DAY); await run(kv, down, T0 + 34 * DAY); assert.equal(kv.store.get(SINCE).value, new Date(T0).toISOString(), 'a mail that did not go changes nothing');
  const up = sender(() => ''); await run(kv, up, T0 + 35 * DAY); assert.deepEqual(said(up), [true]); assert.deepEqual(keysOf(kv, SINCE), []);
  await arrive(kv, 3, T0 + 36 * DAY); await run(kv, up, T0 + 37 * DAY); assert.deepEqual(said(up), [true, false], 'said once');
  // a refused digest: the notice says it, once
  const part = timedKv(); await arrive(part, 1, T0); await arrive(part, 2, T0 + DAY); const p = sender((m) => (m.text.includes('(d1)') ? 'E_X' : '')); await run(part, p, T0 + 29.5 * DAY); assert.deepEqual(said(p), [true, false, false]); assert.deepEqual(keysOf(part, SINCE), []);
  const known = timedKv(); await known.put(SINCE, new Date(T0 - 40 * DAY).toISOString()); await arrive(known, 1, T0); const k = sender((m) => (m.text.includes('(d1)') ? 'E_X' : '')); await run(known, k, T0 + DAY); assert.deepEqual([said(k), keysOf(known, SINCE)], [[true, false], []], 'the notice counts as a mail that went');
  // the parts end at a limit with an old event still waiting: the mark stands
  const cut = timedKv(); await arrive(cut, 1, T0); await arrive(cut, 2, T0); await run(cut, sender((m, n) => (n === 2 ? '' : 'E_RATE_LIMIT_EXCEEDED')), T0 + 29.5 * DAY); assert.equal(cut.store.get(SINCE).value, new Date(T0).toISOString());
  // the same limit, but the old one went and a young one waits: the next mail says nothing of older ones
  const half = timedKv(); await arrive(half, 1, T0); await arrive(half, 2, T0 + 20 * DAY); await run(half, sender((m, n) => (n === 1 ? 'E_X' : n > 3 ? 'E_RATE_LIMIT_EXCEEDED' : '')), T0 + 29.5 * DAY); assert.equal(half.store.get(SINCE).value, new Date(T0 + 20 * DAY).toISOString());
  const next = sender(() => ''); await run(half, next, T0 + 29.6 * DAY); assert.deepEqual(said(next), [false]);
  // no run at all while the old one ended: the line is said
  const still = timedKv(); await arrive(still, 1, T0); await arrive(still, 2, T0 + 35 * DAY); const st = sender(() => ''); await run(still, st, T0 + 36 * DAY); assert.deepEqual(said(st), [true]);
  // more than one batch of old ones: the first digest leaves some behind, so the mark stands
  const many = timedKv(); for (let i = 1; i <= BATCH + 1; i++) await arrive(many, i, T0); const m = sender(() => ''); await run(many, m, T0 + 29.5 * DAY); assert.equal(many.store.get(SINCE).value, new Date(T0).toISOString()); await run(many, m, T0 + 29.6 * DAY); assert.deepEqual([said(m), keysOf(many, SINCE)], [[true, true], []]);
  // a mark that cannot be read or written stops nothing and is named
  const deaf = timedKv(), put = deaf.put; await arrive(deaf, 1, T0); deaf.get = async () => { throw new Error('KV get failed'); }; deaf.put = async (k, v, o) => { if (k === SINCE) throw new Error(''); return put(k, v, o); };
  assert.equal((await run(deaf, down, T0 + 29.5 * DAY)).sinceError, 'failed'); assert.equal((await run(deaf, sender(() => ''), T0 + 29.6 * DAY)).emailed, true);
});

const ADDRESS = 'someone@example.com';
test('of the mail service\'s fault only a code is kept, known by its shape: no address in the log line, the last digest or a mail -- RED before', async () => {
  for (const [e, kept] of [[new Error('550 no such user ' + ADDRESS), 'refused without a code'], [Object.assign(new Error('x'), { code: 'E_TO ' + ADDRESS }), 'refused without a code'], [Object.assign(new Error('x'), { code: 550 }), 'refused without a code'],
    [Object.assign(new Error('to ' + ADDRESS), { code: 'E_DELIVERY_FAILED' }), 'E_DELIVERY_FAILED'], [undefined, 'refused without a code']]) {
    const kv = queueOf(2), mails = []; let n = 0; const out = await runDigest({ kv, send: async (m) => { if (n++ === 0) throw e; mails.push(m); }, now: T0 + DAY, to: 't', from: 'f', org: 'O', clock: () => T0 + DAY });
    assert.equal(out.emailError, kept); assert.equal(JSON.parse(kv.store.get('digest:last').value).emailError, kept); assert.equal(mails.length, 3);
    assert.ok(!JSON.stringify([out, mails, [...kv.store]]).includes(ADDRESS));
  }
});

test('a delete that fails ends no run: the log line says that the mail went and that the delete failed, and the event is told again -- RED before', async () => {
  const stuck = (kv, bad) => { const del = kv.delete; kv.delete = async (k) => { if (bad(k)) throw new Error('KV delete failed'); return del.call(kv, k); }; return kv; };
  const kv = stuck(queueOf(3), (k) => k === 'ev:' + ID(2)); const out = await tick(kv, sender(() => ''));
  assert.deepEqual([out.emailed, out.sent, out.deleteError, out.storeFaults, keysOf(kv, 'ev:'), kv.store.get(SINCE).value], [true, 3, 'KV delete failed', 1, ['ev:' + ID(2)], at(2)]);
  const again = sender(() => ''); await tick(kv, again); assert.ok(again.mails[0].text.includes('(d2)'), 'a later run tells it again');
  // an ignored name that cannot be deleted, beside a refused digest: the good events are told in that run
  const names = queueOf(5, [3]); names.store.set('ig:' + ID(900), { value: '1', metadata: { event: 'push', at: at(1) } }); const s = sender(onBadText);
  const o = await tick(stuck(names, (k) => k.startsWith('ig:')), s); assert.deepEqual([o.sent, o.refused, o.deleteError, keysOf(names, 'ev:'), keysOf(names, 'ig:').length], [4, 1, 'KV delete failed', [], 1]);
  // a record that cannot be written under rf: keeps its event in the queue
  const full = queueOf(2, [1]), put = full.put; full.put = async (k, v, x) => { if (k.startsWith('rf:')) throw new Error('KV put failed'); return put.call(full, k, v, x); };
  const r = await tick(full, sender(onBadText)); assert.deepEqual([r.sent, r.refused, r.refusedError, r.storeFaults, keysOf(full, 'ev:'), full.store.get(SINCE).value], [1, 1, 'KV put failed', 1, ['ev:' + ID(1)], at(1)]);
});

test('each store call of a run fails in turn: only the reading of the waiting events ends the run -- RED before', async () => {
  const world = () => { const kv = queueOf(3, [2]); kv.store.set('ig:' + ID(900), { value: '1', metadata: { event: 'push', at: at(1) } }); return kv; };
  for (const refuse of [() => '', onBadText]) {
    const failing = async (nth) => { const kv = world(); let n = 0, hit; for (const name of ['get', 'put', 'delete', 'list']) { const real = kv[name]; kv[name] = async function (...a) { if (++n === nth) { hit = name + ' ' + (a[0]?.prefix ?? a[0]); throw new Error('KV down'); } return real.apply(kv, a); }; }
      let out; try { out = await tick(kv, sender(refuse)); } catch { out = null; } return { calls: n, hit, out }; };
    const { calls } = await failing(0); assert.ok(calls >= 8, String(calls)); const ended = [];
    for (let nth = 1; nth <= calls; nth++) { const { hit, out } = await failing(nth); assert.ok(hit); if (!out) ended.push(hit); else assert.ok(JSON.stringify(out).includes('KV down'), hit + ' is in no log line'); }
    assert.deepEqual(ended, ['list ev:']);
  }
});

test('a fault that carries no word is never silent: the ignored names, the last digest and the mail -- RED before', async () => {
  for (const e of [new Error(''), Object.assign(new Error('x'), { code: '' }), '']) {
    const kv = queueOf(1), { list, put } = kv; kv.list = async function (o) { if (o.prefix === 'ig:') throw e; return list.call(this, o); }; kv.put = async (k, v, o) => { if (k === 'digest:last') throw e; return put.call(kv, k, v, o); };
    const s = sender(() => ''); const out = await tick(kv, s); assert.deepEqual([out.ignoredError, out.recordError, out.emailed], ['failed', 'failed', true]); assert.ok(s.mails[0].text.includes('The names of ignored events could not be read in this run.'));
    assert.equal((await tick(kv, sender(() => ''))).ignoredError, 'failed', 'with no event the log line says it');
    assert.equal((await runDigest({ kv: queueOf(1), send: async () => { throw e; }, now: T0, to: 't', from: 'f', org: 'O' })).emailError, 'refused without a code');
  }
});

test('ignored names that cannot be read stop no event: the digest goes and says so; with no event nothing is sent', async () => {
  const line = 'The names of ignored events could not be read in this run.';
  const deaf = (n, page) => { const kv = queueOf(n), list = kv.list; let asked = 0; kv.list = async function (o) { if (o.prefix === 'ig:' && ++asked >= page) throw new Error('KV list failed'); return list.call(this, o); }; return kv; };
  const kv = deaf(3, 1), s = sender(() => ''); const out = await tick(kv, s);
  assert.deepEqual([out.emailed, out.sent, out.ignoredError, keysOf(kv, 'ev:').length], [true, 3, 'KV list failed', 0]); assert.ok(s.mails[0].text.includes(line), s.mails[0].text);
  const notice = sender((m, n) => (n === 1 ? 'E_X' : '')); await tick(deaf(3, 1), notice); assert.ok(notice.mails[0].text.includes(line), notice.mails[0].text);
  const none = sender(() => ''); assert.deepEqual([(await tick(deaf(0, 1), none)).ignoredError, none.tried.length], ['KV list failed', 0]);
  // the first page is read and the second fails: what was read is counted and leaves
  const half = deaf(1, 2), inner = half.list; for (const i of [901, 902]) half.store.set('ig:' + ID(i), { value: '1', metadata: { event: 'push', at: at(1) } });
  half.list = async function (o) { return inner.call(this, o.prefix === 'ig:' ? { ...o, limit: 1 } : o); };
  const h = sender(() => ''); await tick(half, h); assert.ok(h.mails[0].text.includes('ignored events: push \u00d71') && h.mails[0].text.includes(line), h.mails[0].text); assert.equal(keysOf(half, 'ig:').length, 1);
  const well = sender(() => ''); await tick(queueOf(1), well); assert.ok(!well.mails[0].text.includes(line));
});

test('the README says what a refused digest does, with the numbers the code holds', () => {
  const readme = fs.readFileSync(new URL('./README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.ok(readme.includes(`A tick sends at most ${MAX_PARTS} such mails`)); assert.ok(readme.includes(`its record should be readable under \`rf:<delivery id>\` until ${KEPT_TTL / 86400} days after the event arrived`));
  assert.ok(readme.includes(`no record is kept longer than ${KEPT_TTL / 86400} days after it arrived`) && readme.includes(`(\`rf:\`) stays for what is left of its ${KEPT_TTL / 86400} days`));
  assert.ok(readme.includes(`It ends ${KEPT_TTL / 86400} days after the oldest thing it tells arrived`) && readme.includes(`(\`${SINCE}\`)`) && readme.includes('look at the store once'));
  const long = classify('repository_ruleset', { action: 'created', repository_ruleset: { name: 'a\t \n b' + 'c'.repeat(200) } }).detail; assert.ok(long.startsWith('a bc') && long.length === 100 && readme.includes('become one blank, and it is cut at 100 characters'), long);
  assert.ok(readme.includes('No address field of a payload is read') && readme.includes('the content type `application/json`') && readme.includes('a digest with events is refused'));
});
