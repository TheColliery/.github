// The Release mirror (UMB-445, BB-30 "ลิงก์เดียว"): copies the org repositories' newest Releases from GitHub into an R2 bucket served on a forge hostname,
// under <repo>/<tag>/<file>, and keeps the latest `keep` releases per repository. Zero dependency beyond the Workers runtime and the R2 binding; no R2 token
// (the binding is the grant). GitHub is read through its REST API with one read key, a Worker secret (card BB-952): an address of a Worker shares GitHub's limit for
// requests without a key and is refused there (measured 2026-10-04).
//
// Per run (worker.mjs calls runOnce for a webhook delivery, with that one repository, and once a day for the whole list): ask for each repository's releases, one
// request, which names the assets with their size and checksum; for a release whose marker (.mirror/<repo>/<tag>.json) does not name the same files, copy each asset
// through the binding with the checksum GitHub published enforced by R2, and write the marker LAST, so a half-copied release is finished next run and never looks
// done. Then delete, by name, every key of that repository whose tag is no longer among the newest `keep`. Free-plan budget (Cloudflare docs read 2026-10-05): 50
// external subrequests per invocation, so BUDGET stops the run early and the remainder waits for the next run; R2 binding calls are not external subrequests.

export const USER_AGENT = 'TheColliery-release-mirror/1 (+https://thecolliery.org)';
export const BUDGET = 45; // external fetches per run, 5 under the Free plan's 50
const DOWNLOAD_COST = 2; // the API answers an asset's address with a redirect to the file's host: count both
export const TOKEN_NAME = 'GITHUB_PUBLIC_READ_TOKEN';
const TOKEN = /^[\x21-\x7e]{1,512}$/; // a value a header can carry: a stray line break would come back quoted in an error's text
const PER_PAGE = 10; // releases asked for in one request; `keep` is 5 at most
const FETCH_TIMEOUT_MS = 15000;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const API = 'https://api.github.com';
const MARKER_DIR = '.mirror';
const LAST_RUN = `${MARKER_DIR}/last-run.json`;
const STREAK = `${MARKER_DIR}/streak.json`;
export const FAIL_RUNS = 1; // failed runs in a row before ONE mail: the first one, since the cron runs once a day and three would be three days (UMB-454, 2026-12-25)
const MAIL_LINES = 10;

const safeSegment = (s) => typeof s === 'string' && SEGMENT.test(s) && s !== '.' && s !== '..' && !s.includes('..');

// a name for one object key: every segment must be a plain name, never a path
export function assetKey(repo, tag, file) {
  for (const s of [repo, tag, file]) if (!safeSegment(s)) throw new Error('unsafe key segment ' + JSON.stringify(String(s).slice(0, 40)));
  return `${repo}/${tag}/${file}`;
}

