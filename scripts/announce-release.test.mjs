// UMB-344: the Discussions release-announcement pilot. A machine mirror of an already-published Release into the organisation's
// Announcements discussions, built DARK (the workflow has a manual trigger only, so nothing posts until the owner's switch). These
// tests run the real code against an in-memory GitHub: dry runs post nothing, a post is idempotent and read back, a private repository,
// a draft and a missing category are refused, and the token is never printed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandboxEnv } from './lib/sandbox-env.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, neutralizeMentions, buildAnnouncement, checkRepo, checkTag, marker, BODY_CAP, HeldPost, exitCodeFor, SCHEDULE_PERIOD_HOURS, SCHEDULE_DROPPED_SLOTS, MEASURED_MAX_DELAY_HOURS, SCHEDULE_HEADROOM_HOURS, SCHEDULE_WINDOW_HOURS } from './lib/announce-release.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
// every folder this file makes is removed when the file ends, even where a failed assertion skipped the test's own removal; each removal is attempted and a failed one is thrown, never swallowed
const MADE = [];
test.after(() => {
  const errors = [];
  for (const dir of MADE) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw new AggregateError(errors, `could not remove ${errors.length} scratch folder(s)`);
});
const ROOT = path.resolve(SCRIPTS, '..');
const TOKEN = 'fake-token-' + 'z'.repeat(12); // a fake, built at run time so it matches no secret shape
// A-4 (pass 15): a fixed clock far in the past. No window (the longest is 744 hours) reaches it from the real clock on any day after it, so a
// sweep that drops `now` and reads Date.now() fails these tests on every day, not only once the calendar has passed a nearer date.
const NOW = Date.parse('2026-01-15T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();

function fakeGithub(over = {}) {
  const st = { discussions: [], creates: 0, calls: [], readback: null };
  const repos = over.repos || {
    CoalMine: { name: 'CoalMine', html_url: 'https://github.com/TheColliery/CoalMine', private: false, releases: [{ tag_name: 'v3.17.3', name: 'v3.17.3 - the summary', body: 'Fixed `x`.\nThanks @someone for the report.', html_url: 'https://github.com/TheColliery/CoalMine/releases/tag/v3.17.3', draft: false, published_at: hoursAgo(3) }] },
  };
  const category = over.category === undefined ? { id: 'CAT1', name: 'Announcements', slug: 'announcements' } : over.category;
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  const f = async (url, init = {}) => {
    const u = new URL(url);
    st.calls.push(`${init.method || 'GET'} ${u.pathname}${u.search}`);
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(init.signal, 'every call carries a timeout signal');
    if (u.pathname === '/graphql') {
      const { query, variables } = JSON.parse(init.body);
      if (over.graphqlError) return ok({ errors: [{ message: over.graphqlError }] });
      if (query.includes('discussionCategories')) return ok({ data: { repository: { id: 'REPO1', hasDiscussionsEnabled: over.discussionsOff ? false : true, discussionCategories: { nodes: category ? [category] : [{ id: 'C2', name: 'General', slug: 'general' }] } } } });
      if (query.includes('discussions(first')) { const nodes = st.discussions.map((d) => ({ url: d.url, body: d.body })); return ok({ data: { repository: { discussions: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } }); }
      if (query.includes('createDiscussion')) { st.creates++; const d = { id: 'D' + st.creates, url: `https://github.com/orgs/TheColliery/discussions/${st.creates}`, title: variables.t, body: variables.b, category: variables.c }; st.discussions.push(d); return ok({ data: { createDiscussion: { discussion: { id: d.id, url: d.url } } } }); }
      if (query.includes('node(id')) { const d = st.discussions.find((x) => x.id === variables.i); return ok({ data: { node: over.readbackDiffers ? { ...d, body: d.body + ' changed' } : d } }); }
      throw new Error('unexpected graphql ' + query);
    }
    if (u.pathname === '/orgs/TheColliery/repos') return ok(Object.values(repos).map((r) => ({ name: r.name, archived: !!r.archived, fork: !!r.fork, is_template: !!r.is_template, private: !!r.private })));
    let m = u.pathname.match(/^\/repos\/TheColliery\/([^/]+)\/releases\/tags\/(.+)$/);
    if (m) { const rel = repos[m[1]] && repos[m[1]].releases.find((r) => r.tag_name === m[2]); return rel ? ok(rel) : { ok: false, status: 404, json: async () => ({}) }; }
    m = u.pathname.match(/^\/repos\/TheColliery\/([^/]+)\/releases$/);
    if (m) {
      const rr = repos[m[1]];
      if (rr.releasesStatus) return { ok: false, status: rr.releasesStatus, json: async () => ({}) };
      if (rr.releasePages) return ok(rr.releasePages[Number(u.searchParams.get('page') || 1) - 1] ?? []);
      return ok(rr.releases);
    }
    m = u.pathname.match(/^\/repos\/TheColliery\/([^/]+)\/properties\/values$/);
    if (m && repos[m[1]]) {
      const rr = repos[m[1]];
      if (rr.propsStatus) return { ok: false, status: rr.propsStatus, json: async () => ({}) };
      const zone = rr.zone === undefined ? 'CoalWorks' : rr.zone; // a repository of this fake is a Coal* one unless a test says otherwise
      return ok([{ property_name: 'repo-kind', value: 'published-code' }, ...(zone === null ? [] : [{ property_name: 'zone', value: zone }])]);
    }
    m = u.pathname.match(/^\/repos\/TheColliery\/([^/]+)$/);
    if (m && repos[m[1]]) return ok(repos[m[1]]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { f, st };
}
const go = (gh, args) => { const logs = []; return run({ token: TOKEN, fetchImpl: gh.f, log: (l) => logs.push(l), windowHours: 48, ...args }).then((r) => ({ r, logs })); };

test('checkRepo and checkTag accept real names and refuse anything shell- or path-shaped', () => {
  assert.equal(checkRepo('CoalMine'), 'CoalMine'); assert.equal(checkTag('v3.17.3'), 'v3.17.3'); assert.equal(checkTag('v0.1.0-beta.1'), 'v0.1.0-beta.1');
  for (const bad of ['', '../x', 'a/b', 'a b', '-x', 'a;b', '$(id)', '.', 'a'.repeat(101), null]) assert.throws(() => checkRepo(bad), /not a repository name/, String(bad));
  for (const bad of ['', 'v1', 'v1.2', '1.2.3', 'v1.2.3; echo', 'main', 'v1.2.3 ', null]) assert.throws(() => checkTag(bad), /not a vX\.Y\.Z tag/, String(bad));
});

test('neutralizeMentions wraps a mention outside code in backticks, leaves code spans, e-mail addresses and an already-wrapped mention alone', () => {
  assert.equal(neutralizeMentions('Thanks @someone and @TheColliery/team.'), 'Thanks `@someone` and `@TheColliery/team`.');
  assert.equal(neutralizeMentions('run `@coderabbitai autofix` now'), 'run `@coderabbitai autofix` now');
  assert.equal(neutralizeMentions('mail a@b.example and @x'), 'mail a@b.example and `@x`');
  assert.equal(neutralizeMentions('already `@x` and @y'), 'already `@x` and `@y`');
});

test('buildAnnouncement: the title names the repository, the body keeps the notes with mentions defused, links the Release and ends with the marker', () => {
  const rel = { tag_name: 'v3.17.3', name: 'v3.17.3 - the summary', body: 'Fixed.\r\nThanks @someone', html_url: 'https://github.com/TheColliery/CoalMine/releases/tag/v3.17.3' };
  const a = buildAnnouncement('CoalMine', rel, 'https://github.com/TheColliery/CoalMine');
  assert.equal(a.title, 'CoalMine v3.17.3 - the summary');
  assert.ok(a.body.startsWith('Fixed.\nThanks `@someone`'));
  assert.ok(a.body.includes('[Release page](https://github.com/TheColliery/CoalMine/releases/tag/v3.17.3)'));
  assert.ok(a.body.endsWith(marker('CoalMine', 'v3.17.3')));
  assert.equal(buildAnnouncement('R', { ...rel, name: 'Odd name' }, 'u').title, 'R v3.17.3 - Odd name');
  assert.equal(buildAnnouncement('R', { ...rel, name: '' }, 'u').title, 'R v3.17.3');
  const big = buildAnnouncement('R', { ...rel, body: 'line\n'.repeat(30000) }, 'u');
  assert.ok(big.body.length < BODY_CAP + 600 && /Truncated here/.test(big.body) && big.body.endsWith(marker('R', 'v3.17.3')));
});

test('a dry run (the default) reads, prints what it would post and creates nothing', async () => {
  const gh = fakeGithub();
  const { r, logs } = await go(gh, { repo: 'CoalMine', tag: 'v3.17.3', post: false });
  assert.deepEqual(r, { 'would-post': 1 });
  assert.equal(gh.st.creates, 0);
  assert.match(logs.join('\n'), /DRY RUN, nothing posted\. Would open in Announcements: "CoalMine v3\.17\.3 - the summary"/);
});

test('a post opens exactly one discussion in the Announcements category, reads it back, and a second run does not post again', async () => {
  const gh = fakeGithub();
  let { r, logs } = await go(gh, { repo: 'CoalMine', tag: 'v3.17.3', post: true });
  assert.deepEqual(r, { posted: 1 }); assert.equal(gh.st.creates, 1);
  assert.equal(gh.st.discussions[0].category, 'CAT1');
  assert.match(logs.join('\n'), /posted: CoalMine v3\.17\.3 -> https:\/\/github\.com\/orgs\/TheColliery\/discussions\/1/);
  ({ r, logs } = await go(gh, { repo: 'CoalMine', tag: 'v3.17.3', post: true }));
  assert.deepEqual(r, { already: 1 }); assert.equal(gh.st.creates, 1, 'idempotent: the marker is found');
});

test('refusals: a private repository, a draft or unknown Release, a missing Announcements category, Discussions off, a GraphQL error, a read-back that differs', async () => {
  const priv = fakeGithub({ repos: { Secret: { name: 'Secret', private: true, html_url: 'u', releases: [{ tag_name: 'v1.0.0', name: 'v1.0.0', body: 'b', html_url: 'u', draft: false, published_at: hoursAgo(1) }] } } });
  await assert.rejects(go(priv, { repo: 'Secret', tag: 'v1.0.0', post: true }), /private repository is never announced/); assert.equal(priv.st.creates, 0);
  const draft = fakeGithub({ repos: { D: { name: 'D', private: false, html_url: 'u', releases: [{ tag_name: 'v1.0.0', name: 'v1.0.0', body: 'b', html_url: 'u', draft: true }] } } });
  await assert.rejects(go(draft, { repo: 'D', tag: 'v1.0.0', post: true }), /draft/); assert.equal(draft.st.creates, 0);
  await assert.rejects(go(fakeGithub(), { repo: 'CoalMine', tag: 'v9.9.9', post: true }), /answered 404/);
  await assert.rejects(go(fakeGithub({ category: null }), { repo: 'CoalMine', tag: 'v3.17.3', post: true }), /no Announcements category/);
  await assert.rejects(go(fakeGithub({ discussionsOff: true }), { repo: 'CoalMine', tag: 'v3.17.3', post: true }), /Discussions switched off/);
  await assert.rejects(go(fakeGithub({ graphqlError: 'Resource not accessible by integration' }), { repo: 'CoalMine', tag: 'v3.17.3', post: true }), /Resource not accessible/);
  await assert.rejects(go(fakeGithub({ readbackDiffers: true }), { repo: 'CoalMine', tag: 'v3.17.3', post: true }), /read-back differs/);
  await assert.rejects(go(fakeGithub(), { repo: '../x', tag: 'v1.0.0', post: true }), /not a repository name/);
  await assert.rejects(go(fakeGithub(), { tag: 'v1.0.0', post: true }), /a tag needs a repo/);
  await assert.rejects(run({ token: '', repo: 'CoalMine', tag: 'v3.17.3' }), /GH_TOKEN is not set/);
});

test('the token is never printed: no log line and no error message carries it', async () => {
  const gh = fakeGithub();
  const { logs } = await go(gh, { repo: 'CoalMine', tag: 'v3.17.3', post: true });
  assert.ok(!logs.join('\n').includes(TOKEN));
  const err = await go(fakeGithub({ graphqlError: 'boom' }), { repo: 'CoalMine', tag: 'v3.17.3', post: true }).catch((e) => e);
  assert.ok(!String(err.message).includes(TOKEN));
});

test('sweep: only published Releases inside the window, of public non-archived non-fork repositories, oldest first; drafts, old ones and private repositories are skipped', async () => {
  const rel = (tag, h, extra = {}) => ({ tag_name: tag, name: tag + ' - s', body: 'b', html_url: 'https://x/' + tag, draft: false, published_at: hoursAgo(h), ...extra });
  const gh = fakeGithub({ repos: {
    A: { name: 'A', private: false, html_url: 'https://x/A', releases: [rel('v1.1.0', 5), rel('v1.0.0', 100), rel('v1.2.0', 2, { draft: true })] },
    B: { name: 'B', private: false, html_url: 'https://x/B', releases: [rel('v2.0.0', 10)] },
    Old: { name: 'Old', private: false, archived: true, html_url: 'https://x/O', releases: [rel('v0.9.0', 1)] },
    Fork: { name: 'Fork', private: false, fork: true, html_url: 'https://x/F', releases: [rel('v0.8.0', 1)] },
    Priv: { name: 'Priv', private: true, html_url: 'https://x/P', releases: [rel('v0.7.0', 1)] },
  } });
  const { r, logs } = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 48, post: true, repo: '', tag: '' }).then((x) => ({ r: x }));
  assert.deepEqual(r, { posted: 2, 'would-post': 0, already: 0, failed: 0, held: 0 });
  assert.deepEqual(gh.st.discussions.map((d) => d.title), ['B v2.0.0 - s', 'A v1.1.0 - s'], 'oldest first');
  const again = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 48, post: true, repo: '', tag: '' });
  assert.deepEqual(again, { posted: 0, 'would-post': 0, already: 2, failed: 0, held: 0 });
  assert.equal(gh.st.creates, 2);
  void logs;
});

