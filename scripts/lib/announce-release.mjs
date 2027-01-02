// announce-release: mirror a published GitHub Release of a TheColliery repository into the organisation's Announcements discussions.
//
// WHY THIS SHAPE (UMB-344, verified against GitHub's docs 2026-10-03): the Releases REST parameter discussion_category_name opens its
// discussion "in the repository" the Release lives in, and the organisation's discussions live in the source repository (.github), so
// that parameter cannot post to the org page. A workflow in .github can: the GraphQL createDiscussion mutation (the live schema has no
// REST create and no category mutation) takes the repository id and the category id, and the workflow token needs
// "discussions: write" (workflow-syntax permissions list). Announcement-format categories accept new discussions only from people with
// maintain or admin permission, which the workflow's own token holds on its own repository. No new credential.
//
// WHAT IT POSTS: a machine mirror of a Release that is ALREADY published (never a draft, never a private repository). Nothing is
// hand-written here; a hand post is outward content under the owner's word. The post is idempotent: a marker comment at the end of the
// body names the Release, and a Release whose marker is already in a recent Announcements discussion is not posted again.
//
// WHICH REPOSITORIES (UMB3-202, the owner's ruling of 2026-11-10, "ตามแนะนำ"): the forge's Announcements are the forge's. The two-domains ruling of 2026-09-22 (kolwen.com is the commercial hub,
// thecolliery.org the open-source forge; cross-links yes, a shared surface never) means a Kolwen release is no news for the people who follow the Coal* tools. So a repository is announced only when its
// custom property `zone` is one of ANNOUNCED_ZONES, read at GET /repos/{owner}/{repo}/properties/values: never a repository name written into the code, so a new repository of a listed zone is announced
// with no edit here. A repository of any other zone, a zone that is unset and a zone that cannot be read are NOT announced; the sweep skips the first two by name in its log and run summary and counts
// the third as a failure, and a manual run with a repo and a tag refuses the same way.
//
// Zero dependencies: node builtins and the global fetch. Every call carries a timeout; the create is never retried (a timeout does not
// prove the post did not land, and a second create would double-post).
import fs from 'node:fs';
import { getAllPages, pageNote } from './paginate.mjs';
import { MIRROR_TITLE_CAP, mirroredTitle, mirroredTitleOverflow } from '../../templates/overlay-coal-skill/scripts/lib/release-shape.mjs';

export const ORG = 'TheColliery';
export const SOURCE_REPO = '.github';
export const API = 'https://api.github.com';
export const BODY_CAP = 60000; // GitHub's discussion body limit is 65,536; leave room for the footer
export const TITLE_CAP = MIRROR_TITLE_CAP; // GitHub's ceiling is a hard 200 (it stored a 211-character title as 199, n = 1): a title is never cut to fit