// the published releases of an API answer (GET /repos/<org>/<repo>/releases), the newest first by the day they were published, each { tag, assets }. A draft and a tag that
// could not be one safe key segment are left out. An asset that is not fully uploaded, or whose address is not this repository's own at the API, has the address null.
export function parseReleases(list, { org, repo }) {
  if (!Array.isArray(list)) throw new Error('no list of releases');
  const own = `${API}/repos/${org}/${repo}/releases/assets/`.toLowerCase();
  const out = [];
  for (const r of list.filter((x) => x && x.draft !== true && safeSegment(x.tag_name)).sort((a, b) => (Date.parse(b.published_at) || 0) - (Date.parse(a.published_at) || 0))) {
    if (out.some((x) => x.tag === r.tag_name)) continue;
    const assets = (Array.isArray(r.assets) ? r.assets : []).map((a) => {
      const url = String(a?.url ?? '');
      const sound = a?.state === 'uploaded' && url.toLowerCase().startsWith(own) && /^\d+$/.test(url.slice(own.length));
      return { name: String(a?.name ?? ''), size: a?.size, url: sound ? url : null, digest: /^sha256:([0-9a-f]{64})$/.exec(a?.digest ?? '')?.[1] ?? null };
    });
    out.push({ tag: r.tag_name, assets });
  }
  return out;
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

// Two requests and no other: one to the API, the only one that carries the key, and one to the host the API names for a file, without it. Neither follows a redirect by itself.
const askApi = (fetchFn, token, url, accept) => fetchFn(url, { headers: { 'user-agent': USER_AGENT, accept, authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
async function download(fetchFn, token, url) {
  const res = await askApi(fetchFn, token, url, 'application/octet-stream');
  if (res.status < 300 || res.status > 399) return res;
  let to;
  try { to = new URL(res.headers.get('location') ?? ''); } catch { to = null; }
  if (to?.protocol !== 'https:' || !to.hostname.endsWith('.githubusercontent.com')) throw new Error('the API named no file host of GitHub'); // the address is not quoted: it is signed
  return fetchFn(to.href, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

// What was stored after this run began is another run's: a delivery can copy a newer release while this run still holds the older list.
async function pruneRepo(bucket, repo, keep, began) {
  const doomed = [];
  for (const prefix of [`${repo}/`, `${MARKER_DIR}/${repo}/`]) {
    let cursor;
    do {
      const page = await bucket.list({ prefix, cursor, limit: 1000 });
      for (const o of page.objects) {
        const seg = o.key.split('/');
        const tag = prefix === `${repo}/` ? seg[1] : (seg[2] ?? '').replace(/\.json$/, '');
        if (!keep.includes(tag) && !(o.uploaded >= began)) doomed.push(o.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  for (let i = 0; i < doomed.length; i += 1000) await bucket.delete(doomed.slice(i, i + 1000));
  return doomed.length;
}

// one asset: skip when the bucket already holds it with the same published checksum recorded, else stream it in with that checksum enforced by R2 (the
// stored length must equal the length the server announced and the size the API names); the checksum is recorded on the object for the next run's skip.
async function copyAsset({ bucket, fetchFn, token, key, asset }) {
  if (asset.digest) {
    const have = await bucket.head(key);
    if (have?.customMetadata?.sha256 === asset.digest) return { ok: true, copied: false, size: have.size };
  }
  const res = await download(fetchFn, token, asset.url);
  if (!res.ok) return { ok: false, error: `download HTTP ${res.status}`, cost: DOWNLOAD_COST };
  const opts = { httpMetadata: { contentType: typeOf(asset.name) } };
  if (asset.digest) { opts.sha256 = asset.digest; opts.customMetadata = { sha256: asset.digest }; }
  const announced = Number(res.headers.get('content-length'));
  const body = Number.isInteger(announced) && announced > 0 ? res.body : await res.arrayBuffer();
  let stored;
  try { stored = await bucket.put(key, body, opts); } catch { return { ok: false, error: 'put refused (checksum or length)', cost: DOWNLOAD_COST }; }
  if ([announced, asset.size].some((n) => Number.isInteger(n) && n > 0 && stored.size !== n)) { await bucket.delete(key); return { ok: false, error: 'stored length differs from the announced length', cost: DOWNLOAD_COST }; }
  return { ok: true, copied: true, size: stored.size, cost: DOWNLOAD_COST };
}

// does the marker name the same files the release holds now, and does the bucket still hold each? A file added, taken away or put in another's place after the copy, or one that another run deleted, makes the release one to copy again
async function isDone(bucket, key, assets, folder) {
  const file = await bucket.get(key);
  if (!file) return false;
  let files;
  try { ({ files } = JSON.parse(await file.text())); } catch { return false; }
  // a marker from before the REST reader holds no checksum: its name and size decide
  if (!Array.isArray(files) || files.length !== assets.length || !assets.every((a) => files.some((f) => f?.name === a.name && f.size === a.size && (!f.sha256 || f.sha256 === a.digest)))) return false;
  for (const a of assets) if (!(await bucket.head(folder + a.name))) return false;
  return true;
}

export async function runOnce({ config, bucket, fetchFn, now, token }) {
  const out = { at: new Date(now).toISOString(), repos: config.repos.length, copied: 0, releasesDone: 0, deferred: 0, pruned: 0, errors: 0, problems: [] };
  let left = BUDGET;
  const note = (repo, tag, what) => { out.errors++; if (out.problems.length < 10) out.problems.push(`${repo}${tag ? '@' + tag : ''}: ${what}`); };
  const wanted = [];
  const keyed = TOKEN.test(token ?? '');
  if (!keyed) note(config.org, '', `the secret ${TOKEN_NAME} is not set, or is no key: nothing was asked`);
  for (const repo of keyed ? config.repos : []) {
    if (left < 1) { out.deferred++; continue; }
    left--;
    try {
      const res = await askApi(fetchFn, token, `${API}/repos/${config.org}/${repo}/releases?per_page=${PER_PAGE}`, 'application/vnd.github+json');
      if (!res.ok) { note(repo, '', `release list HTTP ${res.status}${res.status === 401 ? `, the key in ${TOKEN_NAME} is refused` : ''}`); continue; }
      const page = await res.json();
      const releases = parseReleases(page, { org: config.org, repo }).slice(0, config.keep);
      // a full page with too few releases to keep may hide older ones behind it: nothing is deleted on its word
      if (releases.length) wanted.push({ repo, releases, whole: releases.length === config.keep || page.length < PER_PAGE });
    } catch (e) { note(repo, '', 'release list ' + String(e?.message ?? e).slice(0, 80)); }
  }
  for (const { repo, releases, whole } of wanted) {
    for (const { tag, assets } of releases) {
      const marker = `${MARKER_DIR}/${repo}/${tag}.json`;
      if (await isDone(bucket, marker, assets, `${repo}/${tag}/`)) continue;
      let complete = true; const files = [];
      for (const asset of assets) {
        let key;
        try { key = assetKey(repo, tag, asset.name); } catch { note(repo, tag, 'unsafe asset name'); complete = false; continue; }
        if (!asset.url) { note(repo, tag, `${asset.name}: not uploaded yet, or no address of its own`); complete = false; continue; }
        if (left < DOWNLOAD_COST) { complete = false; out.deferred++; break; }
        let r;
        try { r = await copyAsset({ bucket, fetchFn, token, key, asset }); } catch (e) { r = { ok: false, error: String(e?.message ?? e).slice(0, 80), cost: DOWNLOAD_COST }; }
        left -= r.cost ?? 0;
        if (!r.ok) { complete = false; note(repo, tag, `${asset.name}: ${r.error}`); continue; }
        if (r.copied) out.copied++;
        files.push({ name: asset.name, size: r.size, ...(asset.digest ? { sha256: asset.digest } : {}) });
      }
      if (complete) { await bucket.put(marker, JSON.stringify({ repo, tag, files, at: out.at })); out.releasesDone++; }
    }
    if (whole) out.pruned += await pruneRepo(bucket, repo, releases.map((r) => r.tag), new Date(now));
  }
  await bucket.put(LAST_RUN, JSON.stringify(out));
  return out;
}

// ---- the failure mail (UMB-454, BB-46 (1)): ONE mail at the first failed run (FAIL_RUNS), once per trouble spell ----
// A text is one line: controls, line separators and runs of blanks become one space. No regex, no typed escape.
const oneLine = (s) => Array.from(String(s), (c) => { const n = c.codePointAt(0); return n <= 32 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029 ? ' ' : c; }).join('').replace(/ +/g, ' ').trim();

const count = (fails) => `${fails} failed run${fails === 1 ? '' : 's'}`;
export function buildFailureMail({ org, fails, run }) {
  const lines = [`${org} release mirror, run ${run.at}: ${count(fails)} in a row.`, '', 'Failing in the last run:'];
  for (const p of run.problems.slice(0, MAIL_LINES)) lines.push('  ' + oneLine(p).slice(0, 200));
  if (run.errors > Math.min(run.problems.length, MAIL_LINES)) lines.push(`  and ${run.errors - Math.min(run.problems.length, MAIL_LINES)} more`);
  lines.push('', 'The last run is also in .mirror/last-run.json on the bucket. One mail per trouble spell: the next one comes only when a run fails after a clean daily run.');
  return { subject: `[${org} mirror] release mirror: ${count(fails)}`, text: lines.join('\n') + '\n' };
}

// Called after every run. The streak (.mirror/streak.json) counts consecutive runs with an error; the mail goes out at FAIL_RUNS, once, and a clean run ends the
// spell. A failed send leaves the spell unreported, so the next failed run tries again; a missing mail binding only counts. The file is written only when it changed.
export async function settle({ bucket, run, send, to, from, org = 'TheColliery' }) {
  let prev = { fails: 0, reported: false };
  const file = await bucket.get(STREAK);
  if (file) {
    try { prev = { fails: 0, reported: false, ...JSON.parse(await file.text()) }; } catch { prev = { fails: 0, reported: false }; }
  }
  const out = { fails: 0, mailed: false };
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