const CLI = path.join(SCRIPTS, 'announce-release.mjs');
const cli = (args, env) => spawnSync(process.execPath, ['--max-old-space-size=512', CLI, ...args], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(BOX, env, { PATH: process.env.PATH }) });

test('CLI: -h exits 0 with the usage; an argument is exit 64; a missing token and a bad window exit 1 with a named message and no network call', () => {
  let r = cli(['-h'], {}); assert.equal(r.status, 0); assert.match(r.stdout, /usage:/);
  r = cli(['--bogus'], {}); assert.equal(r.status, 64); assert.match(r.stderr, /usage:/);
  r = cli([], { INPUT_REPO: 'CoalMine', INPUT_TAG: 'v3.17.3' }); assert.equal(r.status, 1); assert.match(r.stderr, /GH_TOKEN is not set/);
  r = cli([], { INPUT_WINDOW_HOURS: '0', GH_TOKEN: 'x' }); assert.equal(r.status, 1); assert.match(r.stderr, /INPUT_WINDOW_HOURS/);
  r = cli([], { INPUT_REPO: '../etc', INPUT_TAG: 'v1.0.0', GH_TOKEN: 'x' }); assert.equal(r.status, 1); assert.match(r.stderr, /not a repository name/);
});

// ---- 14h, UMB3-006 (CodeRabbit on announce-release.mjs: one repository's failure, pagination, the window input of a manual run) ----
const relOf = (tag, h) => ({ tag_name: tag, name: tag + ' - s', body: 'b', html_url: 'https://x/' + tag, draft: false, prerelease: false, published_at: hoursAgo(h) });
const repoOf = (name, extra) => ({ name, private: false, html_url: 'https://x/' + name, releases: [], ...extra });

