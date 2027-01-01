// The Release mirror (UMB-445, BB-30): copies the org repositories' newest Releases from GitHub into an R2 bucket, under <repo>/<tag>/<file>. Zero dependency
// beyond the Workers runtime and the R2 binding (no R2 token). GitHub is read through its REST API with one read key, a Worker secret.
// Two kinds of run (worker.mjs): a webhook delivery's (`adds`) looks at one repository and adds what is not there; the daily one looks at all and is the only one that takes
// anything away (README.md). Free plan: 50 external requests a run (Cloudflare docs read 2026-10-05), so questions come before copies. R2 binding calls are not counted.

export const USER_AGENT = 'TheColliery-release-mirror/1 (+https://thecolliery.org)';
export const BUDGET = 45; // external fetches per run, 5 under the Free plan's 50
const DOWNLOAD_COST = 2; // the redirect to the file's host counts too
export const TOKEN_NAME = 'GITHUB_PUBLIC_READ_TOKEN';
const TOKEN = /^[\x21-\x7e]{1,512}$/; // a value a header can carry: a stray line break would be quoted in an error
const PER_PAGE = 10; // 100 take the 10 ms of computing that the Free plan gives a run (measured 2027-01-01)
const FETCH_TIMEOUT_MS = 15000;
const HOLD_MS = 20 * 3600_000; // between two looks at a thing
const LAPSE_MS = 36 * 3600_000; // between two notes: more, and a daily run is missing
const NET_RUNS = 3; // daily runs after which whatever should not stand here is named
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const API = 'https://api.github.com';
const MARKER_DIR = '.mirror';
const LAST_RUN = `${MARKER_DIR}/last-run.json`;
const STREAK = `${MARKER_DIR}/streak.json`;
const NOTES = `${MARKER_DIR}/notes.json`;
const ASIDE = 'withdrawn'; // a person's own folder: never touched, never named
const SUMS = 'SHA256SUMS.txt';
export const FAIL_RUNS = 1; // failed runs in a row before ONE mail
const MAIL_LINES = 10;

const safeSegment = (s) => typeof s === 'string' && SEGMENT.test(s) && s !== '.' && s !== '..' && !s.includes('..');
const isArchive = (name) => name.endsWith('.zip');

// a name for one object key: every segment must be a plain name, never a path
export function assetKey(repo, tag, file) {
  for (const s of [repo, tag, file]) if (!safeSegment(s)) throw new Error('unsafe key segment ' + JSON.stringify(String(s).slice(0, 40)));
  return `${repo}/${tag}/${file}`;
}

// ---- the order: precedence in Semantic Versioning 2.0.0, item 11, with or without a leading v ----
const NUMBER = /^(?:0|[1-9]\d*)$/;
const byNumber = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
export function readVersion(tag) {
  const m = /^v?([^+-]+)(?:-([^+]+))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(tag);
  const core = m?.[1].split('.'), pre = m?.[2]?.split('.') ?? [];
  if (core?.length !== 3 || !core.every((x) => NUMBER.test(x)) || !pre.every((x) => (/^\d+$/.test(x) ? NUMBER.test(x) : /^[0-9A-Za-z-]+$/.test(x)))) return null;
  return { core, pre };
}
// more than 0: a is the newer. NaN: one of the two has no rank, so it is neither newer nor older
export function compareVersions(a, b) {
  const x = readVersion(a), y = readVersion(b);
  if (!x || !y) return NaN;
  for (let i = 0; i < 3; i++) { const d = byNumber(x.core[i], y.core[i]); if (d) return d; }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === q) continue;
    const pn = NUMBER.test(p), qn = NUMBER.test(q);
    return pn && qn ? byNumber(p, q) : pn !== qn ? (pn ? -1 : 1) : p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}
const newestFirst = (a, b) => { const d = compareVersions(b.tag, a.tag); return Number.isNaN(d) ? !!readVersion(b.tag) - !!readVersion(a.tag) : d; };

// the published releases of an API answer, the newest version first. An asset not fully uploaded, or with another address than this repository's own, has the address null
export function parseReleases(list, { org, repo }) {
  if (!Array.isArray(list)) throw new Error('no list of releases');
  const own = `${API}/repos/${org}/${repo}/releases/assets/`.toLowerCase();
  const out = [];
  for (const r of list) {
    if (!r || r.draft === true || !safeSegment(r.tag_name) || out.some((x) => x.tag === r.tag_name)) continue;
    const assets = (Array.isArray(r.assets) ? r.assets : []).map((a) => {
      const url = String(a?.url ?? '');
      const sound = a?.state === 'uploaded' && url.toLowerCase().startsWith(own) && /^\d+$/.test(url.slice(own.length));
      return { name: String(a?.name ?? ''), size: a?.size, url: sound ? url : null, digest: /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? '')?.[1] ?? null };
    });
    out.push({ tag: r.tag_name, id: Number.isSafeInteger(r.id) ? r.id : null, pre: r.prerelease === true, assets });
  }
  return out.sort(newestFirst);
}

