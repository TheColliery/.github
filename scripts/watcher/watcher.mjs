// The change watcher: ONE code for every Cloudflare account's Cron Worker (BB-28, UMB-445). The source list is configuration (sources/<instance>.mjs, a
// data-only module), never code. Zero dependency beyond the Workers runtime: fetch, Response, crypto.subtle, TextDecoder, AbortSignal, nothing imported.
//
// Per run (worker.mjs calls runOnce once per Cron tick): pick the sources due this hour, fetch each with a User-Agent that names TheColliery and the forge
// and with the stored validators (ETag / Last-Modified), compare the entry key with the stored state, write state ONLY when something changed, and when
// anything changed send ONE digest email for the whole run. State is a single KV key, so a quiet run costs one read and no write.
// Free-plan budget (Cloudflare docs read 2026-10-04): 10 ms CPU per Cron run (network wait not counted), 50 external subrequests, KV 1,000 writes a day.
// So a body is read to BODY_CAP bytes only, a feed is scanned for ENTRY_LOOKAHEAD entries, and validateConfig() holds maxPerRun under the subrequest budget.

export const USER_AGENT = 'TheColliery-change-watcher/1 (+https://thecolliery.org)';
export const BODY_CAP = 65536; // GitHub atom feeds run 6-780 KB with the newest entry first; 64 KB reaches the first kept entry of every feed we ship but three, which carry their own bodyCap (measured 2026-12-21, UMB4-388)
// A source may read further than the default with `bodyCap` (UMB4-230): Claude's product-wide changelog is one HTML page of ~700 KB whose first entry link stands at ~78 KB. The ceiling keeps one source's
// decode and scan inside the Free plan's 10 ms CPU per run (unmeasured, ANTENNA.md section 3); a page whose entry sits past its bodyCap is a loud `no entry found`, never a silent same.
export const BODY_CAP_MAX = 262144;
const ENTRY_LOOKAHEAD = 10;
const FETCH_TIMEOUT_MS = 8000;
const POOL = 6; // simultaneous outgoing connections per request on every plan (Cloudflare limits page)
const FAIL_REPORT_AT = 3; // consecutive failed runs before a source is reported, once
const HIST_LEN = 8; // a source's last runs kept as 'f' (failed) and '.' (answered), so a flapping source shows
const FLAP_AT = 4; // failures within that window that report a source even when no three came in a row
export const CHANGE_LIST_MARK = '--- change list (JSON lines, schema v1) ---'; // the machine-readable foot of every digest (UMB-453)
const LINK_CAP = 500;
const TITLE_CAP = 200; // a title in the mail and in state; a feed entry can carry far more
// whitespace, C0/C1 controls and the Unicode line separators: none may reach a link or an error text that goes into a mail body
const UNSAFE = new RegExp('[\\x00-\\x20\\x7f-\\x9f' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const oneLine = (s) => String(s).replace(UNSAFE, ' ').replace(/ +/g, ' ').trim();
const KINDS = ['atom', 'rss', 'headings', 'raw', 'incidents'];
const SOURCE_FIELDS = ['id', 'name', 'url', 'kind', 'everyHours', 'ignoreTitle', 'tier', 'keyPattern', 'until', 'bodyCap'];
const DAY_MS = 86400000;
// until: 'YYYY-MM-DD', the last UTC day the cron reads a source (a dated drop, 19c): the row stays in the registry and pickRun leaves it from the next day on
const untilEnd = (s) => Date.parse(s.until + 'T00:00:00Z') + DAY_MS;
const isCalendarDate = (v) => { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const ms = Date.parse(v + 'T00:00:00Z'); return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v; };
export const TIERS = ['hot', 'cold']; // a COLD source stays in the registry and leaves the cron: scripts/watcher/cold-read.mjs reads it by hand (the owner 2026-11-10: hot data and cold data)

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unwrap = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const entities = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name.toLowerCase()] ?? m));
// Tags are stripped by character, not by a regex: every "<" opens a tag that runs to the next ">" (or to the end), so no nesting or unterminated tag can leave a
// "<" behind (CodeQL js/incomplete-multi-character-sanitization). Entities decode AFTER, so an escaped bracket in a title stays text.
const stripTags = (s) => { let out = ''; let inTag = false; for (const ch of s) { if (ch === '<') inTag = true; else if (ch === '>' && inTag) inTag = false; else if (!inTag) out += ch; } return out; };
const decode = (s) => entities(unwrap(s));
const clean = (s) => entities(stripTags(unwrap(s))).replace(/\s+/g, ' ').trim();
const tag = (block, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block); return m ? clean(m[1]) : ''; };