test('sweep: a repository whose Release list cannot be read is a counted failure with its name in the log, and the other repositories still post (UMB3-006)', async () => {
  const gh = fakeGithub({ repos: { A: repoOf('A', { releasesStatus: 502 }), B: repoOf('B', { releases: [relOf('v1.0.0', 2)] }) } });
  const logs = [];
  const counts = await run({ token: TOKEN, fetchImpl: gh.f, log: (l) => logs.push(l), now: NOW, windowHours: 48, post: true, repo: '', tag: '' });
  assert.deepEqual(counts, { posted: 1, 'would-post': 0, already: 0, failed: 1, held: 0 });
  assert.match(logs.join('\n'), /FAIL A: could not read the Release list whole \(HTTP 502\)/);
  assert.equal(gh.st.creates, 1, 'B was announced');
  assert.equal(exitCodeFor(counts), 1, 'the run goes red so the unread repository is seen');
});

test('sweep: the Release list is read page by page -- a Release on the SECOND page inside the window is announced, not dropped after the first ten (UMB3-006)', async () => {
  const old = Array.from({ length: 100 }, (_, i) => relOf('v0.0.' + i, 400 + i));
  const gh = fakeGithub({ repos: { A: repoOf('A', { releases: [...old, relOf('v9.9.9', 3)], releasePages: [old, [relOf('v9.9.9', 3)]] }) } });
  const counts = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 48, post: true, repo: '', tag: '' });
  assert.deepEqual(counts, { posted: 1, 'would-post': 0, already: 0, failed: 0, held: 0 });
  assert.ok(gh.st.calls.some((c) => /\/repos\/TheColliery\/A\/releases\?per_page=100&page=2/.test(c)), gh.st.calls.join(' | '));
  assert.ok(!gh.st.calls.some((c) => /per_page=10$|per_page=10&/.test(c)), 'the page size of ten is gone');
});