// THE SCHEDULE'S WINDOW (pass 14 A-7, pass 15 A-1). GitHub drops scheduled runs under load and runs the rest late; the marker only prevents a
// double post, it cannot rescue a Release the window never reached. So the window covers two dropped slots plus the LARGEST delay measured so
// far, plus headroom: (2 + 1) x 6 + 5.7 + 6 = 29.7, 30 hours. The delay is ONE number: the second scheduled run came 5 h 36 min late (run
// 37182179241, n = 2; the first was 3 h 04 min), rounded up to 5.7. A later wider delay changes this constant, the workflow's '30' and the list of
// measured runs in announce-release.test.mjs, and nothing else (a test holds all three together).
export const SCHEDULE_PERIOD_HOURS = 6;
export const SCHEDULE_DROPPED_SLOTS = 2;
export const MEASURED_MAX_DELAY_HOURS = 5.7;
export const SCHEDULE_HEADROOM_HOURS = 6;
export const SCHEDULE_WINDOW_HOURS = Math.ceil((SCHEDULE_DROPPED_SLOTS + 1) * SCHEDULE_PERIOD_HOURS + MEASURED_MAX_DELAY_HOURS + SCHEDULE_HEADROOM_HOURS);
export const ANNOUNCED_ZONES = ['CoalWorks', 'org']; // the Coal* skill suite and the cross-zone surfaces; LLMWorks (Kolwen, Bankfire, ...) and Articles are other surfaces
export const SCAN_PAGES = 5; // 250 discussions back when looking for an existing marker

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// A bare vX.Y.Z, or `<pkg>-vX.Y.Z` in a multi-package repository (RELEASE-PATTERN.md "The multi-package form", UMB3-193), each with an optional pre-release label.
const TAG_RE = /^(?:[a-z][a-z0-9]*-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CALL_TIMEOUT_MS = 30000;

export const marker = (repo, tag) => `<!-- release-announcement: ${ORG}/${repo}@${tag} -->`;

export function checkRepo(repo) {
  if (typeof repo !== 'string' || !REPO_RE.test(repo) || repo.length > 100) throw new Error(`repo ${JSON.stringify(repo)} is not a repository name (letters, digits, dot, dash, underscore)`);
  return repo;
}
export function checkTag(tag) {
  if (typeof tag !== 'string' || !TAG_RE.test(tag) || tag.length > 100) throw new Error(`tag ${JSON.stringify(tag)} is not a vX.Y.Z tag (or <pkg>-vX.Y.Z in a multi-package repository)`);
  return tag;
}

// A Release body that quotes @someone would notify them from the discussion. Outside code spans, a mention is wrapped in backticks
// (it stays readable and pings nobody). Code spans and fences are left as they are.
export function neutralizeMentions(text) {
  return String(text).split(/(`+[^`]*`+)/).map((part, i) => (i % 2 === 1 ? part
    : part.replace(/(^|[^\w@`/])@([A-Za-z0-9][A-Za-z0-9-]*(?:\/[A-Za-z0-9_-]+)?)/g, '$1`@$2`'))).join('');
}

// A post the machine will not make: the mirrored title overflows GitHub's ceiling (UMB-433). It is never cut and never posted bare; the
// room's DRAFTER re-composes the summary (release-notes.mjs --check fails it before the tag), and a manual run posts it with that title.
export class HeldPost extends Error {}

// The zone of a repository: its custom property `zone`, or null when it carries none. One read per repository per client; a read that fails throws, and the caller decides (never a guess).
const zoneReads = new WeakMap();
export async function zoneOf(api, repo) {
  let reads = zoneReads.get(api);
  if (!reads) { reads = new Map(); zoneReads.set(api, reads); }
  if (!reads.has(repo)) {
    const props = await api.rest(`/repos/${ORG}/${repo}/properties/values`);
    const z = Array.isArray(props) ? props.find((p) => p && p.property_name === 'zone') : null;
    reads.set(repo, z && typeof z.value === 'string' && z.value ? z.value : null);
  }
  return reads.get(repo);
}
const notAnnounced = (repo, zone) => `${ORG}/${repo} has zone ${zone ? JSON.stringify(zone) : 'unset'}, and only ${ANNOUNCED_ZONES.join(' and ')} are announced: another zone's releases are not the forge's news (UMB3-202)`;

