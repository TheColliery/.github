// The change watcher: ONE code for every Cloudflare account's Cron Worker (UMB-445). The source list is configuration (sources/<instance>.mjs, a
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
// asked first, because most lines of a page hold none of it and a replace over a whole page costs most of a cron run's 10 ms
const UNTIDY = new RegExp('[\\x00-\\x1f\\x7f-\\x9f' + String.fromCharCode(0x2028, 0x2029) + ']|  ');
const oneLine = (s) => { const t = String(s); return (UNTIDY.test(t) ? t.replace(UNSAFE, ' ').replace(/ +/g, ' ') : t).trim(); };
// a text for the mail, cut at n UTF-16 units; where the cut leaves the first half of a sign that takes two (a face), that half goes too. What the state holds and compares is cut as it always was
const whole = (s, n) => { const end = Math.min(n, s.length), c = s.charCodeAt(end - 1); return s.slice(0, c >= 0xd800 && c <= 0xdbff ? end - 1 : end); };
const KINDS = ['atom', 'rss', 'headings', 'raw', 'incidents', 'github'];
const SOURCE_FIELDS = ['id', 'name', 'url', 'kind', 'everyHours', 'ignoreTitle', 'tier', 'keyPattern', 'until', 'bodyCap', 'card', 'cleared', 'keep', 'robots', 'stable', 'text'];
const CARDS = ['terms', 'models', 'news', 'changelog', 'status']; // what a row that carries `card` reads: a name for the reader, and no bound hangs on which one it is
// A ROW THAT CARRIES `card` is held to these bounds here, and no other row is:
// one request a read and one a UTC day, whatever the answer · no redirect followed · of a read the state keeps hashes and the day, so no validator is kept or sent · the page is hashed by paragraph, the
// paragraph hashes decide whether it changed, and only the paragraphs that are new go into the digest, from that one request; with `keep: 'headings'` only its new headings do, and of a feed or a list of incidents the titles of its new entries, and with `keep: 'hash'` no word at all: the state keeps one hash of the readable text · a refusal, a challenge or a redirect HOLDS the row: it is named in the digest at once and asked no more, until `cleared` on the row names the
// day it was held (the owner has been told and has answered).
// A ROBOTS ROW (`robots: '<sha256>'`) stands on one robots file that a seat read by eye: before each read of the row the host's robots file is asked, and the page only where the file's bytes have
// this hash. Any other file, and any answer that is no file, STOPS the row: told once, then neither address is asked until a commit gives the row another hash or, where the file is again the one the row stands on (a 403 or a 429 passes), a `cleared` with the day of the stop. Trouble (a 5xx, a 408, no answer) is an
// error of that read, and the page is not asked either. A redirect of the robots address is followed inside the host alone (RFC 9309 section 2.3.1.2 has five followed), each hop one request more, and never
// to the row's own address; one of the page is not followed, because the hash answers for this host alone.
const ROBOTS_HOPS = 5;
export const PAGE_TEXT_CAP = 60000; // characters of one changed page's new paragraphs in the digest (ours)
// What holds a row. A 4xx is a no to this request (RFC 9110 section 15.5: 401 and 403; RFC 6585 section 4: 429; RFC 7725: 451; 402 is Cloudflare's pay per crawl, asking an agent to pay), so every
// 4xx holds, one nobody has listed too, but these three: 404 and 410 say the page is not there, 408 that the request came late (RFC 9110 sections 15.5.5, 15.5.9, 15.5.11). A 5xx is trouble, not a no.
const NOT_A_REFUSAL = new Set([404, 408, 410]);
const holdOf = (r) => {
  // a challenge page carries this header whatever its status (cloudflare/cloudflare-docs, "Detect a Challenge Page response", read 2026-12-24)
  if (r.headers.get('cf-mitigated') === 'challenge') return `HTTP ${r.status}, a challenge`;
  if (r.status >= 300 && r.status < 400 && r.status !== 304) return `HTTP ${r.status}, a redirect to ${oneLine(r.headers.get('location') ?? 'no address').slice(0, LINK_CAP)}`;
  if (r.status >= 400 && r.status < 500 && !NOT_A_REFUSAL.has(r.status)) return `HTTP ${r.status}, a refusal`;
  return '';
};
// A GITHUB ROW (`kind: 'github'`) reads GitHub's REST API with one credential, a Worker secret of this name. Its value goes into the Authorization header of a request to this one host and
// nowhere else: no redirect is followed with it, and it stands in no error, no digest, no log line and no stored record.
export const GITHUB_KEY = 'GITHUB_PUBLIC_READ_TOKEN';
const GITHUB_URL = /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)\/(releases|tags|commits|issues)(?:(?<=releases)\/latest)?(?:\?[\w.&=/-]*)?$/;
const DAY_MS = 86400000;
// until: 'YYYY-MM-DD', the last UTC day the cron reads a source (a dated drop, 19c): the row stays in the registry and pickRun leaves it from the next day on
const untilEnd = (s) => Date.parse(s.until + 'T00:00:00Z') + DAY_MS;
export const datedOut = (s, ms) => Boolean(s.until) && ms >= untilEnd(s); // cold-read asks it too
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