test('sweep: a Release list still full at the page cap is a counted failure naming the cap, and what was read is still announced (UMB3-006)', async () => {
  const full = (tag) => Array.from({ length: 100 }, (_, i) => relOf('v' + tag + '.0.' + i, 400 + i));
  const gh = fakeGithub({ repos: { A: repoOf('A', { releases: [...full(1), relOf('v8.8.8', 1)], releasePages: [full(1), full(2), [relOf('v8.8.8', 1), ...full(3).slice(1)]] }) } });
  const logs = [];
  const counts = await run({ token: TOKEN, fetchImpl: gh.f, log: (l) => logs.push(l), now: NOW, windowHours: 48, post: true, repo: '', tag: '' });
  assert.equal(counts.failed, 1);
  assert.match(logs.join('\n'), /FAIL A: could not read the Release list whole \(still full after 3 pages\)/);
  assert.equal(counts.posted, 1, 'the Release read before the cap is still announced');
});

test('CLI: INPUT_WINDOW_HOURS is checked for a sweep only -- a manual run with a repo and a tag takes any window value; the sweep still refuses a bad one (UMB3-006)', () => {
  let r = cli([], { INPUT_REPO: 'CoalMine', INPUT_TAG: 'v3.17.3', INPUT_WINDOW_HOURS: 'not-a-number' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GH_TOKEN is not set/, 'it got past the window input to the next check');
  assert.doesNotMatch(r.stderr, /INPUT_WINDOW_HOURS/);
  r = cli([], { INPUT_REPO: 'CoalMine', INPUT_TAG: 'v3.17.3', INPUT_WINDOW_HOURS: '0' });
  assert.doesNotMatch(r.stderr, /INPUT_WINDOW_HOURS/);
  r = cli([], { INPUT_WINDOW_HOURS: 'not-a-number', GH_TOKEN: 'x' });
  assert.equal(r.status, 1); assert.match(r.stderr, /INPUT_WINDOW_HOURS/);
});

test('the workflow runs on a six-hourly schedule and by hand: only those two triggers, a scheduled run posts the named window, a manual run is a dry run unless post is true, the write permission at the job only, a never-cancel group', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'announce-release.yml'), 'utf8').replace(/\r\n/g, '\n');
  const code = y.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const on = code.match(/^on:\n((?: {2}.*\n|\n)+)/m)[1];
  assert.deepEqual([...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]), ['schedule', 'workflow_dispatch'], 'the only triggers: no push, release or pull_request');
  const crons = [...code.matchAll(/^ {4}- cron: '([^']+)'$/gm)].map((m) => m[1]);
  assert.equal(crons.length, 1, 'one cron');
  assert.match(crons[0], /^\d{1,2} \*\/6 \* \* \*$/, 'six-hourly, at a fixed minute');
  assert.notEqual(crons[0].split(' ')[0], '0', 'not on the hour');
  assert.match(code, /^permissions: \{\}$/m);
  assert.match(code, /^ {4}permissions:\n {6}contents: read\n {6}discussions: write$/m);
  assert.match(code, /^concurrency:\n {2}group: announce-release\n {2}cancel-in-progress: false$/m);
  assert.match(code, /post:\n(?: {8}.*\n)*? {8}default: false/, 'a manual run still defaults to a dry run');
  assert.match(code, /^ {10}INPUT_POST: \$\{\{ github\.event_name == 'schedule' && 'true' \|\| inputs\.post \}\}$/m, 'a scheduled run posts; a manual run follows its input');
  assert.match(code, /^ {10}INPUT_WINDOW_HOURS: \$\{\{ github\.event_name == 'schedule' && '30' \|\| inputs\.window_hours \}\}$/m, 'the scheduled window: see the arithmetic test');
  assert.match(code, /GH_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/, 'the workflow token, no new credential');
  assert.match(code, /INPUT_REPO: \$\{\{ inputs\.repo \}\}/, 'inputs reach the script through env, never interpolated into run:');
  assert.match(code, /INPUT_TITLE: \$\{\{ inputs\.title \}\}/, 'a manual post may carry the room\'s re-composed title, through env');
  assert.match(code, /^ {6}title:\n(?: {8}.*\n)*? {8}default: ''/m, 'the title input defaults to empty');
  assert.doesNotMatch(code, /run:[^\n]*\$\{\{/, 'no expression inside a run: line');
});

test('sweep: a pre-release (a launch-form Release) is not announced by the sweep; a stable one is. A named repo and tag still posts a pre-release by hand', async () => {
  const rel = (tag, extra = {}) => ({ tag_name: tag, name: tag + ' - s', body: 'b', html_url: 'https://x/' + tag, draft: false, published_at: hoursAgo(2), ...extra });
  const repos = { A: { name: 'A', private: false, html_url: 'https://x/A', releases: [rel('v1.0.0'), rel('v1.1.0-beta.1', { prerelease: true })] } };
  const gh = fakeGithub({ repos });
  const r = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 12, post: true, repo: '', tag: '' });
  assert.deepEqual(r, { posted: 1, 'would-post': 0, already: 0, failed: 0, held: 0 });
  assert.deepEqual(gh.st.discussions.map((d) => d.title), ['A v1.0.0 - s']);
  const by = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 12, post: true, repo: 'A', tag: 'v1.1.0-beta.1' });
  assert.deepEqual(by, { posted: 1 });
});