// atom or RSS: the first entry whose title is not ignored.
const FEED_ENTRY = /<(entry|item)[\s>][\s\S]*?<\/\1>/gi; // one whole entry; matchAll copies it, so its lastIndex is never shared
export function parseFeed(text, { ignoreTitle } = {}) {
  const skip = ignoreTitle ? new RegExp(ignoreTitle, 'i') : null;
  let seen = 0;
  for (const m of text.matchAll(FEED_ENTRY)) {
    if (seen++ >= ENTRY_LOOKAHEAD) break;
    const block = m[0];
    const title = tag(block, 'title');
    if (skip && skip.test(title)) continue;
    const href = /<link\b[^>]*\bhref="([^"]+)"/i.exec(block);
    const link = (href ? decode(href[1]) : tag(block, 'link')).replace(UNSAFE, '');
    const key = tag(block, 'id') || tag(block, 'guid') || link || title;
    if (!key) continue;
    return { key, title, link, updated: tag(block, 'updated') || tag(block, 'pubDate') || tag(block, 'published') };
  }
  return null;
}

// an HTML changelog page: its first three headings stand for "what the page says is newest".
export function headingsKey(html) {
  const heads = [];
  for (const m of html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const t = clean(m[1]);
    if (t) heads.push(t);
    if (heads.length === 3) break;
  }
  return heads.length ? { key: heads.join(' | '), title: heads[1] ?? heads[0], link: '', updated: '', short: heads.length < 3 } : null;
}

// a raw page keyed on the FIRST match of a pattern (a version line, a dated heading) instead of on its whole content: a page whose body moves on every render (a build id, a
// counter) but whose newest release line holds still has news only when that line changes. Null when the pattern is absent: the caller reports "no entry found", never a silent same.
export function patternKey(text, pattern) {
  const m = new RegExp(pattern).exec(text);
  return m && m[0] ? { key: m[0].slice(0, 200), title: oneLine(m[0]).slice(0, TITLE_CAP), link: '', updated: '' } : null;
}