// what is kept: the newest `keep` stable ones, and where there is none, the newest pre-release
export function choose(releases, keep) {
  const sorted = [...releases].sort(newestFirst), stable = sorted.filter((r) => !r.pre);
  return stable.length ? stable.slice(0, keep) : sorted.slice(0, 1);
}

const TYPES = { zip: 'application/zip', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', json: 'application/json', gz: 'application/gzip', tgz: 'application/gzip' };
const typeOf = (name) => TYPES[name.split('.').pop().toLowerCase()] ?? 'application/octet-stream';

// null when sound, else the first fault in words.
export function validateConfig(config) {
  if (!config || typeof config.org !== 'string' || !ORG.test(config.org)) return 'org must be a GitHub organization name';
  if (!Number.isInteger(config.keep) || config.keep < 1 || config.keep > 5) return 'keep must be an integer 1-5';
  if (!Array.isArray(config.repos) || !config.repos.length) return 'repos must be a non-empty list';
  const seen = new Set();
  for (const r of config.repos) {
    if (typeof r !== 'string' || !REPO.test(r) || !safeSegment(r)) return `repo ${JSON.stringify(r)} must be a plain repository name`;
    if (seen.has(r)) return `duplicate repo ${r}`;
    seen.add(r);
  }
  return null;
}

// Two requests and no other: one to the API with the key, one to the host it names for a file, without it. Neither follows a redirect.
const askApi = (fetchFn, token, url, accept) => fetchFn(url, { headers: { 'user-agent': USER_AGENT, accept, authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
async function download(fetchFn, token, url) {
  const res = await askApi(fetchFn, token, url, 'application/octet-stream');
  if (res.status < 300 || res.status > 399) return res;
  let to;
  try { to = new URL(res.headers.get('location') ?? ''); } catch { to = null; }
  if (to?.protocol !== 'https:' || !to.hostname.endsWith('.githubusercontent.com')) throw new Error('the API named no file host of GitHub'); // the address is not quoted: it is signed
  return fetchFn(to.href, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

// ---- the bucket ----
async function listAll(bucket, prefix) {
  const all = []; let cursor;
  do { const page = await bucket.list({ prefix, cursor, limit: 1000, include: ['customMetadata'] }); all.push(...page.objects); cursor = page.truncated ? page.cursor : undefined; } while (cursor);
  return all;
}
const fact = (o) => ({ sha: o.customMetadata?.sha256 ?? null, size: o.size, up: new Date(o.uploaded).getTime() });
const isSame = (held, asset) => !!held && (asset.digest ? held.sha === asset.digest : held.size === asset.size);
const isWhole = (folder, release) => !!release && release.assets.every((a) => isSame(folder?.get(a.name), a));
// whatever goes as old, moved or withdrawn leans on a version that stands here (README.md)
const standsHere = (folder, release) => !!release && release.assets.some((a) => isArchive(a.name)) && release.assets.every((a) => a.digest && folder?.get(a.name)?.sha === a.digest);
const hasArchive = (folder) => [...(folder?.keys() ?? [])].some(isArchive);

// Every length is compared BEFORE the write, and R2 enforces the checksum, so a copy that fails leaves the key as it was: empty, or with the old file.
async function copyAsset({ bucket, fetchFn, token, key, asset }) {
  const res = await download(fetchFn, token, asset.url);
  if (!res.ok) return { error: `download HTTP ${res.status}` };
  const opts = { httpMetadata: { contentType: typeOf(asset.name) } };
  if (asset.digest) { opts.sha256 = asset.digest; opts.customMetadata = { sha256: asset.digest }; }
  const announced = Number(res.headers.get('content-length'));
  const body = asset.digest && announced > 0 ? res.body : await res.arrayBuffer();
  const length = body.byteLength ?? announced;
  if ([announced, asset.size].some((n) => Number.isInteger(n) && n > 0 && n !== length)) return { error: 'the length is not the one that was announced' };
  let stored;
  try { stored = await bucket.put(key, body, opts); } catch { return { error: 'put refused (checksum or length)' }; }
  return { held: { sha: asset.digest, size: stored.size, up: new Date(stored.uploaded).getTime() } };
}

// .mirror/<repo>/<tag>.json: a version's files, the numbers of its Release and of each file at the API, and whether it was a pre-release on the day it was copied
async function readRecord(bucket, repo, tag) {
  const file = await bucket.get(`${MARKER_DIR}/${repo}/${tag}.json`);
  if (!file) return null;
  try { const r = JSON.parse(await file.text()); return Array.isArray(r?.files) && r.files.every((f) => f && typeof f === 'object') ? r : null; } catch { return null; }
}
function recordOf(repo, release, folder, old) {
  const files = [...folder].map(([name, h]) => {
    const a = release.assets.find((x) => x.name === name && x.url && isSame(h, x));
    return a ? { name, size: h.size, ...(h.sha ? { sha256: h.sha } : {}), address: Number(a.url.split('/').pop()) } : old?.files.find((f) => f.name === name) ?? { name, size: h.size };
  });
  return { repo, tag: release.tag, id: release.id, pre: typeof old?.pre === 'boolean' ? old.pre && release.pre : release.pre, files };
}

// ---- .mirror/notes.json, the daily run's alone. A thing is <repo>/<tag> or <repo>/<tag>/<file> ----
// looks: thing -> its first look (lapsed: a daily run is missing since) · seen: [time, version] first missed · tools: repo -> its last look, what stood here beside the kept ones (rest), since when it gives no answer (blind) or names nothing (none)
// net: thing -> how long it stands here without being ours to keep · owed: deleted, and not yet mailed
const noNotes = () => ({ at: null, looks: {}, seen: [], tools: {}, net: {}, owed: [] });
async function readNotes(bucket) {
  const file = await bucket.get(NOTES);
  if (!file) return noNotes();
  const n = JSON.parse(await file.text());
  if (![n?.looks, n?.tools, n?.net].every((x) => x && typeof x === 'object') || ![n.seen, n.owed].every(Array.isArray)) throw new Error('no notes of this mirror');
  return n;
}
const writeNotes = (bucket, notes) => bucket.put(NOTES, JSON.stringify(notes));
const versionOf = (thing) => thing.split('/').slice(0, 2).join('/');
const GONE = new Set(['gone', 'out', 'other', 'lost']); // a person's doing at GitHub, or a fault; `old` and `moved` are the house's own
// a file of a look that is no longer the one it named was deleted or replaced: it is owed a mail. The rest stays with the look
function reap(notes, thing, upOf) {
  const look = notes.looks[thing], left = look.files.filter((f) => upOf(`${versionOf(thing)}/${f.name}`) === f.up), gone = look.files.filter((f) => !left.includes(f));
  if (gone.length) notes.owed.push({ thing: versionOf(thing), kind: look.kind, files: gone.map((f) => f.name), days: [look.since, look.going] });
  look.files = left;
  if (!left.length) { delete notes.looks[thing]; delete notes.net[thing]; } else look.refused ??= look.going;
}

export async function runOnce({ config, bucket, fetchFn, now, token, adds = false }) {
  const { org, keep } = config;
  const out = { at: new Date(now).toISOString(), repos: config.repos.length, copied: 0, releasesDone: 0, deferred: 0, pruned: 0, errors: 0, problems: [] };
  let left = BUDGET;
  const note = (repo, tag, what) => { out.errors++; if (out.problems.length < 10) out.problems.push(`${repo}${tag ? '@' + tag : ''}: ${what}`); };
  const why = (e) => String(e?.message || e || 'an error without words').slice(0, 80);
  // one question to the API: null is its 404, everything else that is no good answer is thrown
  const ask = async (address) => {
    if (left < 1) { out.deferred++; throw Object.assign(new Error('the requests of this run are used up'), { spent: true }); }
    left--;
    const res = await askApi(fetchFn, token, `${API}/repos/${org}/${address}`, 'application/vnd.github+json');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 401 ? `, the key in ${TOKEN_NAME} is refused` : ''}`);
    return res.json();
  };
  const byName = async (repo, tag) => {
    const r = await ask(`${repo}/releases/tags/${encodeURIComponent(tag)}`);
    if (r === null) return null;
    if (r?.tag_name !== tag) throw new Error('GitHub answered for another release');
    return parseReleases([r], { org, repo })[0]; // none for a draft
  };

  // ---- what the bucket holds: repo -> tag -> file -> fact ----
  const held = new Map(), stray = new Map(), markers = new Set(), ups = new Map();
  const folderOf = (repo, tag) => held.get(repo)?.get(tag);
  let unlisted = null;
  const put = (repo, tag, file, h) => { if (!held.has(repo)) held.set(repo, new Map()); if (!held.get(repo).has(tag)) held.get(repo).set(tag, new Map()); held.get(repo).get(tag).set(file, h); };
  const sort = (o) => {
    const [repo, tag, ...rest] = o.key.split('/'), file = rest.length ? rest.join('/') : undefined; ups.set(o.key, fact(o).up);
    if (repo === ASIDE) return;
    if (repo === MARKER_DIR) { if (file !== undefined) markers.add(o.key); return; }
    if (!config.repos.includes(repo)) { stray.set(`${repo}${tag === undefined ? '' : '/'}`, 'the repository is not on the list of this mirror'); return; }
    if (file === undefined || !safeSegment(tag)) { stray.set(o.key, 'not in the folder of a version'); return; }
    put(repo, tag, file, fact(o));
  };
  try { for (const prefix of adds ? config.repos.map((r) => `${r}/`) : ['']) for (const o of await listAll(bucket, prefix)) sort(o); } catch (e) { unlisted = `the bucket could not be listed: ${why(e)}`; note(org, '', unlisted); }

  let notes = null, blank = null; // blank: why there are no notes today, and so no delete
  if (!adds) {
    try { notes = await readNotes(bucket); } catch (e) { blank = `its own notes (${NOTES}) cannot be read: ${why(e)}`; }
    for (const thing of unlisted ? [] : Object.keys(notes?.looks ?? {})) if (notes.looks[thing].going) reap(notes, thing, (key) => ups.get(key));
  }

  // ---- what GitHub says: one look at each repository ----
  const tools = new Map(), records = new Map(), unread = new Set();
  const keyed = TOKEN.test(token ?? '');
  if (!keyed) note(org, '', `the secret ${TOKEN_NAME} is not set, or is no key: nothing was asked`);
  for (const repo of config.repos) {
    const t = { named: new Map(), gone: [], kept: [], files: new Map(), blind: unlisted ?? (keyed ? null : 'no key'), none: null }; tools.set(repo, t);
    if (t.blind) continue;
    let at = ''; const unsure = [];
    const fail = (e) => { t.blind = why(e); if (!e?.spent) note(repo, at, (at ? '' : 'release list ') + why(e)); };
    try {
      const list = await ask(`${repo}/releases?per_page=${PER_PAGE}`);
      if (list === null) { t.none = 'GitHub answers 404 for its releases'; note(repo, '', 'release list HTTP 404'); continue; }
      for (const r of parseReleases(list, { org, repo })) t.named.set(r.tag, r);
      if (!t.named.size) { t.none = 'GitHub names no release of it'; continue; }
    } catch (e) { fail(e); continue; }
    for (const tag of held.get(repo)?.keys() ?? []) {
      at = tag;
      try {
        unread.add(`${repo}/${tag}`); records.set(`${repo}/${tag}`, await readRecord(bucket, repo, tag)); unread.delete(`${repo}/${tag}`);
        if (t.named.has(tag)) continue;
        const r = await byName(repo, tag);
        if (r) t.named.set(tag, r); else t.gone.push(tag);
      } catch (e) { fail(e); if (!t.named.has(tag)) unsure.push({ tag, pre: records.get(`${repo}/${tag}`)?.pre ?? !!readVersion(tag)?.pre.length }); }
    }
    t.kept = choose([...t.named.values(), ...unsure], keep).filter((r) => r.assets); // one that could not be asked for keeps its place
    if (adds) continue;
    // moved? the Release under a newer tag
    for (const tag of t.gone) {
      at = tag; const rec = records.get(`${repo}/${tag}`);
      if (rec?.pre !== true || !Number.isSafeInteger(rec.id) || !readVersion(tag)?.pre.length) continue; // only a pre-release is ever moved by the house
      try { const r = await ask(`${repo}/releases/${rec.id}`); if (r?.id === rec.id && r.draft !== true && r.prerelease === true && compareVersions(r.tag_name, tag) > 0) (t.moved ??= new Map()).set(tag, r.tag_name); } catch (e) { fail(e); (t.moved ??= new Map()).set(tag, null); } // null: not known today
    }
    // a file of a version that we keep: is it missing at GitHub, or another one?
    for (const r of t.kept) {
      at = r.tag; const rec = records.get(`${repo}/${r.tag}`); let own;
      for (const [name, h] of folderOf(repo, r.tag) ?? []) {
        if (!h.sha) continue; // nothing in such a folder is deleted
        const a = r.assets.find((x) => x.name === name), say = (kind, how) => t.files.set(`${repo}/${r.tag}/${name}`, { kind, how, sha: a?.digest });
        try {
          if (a) { if (a.digest && h.sha && a.digest !== h.sha) { if (a.url) say('other', 'GitHub names another checksum for it'); else say(null, 'GitHub names another file in its place, not fully uploaded'); } continue; }
          own ??= (await byName(repo, r.tag)) ?? { assets: null };
          if (!own.assets || own.assets.some((x) => x.name === name)) { say(false, 'the answers of GitHub do not agree on it'); continue; }
          const address = rec?.files.find((f) => f.name === name)?.address;
          if (!Number.isSafeInteger(address)) say('lost', 'the version at GitHub no longer names it, and its own address there is not on record here');
          else if ((await ask(`${repo}/releases/assets/${address}`)) === null) say('out', 'the version at GitHub no longer names it, and its own address there answers 404');
          else say('lost', 'the version at GitHub no longer names it, but its own address there still answers: renamed?');
        } catch (e) { fail(e); }
      }
    }
  }

  // ---- what is not here yet ----
  for (const [repo, t] of tools) for (const { tag, assets } of t.kept) {
    let complete = true;
    for (const asset of assets) {
      if (folderOf(repo, tag)?.has(asset.name)) continue; // another file under this name is not written over here
      let key;
      try { key = assetKey(repo, tag, asset.name); } catch { note(repo, tag, 'unsafe asset name'); complete = false; continue; }
      if (!asset.url) { note(repo, tag, `${asset.name}: not uploaded yet, or no address of its own`); complete = false; continue; }
      if (left < DOWNLOAD_COST) { complete = false; out.deferred++; break; }
      left -= DOWNLOAD_COST;
      const r = await copyAsset({ bucket, fetchFn, token, key, asset }).catch((e) => ({ error: why(e) }));
      if (r.error) { complete = false; note(repo, tag, `${asset.name}: ${r.error}`); continue; }
      put(repo, tag, asset.name, r.held); out.copied++;
    }
    if (complete && assets.length && !records.get(`${repo}/${tag}`)) out.releasesDone++;
  }
  // the record LAST: a half-copied version has none
  const keepRecord = async (repo, release) => {
    const at = `${repo}/${release.tag}`, folder = folderOf(repo, release.tag), old = records.get(at) ?? null;
    if (!folder?.size || unread.has(at) || (!old && !isWhole(folder, release))) return;
    const next = recordOf(repo, release, folder, old), { at: _, ...was } = old ?? {};
    if (JSON.stringify(next) !== JSON.stringify(was)) try { await bucket.put(`${MARKER_DIR}/${at}.json`, JSON.stringify({ ...next, at: out.at })); } catch (e) { note(repo, release.tag, `its record could not be written: ${why(e)}`); }
  };
  for (const [repo, t] of tools) for (const r of t.named.values()) await keepRecord(repo, r);

  if (!adds) out.daily = await clean({ notes, blank, tools, held, stray, markers, unlisted, bucket, folderOf, now, out, replace: async (repo, tag, name) => {
    const asset = tools.get(repo).named.get(tag).assets.find((a) => a.name === name);
    if (left < DOWNLOAD_COST) return 'the requests of this run are used up';
    left -= DOWNLOAD_COST;
    const r = await copyAsset({ bucket, fetchFn, token, key: assetKey(repo, tag, name), asset }).catch((e) => ({ error: why(e) }));
    if (r.held) { folderOf(repo, tag).set(name, r.held); await keepRecord(repo, tools.get(repo).named.get(tag)); }
    return r.error;
  } });
  const { daily, ...kept } = out;
  try { await bucket.put(LAST_RUN, JSON.stringify(kept)); } catch { /* the mail still goes */ }
  return out;
}

const intact = (folder, release) => [...folder].every(([name, h]) => release.assets.some((a) => a.name === name && a.url && a.digest === h.sha));
// on a day on which a repository answered in part: did GitHub say anything of the thing that is not what its first look saw?
function otherwise(t, folderOf, thing, { kind, sha }) {
  const [repo, tag, file] = thing.split('/'), r = t.named.get(tag), f = t.files.get(thing), to = t.moved?.get(tag), gone = t.gone.includes(tag);
  if (file) return f ? f.sha !== sha || (f.kind !== null && f.kind !== kind) : gone || !!r?.assets.some((a) => a.name === file);
  return kind === 'old' ? gone || (!!r && (t.kept.includes(r) || !intact(folderOf(repo, tag) ?? [], r))) : !!r || (gone && to !== null && !to === (kind === 'moved'));
}

// The daily run's other half: today's answers against the notes. `daily` is what the mail is made of.
async function clean({ notes, blank, tools, held, stray, markers, unlisted, bucket, folderOf, now, out, replace }) {
  const daily = { notes, waits: [], refused: [], blind: [], later: [] }, named = new Set(), blindOf = (thing) => tools.get(thing.split('/')[0])?.blind;
  const say = (list, what, reason, since) => { named.add(what); list.push({ what, reason, since }); };
  const anyBlind = [...tools.values()].some((t) => t.blind);
  if (!notes) {
    say(daily.waits, 'every delete, and the names of what waited', blank, now);
    for (const [key, why] of stray) say(daily.waits, key, why, now);
    for (const [repo, t] of tools) if (t.blind) say(daily.blind, repo, t.blind, now);
    return daily;
  }
  const { looks, net } = notes, from = new Map(); // from: the daily run that last looked at the repository
  if (notes.at && now - notes.at > LAPSE_MS) for (const l of Object.values(looks)) l.lapsed = true; // a daily run left no notes: it may have seen another answer
  const today = new Map(), quiet = new Set(), bare = new Set(), pruned = new Set(), odd = new Map(); // quiet: no look, and no other answer than its first look's
  const missed = (thing, was, sha) => { if (!(GONE.has(looks[thing]?.kind) && looks[thing].sha === sha) && !was.rest?.includes(thing.split('/')[1])) notes.seen.push([now, versionOf(thing)]); }; // a version that we no longer kept says nothing about the others

  for (const [repo, t] of tools) {
    const was = (notes.tools[repo] ??= {});
    from.set(repo, (was.at ??= now));
    if (t.blind) { // no look, but what GitHub did say counts
      say(daily.blind, repo, t.blind, (was.blind ??= now));
      for (const [thing, look] of Object.entries(looks)) if (thing.startsWith(`${repo}/`) && otherwise(t, folderOf, thing, look)) delete looks[thing];
      for (const tag of t.gone) if (!t.moved?.has(tag)) missed(`${repo}/${tag}`, was);
      for (const [thing, { kind, sha }] of t.files) if (kind) missed(thing, was, sha);
      continue;
    }
    delete was.blind; was.at = now;
    if (t.none) { // private, renamed, deleted and a fault look alike in it
      if (!was.none) { was.none = now; notes.seen.push([now, `${repo}/*`]); }
      if (held.get(repo)?.size) say(daily.waits, `${repo} (${[...held.get(repo).keys()].join(', ')})`, t.none, was.none);
      continue;
    }
    delete was.none;
    for (const tag of t.gone) {
      const thing = `${repo}/${tag}`, to = t.moved?.get(tag);
      if (to && !standsHere(folderOf(repo, to), t.named.get(to))) { if (looks[thing]?.kind === 'moved') quiet.add(thing); odd.set(thing, { why: `its Release was moved to ${to}, which is not here whole with an archive` }); continue; }
      if (!to) missed(thing, was);
      today.set(thing, to ? 'moved' : 'gone');
    }
    for (const [tag, folder] of held.get(repo) ?? []) {
      const r = t.named.get(tag), thing = `${repo}/${tag}`, at = (name) => r?.assets.find((a) => a.name === name);
      const unsigned = [...folder].filter(([name, h]) => !h.sha || (at(name) && !at(name).digest)).map(([name]) => name);
      if (unsigned.length) {
        const names = (head, test) => { const l = [...folder].filter(test).map(([name]) => name).join(', '); return l && head + l; };
        bare.add(thing); odd.set(thing, { why: `no checksum on record for ${unsigned.join(', ')}, here or at GitHub: nothing in this folder is deleted${r ? names('. GitHub does not name ', ([name]) => !at(name)) + names('. GitHub names another checksum for ', ([name, h]) => h.sha && at(name)?.digest && at(name).digest !== h.sha) : '. GitHub does not name the version'}`, now: true });
      }
      if (!r || unsigned.length || t.kept.includes(r)) continue;
      if (!t.kept.every((k) => compareVersions(tag, k.tag) < 0)) odd.set(thing, { why: readVersion(tag) ? 'it is none that we keep, but it does not rank below each of those' : 'its tag is no version that can be ranked' });
      else if (!intact(folder, r)) odd.set(thing, { why: 'an old version, and GitHub no longer has each of its files with our checksum: this may be the last copy', now: true });
      else if (!t.kept.every((k) => standsHere(folderOf(repo, k.tag), k))) { if (looks[thing]?.kind === 'old') quiet.add(thing); odd.set(thing, { why: 'an old version, but one that we keep is not here whole with an archive' }); } else today.set(thing, 'old');
    }
    for (const [thing, { kind, how, sha }] of t.files) {
      odd.set(thing, { why: how });
      if (kind) { missed(thing, was, sha); today.set(thing, kind); } else if (kind === null && looks[thing]?.sha === sha) quiet.add(thing);
    }
    for (const { tag } of t.kept) {
      const thing = `${repo}/${tag}`, folder = folderOf(repo, tag), away = (name) => ['out', 'lost'].includes(today.get(`${thing}/${name}`));
      if (!bare.has(thing) && hasArchive(folder) && [...folder.keys()].filter((name) => isArchive(name) || name === SUMS).every(away)) { pruned.add(thing); odd.set(thing, { why: 'every archive is gone at GitHub together: our own prune, or a withdrawal', now: true }); }
    }
    was.rest = [...t.named.keys()].filter((tag) => folderOf(repo, tag) && !t.kept.some((r) => r.tag === tag));
  }
  for (const [key, why] of stray) odd.set(key, { why, now: true });

  // today's answers against the looks of the days before
  for (const [thing, kind] of today) {
    const { sha } = tools.get(thing.split('/')[0]).files.get(thing) ?? {}, l = looks[thing];
    if (l?.kind === kind && l.sha === sha) { if (l.lapsed) { l.since = now; delete l.lapsed; } continue; }
    const several = GONE.has(kind) && Object.entries(looks).find(([k, l]) => l.several && (k === thing || k.startsWith(`${thing}/`)))?.[1].several;
    looks[thing] = { kind, sha, since: now, from: from.get(thing.split('/')[0]), files: [], ...(several ? { several } : {}) };
  }
  for (const thing of Object.keys(looks)) {
    const t = tools.get(thing.split('/')[0]);
    if (t?.blind || (t?.none && looks[thing].several) || today.has(thing) || quiet.has(thing)) continue;
    delete looks[thing];
  }
  const going = [];
  for (const [thing, kind] of today) {
    const [repo, tag, file] = thing.split('/'), version = `${repo}/${tag}`, look = looks[thing], t = tools.get(repo), folder = folderOf(repo, tag);
    if (GONE.has(kind) && notes.seen.some(([at, v]) => v !== version && at >= look.from)) look.several ??= now;
    if (!odd.has(thing)) odd.set(thing, GONE.has(kind) ? { why: 'GitHub no longer names it' } : { why: 'an old version on its way out, at a second look', calm: true });
    if (bare.has(version) || pruned.has(version) || kind === 'lost') continue;
    delete look.wait; const wait = (reason, since) => { look.wait = { reason, since }; say(daily.waits, thing, reason, since); };
    if (look.several) { wait('it went missing or changed within the same days as something else of ours', look.several); continue; }
    if (now - look.since < HOLD_MS) continue;
    if (kind === 'gone' && !t.kept.some((r) => standsHere(folderOf(repo, r.tag), r))) { wait('it is the last one that stands here with an archive', look.since); continue; }
    if (anyBlind && GONE.has(kind)) { say(daily.later, thing, 'it was to go, and waits until every repository answers', look.since); continue; } // old ones go on: they would pile up past the requests of a run
    const files = (file ? [file] : [...folder.keys()]).map((name) => ({ name, up: folder.get(name).up }));
    if (files.some((f) => f.up >= now)) continue; // stored after this run began: another run's
    Object.assign(look, { files, going: now }); going.push(thing);
  }

  // the net
  const stands = (thing) => { const [repo, tag, file] = thing.split('/'); return stray.has(thing) || (file === undefined ? !!folderOf(repo, tag)?.size : !!folderOf(repo, tag)?.has(file)); };
  for (const thing of unlisted ? [] : new Set([...Object.keys(net), ...odd.keys()])) {
    const t = tools.get(thing.split('/')[0]);
    if (t && (t.blind || t.none)) continue;
    if (!stands(thing)) { delete net[thing]; continue; }
    const e = (net[thing] ??= { since: now, runs: 0, turns: 0, good: 0 }); // turns: how often it came back after a good day
    e.runs++;
    if (odd.has(thing)) Object.assign(e, { turns: e.turns + (e.good ? 1 : 0), good: 0, why: odd.get(thing).why, calm: odd.get(thing).calm, now: odd.get(thing).now }); else if (++e.good >= NET_RUNS || e.calm) delete net[thing];
  }
  notes.seen = notes.seen.filter(([at]) => at >= Math.min(...[...tools.keys()].map((repo) => notes.tools[repo].at), ...Object.values(looks).map((l) => l.from)));
  notes.at = now;

  // the names first, then the deletes
  try { await writeNotes(bucket, notes); } catch {
    say(daily.waits, 'every delete', `its own notes (${NOTES}) could not be written`, now); markers.clear();
    for (const thing of going.splice(0)) Object.assign(looks[thing], { files: [], going: undefined });
  }
  for (const thing of going) {
    const [repo, tag] = thing.split('/'), look = looks[thing], before = look.files.length; let fault = 'the bucket did not delete it';
    if (look.kind === 'other') { const e = await replace(repo, tag, look.files[0].name); if (e) fault = `the new file could not be put in, and the old one stands: ${e}`; } else {
      try { await bucket.delete(look.files.map((f) => `${repo}/${tag}/${f.name}`)); } catch { /* the list after it tells what is left */ }
      try { held.get(repo).set(tag, new Map((await listAll(bucket, `${repo}/${tag}/`)).map((o) => [o.key.split('/')[2], fact(o)]))); } catch { fault = 'the bucket could not be listed after the delete'; }
    }
    reap(notes, thing, (key) => folderOf(repo, tag)?.get(key.split('/')[2])?.up);
    out.pruned += before - (looks[thing]?.files.length ?? 0);
    if (looks[thing]) looks[thing].fault = fault;
  }
  const orphans = [...markers].filter((key) => { const [, repo, file, ...more] = key.split('/'); return !more.length && file.endsWith('.json') && tools.has(repo) && !folderOf(repo, file.slice(0, -5))?.size; });
  if (orphans.length) try { await bucket.delete(orphans); } catch { /* the next daily run's */ }
  if (going.length) try { await writeNotes(bucket, notes); } catch { /* the next daily run finds the names, and tells them again */ }

  for (const [thing, l] of Object.entries(looks)) if (l.wait && (blindOf(thing) || quiet.has(thing))) say(daily.waits, thing, l.wait.reason, l.wait.since);
  for (const [thing, l] of Object.entries(looks)) if (l.refused) say(daily.refused, thing, `${l.fault ?? 'the bucket did not delete it'} (${l.files.map((f) => f.name).join(', ')})`, l.refused);
  for (const [thing, e] of Object.entries(net)) {
    if (named.has(thing) || (thing !== versionOf(thing) && net[versionOf(thing)]?.now) || !((e.now && !e.good) || (e.runs >= NET_RUNS && (e.turns || !e.good))) || tools.get(thing.split('/')[0])?.none) continue;
    say(daily.waits, thing, (e.why ?? 'no reason known') + (e.turns ? '; the answers on it change from day to day' : ''), e.since);
  }
  return daily;
}

// ---- the mails ----
// A text is one line: controls, line separators and runs of blanks become one space. No regex, no typed escape.
const oneLine = (s) => Array.from(String(s), (c) => { const n = c.codePointAt(0); return n <= 32 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029 ? ' ' : c; }).join('').replace(/ +/g, ' ').trim();
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

const HOW = {
  gone: 'withdrawn: the list at GitHub did not name it, and its own name there answered 404 or a draft',
  out: 'taken out at GitHub: the version no longer named it, and its own address there answered 404',
  other: 'replaced: GitHub named another checksum for it, and the new file stands here now',
};
// The daily mail, or null when there is nothing to tell. Old versions come last, and never alone.
export function buildDailyMail({ org, at, site, daily }) {
  const { waits, refused, blind, later, notes } = daily, owed = notes?.owed ?? [];
  const isOld = (o) => o.kind === 'old' || o.kind === 'moved';
  const done = owed.filter((o) => !isOld(o)), old = owed.filter(isOld), lines = [`${org} release mirror, daily run ${at}.`];
  if (!done.length && !waits.length && !refused.length && !blind.length && !later.length) return null;
  if (done.length) {
    lines.push('', 'Deleted from the bucket. The zone\'s cache can still give it out. If it was withdrawn for harm, clear these addresses now and open one in a private window.');
    for (const o of done) {
      lines.push(`  ${oneLine(o.thing)}, ${HOW[o.kind]}, on ${o.days.map(dayOf).join(' and ')}`);
      for (const f of o.files) lines.push('    ' + oneLine(`${site ? `https://${site}/` : ''}${o.thing}/${f}`));
    }
  }
  const part = (head, list) => { if (list.length) lines.push('', head, ...list.map((l) => '  ' + oneLine(`${l.what}: ${l.reason}; since ${dayOf(l.since)}`))); };
  part('Waits for you. Look at GitHub first: what must go is taken away there, or the next daily run copies it again. Then delete it in the bucket, clear the cache, and see the 404:', waits);
  part('Refused, and tried again every day:', refused);
  part('Not looked at. While one gives no answer, nothing that was withdrawn or replaced is deleted:', blind);
  part('Due, and waiting for that:', later);
  if (old.length) lines.push('', 'Old versions cleaned since the last mail:', ...old.map((o) => '  ' + oneLine(`${o.thing}: ${o.kind === 'moved' ? 'moved, and GitHub no longer has its files' : 'newer ones are kept'}, on ${dayOf(o.days[1])}`)));
  const count = (kinds) => done.filter((o) => kinds.includes(o.kind)).length, other = count(['other']);
  return { subject: `[${org} mirror] ${count(['gone', 'out'])} withdrawn, ${other ? `${other} replaced, ` : ''}${waits.length} waits for you, ${refused.length} refused, ${blind.length} not looked at`, text: lines.join('\n') + '\n' };
}

// ---- the failure mail: ONE mail at the first failed run (FAIL_RUNS), once per trouble spell ----
const count = (fails) => `${fails} failed run${fails === 1 ? '' : 's'}`;
export function buildFailureMail({ org, fails, run }) {
  const lines = [`${org} release mirror, run ${run.at}: ${count(fails)} in a row.`, '', 'Failing in the last run:'];
  for (const p of run.problems.slice(0, MAIL_LINES)) lines.push('  ' + oneLine(p).slice(0, 200));
  if (run.errors > Math.min(run.problems.length, MAIL_LINES)) lines.push(`  and ${run.errors - Math.min(run.problems.length, MAIL_LINES)} more`);
  lines.push('', 'The last run is also in .mirror/last-run.json on the bucket. One mail per trouble spell: the next one comes only when a run fails after a clean daily run.');
  return { subject: `[${org} mirror] release mirror: ${count(fails)}`, text: lines.join('\n') + '\n' };
}

// After every run. What the daily mail told leaves the notes only once the mail service has taken it. Then .mirror/streak.json: runs in a row with an error, one mail at FAIL_RUNS,
// tried again by the next failed run; a clean run ends the spell. Written only when it changed.
export async function settle({ bucket, run, send, to, from, site, org = 'TheColliery' }) {
  const out = { fails: 0, mailed: false, told: false };
  const mail = run.daily ? buildDailyMail({ org, at: run.at, site, daily: run.daily }) : null;
  if (mail && send && to && from) {
    try { await send({ to, from, ...mail }); out.told = true; } catch (e) { out.tellError = String(e?.code ?? e?.message ?? e).slice(0, 120); }
    const { notes } = run.daily;
    if (out.told && notes?.owed.length) { notes.owed = []; try { await writeNotes(bucket, notes); } catch { /* it is told again tomorrow */ } }
  }
  let prev = { fails: 0, reported: false };
  const file = await bucket.get(STREAK);
  if (file) {
    try { prev = { fails: 0, reported: false, ...JSON.parse(await file.text()) }; } catch { prev = { fails: 0, reported: false }; }
  }
  let next = { fails: 0, reported: false };
  if (run.errors > 0) {
    next = { fails: Math.min((prev.fails || 0) + 1, FAIL_RUNS), reported: !!prev.reported };
    if (next.fails >= FAIL_RUNS && !next.reported && send && to && from) {
      try {
        await send({ to, from, ...buildFailureMail({ org, fails: next.fails, run }) });
        next.reported = true; out.mailed = true;
      } catch (e) { next.mailError = String(e?.code ?? e?.message ?? e).slice(0, 120); }
    } else if (prev.mailError) next.mailError = prev.mailError;
  }
  out.fails = next.fails;
  if (JSON.stringify(next) !== JSON.stringify({ fails: prev.fails || 0, reported: !!prev.reported, ...(prev.mailError ? { mailError: prev.mailError } : {}) })) await bucket.put(STREAK, JSON.stringify(next));
  return out;
}