// A list of GitHub's REST API (releases, tags, commits, issues), or the one object of releases/latest. Each entry is found by the first field it is named by and walked from there, token by token, until the others
// are read; the walk then jumps to the next entry, so its notes and assets cost nothing. A quote inside a JSON string is escaped, so `"tag_name"` is never found in the words of a release's notes, and a
// string is one token whatever it holds. The body may be cut by its cap: an entry counts once its fields were read, whether or not its end was.
const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|"[^]*$|[{}[\]]|\b(?:null|true|false)\b/g;
const GITHUB_FIELDS = { releases: ['tag_name', 'name', 'published_at'], tags: ['name'], commits: ['sha', 'commit.message'], issues: ['html_url', 'title'] };
export function githubEntries(url, text, stable) { // stable: read GitHub's own pre-release mark too
  const [, repo, list] = GITHUB_URL.exec(url) ?? [];
  const want = [...(GITHUB_FIELDS[list] ?? []), ...(stable ? ['prerelease'] : [])]; const first = `"${want[0]}"`;
  const found = [];
  for (let i = text.indexOf(first); i >= 0; i = text.indexOf(first, i)) {
    const e = {}; const at = ['']; // at: the field each open level stands in, the entry's own level first
    JSON_TOKEN.lastIndex = i;
    while (at.length && !want.every((k) => k in e)) {
      const t = JSON_TOKEN.exec(text)?.[0];
      if (t === undefined) break;
      i = JSON_TOKEN.lastIndex;
      if (t === '{' || t === '[') at.push(''); else if (t === '}' || t === ']') at.pop();
      else if (/^\s*:/.test(text.slice(i, i + 8))) at[at.length - 1] = t.slice(1, -1);
      else if (want.includes(at.join('.'))) { try { e[at.join('.')] = JSON.parse(t) ?? ''; } catch { /* a value cut by the cap: the entry stays unnamed */ } }
    }
    if (!want.every((k) => k in e)) continue;
    const key = String(e[want[0]]).slice(0, TITLE_CAP);
    const title = oneLine(list === 'commits' ? e['commit.message'].split('\n')[0] : e.title ?? (e.name || e.tag_name));
    if (key) found.push({ key, title, link: list === 'issues' ? key.replace(UNSAFE, '') : `https://github.com/${repo}/${list === 'commits' ? 'commit' : 'releases/tag'}/${key.split('/').map(encodeURIComponent).join('/')}`, updated: e.published_at ?? '', ...(e.prerelease && { pre: true }) });
  }
  return found;
}
// the newest entry by its publication day, else (a tag, a commit, an issue) by the list's own order: a list of releases is not always in the order they were published
// A stable row can meet a release that lost its mark after a smaller one came out: once the newest is known, one that was never shown and came out after the one shown before it is named too
const githubKey = (source, text, prev) => {
  const skip = source.ignoreTitle ? new RegExp(source.ignoreTitle, 'i') : null;
  const kept = githubEntries(source.url, text, source.stable).filter((x) => !x.pre && !skip?.test(x.title));
  const newest = (of) => of.reduce((best, x) => (best && best.updated >= x.updated ? best : x), null);
  const best = newest(kept); const seen = [...(prev?.seen ?? []), prev?.key];
  if (!source.stable || !seen.includes(best?.key)) return best;
  const before = newest(kept.filter((x) => x !== best && seen.includes(x.key)));
  return newest(kept.filter((x) => before && x.updated > before.updated && !seen.includes(x.key))) ?? best;
};

// a raw page keyed on the words of the part that a pattern finds, as a reader sees them: a site's own build (an asset name, an id, a menu) is no change. Null when the part is absent or holds no word.
async function textKey(body, pattern) {
  const part = new RegExp(pattern).exec(body)?.[0] ?? '', html = isHtml(body), words = pageText(part, part.length, html).text; // the page says whether it is HTML: its part may begin with a word
  return words ? { ...(await rawKey(words)), title: pageHeadings(part, html)[0] ?? '' } : null;
}

export async function keyFor(source, text, prev) {
  switch (source.kind) {
    case 'atom': case 'rss': return parseFeed(text, { ignoreTitle: source.ignoreTitle });
    case 'headings': return headingsKey(text);
    case 'raw': return source.keyPattern ? patternKey(text, source.keyPattern) : source.text ? textKey(text, source.text) : rawKey(text);
    case 'incidents': return incidentsKey(text, prev?.key);
    case 'github': return githubKey(source, text, prev);
    default: throw new Error('unknown kind ' + source.kind);
  }
}

// A feed entry, an incident id or a `raw` row's pattern match (a release line, an entry slug) is an IDENTITY, so a key that comes back (a feed retracts its newest entry, an incident falls out of the history and
// returns, a page's newest entry is replaced and restored) is the same item and is not reported twice: the last SEEN_MAX keys of such a source are remembered. A raw page WITHOUT a keyPattern or a heading list
// keys on its CONTENT, where a return to an earlier content is a real change, so they keep none.
const RECALL_KINDS = new Set(['atom', 'rss', 'incidents', 'github']);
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
// `waits` leaves out a card row that has had its request of the day or is held; the row keeps its slot.
export function pickRun(sources, hourNumber, max, waits = () => false) {
  const due = sources.filter((s, i) => !waits(s) && s.tier !== 'cold' && !datedOut(s, hourNumber * 3600000) && isDue(s, i, hourNumber)); // the list index stays the stagger slot, cold, dated out or not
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
  return { text: new TextDecoder().decode(all.subarray(0, cap)), cut: got > cap, bytes: all.subarray(0, cap) };
}

// "No new entry" against "no entry found" (UMB4-388): a feed whose entries are all ignored has no news, but only when every entry the reader is
// owed was read whole: the whole feed, or the first ENTRY_LOOKAHEAD entries. A feed cut by its cap before its first kept entry is not quiet: the
// kept entry may stand past the cut, and reading `same` there would hide every release for good. Quiet also needs every entry it read to match
// the row's filter: with no filter nothing was ignored, and an entry this reader cannot name, beside ignored ones, is `no entry found`. A small feed whose entries are all ignored and whose last closing tag stands past the cap is loud too: a `bodyCap` on the row answers it.
const feedIsQuiet = (source, body, cut) => {
  if (source.kind === 'github') { const read = githubEntries(source.url, body, source.stable).length; return read > 0 && (!cut || read >= ENTRY_LOOKAHEAD); } // asked only where no entry was kept, so every one read was ignored
  if ((source.kind !== 'atom' && source.kind !== 'rss') || !source.ignoreTitle) return false;
  const ignored = new RegExp(source.ignoreTitle, 'i');
  let whole = 0;
  for (const [entry] of body.matchAll(FEED_ENTRY)) {
    if (!ignored.test(tag(entry, 'title'))) return false;
    if (++whole >= ENTRY_LOOKAHEAD) break;
  }
  return whole > 0 && (!cut || whole >= ENTRY_LOOKAHEAD);
};