// a raw markdown or text file: the hash of what was read.
export async function rawKey(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const key = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  // a title for the digest: the first level 2-4 heading, else the first level 1 heading, else the "version" of an npm manifest (a package's latest dist-tag)
  // A status page's JSON titles with its newest incident (Statuspage lists them newest first), a Hugging Face model list with its newest model id.
  const title = (/^#{2,4}\s+(.+?)\s*$/m.exec(text) ?? /^#\s+(.+?)\s*$/m.exec(text)
    ?? /"incidents"\s*:\s*\[\s*\{[^{}]*?"name"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
    ?? /^\s*\[\s*\{\s*"_id"\s*:\s*"[^"]*"\s*,\s*"id"\s*:\s*"([^"]+)"/.exec(text)
    ?? /"version"\s*:\s*"([^"]+)"/.exec(text) ?? [])[1] ?? '';
  return { key, title: clean(title), link: '', updated: '' };
}

// A Statuspage v2 incident history (incidents.json): the ids of its newest incidents, so an incident that opens and closes between two reads still moves the key
// (the unresolved list forgets it), and an update to an incident already seen moves nothing (a hash of the body would). An incident object opens
// {"id","name","status","created_at"...}; a component inside it opens the same way but with status operational / degraded_performance / ..., so the status list tells the two apart.
// Newest first by created_at, whatever order the page lists them in. The page is read to BODY_CAP only; both pages we read list the newest first and stay inside it.
const INCIDENT_IDS = 5;
const INCIDENT = new RegExp(String.raw`\{"id":"([A-Za-z0-9_-]{6,40})","name":"((?:[^"\\]|\\.)*)","status":"(investigating|identified|monitoring|resolved|postmortem|scheduled|in_progress|verifying|completed)","created_at":"([^"]+)"`, 'g');
const IDS_ONLY = /^[A-Za-z0-9_-]{6,40}(?:,[A-Za-z0-9_-]{6,40})*$/;
const jsonText = (s) => { try { return JSON.parse('"' + s + '"'); } catch { return s; } };
export function incidentsKey(text, prevKey = '') {
  const found = [...text.matchAll(INCIDENT)].map((m) => ({ id: m[1], name: m[2], status: m[3], at: Date.parse(m[4]) || 0, index: m.index }));
  if (!found.length) return /"incidents"\s*:\s*\[\s*\]/.test(text) ? { key: 'none', title: '', link: '', updated: '' } : null;
  found.sort((a, b) => b.at - a.at || a.index - b.index);
  const top = found.slice(0, INCIDENT_IDS);
  // how many of the newest ids are new since the last read; a key from another kind (the old hash) or a first read counts none
  const seen = IDS_ONLY.test(prevKey) ? new Set(prevKey.split(',')) : null;
  const fresh = seen ? top.filter((i) => !seen.has(i.id)).length : 0;
  const href = /"shortlink"\s*:\s*"([^"]+)"/.exec(text.slice(top[0].index, top[0].index + 2000));
  const name = clean(jsonText(top[0].name));
  return {
    key: top.map((i) => i.id).join(','),
    title: `${name} (${top[0].status})${fresh > 1 ? ` +${fresh - 1} more new` : ''}`,
    link: href ? decode(href[1]).replace(UNSAFE, '') : '', updated: '',
  };
}

export async function keyFor(source, text, prev) {
  switch (source.kind) {
    case 'atom': case 'rss': return parseFeed(text, { ignoreTitle: source.ignoreTitle });
    case 'headings': return headingsKey(text);
    case 'raw': return source.keyPattern ? patternKey(text, source.keyPattern) : rawKey(text);
    case 'incidents': return incidentsKey(text, prev?.key);
    default: throw new Error('unknown kind ' + source.kind);
  }
}

// A feed entry, an incident id or a `raw` row's pattern match (a release line, an entry slug) is an IDENTITY, so a key that comes back (a feed retracts its newest entry, an incident falls out of the history and
// returns, a page's newest entry is replaced and restored) is the same item and is not reported twice: the last SEEN_MAX keys of such a source are remembered. A raw page WITHOUT a keyPattern or a heading list
// keys on its CONTENT, where a return to an earlier content is a real change, so they keep none.
const RECALL_KINDS = new Set(['atom', 'rss', 'incidents']);
const recalls = (source) => RECALL_KINDS.has(source.kind) || (source.kind === 'raw' && Boolean(source.keyPattern));
const SEEN_MAX = 8;
const CLAIM_WINDOW_MS = 5 * 60 * 1000; // two overlapping runs start within seconds of each other; an older claim is a finished run's
// the keys a source has shown, oldest first, the one now current last
const remember = (prev, key) => {
  const all = [...(prev?.seen ?? []), ...(prev?.key ? [prev.key] : []), key];
  return all.filter((k, i) => all.lastIndexOf(k) === i).slice(-SEEN_MAX);
};

// stateless cadence: a source with everyHours=n is due when (hour + its list index) % n === 0, so a list spreads over the hours by construction.
export const isDue = (source, index, hourNumber) => (hourNumber + index) % (source.everyHours || 1) === 0;
export function pickRun(sources, hourNumber, max) {
  const due = sources.filter((s, i) => s.tier !== 'cold' && !(s.until && hourNumber * 3600000 >= untilEnd(s)) && isDue(s, i, hourNumber)); // the list index stays the stagger slot, cold, dated out or not
  return { run: due.slice(0, max), deferred: due.slice(max) };
}

// The body to `cap` bytes, and whether it was cut there: one read past a body that fills the cap says whether the stream had more.
async function readCapped(response, cap = BODY_CAP) {
  const reader = response.body.getReader();
  const chunks = []; let got = 0;
  while (got <= cap) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return { text: new TextDecoder().decode(all.subarray(0, cap)), cut: got > cap };
}

// "No new entry" against "no entry found" (UMB4-388): a feed whose entries are all ignored has no news, but only when every entry the reader is
// owed was read whole: the whole feed, or the first ENTRY_LOOKAHEAD entries. A feed cut by its cap before its first kept entry is not quiet: the
// kept entry may stand past the cut, and reading `same` there would hide every release for good. Quiet also needs every entry it read to match
// the row's filter: with no filter nothing was ignored, and an entry this reader cannot name, beside ignored ones, is `no entry found`. A small feed whose entries are all ignored and whose last closing tag stands past the cap is loud too: a `bodyCap` on the row answers it.
const feedIsQuiet = (source, body, cut) => {
  if ((source.kind !== 'atom' && source.kind !== 'rss') || !source.ignoreTitle) return false;
  const ignored = new RegExp(source.ignoreTitle, 'i');
  let whole = 0;
  for (const [entry] of body.matchAll(FEED_ENTRY)) {
    if (!ignored.test(tag(entry, 'title'))) return false;
    if (++whole >= ENTRY_LOOKAHEAD) break;
  }
  return whole > 0 && (!cut || whole >= ENTRY_LOOKAHEAD);
};

// one source, one conditional GET. Never throws: a failure is a result.
export async function fetchSource(source, prev, fetchFn) {
  const headers = { 'user-agent': USER_AGENT };
  if (prev?.etag) headers['if-none-match'] = prev.etag;
  if (prev?.lastModified) headers['if-modified-since'] = prev.lastModified;
  try {
    const r = await fetchFn(source.url, { headers, redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (r.status === 304) return { source, status: 'same' };
    if (!r.ok) return { source, status: 'error', error: 'HTTP ' + r.status };
    const cap = source.bodyCap ?? BODY_CAP;
    const { text: body, cut } = await readCapped(r, cap);
    const found = await keyFor(source, body, prev);
    // a feed of nothing but ignored entries (an alpha-only run of tags) has no news: quiet, not broken; a body cut before any kept entry is an error
    // that names the cap, so the digest reports it once it repeats (feedIsQuiet)
    if (!found) return feedIsQuiet(source, body, cut) ? { source, status: 'same' } : { source, status: 'error', error: cut ? `no entry found inside bodyCap ${cap} (the body was cut there)` : 'no entry found' };
    // a key made of the page's CONTENT is blind past the cut: a raw page with no keyPattern, or a page cut before its third heading. The digest says so wherever it names the row
    const blind = cut && ((source.kind === 'raw' && !source.keyPattern) || found.short === true);
    const base = { source, ...(blind ? { readTo: cap } : {}), key: found.key, to: found.title.slice(0, TITLE_CAP), link: found.link, etag: r.headers.get('etag') || '', lastModified: r.headers.get('last-modified') || '' };
    if (!prev?.key) return { ...base, status: 'new' };
    if (prev.key === found.key) return { ...base, status: 'same' };
    if (recalls(source) && prev.seen?.includes(found.key)) return { ...base, status: 'same', returning: true };
    // a feed that mints a new id on every render but shows the same title at the same link has no news (a raw file or a heading list has no such pair: its key IS its content)
    if ((source.kind === 'atom' || source.kind === 'rss') && prev.title === base.to && (prev.link === undefined || prev.link === base.link)) return { ...base, status: 'same' };
    // a page keyed on its CONTENT whose newest heading held still: still a change (an entry was edited or a section added below it), but its line cannot read "X -> X" or "? -> ?" (19c)
    const sameTitle = (source.kind === 'raw' || source.kind === 'headings') && (prev.title || '') === base.to;
    return { ...base, status: 'changed', from: prev.title || '', ...(sameTitle ? { sameTitle: true } : {}) };
  } catch (e) {
    return { source, status: 'error', error: oneLine(e?.message ?? e).slice(0, 120) };
  }
}

// ONE digest for the whole run.
const readTo = (r) => (r.readTo ? ` (only its first ${r.readTo} bytes are read: a change after them is not seen)` : '');
export function buildDigest({ at, instance, results }) {
  const changed = results.filter((r) => r.status === 'changed');
  const baselined = results.filter((r) => r.status === 'new');
  const failing = results.filter((r) => r.status === 'error' && (r.fails === FAIL_REPORT_AT || r.flapping));
  const lines = [`${instance} change watcher, ${at}`, ''];
  if (changed.length) {
    lines.push(`Changed (${changed.length}):`);
    for (const r of changed) { lines.push(r.sameTitle ? `  ${r.source.name}: ${r.to ? `the page changed, its newest heading still "${r.to}"` : 'the page changed (no heading to name what is new)'}${readTo(r)}` : `  ${r.source.name}: ${r.from || '?'} -> ${r.to || '?'}${readTo(r)}`); if (r.link) lines.push(`    ${r.link}`); else lines.push(`    ${r.source.url}`); }
    lines.push('');
  }
  if (baselined.length) lines.push(`Baselined ${baselined.length} source(s), no earlier state to compare: ${baselined.map((r) => `${r.source.name} (${r.to || 'seen'})${readTo(r)}`).join(', ')}`, '');
  if (failing.length) {
    lines.push(`Failing (${failing.length}):`);
    for (const r of failing) lines.push(`  ${r.source.name} - ${r.error} ${r.flapping ? `in ${r.failedOf} of the last ${r.window} runs` : `for ${r.fails} runs in a row`} (${r.source.url})`);
    lines.push('');
  }
  const parts = [changed.length && `${changed.length} changed`, baselined.length && `${baselined.length} baselined`, failing.length && `${failing.length} failing`].filter(Boolean);
  const pick = (r) => ({ id: r.source.id, name: r.source.name, url: r.source.url, from: r.from, to: r.to, link: r.link, error: r.error });
  // One record per reported source, in the digest's own order. Absent fields are absent, not empty; every string is JSON-escaped, so one record is one line.
  const record = (kind, r) => {
    let host = '';
    try { host = new URL(r.source.url).hostname; } catch { /* validateConfig has already refused a bad URL */ }
    const o = { v: 1, instance, at, kind, id: r.source.id, site: r.source.name, host, url: r.source.url };
    if (r.link) o.link = String(r.link).slice(0, LINK_CAP);
    if (kind === 'changed' && r.from) o.from = String(r.from).slice(0, TITLE_CAP);
    if (kind !== 'failing' && r.to) o.to = String(r.to).slice(0, TITLE_CAP);
    if (kind === 'failing') o.error = r.error;
    return o;
  };
  const changes = [...changed.map((r) => record('changed', r)), ...baselined.map((r) => record('baselined', r)), ...failing.map((r) => record('failing', r))];
  lines.push(CHANGE_LIST_MARK, ...changes.map((c) => JSON.stringify(c)));
  return {
    subject: `[${instance} watcher] ${parts.join(', ')}`,
    text: lines.join('\n').trimEnd() + '\n',
    json: { at, instance, changed: changed.map(pick), baselined: baselined.map(pick), failing: failing.map(pick), changes },
  };
}

async function pooled(items, worker) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await worker(items[i]); } }));
  return out;
}