test('a scheduled run with nothing new posts nothing and says so', async () => {
  const gh = fakeGithub({ repos: { A: { name: 'A', private: false, html_url: 'https://x/A', releases: [{ tag_name: 'v1.0.0', name: 'v1.0.0 - s', body: 'b', html_url: 'https://x/v1', draft: false, published_at: hoursAgo(100) }] } } });
  const logs = []; const r = await run({ token: TOKEN, fetchImpl: gh.f, log: (l) => logs.push(l), now: NOW, windowHours: 12, post: true, repo: '', tag: '' });
  assert.deepEqual(r, { posted: 0, 'would-post': 0, already: 0, failed: 0, held: 0 }); assert.equal(gh.st.creates, 0);
  assert.match(logs.join('\n'), /sweep: 0 Release\(s\) published in the last 12 hours/);
});

// UMB-433 (the owner on org discussion #23, verbatim: "if it really overflows, re-compose it, never leave the text off"): a mirrored title
// that fits GitHub's 200-character ceiling posts WHOLE; a real overflow is never cut by the machine and never posted bare, it is HELD and
// named, and a manual run with the room's re-composed title posts it. (GitHub stored a 211-character title as 199: n = 1, discussion #23.)
const longRelease = (summaryLen) => ({ tag_name: 'v2.7.0', name: 'v2.7.0 - ' + 'word '.repeat(Math.ceil(summaryLen / 5)).slice(0, summaryLen).trimEnd(), body: 'The summary line.\n\n### Added\n- x', html_url: 'https://github.com/TheColliery/CoalBoard/releases/tag/v2.7.0' });
const repoUrl = 'https://github.com/TheColliery/CoalBoard';

test('buildAnnouncement: a title over the band that still fits the 200 ceiling posts WHOLE, summary and all -- RED while it fell back to the bare "<Repo> vX.Y.Z"', () => {
  for (const n of [76, 120, 150]) {
    const rel = longRelease(n);
    const a = buildAnnouncement('CoalBoard', rel, repoUrl);
    assert.equal(a.title, 'CoalBoard ' + rel.name, 'summary ' + n);
    assert.ok(a.title.length <= 200);
  }
  // the boundary: the mirrored title of exactly 200 characters posts, 201 is held
  const at = (total) => ({ ...longRelease(1), name: 'v2.7.0 - ' + 'a'.repeat(total - 'CoalBoard '.length - 'v2.7.0 - '.length) });
  assert.equal(buildAnnouncement('CoalBoard', at(200), repoUrl).title.length, 200);
  assert.throws(() => buildAnnouncement('CoalBoard', at(201), repoUrl), HeldPost);
});

test('buildAnnouncement: a real overflow (CoalBoard v2.7.0, a 201-character name, 211 mirrored) is HELD, never cut and never posted bare; the message names the way out', () => {
  const rel = longRelease(192); assert.equal(rel.name.length, 201);
  assert.throws(() => buildAnnouncement('CoalBoard', rel, repoUrl), (e) => e instanceof HeldPost && /release-title-cap: the announcement title "CoalBoard v2\.7\.0 - word/.test(e.message) && /Re-compose/.test(e.message));
});

test('buildAnnouncement: a title handed in by hand (the room\'s re-composition) is used as written, after checks: not empty, not over 200, no control characters', () => {
  const rel = longRelease(192);
  const a = buildAnnouncement('CoalBoard', rel, repoUrl, 'CoalBoard v2.7.0 - the data lens reads the target\'s alerts');
  assert.equal(a.title, 'CoalBoard v2.7.0 - the data lens reads the target\'s alerts');
  assert.ok(a.body.startsWith('The summary line.'), 'the body is still the Release as published');
  for (const bad of ['', '   ', 'x'.repeat(201), 'two\nlines', 'tab\there']) assert.throws(() => buildAnnouncement('CoalBoard', rel, repoUrl, bad), /title/, JSON.stringify(bad).slice(0, 30));
});

test('a held Release is NOT posted: the run names it, counts it, creates nothing, and does not read as success -- RED before UMB-433', async () => {
  const gh = fakeGithub({ repos: { CoalBoard: { name: 'CoalBoard', private: false, html_url: repoUrl, releases: [{ ...longRelease(192), draft: false, published_at: hoursAgo(3) }] } } });
  const { r, logs } = await go(gh, { repo: 'CoalBoard', tag: 'v2.7.0', post: true });
  assert.deepEqual(r, { held: 1 }); assert.equal(gh.st.creates, 0);
  assert.match(logs.join('\n'), /HELD CoalBoard v2\.7\.0: release-title-cap/);
  assert.match(logs.join('\n'), /repo=CoalBoard, tag=v2\.7\.0, post=true and title=/, 'it says how to post it once re-composed');
});

test('a sweep that holds one Release still posts the others, counts the held one, and writes the held one into the run summary file', async () => {
  const rel = (tag, name, h) => ({ tag_name: tag, name, body: 'b', html_url: 'https://x/' + tag, draft: false, published_at: hoursAgo(h) });
  const summaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-summary-'));
  MADE.push(summaryDir);
  const summaryFile = path.join(summaryDir, 'summary.md');
  const gh = fakeGithub({ repos: { A: { name: 'A', private: false, html_url: 'https://x/A', releases: [rel('v1.0.0', 'v1.0.0 - ok', 4), rel('v1.1.0', 'v1.1.0 - ' + 'x'.repeat(200), 2)] } } });
  const r = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 24, post: true, repo: '', tag: '', summaryFile });
  assert.deepEqual(r, { posted: 1, 'would-post': 0, already: 0, failed: 0, held: 1 });
  const s = fs.readFileSync(summaryFile, 'utf8');
  assert.match(s, /Held, not posted/); assert.match(s, /A v1\.1\.0/); assert.match(s, /release-title-cap/);
  assert.doesNotMatch(s, /A v1\.0\.0/, 'the posted one is not listed as held');
  fs.rmSync(path.dirname(summaryFile), { recursive: true, force: true });
});