// The words of a page, for a reader: its tags, scripts and styles taken out, one line per block. A body that is no HTML (a JSON list) is given as it came. The digest's own mark is written
// as (mark), so a page cannot write a change list of its own.
const BLOCK_TAG = /^<\/?(?:p|div|li|h[1-6]|br|tr|ul|ol|table|section|article|header|footer|dt|dd)\b/i;
const isHtml = (body) => /^\s*</.test(body);
export function pageText(body, cap = PAGE_TEXT_CAP, html = isHtml(body)) {
  const lower = html ? body.toLowerCase() : '';
  let out = ''; let i = 0;
  while (i < body.length && out.length <= cap * 2) {
    // a line break in the source of a page is a space to its reader
    // a run of words at once, to the next tag or to where the text is long enough: a cron run has 10 ms of CPU, and a letter at a time cost most of it on a long page
    const tag = html ? body.indexOf('<', i) : -1;
    if (tag !== i) { const to = Math.min(tag < 0 ? body.length : tag, i + cap * 2 + 1 - out.length); out += html ? body.slice(i, to).replace(/[\r\n]+/g, ' ') : body.slice(i, to); i = to; continue; }
    const head = body.slice(i, i + 10);
    if (head.startsWith('<!--')) { const end = body.indexOf('-->', i + 2); if (end < 0) break; i = end + 3; continue; } // a comment is no word of the page
    const mute = /^<(script|style)(?=[\s/>])/i.exec(head);
    const from = mute ? lower.indexOf('</' + mute[1].toLowerCase(), i) : i;
    const close = from < 0 ? -1 : body.indexOf('>', from);
    if (close < 0) break;
    if (BLOCK_TAG.test(head)) out += '\n';
    i = close + 1;
  }
  try { out = entities(out); } catch { /* an escape past the last code point: the text stays as it came */ }
  const text = out.split('\n').map(oneLine).filter(Boolean).join('\n').split(CHANGE_LIST_MARK).join('(mark)');
  return { text: text.slice(0, cap), cut: text.length > cap || i < body.length };
}