// a source's stored entry after a run: an answered run ends the failure streak and moves the window on; hist and rep are kept only while they say something
const tidy = (e) => { const o = { ...e }; if (!o.hist) delete o.hist; if (!o.rep) delete o.rep; return o; };
const answered = (e) => {
  if (!e) return e;
  const hist = ((e.hist ?? '') + '.').slice(-HIST_LEN);
  return tidy({ ...e, fails: 0, hist: hist.includes('f') ? hist : '', rep: hist.endsWith('...') ? false : !!e.rep });
};

// Another run committed this item while this one was fetching: the source already holds the key this run found, or the failure spell this run was about to report has been reported.
function committedElsewhere(r, prev, fresh) {
  if (!fresh) return false;
  if (r.status === 'changed' || r.status === 'new') return fresh.key === r.key;
  return !prev?.rep && fresh.rep === true;
}

// ONE ITEM IS REPORTED ONCE (the owner, 2026-10-09). The order of a run that reports is: take what other runs have committed since this run read the state (case 1, a slow or overlapping run) ->
// claim and WRITE THE STATE -> send -> record the digest. The state goes before the mail (case 2): a KV failure then stops the mail, and the next hour sends it once, where the old order mailed
// first and re-mailed every hour while the write kept failing; the price is that a mail binding that fails AFTER the state is written is not retried (at most once), and digest:last keeps its
// text with emailed false. The claim is this run's id written into the state and read back: of two runs that commit in the same moment, the one whose id is not read back gives way. KV has no
// compare-and-set and is eventually consistent between locations, so the claim is exact for runs that share a location and best effort otherwise; the fresh read before it is what catches a
// run that was slow, which is the usual shape of an overlap.
export async function runOnce({ config, kv, fetchFn, send, now, to, from, runId = globalThis.crypto.randomUUID() }) {
  const at = new Date(now).toISOString();
  const { run, deferred } = pickRun(config.sources, Math.floor(now / 3600000), config.maxPerRun);
  const state = (await kv.get('state', 'json')) ?? { v: 1, sources: {} };
  const next = { v: 1, sources: { ...state.sources } };
  const results = await pooled(run, (s) => fetchSource(s, state.sources[s.id], fetchFn));
  // the hello digest belongs to the first run that actually BASELINES something: a failed source leaves a {fails} stub in state, which is no baseline
  const firstEver = !Object.values(state.sources).some((s) => s.key);
  let dirty = false;
  const changedIds = [];
  const report = [];
  for (const r of results) {
    const id = r.source.id;
    const prev = state.sources[id];
    let entry;
    if (r.status === 'changed' || r.status === 'new') {
      entry = answered({ ...prev, key: r.key, title: r.to, link: r.link, etag: r.etag, lastModified: r.lastModified, ...(recalls(r.source) ? { seen: remember(prev, r.key) } : {}) });
      // a baseline is not a change: only the first run that baselines reports them (one hello digest); a source that comes due later is recorded silently
      if (r.status === 'changed' || firstEver) report.push(r);
    } else if (r.status === 'same' && r.returning) {
      // a key already reported came back: the stored newest entry follows the feed, nothing is reported
      entry = answered({ ...prev, key: r.key, title: r.to, link: r.link, etag: r.etag, lastModified: r.lastModified, seen: remember(prev, r.key) });
    } else if (r.status === 'same') {
      // a refreshed validator is state too: persisting it spares the next run a full body
      entry = answered(r.key ? { ...prev, etag: r.etag || prev?.etag || '', lastModified: r.lastModified || prev?.lastModified || '' } : prev);
    } else {
      const hist = ((prev?.hist ?? '') + 'f').slice(-HIST_LEN);
      const failedOf = [...hist].filter((c) => c === 'f').length;
      const fails = Math.min(FAIL_REPORT_AT, (prev?.fails ?? 0) + 1);
      // reported once per trouble spell: three in a row, or FLAP_AT failures in the window; a spell ends after three answered runs
      const due = !prev?.rep && (fails === FAIL_REPORT_AT || failedOf >= FLAP_AT);
      Object.assign(r, { fails, flapping: fails < FAIL_REPORT_AT, failedOf, window: hist.length });
      if (due) report.push(r);
      entry = tidy({ ...prev, fails, hist, rep: !!prev?.rep || due });
    }
    if (JSON.stringify(entry) !== JSON.stringify(prev)) { next.sources[id] = entry; dirty = true; changedIds.push(id); }
  }
  const summary = {
    checked: results.length, deferred: deferred.length,
    changed: results.filter((r) => r.status === 'changed').length, baselined: results.filter((r) => r.status === 'new').length,
    errors: results.filter((r) => r.status === 'error').length, emailed: false,
  };
  if (!report.length) {
    if (dirty) await kv.put('state', JSON.stringify(next));
    return summary;
  }
  // case 1, a slow run: what another run committed while this one fetched is theirs to report; this run keeps only what it alone found
  const fresh = (await kv.get('state', 'json')) ?? { v: 1, sources: {} };
  const gone = new Set(report.filter((r) => committedElsewhere(r, state.sources[r.source.id], fresh.sources?.[r.source.id])).map((r) => r.source.id));
  const merged = { ...fresh.sources };
  for (const id of changedIds) if (!gone.has(id)) merged[id] = next.sources[id];
  next.sources = merged;
  const mine = report.filter((r) => !gone.has(r.source.id));
  if (gone.size) summary.deduped = true;
  if (!mine.length) {
    if (changedIds.some((id) => !gone.has(id))) await kv.put('state', JSON.stringify(next));
    return summary;
  }
  // case 1, overlapping runs: claim, then case 2: the state before the mail
  const wall = Date.now();
  next.claim = { id: runId, t: wall };
  await kv.put('state', JSON.stringify(next));
  // give way only on SEEING another run's recent claim: a read that shows nothing (an eventually consistent location, a stale value) must never silence a report
  const other = (await kv.get('state', 'json'))?.claim;
  if (other && other.id !== runId && Math.abs((other.t ?? 0) - wall) < CLAIM_WINDOW_MS) { summary.deduped = true; return summary; }
  const digest = buildDigest({ at, instance: config.instance, results: mine });
  try { await send({ to, from, subject: digest.subject, text: digest.text }); summary.emailed = true; } catch (e) { summary.emailError = String(e?.code ?? e?.message ?? e).slice(0, 120); }
  try {
    await kv.put('digest:last', JSON.stringify({ ...digest.json, subject: digest.subject, text: digest.text, emailed: summary.emailed, emailError: summary.emailError ?? '' }));
  } catch (e) { summary.recordError = String(e?.message ?? e).slice(0, 120); }
  return summary;
}