// A title handed in for a manual post (INPUT_TITLE): the room's re-composition, used as written after three checks.
function checkHandedTitle(title) {
  const s = String(title).trim();
  if (!s) throw new Error('the title handed in is empty');
  if (s.length > TITLE_CAP) throw new Error(`the title handed in is ${s.length} characters, over GitHub's ${TITLE_CAP}-character title ceiling`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Error('the title handed in carries a control character or a line break');
  return s;
}

export function buildAnnouncement(repo, release, repoUrl, handedTitle = '') {
  const tag = checkTag(release.tag_name);
  // A mirrored title that fits the ceiling posts WHOLE, summary and all. One that does not is held (HeldPost), never cut and never posted as
  // the bare "<Repo> vX.Y.Z"; a title handed in by hand replaces it. The Release body is posted as published (its first line is the summary
  // when the Release followed the canon, and nothing here re-derives it).
  let title;
  if (handedTitle) title = checkHandedTitle(handedTitle);
  else {
    const overflow = mirroredTitleOverflow(repo, tag, release.name);
    if (overflow) throw new HeldPost(overflow);
    title = mirroredTitle(repo, tag, release.name);
  }
  let notes = neutralizeMentions((release.body || '').replace(/\r\n/g, '\n').trim());
  if (notes.length > BODY_CAP) notes = notes.slice(0, notes.lastIndexOf('\n', BODY_CAP) > 0 ? notes.lastIndexOf('\n', BODY_CAP) : BODY_CAP).trimEnd() + '\n\n(Truncated here; the full notes are on the Release page below.)';
  if (!notes) notes = `${repo} ${tag} is published.`;
  const body = `${notes}\n\n---\n\n[Release page](${release.html_url}) · [${repo}](${repoUrl})\n\n${marker(repo, tag)}`;
  return { title, body };
}

// `ctx` = { token, fetchImpl?, log? }. The token is read by the caller from the environment and never printed.
function client(ctx) {
  const f = ctx.fetchImpl || fetch;
  const headers = { Authorization: `Bearer ${ctx.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'thecolliery-announce-release', 'X-GitHub-Api-Version': '2022-11-28' };
  const rest = async (p) => {
    const res = await f(API + p, { headers, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GET ${p} answered ${res.status}`);
    return res.json();
  };
  const gql = async (query, variables) => {
    const res = await f(`${API}/graphql`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GraphQL answered ${res.status}`);
    const j = await res.json();
    if (j.errors && j.errors.length) throw new Error(`GraphQL: ${j.errors.map((e) => e.message).join('; ')}`);
    return j.data;
  };
  return { rest, gql };
}

const Q_TARGET = 'query($o:String!,$n:String!){repository(owner:$o,name:$n){id hasDiscussionsEnabled discussionCategories(first:25){nodes{id name slug}}}}';
const Q_SCAN = 'query($o:String!,$n:String!,$c:ID!,$a:String){repository(owner:$o,name:$n){discussions(first:50,categoryId:$c,after:$a,orderBy:{field:CREATED_AT,direction:DESC}){nodes{url body}pageInfo{hasNextPage endCursor}}}}';
const M_CREATE = 'mutation($r:ID!,$c:ID!,$t:String!,$b:String!){createDiscussion(input:{repositoryId:$r,categoryId:$c,title:$t,body:$b}){discussion{id url}}}';
const Q_NODE = 'query($i:ID!){node(id:$i){... on Discussion{url title body}}}';

export async function findTarget(api) {
  const d = await api.gql(Q_TARGET, { o: ORG, n: SOURCE_REPO });
  const repo = d && d.repository;
  if (!repo) throw new Error(`${ORG}/${SOURCE_REPO} is not readable`);
  if (!repo.hasDiscussionsEnabled) throw new Error(`${ORG}/${SOURCE_REPO} has Discussions switched off`);
  const cat = repo.discussionCategories.nodes.find((c) => c.slug === 'announcements');
  if (!cat) throw new Error('the source repository has no Announcements category (slug "announcements")');
  return { repositoryId: repo.id, categoryId: cat.id };
}

export async function findExisting(api, target, mk) {
  let after = null;
  for (let page = 0; page < SCAN_PAGES; page++) {
    const d = await api.gql(Q_SCAN, { o: ORG, n: SOURCE_REPO, c: target.categoryId, a: after });
    const ds = d.repository.discussions;
    const hit = ds.nodes.find((n) => typeof n.body === 'string' && n.body.includes(mk));
    if (hit) return hit.url;
    if (!ds.pageInfo.hasNextPage) return null;
    after = ds.pageInfo.endCursor;
  }
  return null;
}

// One Release: 'posted' | 'would-post' | 'already' | 'held'. `post` false = print what would be posted and stop. `stable` true (the sweep) = a pre-release is refused.
export async function announceOne(api, target, repo, tag, { post, log, title: handedTitle = '', held = [], stable = false }) {
  checkRepo(repo); checkTag(tag);
  const meta = await api.rest(`/repos/${ORG}/${repo}`);
  if (meta.private) throw new Error(`${ORG}/${repo} is private: a private repository is never announced`);
  const zone = await zoneOf(api, repo);
  if (!ANNOUNCED_ZONES.includes(zone)) throw new Error(notAnnounced(repo, zone));
  // The marker lookup comes FIRST: a Release already announced (whatever its title, a hand-re-composed one included) is never held again.
  const existing = await findExisting(api, target, marker(repo, tag));
  if (existing) { log(`already announced: ${repo} ${tag} -> ${existing}`); return 'already'; }
  // the Release itself is read LAST, right before the post: what is posted is what stands published now
  const release = await api.rest(`/repos/${ORG}/${repo}/releases/tags/${tag}`);
  if (release.draft) throw new Error(`${repo} ${tag} is a draft: only a published Release is announced`);
  if (stable && release.prerelease) throw new Error(`${repo} ${tag} is a pre-release now: a pre-release is announced by hand, with a repo and a tag`);
  let built;
  try { built = buildAnnouncement(repo, release, meta.html_url, handedTitle); } catch (e) {
    if (!(e instanceof HeldPost)) throw e;
    held.push({ repo, tag, reason: e.message });
    log(`HELD ${repo} ${tag}: ${e.message} Not posted. To post it once the room has re-composed a title, run this workflow by hand with repo=${repo}, tag=${tag}, post=true and title=<the re-composed title>; a manual run is not limited by the sweep window.`);
    return 'held';
  }
  const { title, body } = built;
  if (!post) { log(`DRY RUN, nothing posted. Would open in Announcements: "${title}" (${body.length} characters)`); return 'would-post'; }
  const made = await api.gql(M_CREATE, { r: target.repositoryId, c: target.categoryId, t: title, b: body });
  const url = made.createDiscussion.discussion.url;
  // The API's answer is not the artefact: read the discussion back and compare.
  const back = (await api.gql(Q_NODE, { i: made.createDiscussion.discussion.id })).node;
  if (!back || back.title !== title || back.body.replace(/\r\n/g, '\n') !== body) throw new Error(`posted ${url} but the read-back differs from what was sent (the discussion exists; nothing was deleted)`);
  log(`posted: ${repo} ${tag} -> ${url}`);
  return 'posted';
}

// Pages of a hundred Releases read per repository by the sweep: three hundred, far above any repository of the org; a list still full after them is reported, never read as complete.
const RELEASE_PAGES = 3;

// Sweep: every published Release of every public, non-archived, non-fork repository of the org published within `windowHours`.
export async function sweep(api, target, { post, log, windowHours, now = Date.now(), held = [], skipped = [] }) {
  const repos = await api.rest(`/orgs/${ORG}/repos?type=public&per_page=100`);
  if (!Array.isArray(repos)) throw new Error('the org repository list is not a list');
  if (repos.length >= 100) throw new Error('the org has 100 or more public repositories: the sweep reads one page and refuses to run on a partial list');
  const since = now - windowHours * 3600 * 1000;
  const due = [];
  const unread = [];
  // the Release list is read page by page (three pages of a hundred) so a Release past the first ten is seen; a repository whose list cannot be read whole is one counted failure and the sweep goes on (UMB3-006)
  const get = async (p) => { try { return { status: 200, json: await api.rest(p) }; } catch (e) { const m = /answered (\d+)/.exec(String(e && e.message)); return { status: m ? Number(m[1]) : 0, json: null }; } };
  for (const r of repos.filter((x) => !x.archived && !x.fork && !x.is_template && !x.private).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    let zone;
    try { zone = await zoneOf(api, r.name); } catch (e) { unread.push({ repo: r.name, why: `its zone could not be read (${e.message}); not announced` }); continue; }
    if (!ANNOUNCED_ZONES.includes(zone)) { skipped.push({ repo: r.name, zone }); log(`SKIPPED ${r.name}: its zone is ${zone ? JSON.stringify(zone) : 'unset'}, not one the forge announces (${ANNOUNCED_ZONES.join(', ')})`); continue; }
    const read = await getAllPages(get, `/repos/${ORG}/${r.name}/releases`, (j) => j, RELEASE_PAGES);
    if (read.partial) unread.push({ repo: r.name, why: `could not read the Release list whole (${pageNote(read)})` });
    const list = read.items;
    // A stable Release only: a pre-release (the launch form) is a repo's own announcement and goes by hand, with a repo and a tag.
    for (const rel of list) if (!rel.draft && !rel.prerelease && rel.published_at && Date.parse(rel.published_at) >= since && TAG_RE.test(rel.tag_name)) due.push({ repo: r.name, tag: rel.tag_name, at: Date.parse(rel.published_at) });
  }
  due.sort((a, b) => a.at - b.at);
  log(`sweep: ${due.length} Release(s) published in the last ${windowHours} hours`);
  const counts = { posted: 0, 'would-post': 0, already: 0, failed: 0, held: 0 };
  if (skipped.length) counts.skipped = skipped.length;
  for (const u of unread) { counts.failed++; log(`FAIL ${u.repo}: ${u.why}; the Releases read before it are still announced`); }
  for (const d of due) {
    try { counts[await announceOne(api, target, d.repo, d.tag, { post, log, held, stable: true })]++; } catch (e) { counts.failed++; log(`FAIL ${d.repo} ${d.tag}: ${e.message}`); }
  }
  return counts;
}

// The held posts are written into the run's summary page (GITHUB_STEP_SUMMARY), best effort: the log line is the record that cannot fail.
function writeSummary(file, held, skipped = []) {
  if (!file || !(held.length || skipped.length)) return;
  const lines = [];
  if (skipped.length) {
    lines.push('## Skipped, not announced', '', 'These repositories have a zone the forge does not announce (the custom property `zone`, UMB3-202). Their Releases are not the forge\'s news.', '');
    for (const s of skipped) lines.push(`- **${s.repo}**: zone ${s.zone ? JSON.stringify(s.zone) : 'unset'}`);
    lines.push('');
  }
  if (held.length) lines.push('## Held, not posted', '', 'These Releases were not announced: the mirrored title would overflow GitHub\'s title ceiling. Nothing was cut and nothing was posted bare. The room re-composes the summary; then run this workflow by hand (repo, tag, post=true, title). A manual run is not limited by the sweep window.', '');
  for (const h of held) lines.push(`- **${h.repo} ${h.tag}**: ${h.reason}`);
  try { fs.appendFileSync(file, lines.join('\n') + '\n'); } catch { /* the log line already names it */ }
}

export async function run({ repo, tag, post, windowHours, token, fetchImpl, log = console.log, now, title = '', summaryFile = '' }) {
  if (!token) throw new Error('GH_TOKEN is not set');
  if (title && !(repo && tag)) throw new Error('a title needs a repo and a tag (one named Release), never a sweep');
  if (repo) { checkRepo(repo); checkTag(tag); } // before any network call
  const api = client({ token, fetchImpl });
  const target = await findTarget(api);
  const held = [];
  const skipped = [];
  if (repo) { const outcome = await announceOne(api, target, repo, tag, { post, log, title, held }); writeSummary(summaryFile, held); return { [outcome]: 1 }; }
  if (tag) throw new Error('a tag needs a repo');
  const counts = await sweep(api, target, { post, log, windowHours, now, held, skipped });
  writeSummary(summaryFile, held, skipped);
  return counts;
}

// The exit code of a run: a failed post or a HELD Release is not a success (the run must go red so the held post is seen), a dry run is.
export const exitCodeFor = (counts) => (counts.failed || counts.held ? 1 : 0);