// What a card row is compared by: its paragraphs, each as a hash, in the page's order, so an edit, a removal and a move each show. A paragraph is one line of pageText; a JSON list is parted between its
// objects. The line the row's keyPattern finds is a paragraph too, since it can stand where no reader sees it (an attribute). A row with `keep: 'headings'` gives away its headings alone (and every match
// of its keyPattern: a release line); its text still decides, but for a row with a keyPattern, whose text moves on every render. `shown` is what the digest may carry, `all` what decides.
// The hash is two 32-bit lanes in plain code and no cryptography: it answers "is this the paragraph of the last read" for some hundreds of paragraphs inside a cron run's 10 ms of CPU.
const paraHash = (s) => {
  let a = 0x811c9dc5; let b = 0x1b873593;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 15; }
  a ^= a >>> 16; b ^= b >>> 13;
  return (a >>> 0).toString(36).padStart(7, '0') + (b >>> 0).toString(36).padStart(7, '0');
};
// what a reader never sees as a heading: a comment, a script and a style, each to its end or to the end of the page. The first form is a quoted
// attribute value: it is passed over whole and stays, so a `<script>` or a `<!--` written inside one opens nothing
const UNSEEN = /(=\s*(?:"[^"]*"|'[^']*'))|<!(?=--)[\s\S]*?(?:-->|$)|<(script|style)(?=[\s/>])[\s\S]*?(?:<\/\2\s*>|$)/gi;
const HEADING = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
const pageHeadings = (body, html = isHtml(body)) => {
  if (html) return [...body.replace(UNSEEN, (_, value) => value ?? ' ').matchAll(HEADING)].map((m) => clean(m[2])).filter(Boolean);
  let fence = ''; // the marks that opened a code block: it ends at a line of the same mark, as many or more, and nothing else (CommonMark)
  return body.split('\n').flatMap((l) => { const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(l);
    if (mark && !fence) fence = mark[1]; else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
    const m = fence ? null : /^ {0,3}#{1,6}\s+(\S.*)$/.exec(l); return m ? [oneLine(m[1])] : []; });
};
// The entries of a feed or of a list of incidents, in its own order, each by its id and its title and no other word: null when the body is no such list (a web page, a challenge). Only what stands
// directly in an entry is read, so a <title> or a "name" inside its text names nothing. An entry the cap cut counts in a feed not at all, in a list of incidents once both were read.
const LIST_KINDS = new Set(['atom', 'rss', 'incidents']);
const isFeed = (body) => {
  let b = body.trimStart();
  while (/^<[?!]/.test(b)) { const end = b.startsWith('<!--') ? '-->' : '>'; const i = b.indexOf(end); if (i < 0) return false; b = b.slice(i + end.length).trimStart(); }
  return /^<(?:rss|feed|rdf:RDF)[\s>]/i.test(b);
};
// The mark-up of a text taken out in one pass: a "<" opens a tag where the letter, slash or mark behind it says so, also where the two meet only once a tag between them is gone, so none is left behind.
// A tag that never ends takes no word with it: its text stays, without a "<".
const stripMarkup = (s) => {
  let out = ''; let brackets = 0; // how many "<" the text ends with so far
  for (let i = 0; i < s.length;) {
    if (s[i] === '<') { brackets++; i++; continue; }
    if (brackets && /[a-z/!?]/i.test(s[i])) {
      const end = s.indexOf('>', i);
      if (end < 0) return out + s.slice(i).replaceAll('<', '');
      brackets--; i = end + 1; continue;
    }
    const next = s.indexOf('<', i); const to = next < 0 ? s.length : next;
    if (brackets) { out += '<'.repeat(brackets); brackets = 0; }
    out += s.slice(i, to); i = to;
  }
  return out + '<'.repeat(brackets);
};
const inTitle = (body, at) => { const before = body.slice(Math.max(0, at - 1000), at); return before.lastIndexOf('<title') > before.lastIndexOf('</title'); };
// A CDATA block is text: written as escaped text it opens no tag and closes none, and in a title (one that opens in the 1000 characters before it) its own mark-up is taken out. A comment says nothing. One the cap cut runs to the end of the body.
const plainXml = (body) => body.replace(/<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<!--[\s\S]*?(?:-->|$)/g, (_, words = '', at) => (inTitle(body, at) ? stripMarkup(words) : words).replace(/&/g, '&amp;').replace(/</g, '&lt;'));
// a > inside a quoted value ends no tag
const ATTRS = String.raw`[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*`;
const ENTRY_OPEN = new RegExp(String.raw`<(entry|item)(?:\s${ATTRS})?>`, 'g');
const CHILD_OPEN = new RegExp(String.raw`<([^\s<>"'/!?][^\s<>"'/]*)(?=[\s/>])(${ATTRS})>`, 'g');
const FIELDS = new Set(['id', 'guid', 'link', 'title']);
// the fields that stand directly in each whole entry, in one pass: each child is passed over to its own closing tag
function* feedEntries(xml) {
  ENTRY_OPEN.lastIndex = 0;
  for (let m; (m = ENTRY_OPEN.exec(xml));) {
    const end = xml.indexOf('</' + m[1] + '>', ENTRY_OPEN.lastIndex);
    if (end < 0) return;
    const entry = xml.slice(ENTRY_OPEN.lastIndex, end); ENTRY_OPEN.lastIndex = end;
    const at = {}; CHILD_OPEN.lastIndex = 0;
    for (let c; (c = CHILD_OPEN.exec(entry));) {
      if (c[2].endsWith('/')) continue;
      const from = CHILD_OPEN.lastIndex; const to = entry.indexOf('</' + c[1], from);
      if (to < 0) break;
      if (FIELDS.has(c[1])) at[c[1]] ??= clean(entry.slice(from, to));
      CHILD_OPEN.lastIndex = to;
    }
    yield at;
  }
}
export function listEntries(kind, body) {
  const found = [];
  const add = (id, title) => found.push({ id, title: oneLine(title) });
  if (kind !== 'incidents') {
    if (!isFeed(body)) return null;
    for (const at of feedEntries(plainXml(body))) add(at.id || at.guid || at.link || '', at.title ?? '');
    return found;
  }
  const start = /^\s*\{[\s\S]*?"incidents"\s*:\s*\[/.exec(body);
  if (!start) return null;
  JSON_TOKEN.lastIndex = start[0].length;
  let depth = 0; let field = ''; let e = {};
  for (let t; (t = JSON_TOKEN.exec(body)?.[0]) !== undefined;) {
    if (t === '{' || t === '[') { if (++depth === 1) e = {}; } else if (t === '}' || t === ']') { if (--depth < 0) break; } else if (depth === 1) {
      if (/^\s*:/.test(body.slice(JSON_TOKEN.lastIndex, JSON_TOKEN.lastIndex + 8))) field = t.slice(1, -1);
      else if (field === 'id' || field === 'name') { try { e[field] = String(JSON.parse(t) ?? ''); } catch { /* cut by the cap */ } if ('id' in e && 'name' in e) add(e.id, e.name); }
    }
  }
  return found;
}
const cardParts = (source, body, line) => {
  if (LIST_KINDS.has(source.kind)) { const all = listEntries(source.kind, body).map((x) => x.id + '\n' + x.title); return { all, shown: all }; } // two incidents can bear one title, so the id decides with it
  const lines = () => pageText(/^\s*[[{]/.test(body) ? body.replace(/\},\s*\{/g, '},\n{') : body, body.length).text.split('\n');
  if (source.keep !== 'headings') { const text = lines(); const all = line && !text.includes(line) ? [line, ...text] : text; return { all, shown: all }; }
  const marks = source.keyPattern ? [...body.matchAll(new RegExp(source.keyPattern, 'g'))].map((m) => oneLine(m[0]).slice(0, TITLE_CAP)) : [];
  const shown = [...marks, ...pageHeadings(body)].map((h) => '# ' + h); // so a heading is not taken for a line of the text that reads the same
  return { all: source.keyPattern ? shown : [...shown, ...lines()], shown };
};
// '' where the robots file is the one the row stands on, else why it is not. Trouble throws.
async function robotsFault(source, fetchFn) {
  let url = new URL('/robots.txt', source.url);
  for (let hop = 0; ; hop++) {
    const r = await fetchFn(url.href, { headers: { 'user-agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (r.status >= 500 || r.status === 408) throw new Error(`robots.txt: HTTP ${r.status}, so the page was not asked`);
    if (r.status >= 300 && r.status < 400) {
      const to = r.headers.get('location'); let next = null; try { next = to ? new URL(to, url) : null; } catch { /* no address */ }
      if (!next || next.protocol !== 'https:' || next.host !== url.host || next.href === url.href || next.pathname.replace(/\/+$/, '') === new URL(source.url).pathname.replace(/\/+$/, '') || hop === ROBOTS_HOPS) return `robots.txt answers HTTP ${r.status}, a redirect that is not followed`;
      url = next; continue;
    }
    if (r.status !== 200) return `robots.txt answers HTTP ${r.status}`;
    const { bytes, cut } = await readCapped(r);
    if (cut) return `robots.txt is longer than ${BODY_CAP} bytes and was not read whole`;
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
    return hash === source.robots ? '' : `robots.txt is another file than the one the row stands on (its sha256 is now ${hash})`;
  }
}
async function readCard(source, prev, body, found, cut, cap) {
  const line = source.keyPattern ? (source.keep === 'headings' ? '# ' : '') + oneLine(found.key) : '';
  const { all, shown } = cardParts(source, body, line);
  const paras = all.map(paraHash);
  const isList = LIST_KINDS.has(source.kind); const say = (p) => (isList ? '# ' + (whole(p.slice(p.indexOf('\n') + 1), TITLE_CAP) || '(an entry without a title)') : whole(p, p.length)); // the whole title decides, its first letters are shown
  const title = source.keep === 'headings' && !line ? say(shown[0] ?? '').slice(2) : found?.title ?? ''; // the raw reader can name a page by a line that is no heading
  const row = { source, ...(cut ? { readTo: cap } : {}), ...(cut && isList ? { part: true } : {}), key: (await rawKey(paras.join(' '))).key, paras, to: title.slice(0, TITLE_CAP), link: '' };
  if (source.keep === 'hash') {
    const { paras: _, part: __, ...one } = row; one.key = 'page:' + row.key; one.to = '';
    if (!prev?.key) return { ...one, status: 'new' };
    // once, the first read after the row kept something else: the hash of its paragraphs, its date line, or the hash of that line
    const still = prev.key === one.key || (prev.paras ? prev.key === row.key : !prev.key.startsWith('page:') && Boolean(found) && (prev.key === found.key || prev.key === (await rawKey(found.key)).key));
    return still ? { ...one, status: 'same' } : { ...one, status: 'changed', from: '', page: {} };
  }
  if (!prev?.key) return { ...row, status: 'new' };
  if (!prev.paras) { // a state from before the paragraphs: it holds the hash of the row's line or page, or the line itself, and is compared by that once
    if (found && (prev.key === found.key || prev.key === (await rawKey(found.key)).key)) return { ...row, status: 'same' };
    return { ...row, status: 'changed', from: '', page: { fresh: null } };
  }
  if (prev.key === row.key) return { ...row, status: 'same' };
  const had = new Map(); for (const h of prev.paras) had.set(h, (had.get(h) ?? 0) + 1);
  const left = new Map(); for (const h of paras) left.set(h, (left.get(h) ?? 0) + 1);
  const gone = prev.paras.filter((h) => { const n = left.get(h) ?? 0; left.set(h, n - 1); return n < 1; }).length; // by count, so one of two equal paragraphs that left is one gone, and one that joined is one new
  const hashOf = new Map(all.map((p, i) => [p, paras[i]]));
  let fresh = shown.filter((p) => { const h = hashOf.get(p), n = had.get(h) ?? 0; had.set(h, n - 1); return n < 1; });
  if (isList) {
    // newest first: where this list or the last one was cut, an entry past the last one known is an old one that moved up into the reading
    const known = cut || prev.part ? paras.findLastIndex((h) => prev.paras.includes(h)) : -1;
    if (known >= 0) { const upTo = new Set(all.slice(0, known)); fresh = fresh.filter((p) => upTo.has(p)); }
    if (!fresh.length) return { ...row, status: 'same' }; // an entry that left or moved is no news
  }
  if (cut && source.keep !== 'headings' && fresh.length > 1 && fresh.at(-1) === all.at(-1)) fresh = fresh.slice(0, -1); // the last paragraph of a cut page ends where the reading did, so it moves when anything above it does
  const told = [...new Set(fresh)]; const text = told.map(say).join('\n').split(CHANGE_LIST_MARK).join('(mark)');
  return { ...row, to: line && fresh.includes(line) ? row.to : '', status: 'changed', from: '', page: { fresh: source.keep === 'headings' ? told.length : fresh.length, gone, text: whole(text, PAGE_TEXT_CAP), cut: text.length > PAGE_TEXT_CAP } };
}

// one source, one conditional GET (a card row: one plain GET). Never throws: a failure is a result. `github` is the name and the value of the key a github row is asked with.
export async function fetchSource(source, prev, fetchFn, github = {}) {
  const isGithub = source.kind === 'github';
  const keyName = github.name ?? GITHUB_KEY; const keyValue = String(github.value ?? '');
  if (isGithub && !GITHUB_URL.test(source.url)) return { source, status: 'error', error: 'no list of GitHub\'s REST API: not asked' }; // the key goes to that host alone, whoever calls
  // the shape is asked before the request: a value a header cannot carry comes back quoted in the runtime's own error
  if (isGithub && !/^[\w-]{8,255}$/.test(keyValue)) return { source, status: 'error', error: `${keyName} is not set, or is no key: not asked` };
  if (source.robots) {
    try { const fault = await robotsFault(source, fetchFn); if (fault) return { source, status: 'held', error: fault }; } catch (e) { return { source, status: 'error', error: oneLine(e?.message ?? e).slice(0, 120) }; }
  }
  const headers = isGithub ? { 'user-agent': 'change-watcher', accept: 'application/vnd.github+json', authorization: 'Bearer ' + keyValue } : { 'user-agent': USER_AGENT };
  if (prev?.etag && !source.card) headers['if-none-match'] = prev.etag;
  if (prev?.lastModified && !source.card) headers['if-modified-since'] = prev.lastModified;
  try {
    const r = await fetchFn(source.url, { headers, redirect: source.card || isGithub || source.robots ? 'manual' : 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const hold = source.card ? holdOf(r) : '';
    if (hold) return { source, status: 'held', error: hold };
    if (r.status === 304) return { source, status: 'same' };
    if (isGithub && (r.status === 401 || r.status === 403)) return { source, status: 'error', error: `HTTP ${r.status}: GitHub refused the key ${keyName}${r.status === 403 ? ', or its requests for this hour are spent' : ''}` };
    if (!r.ok) return { source, status: 'error', error: 'HTTP ' + r.status };
    const cap = source.bodyCap ?? BODY_CAP;
    const { text: body, cut } = await readCapped(r, cap);
    // a challenge is an HTML page whatever was asked for (the same document), and one with no header of its own shows by what it lacks
    if (source.card && source.kind === 'raw' && !source.keyPattern && /^\s*</.test(body)) return { source, status: 'held', error: `HTTP ${r.status}, a web page where a list was expected: read as a challenge` };
    const found = await keyFor(source, body, prev);
    if (source.card && LIST_KINDS.has(source.kind)) {
      const list = listEntries(source.kind, body);
      if (!list) return { source, status: 'held', error: `HTTP ${r.status}, a page where a feed or a list was expected: read as a challenge` };
      if (list.some((x) => !x.id && !x.title)) return { source, status: 'error', error: 'an entry with neither an id nor a title' };
      if (!list.length && cut) return { source, status: 'error', error: `no entry found inside bodyCap ${cap} (the body was cut there)` };
      return await readCard(source, prev, body, found, cut, cap);
    }
    // a heading in a script or a comment is found by the plain reader and by no reader of the page
    if (source.card && (!found || (source.kind === 'headings' && !pageHeadings(body).length))) return { source, status: 'held', error: `HTTP ${r.status}, a page without the line this row looks for${cut ? ` in its first ${cap} bytes` : ''}: read as a challenge` };
    // a feed of nothing but ignored entries (an alpha-only run of tags) has no news: quiet, not broken; a body cut before any kept entry is an error
    // that names the cap, so the digest reports it once it repeats (feedIsQuiet)
    if (!found) return feedIsQuiet(source, body, cut) ? { source, status: 'same' } : { source, status: 'error', error: cut ? `no entry found inside bodyCap ${cap} (the body was cut there)` : 'no entry found' };
    if (source.card) return await readCard(source, prev, body, found, cut, cap);
    // a key made of the page's CONTENT is blind past the cut: a raw page with no keyPattern, or a page cut before its third heading. The digest says so wherever it names the row
    const blind = cut && ((source.kind === 'raw' && !source.keyPattern) || found.short === true);
    const base = { source, ...(blind ? { readTo: cap } : {}), key: found.key, to: found.title.slice(0, TITLE_CAP), link: found.link, etag: r.headers.get('etag') || '', lastModified: r.headers.get('last-modified') || '' };
    if (!prev?.key) return { ...base, status: 'new' };
    if (prev.key === found.key) return { ...base, status: 'same' };
    if (recalls(source) && prev.seen?.includes(found.key)) return { ...base, status: 'same', returning: true };
    // a feed that mints a new id on every render but shows the same title at the same link has no news (a raw file or a heading list has no such pair: its key IS its content)
    // the same pair keeps a row quiet that was a feed of github.com and is now a list of the API: the entry is the one last seen, under another id, which the state takes over
    if ((source.kind === 'atom' || source.kind === 'rss' || isGithub) && prev.title === base.to && (prev.link === undefined || prev.link === base.link)) return { ...base, status: 'same', ...(isGithub ? { returning: true } : {}) };
    // a page keyed on its CONTENT whose newest heading held still: still a change (an entry was edited or a section added below it), but its line cannot read "X -> X" or "? -> ?" (19c)
    const sameTitle = (source.kind === 'raw' || source.kind === 'headings') && (prev.title || '') === base.to;
    return { ...base, status: 'changed', from: prev.title || '', ...(sameTitle ? { sameTitle: true } : {}) };
  } catch (e) {
    const said = oneLine(e?.message ?? e);
    return { source, status: 'error', error: (isGithub ? said.split(keyValue).join(keyName) : said).slice(0, 120) };
  }
}

// what a changed card row says of itself
const cardLine = ({ source, to, page }) => {
  if (source.keep === 'hash') return 'the page changed; which words, this watcher does not keep';
  if (page.fresh === null) return 'the page changed since the last read, which kept no paragraphs: which ones are new cannot be told';
  const what = source.keep === 'headings' ? 'heading' : 'paragraph';
  if (LIST_KINDS.has(source.kind)) return `${page.fresh} new ${page.fresh === 1 ? 'entry' : 'entries'}`;
  const count = page.fresh ? `${page.fresh} new ${what}${page.fresh === 1 ? '' : 's'}` : `no new ${what}`;
  return `the page changed${to ? `, it now says "${to}"` : ''}: ${count}${what === 'heading' ? '' : page.gone ? `, ${page.gone} gone` : page.fresh ? '' : ', none gone: the same ones moved'}`;
};

// ONE digest for the whole run.
const readTo = (r) => (r.readTo ? ` (only its first ${r.readTo} bytes are read: a change after them is not seen)` : '');
export function buildDigest({ at, instance, results: found }) {
  const results = found.map((r) => ({ ...r, ...(r.from ? { from: whole(String(r.from), TITLE_CAP) } : {}), ...(r.to ? { to: whole(String(r.to), TITLE_CAP) } : {}) }));
  const changed = results.filter((r) => r.status === 'changed');
  const baselined = results.filter((r) => r.status === 'new');
  const failing = results.filter((r) => r.status === 'error' && (r.source.card || r.fails === FAIL_REPORT_AT || r.flapping));
  const held = results.filter((r) => r.status === 'held');
  const day = at.slice(0, 10);
  const lines = [`${instance} change watcher, ${at}`, ''];
  if (changed.length) {
    lines.push(`Changed (${changed.length}):`);
    for (const r of changed) { lines.push(r.source.card ? `  ${r.source.name}: ${cardLine(r)}${readTo(r)}` : r.sameTitle ? `  ${r.source.name}: ${r.to ? `the page changed, its newest heading still "${r.to}"` : 'the page changed (no heading to name what is new)'}${readTo(r)}` : `  ${r.source.name}: ${r.from || '?'} -> ${r.to || '?'}${readTo(r)}`); if (r.link) lines.push(`    ${r.link}`); else lines.push(`    ${r.source.url}`); }
    lines.push('');
  }
  if (baselined.length) lines.push(`Baselined ${baselined.length} source(s), no earlier state to compare: ${baselined.map((r) => `${r.source.name} (${r.to || 'seen'})${readTo(r)}`).join(', ')}`, '');
  const stopped = held.filter((r) => r.source.robots); const refused = held.filter((r) => !r.source.robots);
  if (stopped.length) {
    lines.push(`Stopped (${stopped.length}), asked no more until a seat has read the host's robots file and a commit puts its hash on the row:`);
    for (const r of stopped) lines.push(`  ${r.source.name} - ${r.error} (${r.source.url})`, `    the row ${r.source.id}: the new hash, or, where the file is again the one it stands on, cleared: '${day}'`);
    lines.push('');
  }
  if (refused.length) {
    lines.push(`Held (${refused.length}), asked no more until the owner has been told and has answered:`);
    for (const r of refused) lines.push(`  ${r.source.name} - ${r.error} (${r.source.url})`, `    to ask it again: cleared: '${day}' on the row ${r.source.id}`);
    lines.push('');
  }
  if (failing.length) {
    lines.push(`Failing (${failing.length}):`);
    for (const r of failing) lines.push(`  ${r.source.name} - ${r.error} ${r.flapping ? `in ${r.failedOf} of the last ${r.window} runs` : r.fails === 1 ? 'at this read' : `for ${r.fails} runs in a row`} (${r.source.url})`);
    lines.push('');
  }
  const parts = [changed.length && `${changed.length} changed`, baselined.length && `${baselined.length} baselined`, held.length && `${held.length} held`, failing.length && `${failing.length} failing`].filter(Boolean);
  const pick = (r) => ({ id: r.source.id, name: r.source.name, url: r.source.url, from: r.from, to: r.to, link: r.link, error: r.error });
  // One record per reported source, in the digest's own order. Absent fields are absent, not empty; every string is JSON-escaped, so one record is one line.
  const record = (kind, r) => {
    let host = '';
    try { host = new URL(r.source.url).hostname; } catch { /* validateConfig has already refused a bad URL */ }
    const o = { v: 1, instance, at, kind, id: r.source.id, site: r.source.name, host, url: r.source.url };
    if (r.link) o.link = String(r.link).slice(0, LINK_CAP);
    if (kind === 'changed' && r.from) o.from = r.from;
    if (kind !== 'failing' && r.to) o.to = r.to;
    if (kind === 'failing') o.error = r.error;
    return o;
  };
  const changes = [...changed.map((r) => record('changed', r)), ...baselined.map((r) => record('baselined', r)), ...[...held, ...failing].map((r) => record('failing', r))];
  // every line of a page is marked as the page's, so none reads as the digest's own
  for (const r of changed.filter((x) => x.page?.fresh)) lines.push(`New ${LIST_KINDS.has(r.source.kind) ? 'entries' : r.source.keep === 'headings' ? 'headings' : 'paragraphs'} of ${r.source.name} (${r.source.url})${r.source.keep === 'headings' ? '' : ', for the legal seat'}${r.page.cut ? `, its first ${r.page.text.length} characters` : ''}:`, ...r.page.text.split('\n').map((l) => '| ' + l), '');
  lines.push(CHANGE_LIST_MARK, ...changes.map((c) => JSON.stringify(c)));
  return {
    subject: `[${instance} watcher] ${parts.join(', ')}`,
    text: lines.join('\n').trimEnd() + '\n',
    json: { at, instance, changed: changed.map(pick), baselined: baselined.map(pick), failing: [...held, ...failing].map(pick), changes },
  };
}

async function pooled(items, worker) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await worker(items[i]); } }));
  return out;
}

// a source's stored entry after a run: an answered run ends the failure streak and moves the window on; hist and rep are kept only while they say something
const tidy = (e) => { const o = { ...e }; if (!o.hist) delete o.hist; if (!o.rep) delete o.rep; return o; };
const answered = (row) => {
  if (!row) return row;
  const { held: _, ...e } = row; // an answered read of a plain row ends its stop
  const hist = ((e.hist ?? '') + '.').slice(-HIST_LEN);
  return tidy({ ...e, fails: 0, hist: hist.includes('f') ? hist : '', rep: hist.endsWith('...') ? false : !!e.rep });
};

// all the state keeps of a card row: the hashes of the page and of its paragraphs, beside this watcher's own marks (its failures, its hold); the day is in CARD_DAYS
const CARD_DAYS = 'card-days'; // { <row id>: the UTC day of its last request }, a key of its own: KV takes one write a second to one key (kv/platform/limits), and a run may write 'state' right after
const cardEntry = ({ key, paras, part, fails, hist, rep, held } = {}) => JSON.parse(JSON.stringify(tidy({ key, paras, part, fails, hist, rep, held }))); // part: the list of entries was cut by its cap

// a card row is held until `cleared` names the day of the hold; a robots row until then too, or until it carries another hash than the one it was stopped on
const holds = (h, s) => Boolean(h) && h.robots === s?.robots && s?.cleared !== h.day;
// KV can answer a second read with an older value, or with none: what this run saw at its start then stands, a hold above all (the owner ends one, by `cleared`, and no stale read does)
// `mine` is what this run found and lies over the rest; but a stop that another run wrote, and told, while this one was fetching stays on the row,
// and a stop that `cleared` has ended, which a failed read carries along and a stale read can bring back, never takes the place of one that stands
const keepSeen = (rows, seen, stored, mine) => {
  const all = { ...seen, ...stored }; const row = (id) => rows.find((s) => s.id === id);
  for (const [id, e] of Object.entries(seen)) if (!holds(all[id].held, row(id)) && holds(e?.held, row(id))) all[id] = { ...all[id], held: e.held };
  for (const [id, e] of Object.entries(mine)) { const s = row(id), h = all[id]?.held; all[id] = !holds(e.held, s) && (s.card || s.robots) && holds(h, s) ? { ...e, held: h } : e; }
  return all;
};

// Another run committed this item while this one was fetching: the source already holds the key this run found, or the failure spell this run was about to report has been reported.
function committedElsewhere(r, prev, fresh) {
  if (!fresh) return false;
  if (r.status === 'changed' || r.status === 'new') return fresh.key === r.key;
  if (r.status === 'held') return Boolean(fresh.held) && fresh.held.day !== prev?.held?.day;
  return !prev?.rep && fresh.rep === true;
}

// ONE ITEM IS REPORTED ONCE (the owner, 2026-10-09). The order of a run that reports is: take what other runs have committed since this run read the state (case 1, a slow or overlapping run) ->
// claim and WRITE THE STATE -> send -> record the digest. The state goes before the mail (case 2): a KV failure then stops the mail, and the next hour sends it once, where the old order mailed
// first and re-mailed every hour while the write kept failing; the price is that a mail binding that fails AFTER the state is written is not retried (at most once), and digest:last keeps its
// text with emailed false. The claim is this run's id written into the state and read back: of two runs that commit in the same moment, the one whose id is not read back gives way. KV has no
// compare-and-set and is eventually consistent between locations, so the claim is exact for runs that share a location and best effort otherwise; the fresh read before it is what catches a
// run that was slow, which is the usual shape of an overlap.
export async function runOnce({ config, kv, fetchFn, send, now, to, from, githubKey: value, runId = globalThis.crypto.randomUUID() }) {
  const at = new Date(now).toISOString();
  const day = at.slice(0, 10);
  const state = (await kv.get('state', 'json')) ?? { v: 1, sources: {} };
  const days = config.sources.some((s) => s.card || s.robots) ? (await kv.get(CARD_DAYS, 'json')) ?? {} : {};
  const waits = (s) => { if (!s.card && !s.robots) return false; return days[s.id] === day || holds(state.sources[s.id]?.held, s); };
  const { run, deferred } = pickRun(config.sources, Math.floor(now / 3600000), config.maxPerRun, waits);
  // the day of a card row and of a robots row is written BEFORE its request, so a run that dies after it, or a second run of the same hour, does not ask again that day; no write, no request
  const cards = run.filter((s) => s.card || s.robots);
  if (cards.length) await kv.put(CARD_DAYS, JSON.stringify({ ...days, ...Object.fromEntries(cards.map((s) => [s.id, day])) }));
  const next = { v: 1, sources: { ...state.sources } };
  const results = await pooled(run, (s) => fetchSource(s, state.sources[s.id], fetchFn, { value }));
  // the hello digest belongs to the first run that actually BASELINES something: a failed source leaves a {fails} stub in state, which is no baseline
  const firstEver = !Object.values(state.sources).some((s) => s.key);
  let dirty = false;
  const changedIds = [];
  const report = [];
  for (const r of results) {
    const id = r.source.id;
    const prev = state.sources[id];
    let entry;
    if (r.status === 'held') {
      entry = r.source.robots ? { ...prev, held: { day, why: r.error, robots: r.source.robots } } : cardEntry({ ...prev, held: { day, why: r.error } });
      report.push(r);
    } else if (r.source.card && r.status !== 'error') {
      entry = cardEntry({ key: r.key, paras: r.paras, part: r.part });
      if (r.status === 'changed' || (r.status === 'new' && firstEver)) report.push(r);
    } else if (r.status === 'changed' || r.status === 'new') {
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
      // reported once per trouble spell: three in a row, or FLAP_AT failures in the window; a spell ends after three answered runs. A card row is named at its first failure (a weekly page
      // would be known gone two weeks late, and a page taken down is what the watch is for), and one answer ends its spell
      const due = !prev?.rep && (Boolean(r.source.card) || fails === FAIL_REPORT_AT || failedOf >= FLAP_AT);
      Object.assign(r, { fails, flapping: !r.source.card && fails < FAIL_REPORT_AT, failedOf, window: hist.length });
      if (due) report.push(r);
      entry = tidy({ ...(r.source.card ? cardEntry(prev) : prev), fails, hist, rep: !!prev?.rep || due });
    }
    if (JSON.stringify(entry) !== JSON.stringify(prev)) { next.sources[id] = entry; dirty = true; changedIds.push(id); }
  }
  const summary = {
    checked: results.length, deferred: deferred.length,
    changed: results.filter((r) => r.status === 'changed').length, baselined: results.filter((r) => r.status === 'new').length,
    errors: results.filter((r) => r.status === 'error').length, emailed: false,
  };
  const held = results.filter((r) => r.status === 'held').length;
  if (held) summary.held = held;
  if (!report.length) {
    // what another run wrote while this one fetched stays: a hold written then is the owner's to end
    if (dirty) { const stored = (await kv.get('state', 'json'))?.sources; await kv.put('state', JSON.stringify({ v: 1, sources: keepSeen(config.sources, state.sources, stored, Object.fromEntries(changedIds.map((id) => [id, next.sources[id]]))) })); }
    return summary;
  }
  // case 1, a slow run: what another run committed while this one fetched is theirs to report; this run keeps only what it alone found
  const fresh = (await kv.get('state', 'json')) ?? { v: 1, sources: {} };
  const gone = new Set(report.filter((r) => committedElsewhere(r, state.sources[r.source.id], fresh.sources?.[r.source.id])).map((r) => r.source.id));
  next.sources = keepSeen(config.sources, state.sources, fresh.sources, Object.fromEntries(changedIds.filter((id) => !gone.has(id)).map((id) => [id, next.sources[id]])));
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
  const other = (await kv.get('state', 'json').catch(() => null))?.claim;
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
  if (config.maxPerRun + (ROBOTS_HOPS + 1) * config.sources.filter((s) => s?.robots !== undefined).length > 45) return 'maxPerRun and six requests for each robots row must stay at 45 or less together';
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
    if (s.everyHours !== undefined && (!Number.isInteger(s.everyHours) || s.everyHours < 1 || s.everyHours > 168)) return `${s.id}: everyHours must be an integer 1-168 (168 is a week)`;
    if (s.card !== undefined) {
      if (!CARDS.includes(s.card)) return `${s.id}: card must say what the row reads: ${CARDS.join(', ')}`;
      if (s.kind === 'github') return `${s.id}: a card row is a page, a feed or a list of incidents, never a github row`;
      if (LIST_KINDS.has(s.kind) && s.keep !== 'headings') return `${s.id}: a card row of a feed or a list keeps its titles alone: keep: 'headings'`;
      if (s.ignoreTitle !== undefined) return `${s.id}: a card row is read whole, so it carries no ignoreTitle`;
      if (!(s.everyHours >= 24)) return `${s.id}: a card row is asked at most once a day, so everyHours must be 24 or more`;
      if (s.tier !== undefined) return `${s.id}: a card row is read by the cron alone, so it carries no tier`;
    }
    if (s.keep !== undefined && (s.card === undefined || !['headings', 'hash'].includes(s.keep))) return `${s.id}: keep belongs to a card row and is 'headings' or 'hash'`;
    if (s.robots !== undefined) {
      if (typeof s.robots !== 'string' || !/^[0-9a-f]{64}$/.test(s.robots)) return `${s.id}: robots must be the sha256 of the host's robots file, 64 small hex digits`;
      if (s.card !== undefined || s.kind === 'github' || s.tier !== undefined) return `${s.id}: a robots row is a plain page or feed of the cron: no card, no github row, no tier`;
      if (!(s.everyHours >= 24)) return `${s.id}: a robots row is asked at most once a day, so everyHours must be 24 or more`;
    }
    if (s.kind === 'github' && !GITHUB_URL.test(s.url)) return `${s.id}: a github row is a releases, tags, commits or issues list of api.github.com`;
    if (s.stable !== undefined && (s.stable !== true || s.kind !== 'github' || GITHUB_URL.exec(s.url)?.[2] !== 'releases')) return `${s.id}: stable is true, on a github row of releases alone`;
    if (s.cleared !== undefined && ((s.card === undefined && s.robots === undefined) || !isCalendarDate(s.cleared))) return `${s.id}: cleared belongs to a card row or a robots row and is the day it was held, YYYY-MM-DD`;
    if (s.tier !== undefined && !TIERS.includes(s.tier)) return `${s.id}: tier must be one of ${TIERS.join(', ')}`;
    if (s.until !== undefined && !isCalendarDate(s.until)) return `${s.id}: until must be a calendar date, YYYY-MM-DD`;
    if (s.keyPattern !== undefined) {
      if (s.kind !== 'raw') return `${s.id}: keyPattern belongs to a raw source`;
      try { new RegExp(s.keyPattern); } catch { return `${s.id}: keyPattern is not a valid pattern`; }
    }
    if (s.text !== undefined) {
      if (s.kind !== 'raw' || s.card !== undefined) return `${s.id}: text belongs to a raw source that is no card row`;
      if (s.keyPattern !== undefined) return `${s.id}: a row keys on its text or on a match, so text and keyPattern do not stand together`;
      try { new RegExp(s.text); } catch { return `${s.id}: text is not a valid pattern`; }
    }
    if (s.bodyCap !== undefined && (!Number.isInteger(s.bodyCap) || s.bodyCap <= BODY_CAP || s.bodyCap > BODY_CAP_MAX)) return `${s.id}: bodyCap must be an integer above ${BODY_CAP} and at most ${BODY_CAP_MAX}`;
    if (s.ignoreTitle !== undefined) { try { new RegExp(s.ignoreTitle, 'i'); } catch { return `${s.id}: ignoreTitle is not a valid pattern`; } }
  }
  return null;
}