test('a post of the held Release with the room\'s title posts it whole, reads back equal, and the title is the one handed in', async () => {
  const gh = fakeGithub({ repos: { CoalBoard: { name: 'CoalBoard', private: false, html_url: repoUrl, releases: [{ ...longRelease(192), draft: false, published_at: hoursAgo(400) }] } } });
  const { r } = await go(gh, { repo: 'CoalBoard', tag: 'v2.7.0', post: true, title: 'CoalBoard v2.7.0 - the data lens reads live advisories' });
  assert.deepEqual(r, { posted: 1 });
  assert.equal(gh.st.discussions[0].title, 'CoalBoard v2.7.0 - the data lens reads live advisories');
});

test('a title is only taken with a repo and a tag (one named Release), never for a sweep', async () => {
  await assert.rejects(go(fakeGithub(), { title: 'a title', post: false }), /a title needs a repo and a tag/);
});

// A-7 (pass 14) and A-1 (pass 15): GitHub drops scheduled runs under load and runs the rest late. The marker only prevents a DOUBLE post; it
// cannot rescue a Release the window never reached. So the scheduled window covers two dropped slots plus the LARGEST delay measured so far,
// plus headroom. The delay is ONE named constant (MEASURED_MAX_DELAY_HOURS, in the library, cited by the workflow comment) and THIS test
// carries the measured runs; a later wider delay changes that one number and one list here.
const WORKFLOW = () => fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'announce-release.yml'), 'utf8').replace(/\r\n/g, '\n');
// Every scheduled run read at the API (/actions/workflows/announce-release.yml/runs): the slot it was due at and when GitHub created it.
const MEASURED_RUNS = [
  { run: '37155964643', slot: '2026-10-03T18:37:00Z', created: '2026-10-03T21:41:03Z' },
  { run: '37182179241', slot: '2026-10-04T00:37:00Z', created: '2026-10-04T06:13:29Z' },
];
const delayHours = (r) => (Date.parse(r.created) - Date.parse(r.slot)) / 3600000;

test('the measured scheduled runs fit under the one named delay constant (n = 2: 3.07 h and 5.61 h) -- RED while the constant was 3', () => {
  assert.equal(MEASURED_RUNS.length >= 2, true);
  const worst = Math.max(...MEASURED_RUNS.map(delayHours));
  assert.ok(worst > 5.6 && worst < 5.7, 'the largest measured delay: ' + worst);
  assert.ok(MEASURED_MAX_DELAY_HOURS >= worst, 'MEASURED_MAX_DELAY_HOURS ' + MEASURED_MAX_DELAY_HOURS + ' must be at least the largest measured delay ' + worst);
  assert.ok(MEASURED_MAX_DELAY_HOURS <= worst + 0.5, 'and be the measurement, not a guess');
});

test('the scheduled window covers two dropped slots plus the largest measured delay plus headroom; the workflow carries that number and its comment cites the constant -- RED while it was 24', () => {
  const code = WORKFLOW().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const step = Number(code.match(/- cron: '\d+ \*\/(\d+) \* \* \*'/)[1]);
  assert.equal(step, SCHEDULE_PERIOD_HOURS, 'the cron period is the one the window is sized for');
  const window = Number(code.match(/INPUT_WINDOW_HOURS: \$\{\{ github\.event_name == 'schedule' && '(\d+)' \|\|/)[1]);
  const need = (SCHEDULE_DROPPED_SLOTS + 1) * step + MEASURED_MAX_DELAY_HOURS + SCHEDULE_HEADROOM_HOURS;
  assert.equal(SCHEDULE_WINDOW_HOURS, Math.ceil(need), 'the library constant is the arithmetic');
  assert.equal(window, SCHEDULE_WINDOW_HOURS, 'the workflow carries the library constant');
  assert.ok(window - (SCHEDULE_DROPPED_SLOTS + 1) * step - Math.max(...MEASURED_RUNS.map(delayHours)) >= SCHEDULE_HEADROOM_HOURS, 'headroom of at least one period beyond the worst measured delay');
  assert.ok(window <= need + 1, 'and stay a window, not a backlog: ' + window + ' h');
  const comments = WORKFLOW().split('\n').filter((l) => /^\s*#/.test(l)).join('\n');
  assert.match(comments, /MEASURED_MAX_DELAY_HOURS/, 'the workflow comment cites the named constant');
});

test('a Release older than the old 24-hour window but inside the 30-hour one is announced once by the scheduled path; a second run posts nothing', async () => {
  const rel = (tag, h) => ({ tag_name: tag, name: tag + ' - s', body: 'b', html_url: 'https://x/' + tag, draft: false, published_at: hoursAgo(h) });
  const gh = fakeGithub({ repos: { A: { name: 'A', private: false, html_url: 'https://x/A', releases: [rel('v1.0.0', 28), rel('v1.1.0', 40)] } } });
  const old = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 24, post: true, repo: '', tag: '' });
  assert.deepEqual(old, { posted: 0, 'would-post': 0, already: 0, failed: 0, held: 0 }, 'the old window never reaches a Release 28 hours old');
  const first = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: SCHEDULE_WINDOW_HOURS, post: true, repo: '', tag: '' });
  assert.deepEqual(first, { posted: 1, 'would-post': 0, already: 0, failed: 0, held: 0 }, 'inside the window it is announced; the 40-hour one is past it');
  const second = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: SCHEDULE_WINDOW_HOURS, post: true, repo: '', tag: '' });
  assert.deepEqual(second, { posted: 0, 'would-post': 0, already: 1, failed: 0, held: 0 }, 'the marker keeps it to one post');
  assert.equal(gh.st.creates, 1);
});