// null when sound, else the first fault in words.
export function validateConfig(config) {
  if (!config || typeof config.instance !== 'string' || !/^[a-z0-9-]+$/.test(config.instance)) return 'instance must be a lowercase name';
  if (!Number.isInteger(config.maxPerRun) || config.maxPerRun < 1 || config.maxPerRun > 45) return 'maxPerRun must be an integer 1-45 (the Free plan allows 50 external subrequests per run)';
  if (!Array.isArray(config.sources) || !config.sources.length) return 'sources must be a non-empty list';
  const ids = new Set();
  for (const s of config.sources) {
    const bad = Object.keys(s).find((k) => !SOURCE_FIELDS.includes(k));
    if (bad) return `${s.id}: unknown field ${bad}`;
    if (typeof s.id !== 'string' || !/^[a-z0-9-]+$/.test(s.id)) return `source id ${JSON.stringify(s.id)} must be lowercase`;
    if (ids.has(s.id)) return `duplicate id ${s.id}`;
    ids.add(s.id);
    if (typeof s.name !== 'string' || !s.name) return `${s.id}: name missing`;
    let u;
    try { u = new URL(s.url); } catch { return `${s.id}: url is not a URL`; }
    if (u.protocol !== 'https:') return `${s.id}: url must be https`;
    if (u.username || u.password) return `${s.id}: url carries a credential`;
    if (!KINDS.includes(s.kind)) return `${s.id}: kind must be one of ${KINDS.join(', ')}`;
    if (s.everyHours !== undefined && (!Number.isInteger(s.everyHours) || s.everyHours < 1 || s.everyHours > 24)) return `${s.id}: everyHours must be an integer 1-24`;
    if (s.tier !== undefined && !TIERS.includes(s.tier)) return `${s.id}: tier must be one of ${TIERS.join(', ')}`;
    if (s.until !== undefined && !isCalendarDate(s.until)) return `${s.id}: until must be a calendar date, YYYY-MM-DD`;
    if (s.keyPattern !== undefined) {
      if (s.kind !== 'raw') return `${s.id}: keyPattern belongs to a raw source`;
      try { new RegExp(s.keyPattern); } catch { return `${s.id}: keyPattern is not a valid pattern`; }
    }
    if (s.bodyCap !== undefined && (!Number.isInteger(s.bodyCap) || s.bodyCap <= BODY_CAP || s.bodyCap > BODY_CAP_MAX)) return `${s.id}: bodyCap must be an integer above ${BODY_CAP} and at most ${BODY_CAP_MAX}`;
    if (s.ignoreTitle !== undefined) { try { new RegExp(s.ignoreTitle, 'i'); } catch { return `${s.id}: ignoreTitle is not a valid pattern`; } }
  }
  return null;
}
