// The Release mirror (UMB-445): copies the org repositories' Releases from GitHub into an R2 bucket served on a forge hostname, under <repo>/<tag>/<file>.
// IT ONLY ADDS: it deletes no file and writes over none, and what would need either goes to a person by name. The rule and its reasons: README.md.
// GitHub is read with one read key, a Worker secret: without one it refuses a Worker's address (measured 2026-10-04).
// Free plan (Cloudflare docs read 2026-10-05): 50 external subrequests per invocation, so BUDGET stops a run early; R2 calls are none.

export const USER_AGENT = 'TheColliery-release-mirror/1 (+https://thecolliery.org)';
export const BUDGET = 45; // external fetches per run, 5 under the Free plan's 50
const DOWNLOAD_COST = 2; // the redirect to the file's host counts too
export const TOKEN_NAME = 'GITHUB_PUBLIC_READ_TOKEN';
const TOKEN = /^[\x21-\x7e]{1,512}$/; // a value a header can carry: a stray line break would be quoted in an error
const NEWEST = 10; // stable releases of a repository that a daily run brings up to date
const MOST_ROWS = 100; // GitHub's most in one request; only where ten rows do not decide: eight lists of a hundred take the whole 10 ms of CPU of a run (measured 2026-12-30)
export const LOOKS = 20; // releases asked for by name in one comparison
export const MOST_NOTES = 22; // withdrawn releases asked for by name in one daily run, one request for each
const FETCH_TIMEOUT_MS = 15000;
const DAY_MS = 86_400_000;
// An event can come before GitHub's own answers name its release (measured 2026-12-30). A Worker has 30 seconds after its answer.
const WAITS_MS = [2000, 5000, 10000];
const SECOND_LOOK_MS = 17000; // a withdrawal whose folder is empty: a copy at work may still end
const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const API = 'https://api.github.com';
const LAST_RUN = '.mirror/last-run.json';
const TOLD = '.mirror/told.json';
const PLAN = '.mirror/plan.json';
const NO_KEY = `the secret ${TOKEN_NAME} is not set, or is no key: nothing was asked`;
const LINE = 400; // characters of one line of the mail
const NOTES_LINE = 8000; // and of one repository's line of withdrawn releases
const MAIL_LINES = 50; // what does not fit is not marked as told, so the next run's mail names it

export const safeSegment = (s) => typeof s === 'string' && SEGMENT.test(s) && s !== '.' && s !== '..' && !s.includes('..');

// a name for one object key: every segment must be a plain name, never a path
export function assetKey(repo, tag, file) {
  for (const s of [repo, tag, file]) if (!safeSegment(s)) throw new Error('unsafe key segment ' + JSON.stringify(String(s).slice(0, 40)));
  return `${repo}/${tag}/${file}`;
}

// the releases of an API answer, the newest first, without drafts and repeats. `pre`: a pre-release, which is not copied.
// An asset that is not fully uploaded, or whose address is not this repository's own at the API, has url null.
export function parseReleases(list, { org, repo }) {
  if (!Array.isArray(list)) throw new Error('no list of releases');
  const own = `${API}/repos/${org}/${repo}/releases/assets/`.toLowerCase();
  const out = [];
  for (const r of list.filter((x) => x && x.draft !== true && typeof x.tag_name === 'string' && x.tag_name).sort((a, b) => (Date.parse(b.published_at) || 0) - (Date.parse(a.published_at) || 0))) {
    if (out.some((x) => x.tag === r.tag_name)) continue;
    const assets = (Array.isArray(r.assets) ? r.assets : []).map((a) => {
      const url = String(a?.url ?? '');
      const sound = a?.state === 'uploaded' && url.toLowerCase().startsWith(own) && /^\d+$/.test(url.slice(own.length));
      return { name: String(a?.name ?? ''), url: sound ? url : null, digest: /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? '')?.[1] ?? null };
    });
    out.push({ tag: r.tag_name, pre: r.prerelease === true, assets });
  }
  return out;
}