// A-4 (pass 15): the clock fix is proven by the suite, not by the calendar. With NOW far in the past, a sweep that is handed its clock finds
// the Release; the SAME sweep reading the real clock finds nothing, so a run() or sweep() that drops \`now\` fails the first of these tests on
// any day.
test('the sweep uses the clock it is handed: with a far-past NOW a Release is found, and the real clock finds none -- A-4', async () => {
  const gh = fakeGithub({ repos: { A: { name: 'A', private: false, html_url: 'https://x/A', releases: [{ tag_name: 'v1.0.0', name: 'v1.0.0 - s', body: 'b', html_url: 'https://x/v1', draft: false, published_at: hoursAgo(2) }] } } });
  const logs = [];
  const handed = await run({ token: TOKEN, fetchImpl: gh.f, log: (l) => logs.push(l), now: NOW, windowHours: 12, post: false, repo: '', tag: '' });
  assert.deepEqual(handed, { posted: 0, 'would-post': 1, already: 0, failed: 0, held: 0 });
  const real = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, windowHours: 12, post: false, repo: '', tag: '' });
  assert.deepEqual(real, { posted: 0, 'would-post': 0, already: 0, failed: 0, held: 0 }, 'the real clock is far past NOW: no window reaches the Release');
});

// A-3 (pass 14): the comment must say what the code does: the Release body is posted as published.
test('the title comment says what the code does: the Release body is posted as published; a mirrored title that fits posts whole -- RED while it described a bare fallback', () => {
  const src = fs.readFileSync(path.join(SCRIPTS, 'lib', 'announce-release.mjs'), 'utf8');
  assert.doesNotMatch(src, /posts as "<Repo> vX\.Y\.Z"/);
  assert.match(src, /the Release body is posted as published/i);
});

test('CLI: INPUT_TITLE without a repo and a tag is refused before any network call, and the usage names the title', () => {
  const r = cli([], { INPUT_TITLE: 'a title', GH_TOKEN: 'x' });
  assert.equal(r.status, 1); assert.match(r.stderr, /a title needs a repo and a tag/);
  assert.match(cli(['-h'], {}).stdout, /INPUT_TITLE/);
});

test('exitCodeFor: a held Release or a failed post makes the run exit 1 so it goes red; a clean run, a dry run and a nothing-new sweep exit 0 -- RED before UMB-433', () => {
  assert.equal(exitCodeFor({ posted: 1, 'would-post': 0, already: 0, failed: 0, held: 0 }), 0);
  assert.equal(exitCodeFor({ posted: 0, 'would-post': 3, already: 1, failed: 0, held: 0 }), 0);
  assert.equal(exitCodeFor({ posted: 0, 'would-post': 0, already: 0, failed: 0, held: 0 }), 0);
  assert.equal(exitCodeFor({ posted: 2, 'would-post': 0, already: 0, failed: 0, held: 1 }), 1);
  assert.equal(exitCodeFor({ posted: 0, 'would-post': 0, already: 0, failed: 1, held: 0 }), 1);
  assert.equal(exitCodeFor({ held: 1 }), 1);
});

// Found by the live dry run at the 30-hour window: CoalBoard v2.7.0 (discussion #23, re-titled by hand) came back HELD, because the title check ran
// BEFORE the marker lookup. An already-announced Release must read "already announced" whatever its title, or the scheduled run would go red every
// six hours while it sits in the window.
test('an overflowing Release that is already announced reads "already announced", never HELD, and the run does not go red -- RED while the title check came first', async () => {
  const gh = fakeGithub({ repos: { CoalBoard: { name: 'CoalBoard', private: false, html_url: repoUrl, releases: [{ ...longRelease(192), draft: false, published_at: hoursAgo(3) }] } } });
  const first = await go(gh, { repo: 'CoalBoard', tag: 'v2.7.0', post: true, title: 'CoalBoard v2.7.0 - the data lens reads live advisories' });
  assert.deepEqual(first.r, { posted: 1 });
  const sweep = await run({ token: TOKEN, fetchImpl: gh.f, log: () => {}, now: NOW, windowHours: 24, post: true, repo: '', tag: '' });
  assert.deepEqual(sweep, { posted: 0, 'would-post': 0, already: 1, failed: 0, held: 0 });
  assert.equal(exitCodeFor(sweep), 0);
});

// UMB3-193 round 2 (2026-11-09): a multi-package repository tags `<pkg>-vX.Y.Z` (RELEASE-PATTERN.md, "The multi-package form"); the announcer accepts the tag and
// mirrors its title whole, "<Repo> <pkg> vX.Y.Z - <summary>".
test('checkTag accepts a multi-package tag <pkg>-vX.Y.Z and its -label form, refuses a package name outside the grammar, and the announcement title opens with the package -- RED before UMB3-193 round 2', () => {
  assert.equal(checkTag('py-v0.0.1'), 'py-v0.0.1'); assert.equal(checkTag('npm-v0.0.2-beta.1'), 'npm-v0.0.2-beta.1');
  for (const bad of ['Py-v0.0.1', 'my_pkg-v1.0.0', 'my-pkg-v1.0.0', 'py-v0.0.1.dev1', 'py-0.0.1']) assert.throws(() => checkTag(bad), /not a vX\.Y\.Z tag/, bad);
  const rel = { tag_name: 'py-v0.0.1', name: 'py v0.0.1 - the Python package publishes its first client', body: 'x', html_url: 'https://github.com/TheColliery/Kolwen/releases/tag/py-v0.0.1' };
  assert.equal(buildAnnouncement('Kolwen', rel, 'https://github.com/TheColliery/Kolwen').title, 'Kolwen py v0.0.1 - the Python package publishes its first client');
  assert.ok(buildAnnouncement('Kolwen', rel, 'u').body.endsWith(marker('Kolwen', 'py-v0.0.1')));
});

// ---- 2026-11-16l, UMB3-202: the forge announces CoalWorks and org repositories only; Kolwen's two name-reservation releases reached the Announcements (#165, #166) ---------------------------------
const rel = (tag, h = 1) => ({ tag_name: tag, name: tag + ' - a change', body: 'Notes.', draft: false, prerelease: false, published_at: hoursAgo(h), html_url: 'https://github.com/TheColliery/x/releases/tag/' + tag });
const zoned = () => ({
  CoalMine: { name: 'CoalMine', html_url: 'https://github.com/TheColliery/CoalMine', private: false, zone: 'CoalWorks', releases: [rel('v1.0.0')] },
  OrgTool: { name: 'OrgTool', html_url: 'https://github.com/TheColliery/OrgTool', private: false, zone: 'org', releases: [rel('v2.0.0')] },
  Kolwen: { name: 'Kolwen', html_url: 'https://github.com/TheColliery/Kolwen', private: false, zone: 'LLMWorks', releases: [rel('v0.0.2')] },
  Bare: { name: 'Bare', html_url: 'https://github.com/TheColliery/Bare', private: false, zone: null, releases: [rel('v0.1.0')] },
});
test('sweep: a repository whose zone is not CoalWorks or org is skipped and NAMED, never announced, and its Releases are not even listed -- RED before UMB3-202', async () => {
  const gh = fakeGithub({ repos: zoned() });
  const zoneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-zone-'));
  MADE.push(zoneDir);
  const summary = path.join(zoneDir, 'summary.md');
  try {
    const { r, logs } = await go(gh, { post: true, now: NOW, summaryFile: summary });
    assert.equal(r.posted, 2, 'CoalMine (CoalWorks) and OrgTool (org) are announced');
    assert.equal(r.skipped, 2, 'Kolwen (LLMWorks) and Bare (no zone) are skipped');
    assert.equal(r.failed, 0);
    assert.ok(logs.some((l) => /SKIPPED Kolwen: .*"LLMWorks"/.test(l)), 'the zone it has is named');
    assert.ok(logs.some((l) => /SKIPPED Bare: .*unset/.test(l)));
    assert.ok(!gh.st.calls.some((c) => c.includes('/repos/TheColliery/Kolwen/releases')), 'a skipped repository is not read for Releases');
    assert.ok(!gh.st.discussions.some((d) => d.body.includes('TheColliery/Kolwen@')), 'no Kolwen marker was posted');
    const text = fs.readFileSync(summary, 'utf8');
    assert.match(text, /Skipped, not announced/);
    assert.match(text, /\*\*Kolwen\*\*: zone "LLMWorks"/);
    assert.equal(exitCodeFor(r), 0, 'a skip is not a failure');
  } finally { fs.rmSync(path.dirname(summary), { recursive: true, force: true }); }
});
test('a manual run with a repo and a tag refuses a repository of another zone, and still posts one of CoalWorks -- RED before UMB3-202', async () => {
  const gh = fakeGithub({ repos: zoned() });
  await assert.rejects(() => go(gh, { repo: 'Kolwen', tag: 'v0.0.2', post: true, now: NOW }), /zone "LLMWorks".*only CoalWorks and org/);
  await assert.rejects(() => go(gh, { repo: 'Bare', tag: 'v0.1.0', post: true, now: NOW }), /zone unset/);
  assert.equal(gh.st.creates, 0);
  const { r } = await go(gh, { repo: 'CoalMine', tag: 'v1.0.0', post: true, now: NOW });
  assert.deepEqual(r, { posted: 1 });
});
test('sweep: a zone that cannot be read is a counted failure naming the repository and the run goes red; nothing of it is posted, the others still are', async () => {
  const repos = zoned();
  repos.Kolwen.propsStatus = 500;
  const gh = fakeGithub({ repos });
  const { r, logs } = await go(gh, { post: true, now: NOW });
  assert.equal(r.failed, 1);
  assert.equal(r.posted, 2);
  assert.ok(logs.some((l) => /FAIL Kolwen: its zone could not be read/.test(l)));
  assert.equal(exitCodeFor(r), 1);
});

test('the Release is read after the search for its marker, so one that is withdrawn or turns into a pre-release before that read is not announced by the sweep', async () => {
  for (const [how, change, said] of [['withdrawn', (r) => { r.releases = []; }, /answered 404/], ['a pre-release now', (r) => { r.releases[0].prerelease = true; }, /is a pre-release now/]]) {
    const A = { name: 'A', private: false, html_url: 'https://x/A', releases: [relOf('v1.0.0', 2)] }, gh = fakeGithub({ repos: { A } }), f = gh.f;
    gh.f = async (url, init) => { const r = await f(url, init); if (String(init.body ?? '').includes('discussions(first')) change(A); return r; };
    const { r, logs } = await go(gh, { post: true, now: NOW }); assert.equal(gh.st.creates, 0, how); assert.equal(r.failed, 1, how); assert.match(logs.join('\n'), said);
  }
});