const TYPES = { zip: 'application/zip', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', json: 'application/json', gz: 'application/gzip', tgz: 'application/gzip' };
const typeOf = (name) => TYPES[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream';

// null when sound, else the first fault in words.
export function validateConfig(config) {
  if (!config || typeof config.org !== 'string' || !ORG.test(config.org)) return 'org must be a GitHub organization name';
  if (!Array.isArray(config.repos) || !config.repos.length) return 'repos must be a non-empty list';
  const seen = new Set();
  for (const r of config.repos) {
    if (typeof r !== 'string' || !REPO.test(r) || !safeSegment(r)) return `repo ${JSON.stringify(r)} must be a plain repository name`;
    if (seen.has(r)) return `duplicate repo ${r}`;
    seen.add(r);
  }
  return null;
}

// Only the API gets the key, never the host it names for a file. Neither request follows a redirect by itself.
const askApi = (fetchFn, token, url, accept) => fetchFn(url, { headers: { 'user-agent': USER_AGENT, accept, authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
async function download(fetchFn, token, url) {
  const res = await askApi(fetchFn, token, url, 'application/octet-stream');
  if (res.status < 300 || res.status > 399) return res;
  let to;
  try { to = new URL(res.headers.get('location') ?? ''); } catch { to = null; }
  if (to?.protocol !== 'https:' || !to.hostname.endsWith('.githubusercontent.com')) throw new Error('the API named no file host of GitHub'); // the address is not quoted: it is signed
  return fetchFn(to.href, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

// tag => file => the checksum recorded beside it, under `<repo>/` or `<repo>/<tag>/`
async function heldOf(bucket, prefix) {
  const held = new Map();
  let cursor;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000, include: ['customMetadata'] });
    for (const o of page.objects) {
      const [, tag, ...file] = o.key.split('/');
      if (!held.has(tag)) held.set(tag, new Map());
      held.get(tag).set(file.join('/'), o.customMetadata?.sha256);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return held;
}

// one file: stored only where nothing stands yet and only with GitHub's checksum. `other`: another file came first
async function copyAsset({ bucket, fetchFn, token, key, asset }) {
  const res = await download(fetchFn, token, asset.url);
  if (!res.ok) return { error: `download HTTP ${res.status}` };
  const announced = Number(res.headers.get('content-length'));
  const body = Number.isInteger(announced) && announced > 0 ? res.body : await res.arrayBuffer(); // R2 takes a stream only when its length is known
  let stored;
  try { stored = await bucket.put(key, body, { onlyIf: { etagDoesNotMatch: '*' }, sha256: asset.digest, httpMetadata: { contentType: typeOf(asset.name) }, customMetadata: { sha256: asset.digest } }); } catch { return { error: 'put refused (checksum or length)' }; }
  if (stored) return { copied: true };
  return (await bucket.head(key))?.customMetadata?.sha256 === asset.digest ? {} : { error: 'another run stored another file first: nothing more was added to this release', other: true };
}

// ---- the notes of what was withdrawn, a release's and a file's. None is ever deleted: one that is over gets `lifted`.
// `id` makes no two writings equal, because the store's version (etag) may stand for the text ----
const NOTES = '.mirror/gone/';
const noteKey = (repo, tag, file) => `${NOTES}${repo}/${tag}${file ? '/' + file : ''}.json`;
// the look file: while it stands the daily mail goes
const lookKey = (repo, tag) => `.mirror/look/${repo}${tag ? '/' + tag : ''}.json`;
const standing = (n) => !!n && !n.lifted;
// what every later writing of a note takes along. `look`: its look file was written. `mark`: its release came back, or the file was replaced: no prune
// `saw`: what GitHub last showed by a file's name; something else there is a new act, whatever a person ended before
const bodyOf = ({ since, how, on, asked, mailed, look, mark, saw }) => ({ since, how, on, asked, mailed, look, mark, saw });
const wordsOf = (n) => JSON.stringify({ ...n, id: crypto.randomUUID() });
const keysUnder = async (bucket, prefix, more = {}) => { const all = []; let cursor; do { const page = await bucket.list({ prefix, cursor, limit: 1000, ...more }); all.push(...(more.delimiter ? page.delimitedPrefixes : page.objects.map((o) => o.key))); cursor = page.truncated ? page.cursor : undefined; } while (cursor); return all; };

async function readNotes(bucket, keys) {
  const notes = new Map();
  for (const key of keys) {
    const [repo, tag, ...rest] = key.slice(NOTES.length, -5).split('/'); const file = rest.join('/') || undefined;
    let got; let n = null;
    try { got = await bucket.get(key); if (!got) continue; n = JSON.parse(await got.text()); if (!Number.isFinite(Date.parse(n?.since))) n = null; } catch { n = null; }
    notes.set(key, n ? { ...bodyOf(n), lifted: n.lifted, key, repo, tag, file, etag: got.etag } : { key, repo, tag, file, bad: true, since: '', on: '' }); // one that cannot be read stands, and is not written over
  }
  return notes;
}

// An event's withdrawal, written before the event is answered. false: off the list, and nothing is held under that tag
export async function remember({ bucket, repo, tag, now, listed }) {
  if (!listed && !(await heldOf(bucket, `${repo}/${tag}/`)).size) return false;
  const at = new Date(now).toISOString();
  await bucket.put(noteKey(repo, tag), wordsOf({ since: at, how: 'told', on: at.slice(0, 10) }));
  return true;
}

const names = (files) => files.map((f) => f.name ?? f).join(', ');
const archive = (n) => n.endsWith('.zip') || n === 'SHA256SUMS.txt'; // all of them together
const why = (e) => String(e?.message || e || 'a fault without a word').slice(0, 80); // never empty: an empty text means that all is well
const pruned = (at) => `${at} (archives)`;
const putOff = (key) => `put off: ${key}`;

// `tag`: the release an event told of; `gone`: taken away; `lost`: that could not be written down. No tag: the daily run.
// `said`: what a person must be told of each subject, '' where all is well; `part`: not looked at to its end.
export async function runOnce({ config, bucket, fetchFn, now, token, tag: told, gone = false, lost = false, wait = sleep }) {
  const at = new Date(now).toISOString(); const today = at.slice(0, 10);
  const out = { at, repos: config.repos.length, copied: 0, deferred: 0, errors: 0, problems: [], withdrawn: 0, daily: !told, said: {}, notes: [], first: [] };
  const again = new Set(); const listed = new Set(); // the ten newest of each repository whose list GitHub gave
  let left = BUDGET;
  const say = (subject, text, more = {}) => {
    const was = out.said[subject]; if (was?.text?.includes(text)) return void Object.assign(was, more);
    out.said[subject] = { ...was, ...more, text: was?.text ? `${was.text}; ${text}` : text };
    out.errors++; if (out.problems.length < 10) out.problems.push(`${subject}: ${text}`);
  };
  // a fault at one is told and the rest goes on. Only an act that came to its end (not false) lets an older warning go
  const guard = async (subject, act) => {
    try {
      const r = await act(); const s = out.said[subject];
      if (r === false) { if (s) s.part = true; } else if (s) delete s.part; else out.said[subject] = { text: '' };
      return r;
    } catch (e) { say(subject, why(e), { part: true, fault: true }); return false; }
  };
  const get = (path) => { if (left < 1) throw new Error('no request left in this run'); left--; return askApi(fetchFn, token, `${API}/repos/${config.org}/${path}`, 'application/vnd.github+json'); };
  const refused = (res) => new Error(`HTTP ${res.status}${res.status === 401 ? `, the key in ${TOKEN_NAME} is refused` : ''}`);
  const list = async (repo, rows) => { // null: GitHub answers 404 for the repository's own list
    const res = await get(`${repo}/releases?per_page=${rows}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('release list ' + refused(res).message);
    const page = await res.json();
    return { full: page?.length === rows, releases: parseReleases(page, { org: config.org, repo }) };
  };
  // null when GitHub does not name it; an event's run asks again until it does
  const byName = async (repo, tag, waits = []) => {
    let row;
    for (const ms of [0, ...waits]) {
      if (ms) await wait(ms);
      const res = await get(`${repo}/releases/tags/${encodeURIComponent(tag)}`);
      if (!res.ok && res.status !== 404) throw refused(res);
      row = res.ok ? parseReleases([await res.json()], { org: config.org, repo })[0] ?? null : null;
      if (res.ok && row?.tag !== tag) throw new Error('GitHub answered with another release');
      if (row) break;
    }
    return row;
  };

  // ---- notes ----
  let notes = new Map(); let known = true; // known: what is not among them has none
  const noteOf = (repo, tag, file) => notes.get(noteKey(repo, tag, file));
  const notesOf = (repo, tag) => [...notes.values()].filter((n) => n.repo === repo && n.tag === tag);
  const ripe = (n) => now - Date.parse(n.since) >= DAY_MS; // GitHub can still name a release for a while after it told that it is gone
  // Over the version that was read and no other. A lifted note begins anew, and so does one of a new act. false: the store refused, and what no note holds is told
  const note = async (repo, tag, file, { anew, ...change }) => {
    const key = noteKey(repo, tag, file); const was = notes.get(key);
    if (was?.bad) return true;
    const act = standing(was) && (anew || (change.how && was.saw && was.saw !== change.saw));
    const body = { ...(standing(was) && !act ? bodyOf(was) : { since: at }), ...change, ...(act ? { mark: true } : {}) };
    let stored;
    try { stored = await bucket.put(key, wordsOf(body), { onlyIf: was ? { etagMatches: was.etag } : { etagDoesNotMatch: '*' } }); } catch {
      if (change.how && (act || !standing(was))) say(`${repo}@${tag}`, `folder ${repo}/${tag}/: ${file ? `GitHub does not name ${file} with our checksum` : 'GitHub no longer names this release'}, and the mirror could not write that down (${today}). If it was withdrawn for harm, delete it now`);
      return false;
    }
    if (stored) notes.set(key, { ...body, key, repo, tag, file, etag: stored.etag });
    return true;
  };
  const seenAs = (how, saw) => ({ how, saw, on: today, asked: at, ...(how === 'other' ? { mark: true } : {}) });
  const sight = (rel, name) => { const a = rel.assets.find((x) => x.name === name); return a ? `${a.digest} ${a.url}` : 'nothing'; };
  const withdraw = async (repo, tag, file, how, saw) => {
    const n = noteOf(repo, tag, file); return (standing(n) && n.how === how && n.on === today && n.saw === saw) || note(repo, tag, file, seenAs(how, saw));
  };
  const same = (rel, name, sum) => rel.assets.some((a) => a.name === name && a.digest && a.digest === sum);
  const howOf = (rel, name, sum) => { const a = rel.assets.find((x) => x.name === name); return !a ? 'gone' : !a.digest ? 'bare' : !sum ? 'unrecorded' : 'other'; };
  const deleted = async (repo, tag) => { try { return !(await bucket.head(lookKey(repo, tag))); } catch { return false; } }; // asked only where the look file was written; no answer: the mail goes
  const answered = new Map(); // by name, in this run
  const weigh = async (repo, tag, rel, have) => {
    if (!rel) return withdraw(repo, tag, undefined, '404');
    const bad = [...have].filter(([name, sum]) => !same(rel, name, sum));
    if (standing(noteOf(repo, tag))) {
      if (!ripe(noteOf(repo, tag))) return;
      let all = true; // the files' notes come first: if one cannot be written, the release's own stays
      for (const [name, sum] of bad) if (!(await note(repo, tag, name, { ...seenAs(howOf(rel, name, sum), sight(rel, name)), mark: true, anew: true }))) all = false;
      return all && note(repo, tag, undefined, { lifted: today });
    }
    for (const n of notesOf(repo, tag).filter((x) => x.file && standing(x) && have.has(x.file))) {
      if (bad.some(([name]) => name === n.file)) await note(repo, tag, n.file, seenAs(howOf(rel, n.file, have.get(n.file)), sight(rel, n.file)));
      else await note(repo, tag, n.file, { ...(ripe(n) ? { lifted: today } : { asked: at }), mark: undefined, saw: 'our file' });
    }
  };
  const weighAll = async (asks) => {
    const open = [];
    for (const key of new Set([...notes.values()].filter(standing).map((n) => `${n.repo}@${n.tag}`))) {
      const cut = key.indexOf('@'); const repo = key.slice(0, cut); const tag = key.slice(cut + 1); let have;
      try { have = (await heldOf(bucket, `${repo}/${tag}/`)).get(tag) ?? new Map(); } catch { continue; } // the note stands and is told
      const all = notesOf(repo, tag).filter(standing);
      // a note over an empty place guards nothing
      for (const n of all) if ((n.file ? !have.has(n.file) : !have.size) && !n.bad && ripe(n)) await note(repo, tag, n.file, { lifted: today });
      const mine = all.filter((n) => (n.file ? have.has(n.file) : have.size) && !n.bad);
      if (mine.length) open.push({ repo, tag, have, asked: mine.map((n) => n.asked ?? '').sort().at(-1), since: mine.map((n) => n.since).sort()[0] });
    }
    if (!asks) return;
    open.sort((a, b) => less(a.asked, b.asked) || less(a.since, b.since)); // the one longest not asked first
    for (const { repo, tag, have } of open.slice(0, MOST_NOTES)) {
      let rel;
      try { rel = await byName(repo, tag); } catch { continue; } // no answer is no word: the note stays as it is, letter for letter
      answered.set(`${repo}@${tag}`, rel);
      await weigh(repo, tag, rel, have);
    }
  };

  // ---- one release (null: GitHub does not name it) beside what the bucket holds: the files to copy, or false when not looked at to its end. `rank`: its place among the
  // stable ones, the newest first; undefined in an event's run ----
  let toldBefore = {};
  const judge = async (repo, tag, rel, have, rank) => {
    const at_ = `${repo}@${tag}`; const folder = `folder ${repo}/${tag}/`;
    if (rel?.pre) return []; // not copied; one that is held from before is left
    if (!safeSegment(tag)) { say(at_, 'its tag is no plain name: not copied'); return []; }
    have ??= (await heldOf(bucket, `${repo}/${tag}/`)).get(tag) ?? new Map();
    if (!rel) {
      if (have.size) await withdraw(repo, tag, undefined, '404');
      else if (told && !gone) say(at_, 'GitHub told of this release and does not name it: nothing was copied');
      return [];
    }
    if (!known || standing(noteOf(repo, tag))) return false; // withdrawn, or not known: nothing is added
    const more = [...have.keys()].filter((n) => !rel.assets.some((a) => a.name === n)).sort();
    // The house's own prune: all archives gone together, from a release older than the two newest, none of them marked
    const likePrune = more.includes('SHA256SUMS.txt') && more.some((n) => n.endsWith('.zip')) && !rel.assets.some((a) => archive(a.name)) && !notesOf(repo, tag).some((n) => n.mark || n.bad);
    if (likePrune && (rank === undefined || !toldBefore)) return false; // an event's run cannot tell it from a withdrawal: the daily run does
    let prune = likePrune && (rank >= 2 || !!toldBefore[pruned(at_)]?.text) ? more.filter(archive) : [];
    // seen half done: the young notes go, an old one is told on
    for (const n of notesOf(repo, tag).filter((x) => standing(x) && !x.bad && prune.includes(x.file) && now - Date.parse(x.since) < 2 * DAY_MS)) await note(repo, tag, n.file, { lifted: today });
    prune = prune.filter((n) => !standing(noteOf(repo, tag, n)));
    for (const name of more.filter((n) => !prune.includes(n))) await withdraw(repo, tag, name, 'gone', 'nothing');
    if (prune.length) say(pruned(at_), `${folder}: ${notesOf(repo, tag).length ? `look whether these files were taken for harm: ${names(prune)}. If not, the` : 'nothing to do. The'} house's own prune took ${notesOf(repo, tag).length ? 'them' : names(prune)} from this older release at GitHub, and the mirror keeps them`);
    else if (toldBefore?.[pruned(at_)]) out.said[pruned(at_)] = { text: '' };
    const held = rel.assets.filter((a) => have.has(a.name));
    for (const a of held.filter((x) => x.digest && have.get(x.name) && have.get(x.name) !== x.digest)) await withdraw(repo, tag, a.name, 'other', sight(rel, a.name));
    for (const n of notesOf(repo, tag)) if (n.mark && n.lifted && same(rel, n.file, have.get(n.file))) await note(repo, tag, n.file, { lifted: n.lifted, mark: undefined }); // copied anew since: the mark is over
    const bare = rel.assets.filter((a) => !a.digest); const unknown = held.filter((a) => !have.get(a.name)); const shut = '; nothing is added to this folder';
    if (bare.length) say(at_, `GitHub names no checksum for ${names(bare)}: not copied and not compared${bare.some((a) => have.has(a.name)) ? shut : ''}`);
    if (unknown.length) say(at_, `${folder}: the mirror holds ${names(unknown.map((a) => a.name + (a.digest ? ` (at GitHub ${a.digest.slice(0, 12)})` : '')))} with no recorded checksum and cannot compare it${shut}`);
    if (more.length || unknown.length || held.some((a) => have.get(a.name) !== a.digest) || notesOf(repo, tag).some(standing)) return []; // nothing beside a file that GitHub does not name with our checksum
    return rel.assets.filter((a) => {
      if (have.has(a.name) || !a.digest) return false;
      if (!safeSegment(a.name)) say(at_, 'unsafe asset name: not copied'); else if (!a.url) say(at_, `${a.name}: not uploaded yet, or no address of its own`); else return true;
      return false;
    });
  };
  const later = new Set(); const done = new Set(); // what this run put off, and what it came to the end of
  const copy = async (repo, tag, assets) => {
    for (const [i, asset] of assets.entries()) {
      if (left < DOWNLOAD_COST) { for (const a of assets.slice(i)) later.add(`${repo}/${tag}/${a.name}`); return false; }
      left -= DOWNLOAD_COST;
      let r;
      try { r = await copyAsset({ bucket, fetchFn, token, key: assetKey(repo, tag, asset.name), asset }); } catch (e) { r = { error: why(e) }; }
      if (r.copied) out.copied++;
      if (r.error) say(`${repo}@${tag}`, `${asset.name}: ${r.error}`);
      if (r.other) return;
    }
  };

  const event = (repo) => guard(`${repo}@${told}`, async () => {
    const at_ = `${repo}@${told}`;
    if (!safeSegment(told)) return void say(at_, 'its tag is no plain name: not copied');
    if (lost) return void say(at_, `folder ${repo}/${told}/: GitHub told at ${at} that this release was taken away, and the mirror could not write that down. If it was withdrawn for harm, delete it now. GitHub does not send the event again by itself: "Redeliver" in the webhook's list does`);
    if (gone) { if (!(await heldOf(bucket, `${repo}/${told}/`)).size) await wait(SECOND_LOOK_MS); return false; } // GitHub is asked nothing: the note is what is told of it
    if (!TOKEN.test(token ?? '')) { say(config.org, NO_KEY); return false; }
    const rel = await byName(repo, told, WAITS_MS);
    const files = await judge(repo, told, rel);
    return files && copy(repo, told, files);
  });

  const daily = async () => {
    const tops = await guard('the bucket', async () => (await keysUnder(bucket, '', { delimiter: '/' })).map((p) => p.slice(0, -1)).filter((p) => p !== '.mirror' && p !== 'withdrawn'));
    const told_ = await guard('the bucket', async () => ({ was: await readTold(bucket) })); toldBefore = told_ ? told_.was : null;
    for (const repo of tops || []) if (!config.repos.includes(repo)) await guard(repo, async () => say(repo, `folder ${repo}/: it is not on the mirror's list, and the mirror still gives out ${(await heldOf(bucket, repo + '/')).size} release(s) of it`));
    if (tops) for (const s of Object.keys(toldBefore ?? {})) if (REPO.test(s) && s !== config.org && !config.repos.includes(s) && !tops.includes(s)) out.said[s] = { text: '' };
    if (!TOKEN.test(token ?? '')) { say(config.org, NO_KEY); return; }
    out.said[config.org] = { text: '' };

    // whose turn it was, and what was put off since which day
    let plan = { turns: {}, later: {} }; let etag; let readable = true;
    await guard(PLAN, async () => {
      readable = false;
      const file = await bucket.get(PLAN); if (file) { const p = JSON.parse(await file.text()); if (!p?.turns || !p.later) throw new Error('no plan'); plan = p; etag = file.etag; }
      readable = true;
    });
    if (!readable) out.said[PLAN] = { text: `${PLAN} cannot be read, so what is put off is not remembered from day to day. Delete that one file in the bucket, and the next daily run begins it anew`, part: true };
    const save = async () => { if (!readable) return; const stored = await bucket.put(PLAN, JSON.stringify(plan), { onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' } }); if (stored) etag = stored.etag; else readable = false; };
    // the oldest try goes first, written before it begins, so one that ends a run each day keeps no other from its turn
    const turn = readable ? [...config.repos].sort((a, b) => less(plan.turns[a]?.tried ?? '', plan.turns[b]?.tried ?? ''))[0] : config.repos[Math.floor(now / DAY_MS) % config.repos.length];
    plan.turns[turn] = { ...plan.turns[turn], tried: at }; await guard('the plan', save);

    let hundred; const rows = [];
    for (const repo of config.repos) await guard(repo, async () => {
      let page = await list(repo, repo === turn ? MOST_ROWS : NEWEST);
      if (page && repo !== turn && page.full && page.releases.some((r) => r.pre)) page = await list(repo, MOST_ROWS);
      if (!page) {
        const text = `folder ${repo}/: GitHub answers 404 for this repository's releases, and the mirror still gives out ${(await heldOf(bucket, repo + '/')).size} of them`;
        say(repo, text, { daily: true, looked: toldBefore?.[repo]?.look && await deleted(repo) }); return;
      }
      if (repo === turn) hundred = page;
      listed.add(repo);
      page.releases.filter((r) => !r.pre).slice(0, NEWEST).forEach((rel, n) => { rows.push({ repo, rel, n }); again.add(`${repo}@${rel.tag}`); });
    });

    // Before the copying. Whole: the list or an answer by name named every release the bucket holds of it.
    const queue = []; const seen = new Set();
    const look = async (repo, tag, rel, have, rank, n) => {
      const at_ = `${repo}@${tag}`; seen.add(at_);
      return guard(at_, async () => { const files = await judge(repo, tag, rel, have, rank); if (files?.length) { queue.push({ repo, tag, files, n }); return false; } if (files) done.add(`${repo}/${tag}/`); return files && undefined; });
    };
    const rankIn = (tag) => { const stable = hundred.releases.filter((r) => !r.pre); const i = stable.findIndex((r) => r.tag === tag); return i >= 0 ? i : stable.length >= 2 ? Infinity : 0; };
    if (hundred) {
      let whole = false;
      await guard('the bucket', async () => {
        const held = await heldOf(bucket, `${turn}/`); const unnamed = []; whole = known && !!toldBefore;
        const sound = (tag) => { if (out.said[`${turn}@${tag}`]?.fault) whole = false; };
        for (const [tag, have] of [...held].sort((a, b) => less(a[0], b[0]))) {
          const rel = hundred.releases.find((r) => r.tag === tag) ?? answered.get(`${turn}@${tag}`);
          if (rel || answered.has(`${turn}@${tag}`)) done.add(`${turn}@${tag}`); else unnamed.push(tag);
          if (rel) { const n = rankIn(tag); await look(turn, tag, rel, have, n, n); sound(tag); }
        }
        const start = unnamed.findIndex((t) => t > (plan.turns[turn].from ?? '')); const ring = start < 0 ? unnamed : [...unnamed.slice(start), ...unnamed.slice(0, start)]; // on from where the last turn stopped
        for (const [i, tag] of ring.entries()) {
          if (i >= LOOKS || left < 1) { whole = false; later.add(`${turn}@${tag}`); continue; }
          plan.turns[turn].from = tag;
          let rel; try { rel = await byName(turn, tag); } catch (e) { say(`${turn}@${tag}`, why(e), { part: true }); whole = false; later.add(`${turn}@${tag}`); continue; }
          done.add(`${turn}@${tag}`); await look(turn, tag, rel, held.get(tag), rankIn(tag), Infinity); sound(tag);
        }
        if (whole) out.over = { repo: turn, alive: [...held.keys(), ...hundred.releases.map((r) => r.tag)] };
      });
      if (whole) { plan.turns[turn].whole = today; done.add(turn); } else later.add(turn);
    } else if (!out.said[turn]?.daily) later.add(turn);
    for (const { repo, rel, n } of rows) if (!seen.has(`${repo}@${rel.tag}`)) await look(repo, rel.tag, rel, undefined, n, n);
    for (const { repo, tag, files } of queue.sort((a, b) => a.n - b.n)) await guard(`${repo}@${tag}`, async () => { const r = await copy(repo, tag, files); if (r !== false) done.add(`${repo}/${tag}/`); return r; }); // the newest of every repository first

    // told on the third day, counted from the first. One that nobody will come back to is over
    const over = async (k) => {
      const [, repo, tag, file] = /^([^/@]+)(?:[/@]([^/]+))?(?:\/(.+))?$/.exec(k) ?? [];
      if (!config.repos.includes(repo) || done.has(k) || (file && done.has(`${repo}/${tag}/`))) return true;
      return !!tag && listed.has(repo) && !again.has(`${repo}@${tag}`) && !(await heldOf(bucket, `${repo}/${tag}/`)).size;
    };
    for (const k of Object.keys(plan.later)) await guard('the plan', async () => { if (!later.has(k) && await over(k)) { delete plan.later[k]; out.said[putOff(k)] = { text: '' }; } });
    for (const k of later) plan.later[k] ??= today;
    for (const [k, since] of Object.entries(plan.later)) if (Date.parse(today) - Date.parse(since) >= 2 * DAY_MS) say(putOff(k), `${k.includes('/') ? 'this file is not copied yet' : k.includes('@') ? 'GitHub was not asked for this release yet' : `the comparison of this repository did not come to its end${plan.turns[k]?.whole ? `, the last whole one was on ${plan.turns[k].whole}` : ''}`}, since ${since}`);
    await guard('the plan', save);
  };

  // the notes come first, before the key is looked at
  try { const keys = told ? (safeSegment(told) ? [noteKey(config.repos[0], told), ...await keysUnder(bucket, `${NOTES}${config.repos[0]}/${told}/`)] : []) : await keysUnder(bucket, NOTES); notes = await readNotes(bucket, keys); } catch { known = false; out.first.push('the notes of what was withdrawn could not be read: withdrawals are not known today, and nothing is added'); }
  for (const n of notes.values()) if (n.bad) out.first.push(`the note ${n.key} cannot be read. It stands as a withdrawal: see at GitHub, then delete that one file in the bucket`);
  if (told) await event(config.repos[0]);
  else { await guard('the notes', () => weighAll(TOKEN.test(token ?? ''))); await daily(); }
  for (const n of [...notes.values()].filter((x) => standing(x) && !x.bad && !(x.file && standing(noteOf(x.repo, x.tag))))) { // a withdrawn release is told as one, not file by file
    let have; try { have = (await heldOf(bucket, `${n.repo}/${n.tag}/`)).get(n.tag); } catch { have = null; }
    if (have !== null && !(n.file ? have?.has(n.file) : have?.size)) continue;
    out.withdrawn++; if (!(n.look && await deleted(n.repo, n.tag))) out.notes.push({ ...n, holds: !n.file && have ? names([...have.keys()].sort()) : '' });
  }
  out.deferred = later.size;
  const { said, notes: _, first, over, ...record } = out;
  await guard('the record', () => bucket.put(LAST_RUN, JSON.stringify({ ...record, ...(first.length ? { first } : {}) })));
  return out;
}

// ---- the mail: what was withdrawn each day, anything else once (README.md) ----
// one line: controls, line separators and runs of blanks become one space
const oneLine = (s) => Array.from(String(s), (c) => { const n = c.codePointAt(0); return n <= 32 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029 ? ' ' : c; }).join('').replace(/ +/g, ' ').trim();
const cut = (s, n, where = '') => { const all = Array.from(s); return all.length <= n ? s : `${all.slice(0, n).join('')} ... and ${all.length - n} more characters${where}`; }; // a text that does not fit says so

const HOW = { told: (on) => `GitHub told us on ${on}; not confirmed`, 404: (on) => `GitHub answered 404 on ${on}`, gone: (on) => `GitHub no longer names this file, seen ${on}`, other: (on) => `GitHub has another file by this name, seen ${on}`, bare: (on) => `GitHub names no checksum for this file, seen ${on}`, unrecorded: (on) => `the mirror has no checksum for this file, seen ${on}` };
// one line for each repository, the longest not named first: [{ text, named }]
function noteLines({ notes = [] }) {
  const oldest = (a, b) => less(a.mailed ?? '', b.mailed ?? '') || less(a.since, b.since);
  const lines = [];
  for (const repo of new Set([...notes].sort(oldest).map((n) => n.repo))) {
    const mine = notes.filter((n) => n.repo === repo).sort(oldest); const named = [];
    let text = `folder ${repo}/<version>/ of a withdrawn release, or the one file named: delete only what was withdrawn for harm; the mirror may hold the last copy. `;
    for (const n of mine) {
      const item = `${named.length ? ', ' : ''}${n.tag}${n.file ? '/' + n.file : ''} (${(HOW[n.how] ?? HOW.told)(n.on)}) since ${n.since.slice(0, 10)}${n.holds ? ` [${cut(n.holds, 200)}]` : ''}`;
      if (named.length && text.length + item.length > NOTES_LINE) break;
      text += item; named.push(n);
    }
    if (named.length < mine.length) text += `, and ${mine.length - named.length} more of this repository, named in the next mails`;
    lines.push({ text: `${repo}: ${text}`, named });
  }
  return lines;
}

export function buildMail({ org, at, first = [], withdrawn = [], news = [], more = 0, looks = [] }) {
  const lines = [`${org} release mirror, run ${at}.`, '', ...first.map((t) => '  ' + cut(oneLine(t), LINE)), ...withdrawn.map((w) => '  ' + oneLine(w.text)), ...news.map(([subject, t]) => '  ' + cut(oneLine(`${subject}: ${t.text}`), LINE, `; more in ${TOLD}`))];
  if (more) lines.push(`  and ${more} more, named in the next mail`);
  if (looks.length) lines.push('', ...looks.map((key) => `  Looked, and no harm? Delete this one file, ${key}, and the daily mail ends.`));
  lines.push('', 'The mirror deletes nothing by itself, and gives out what it holds: a file that was replaced is the old one here, and the new one is at GitHub. To delete for harm: see at GitHub that it is gone; delete the file named, and the whole folder only where the release itself was withdrawn (Cloudflare, R2); purge the addresses from the cache of the zone; open one and see the 404.',
    'A withdrawn release or file is told each day until the mirror no longer holds it, or until its look file is deleted; anything else once, and again when it changes.');
  const subjects = [...first.map(() => 'withdrawals not known'), ...withdrawn.flatMap((w) => w.named.map((n) => `${n.repo}@${n.tag}`)), ...news.map(([s]) => s)]; const rest = subjects.length + more - 1;
  return { subject: oneLine(`[${org} mirror] ${subjects[0]}${rest > 0 ? ` and ${rest} more` : ''}`).slice(0, 160), text: lines.join('\n') + '\n' };
}

// subject => { text, since, sent, look }. A file that cannot be parsed is as none
const parseTold = async (file) => { const text = await file.text(); try { const t = JSON.parse(text); return Object.fromEntries(Object.entries(t).filter(([, x]) => typeof x?.text === 'string')); } catch { return {}; } };
const readTold = async (bucket) => { const file = await bucket.get(TOLD); return file ? parseTold(file) : {}; };

// Called after every run: what stands in .mirror/told.json unsent goes out in one mail
export async function settle({ bucket, run, send, to, from, org = 'TheColliery' }) {
  const looks = new Set(); // each written before the mail that names it, and once: a person may have deleted it meanwhile
  const merge = (told, sent) => {
    const next = { ...told };
    for (const s of Object.keys(next)) if (run.over && s.startsWith(run.over.repo + '@') && !run.over.alive.includes(s.slice(run.over.repo.length + 1).split(' ')[0])) delete next[s];
    for (const [s, t] of Object.entries(run.said)) {
      const was = next[s];
      if (!t.text) { delete next[s]; continue; }
      // a run that did not look at the whole of it drops no word that was not sent yet
      const text = t.part && was && !was.sent ? (was.text.includes(t.text) ? was.text : cut(`${t.text}; ${was.text}`, 2000)) : t.text;
      if (was?.text !== text || (t.daily && !t.looked)) next[s] = { text, since: was && !was.sent ? was.since : run.at.slice(0, 10), ...(was?.text === text && was.look ? { look: true } : {}) };
    }
    for (const [s, t] of sent) if (next[s]?.text === t.text) next[s] = { ...next[s], sent: true, ...(looks.has(lookKey(s)) ? { look: true } : {}) };
    return next;
  };
  const read = async () => { const file = await bucket.get(TOLD); return { etag: file?.etag, told: file ? await parseTold(file) : {} }; };
  let was; try { was = await read(); } catch { was = null; }
  const open = Object.entries(merge(was?.told ?? {}, [])).filter(([, t]) => !t.sent).sort((a, b) => less(a[1].since ?? '', b[1].since ?? '')); // the longest untold first
  const news = open.slice(0, MAIL_LINES); const withdrawn = noteLines(run); const first = run.first ?? []; const out = { open: open.length, mailed: false };
  if ((news.length || withdrawn.length || first.length) && send && to && from) {
    for (const [key, there] of [...withdrawn.flatMap((w) => w.named).map((n) => [lookKey(n.repo, n.tag), n.look]), ...news.filter(([s]) => run.said[s]?.daily).map(([s, t]) => [lookKey(s), t.look])].sort((a, b) => !a[1] - !b[1])) {
      try { if (!there) await bucket.put(key, JSON.stringify({ since: run.at })); looks.add(key); } catch { looks.delete(key); } // the mail goes without it, and tomorrow's writes it
    }
    try { await send({ to, from, ...buildMail({ org, at: run.at, first, withdrawn, news, more: open.length - news.length, looks: [...looks] }) }); out.mailed = true; } catch (e) { out.mailError = String(e?.code ?? e?.message ?? e).slice(0, 120); }
  }
  if (out.mailed) for (const n of withdrawn.flatMap((w) => w.named)) { try { await bucket.put(n.key, wordsOf({ ...bodyOf(n), mailed: run.at, look: looks.has(lookKey(n.repo, n.tag)) || undefined }), { onlyIf: { etagMatches: n.etag } }); } catch { /* it is named first again tomorrow */ } }
  // another run can write the same file in between: then read and merged anew
  for (let i = 0; was && i < 5; i++) {
    const next = merge(was.told, out.mailed ? news : []);
    if (JSON.stringify(next) === JSON.stringify(was.told)) break;
    if (await bucket.put(TOLD, JSON.stringify(next), { onlyIf: was.etag ? { etagMatches: was.etag } : { etagDoesNotMatch: '*' } })) break;
    was = await read();
  }
  return out;
}
