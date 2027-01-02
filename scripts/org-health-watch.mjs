#!/usr/bin/env node
// org-health-watch.mjs — UMB-216 (a): a READ-ONLY watcher over the org's public repos for three
// silent failure classes nothing else reports:
//   1. a workflow in state `disabled_inactivity` — GitHub disables a public repo's scheduled
//      workflows after 60 days without repository activity (docs.github.com, "Disabling and enabling
//      a workflow"); the E1 SkillSpector watcher, every room's scorecard.yml / codeql.yml cron and the
//      article template's watch-sources.yml are the exposed engines, and a disabled schedule looks
//      exactly like a quiet one;
//   2. a run left `queued` for more than a day — measured live 2026-09-25: CoalLedger carried a CodeQL
//      and a Scorecard run queued since 2026-08-06;
//   3. a GitBook Git Sync stall, read from the ONE GitHub-side signal that exists: GitBook posts a
//      commit status (context `GitBook (<dir>)`) on the commits it imports, and it imports only when a
//      push touches the space's content (measured at GitBook's own record, 2026-10-03). So a head with
//      no status is the NORMAL state after a code-only push and is never reported. Reported are: a
//      failing or erroring status; a status still `pending` past GitBook's operation timeout; and a head
//      whose push touched a file the space syncs (per `.gitbook.yaml`: the readme, the summary and the
//      pages the summary lists; per `gitbook-docs.yaml`: everything under a mapped directory) with no
//      status past that timeout. GitBook's own failure detail lives only on its side
//      (`getSpaceGitInfo` → `operation.state`), which this watcher cannot read and needs no credential for.
// It REPORTS; it never re-enables, re-runs or fixes anything. The workflow around it opens ONE issue.
// Exit 0 always (report-only; a red would hide the next week's run behind the fix obligation);
// findings go to stdout as ::warning annotations, to org-health-report.md, and to GITHUB_OUTPUT as
// has_findings=true|false. Zero-dependency (Phoenix #2); anonymous reads suffice for public repos,
// GH_TOKEN raises the rate limit when set.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAllPages, pageNote } from './lib/paginate.mjs';

export { getAllPages };

export const DAY_MS = 24 * 60 * 60 * 1000;
// GitBook's `operationTimeout` on every space of this org (getSpaceGitInfo, read 2026-10-03): the longest a sync operation may run.
export const GITBOOK_OPERATION_TIMEOUT_MS = 1200000;

// UMB-257 F (CodeQL js/http-to-file-access, alert #21; the shape that closed alert #2, commit 4d9e434): text from the API
// is parsed ONCE at the boundary into a name from a closed alphabet, a github.com address, or an ISO date, and anything
// else becomes a fixed fallback, never an echo of the offending text. The report file, and the issue body built from it,
// therefore carry no markup, newline, link or control character an API field could have supplied.
const SAFE_NAME = /^[A-Za-z0-9._:/() #+-]{1,120}$/;
const SAFE_URL = /^https:\/\/github\.com\/[A-Za-z0-9._/-]{1,200}$/;
const SAFE_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export function safeName(v) { return typeof v === 'string' && SAFE_NAME.test(v) ? v : '(name outside the safe alphabet)'; }
export function safeUrl(v) { return typeof v === 'string' && SAFE_URL.test(v) ? v : ''; }
export function safeDate(v) { return typeof v === 'string' && SAFE_DATE.test(v) ? v : '(unreadable date)'; }
const ORG = process.env.ORG_HEALTH_ORG || 'TheColliery';
const API = 'https://api.github.com';
const ODD = 'an answer of another shape';

/** Workflows in `disabled_inactivity`, the first class. A workflow someone disabled by hand is a decision, not a finding here, with one exception
 *  ruled in 28d: `front-door-links.yml` in any state but `active`, `disabled_manually` included, is a finding by name in the front-door section. */
export function disabledWorkflows(workflowsByRepo) {
  const out = [];
  for (const [repo, list] of Object.entries(workflowsByRepo)) {
    for (const w of list || []) {
      if (w.state !== 'disabled_inactivity') continue;
      const workflow = safeName(String(w.path || '').replace('.github/workflows/', ''));
      out.push({ repo: safeName(repo), kind: 'disabled', workflow, text: `${workflow} is disabled_inactivity (GitHub disabled its schedule after 60 days without repository activity; it looks like a quiet week until someone re-enables it)`, url: safeUrl(w.html_url) });
    }
  }
  return out;
}

/** Runs still `queued` after more than a day. */
export function staleQueuedRuns(runsByRepo, now = Date.now(), maxAgeMs = DAY_MS) {
  const out = [];
  for (const [repo, list] of Object.entries(runsByRepo)) {
    for (const r of list || []) {
      if (r.status !== 'queued') continue;
      const age = now - Date.parse(r.created_at);
      if (!(age > maxAgeMs)) continue;
      out.push({ repo: safeName(repo), kind: 'queued', text: `${safeName(r.name)} run queued for ${Math.floor(age / DAY_MS)} day(s) (since ${safeDate(r.created_at)}); a run that never starts blocks nothing and reports nothing`, url: safeUrl(r.html_url) });
    }
  }
  return out;
}

const SAFE_PATH = /^[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/;
const cleanPath = (p) => {
  const q = String(p).replace(/\\/g, '/').replace(/^['"]|['"]$/g, '').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  return q && !q.split('/').includes('..') && SAFE_PATH.test(q) ? q : null;
};
const joinPath = (...parts) => parts.map((x) => String(x).replace(/^\.\/?$/, '')).filter(Boolean).join('/').replace(/\/+/g, '/');
// A link resolved against the directory of the file that holds it: `.` and `..` segments are folded, and a path that climbs above the repository or out of the space's root is no page of the space (UMB3-032).
function resolveInRoot(base, rel, root) {
  const out = base ? base.split('/') : [];
  for (const seg of String(rel).replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!out.length) return null; out.pop(); } else out.push(seg);
  }
  const p = out.join('/');
  if (root && root !== '.' && p !== root && !p.startsWith(root + '/')) return null;
  return cleanPath(p);
}
const yamlScalar =(text, key) => (new RegExp('^[ \\t-]*' + key + ':[ \\t]*(\\S[^\\r\\n#]*?)[ \\t]*(?:#.*)?$', 'm').exec(text) || [])[1];

// A `directory:` mapping as a prefix of the normalized repository filenames. The repository root (`.`, `./`) is every file, so its prefix is the empty string (UMB3-006).
function dirPrefix(raw) {
  const q = String(raw).trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (q === '' || /^(?:\.\/)*\.?$/.test(q)) return '';
  const c = cleanPath(raw);
  return c ? c + '/' : null;
}

// What a `.gitbook.yaml` says about the space: its root, and its readme and summary, which GitBook defaults to README.md and SUMMARY.md when the file names a
// root, a structure or redirects without them (UMB3-006). A gitbook-docs.yaml (`directory:` mappings) carries the whole sync as prefixes instead, and a text that names
// nothing GitBook reads yields no readme or summary, so it stays unknown.
export function gitbookStructure(configText) {
  const text = String(configText || '');
  const mapped = /^[ \t-]*directory:/m.test(text);
  const known = /^[ \t]*(?:root|structure|redirects)[ \t]*:/m.test(text);
  let readme = yamlScalar(text, 'readme'); let summary = yamlScalar(text, 'summary');
  if (!mapped && known) { readme = readme || 'README.md'; summary = summary || 'SUMMARY.md'; }
  return { root: cleanPath(yamlScalar(text, 'root') || '.') ?? '', readme, summary };
}

/** The files a GitBook space syncs, from a repo's `.gitbook.yaml` (root + readme + summary + the pages the summary lists) or its
 *  `gitbook-docs.yaml` (every `directory:` mapping, as a prefix). Returns { exact: string[], prefixes: string[] }, or null when
 *  the config cannot be read, so an unreadable config stays UNKNOWN and is never read as "syncs nothing". */
export function gitbookSyncedFiles(configText, summaryText = '') {
  const text = String(configText || '');
  const exact = new Set(); const prefixes = [];
  for (const m of text.matchAll(/^[ \t-]*directory:[ \t]*(\S[^\r\n#]*?)[ \t]*(?:#.*)?$/gm)) {
    const p = dirPrefix(m[1]);
    if (p !== null) prefixes.push(p);
  }
  const { root, readme, summary } = gitbookStructure(text);
  if (readme || summary) {
    const r = readme && cleanPath(readme); const s = summary && cleanPath(summary);
    if (r) exact.add(joinPath(root, r));
    if (s) {
      const summaryPath = joinPath(root, s);
      exact.add(summaryPath);
      const base = summaryPath.includes('/') ? summaryPath.slice(0, summaryPath.lastIndexOf('/')) : '';
      // a link is `](dest)`, `](dest#fragment)` or either with a quoted or parenthesised title after it (UMB3-032)
      for (const m of String(summaryText || '').matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g)) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue; // a URL, not a page
        const p = resolveInRoot(base, m[1], root);
        if (p) exact.add(p);
      }
    }
  }
  if (!exact.size && !prefixes.length) return null;
  return { exact: [...exact], prefixes };
}

/** Did a commit's changed files include one the space syncs? true / false, or null when it cannot be known (no config, no file
 *  list). GitHub lists at most 300 files per commit, so a list that long may be truncated and is read as "touched". */
export function touchesSynced(files, synced) {
  if (!synced || !Array.isArray(files)) return null;
  if (files.length >= 300) return true;
  const exact = new Set(synced.exact);
  return files.some((f) => { const p = cleanPath(f); return p !== null && (exact.has(p) || synced.prefixes.some((x) => p.startsWith(x))); });
}

/** GitBook sync signal per synced repo: { headAge (ms), touches (true | false | null), statuses: [{context, state, updated_at}] }.
 *  Never reported: a head whose push touched nothing the space syncs (GitBook imports nothing, so no status is the normal state). */
export function gitbookSignal(signalByRepo, now = Date.now(), timeoutMs = GITBOOK_OPERATION_TIMEOUT_MS) {
  const out = [];
  for (const [repo, s] of Object.entries(signalByRepo)) {
    const gb = (s.statuses || []).filter((x) => /^GitBook\b/.test(String(x.context || '')));
    const bad = gb.filter((x) => x.state === 'failure' || x.state === 'error');
    if (bad.length) {
      out.push({ repo: safeName(repo), kind: 'gitbook', text: `GitBook status ${bad.map((x) => `"${safeName(x.context)}" = ${safeName(x.state)}`).join(', ')} on the default-branch head`, url: '' });
      continue;
    }
    const stuck = gb.filter((x) => x.state === 'pending').map((x) => ({ x, at: Date.parse(x.updated_at || x.created_at) })).filter(({ at }) => !(now - at <= timeoutMs));
    if (stuck.length) {
      const since = stuck.map(({ x }) => safeDate(x.updated_at || x.created_at)).sort()[0];
      out.push({ repo: safeName(repo), kind: 'gitbook', text: `GitBook status still pending since ${since}, past GitBook's ${Math.round(timeoutMs / 60000)}-minute operation timeout (the final status never arrived; the import itself may have succeeded)`, url: '' });
      continue;
    }
    if (gb.length === 0 && s.touches === true && s.headAge > timeoutMs) {
      out.push({ repo: safeName(repo), kind: 'gitbook', text: `the default-branch head, ${Math.floor(s.headAge / 60000)} minute(s) old, touched a file the GitBook space syncs and carries no GitBook status (a stalled import, or a sync that was never wired)`, url: '' });
    }
  }
  return out;
}

/** 28h: the line that says how many finding rows the body's limit left out. */
export const rowsNotShown = (n) => `- (${n} finding row(s) not shown: the issue body's limit; every finding is still a ::warning line in the run's log)`;

/** 28i (LOW 1): the unit every bound of the issue body is measured in. */
export const bytesOf = (s) => Buffer.byteLength(String(s), 'utf8');

/** The report's first part. 28h: with a `budget` (UTF-8 bytes, 28i), the rows are cut at row ends so the text stays within it, and one line says
 *  how many were left out; a row is never cut inside. 28i (LOW 3): the first row that cannot fit ENDS the list, even when a smaller row after it
 *  would fit, so the rows shown are always the first ones in their order and the count names exactly the rest; filling the last few hundred
 *  bytes with later rows would make "N not shown" name rows a reader cannot find. The header and the count line are fixed words and three or one
 *  whole numbers, under 400 bytes with the largest safe integers, so with the not-shown line they are the first part's guaranteed minimum; a budget
 *  below that minimum is never given by buildBody, and if one were, the minimum is returned whole and passes that budget. */
export function buildReport(findings, counts, budget = Infinity) {
  const head = `org-health-watch checked ${counts.repos} public repo${counts.repos === 1 ? '' : 's'}: ${counts.workflows} workflows, queued runs, ${counts.synced} GitBook-synced repo${counts.synced === 1 ? '' : 's'}.`;
  if (findings.length === 0) return `${head}\n\nNo finding. (A clean line is stated, never left blank: silence would read the same as a run that never looked.)\n`;
  const rows = findings.map((f) => `- [${f.repo}] ${f.text}${f.url ? ` — ${f.url}` : ''}`);
  let text = `${head}\n\n${findings.length} finding${findings.length === 1 ? '' : 's'} (report only; nothing was re-enabled, re-run or changed):\n\n`;
  let size = bytesOf(text);
  // room for the not-shown line is kept while rows remain after this one, sized for the largest count it could print
  const reserve = bytesOf(rowsNotShown(rows.length)) + 1;
  let i = 0;
  for (; i < rows.length; i++) {
    const row = bytesOf(rows[i]) + 1;
    if (size + row + (i + 1 < rows.length ? reserve : 0) > budget) break;
    text += `${rows[i]}\n`;
    size += row;
  }
  return i < rows.length ? `${text}${rowsNotShown(rows.length - i)}\n` : text;
}

// ---- 28b: the front doors' scheduled warnings (main's ruling (1) on 27g; the 27i/28a design with the umbrella auditor's points A to E) --------------
// Public rooms only: the org list above is read with type=public, and a public room's check-run annotations answer without any token (the auditor's
// reads, 27i); a private room would need a credential of its own, which is the owner's question. ONE read of the annotations per room, never the log.
export const FRONT_DOOR_WORKFLOW = '.github/workflows/front-door-links.yml';
const WARN_TITLE = 'front-door-links';
const COUNT_TITLE = 'front-door-links-count';
// A: the ONE place the CLI's count notice shape lives (scripts/front-door-links.mjs prints `::notice title=front-door-links-count::N finding(s), M warning(s), K not checked`;
// a room whose copy is older leaves the third number out); if that shape changes, this line is the only one that moves.
export const COUNT_SHAPE = /^(\d{1,6}) finding\(s\), (\d{1,6}) warning\(s\)(?:, (\d{1,6}) not checked)?$/;
// B: the watcher's OWN declared variable, a number of ours (the weekly cadence plus a day): a newest run older than this is stale, never current.
export const STALE_AFTER_DAYS = 8;
// The cap is the runner's, not ours: ten annotations per type per step (actions/runner, ExecutionContext.cs, _maxCountPerIssueType).
export const QUOTE_MAX = 10;
// D: the bounds of what is quoted into an issue body. BODY_MAX is the PLATFORM's: GitHub refuses an issue body or comment over 65,536 with a 422
// (github/docs, .github/workflows/link-check-internal.yml: "GitHub rejects issue bodies over 65536 characters with a 422"). 28i (LOW 1): the UNIT
// is not stated at any primary source we have read (that line says characters; the umbrella auditor's longest passing body was 65,536 characters
// and 66,630 bytes), so every bound of the body, its reserves and its "not shown" lines is measured in UTF-8 bytes (bytesOf), which holds under
// either reading. The other four are numbers of OURS, sized so a line and the section fit inside it (SECTION_MAX in bytes too). LINE_MAX is met by the SIZES of a line's parts, never by cutting the
// assembled line. A warning line: "- " (2) + the URL span (URL_MAX + 2) + " (cut)" (6) + ": " (2) + the longest reason (52) + " (" (2) + the file
// span (PATH_MAX + 2) + ":" (1) + a line of six digits (6) + ")" (1) = 276, or 278 with the two spaces the section indents it by. A room's own line
// (28g): "- [" (3) + the name (ROOM_NAME_MAX) + "] run of " (9) + the date (24) + ": " (2) + six digits + " warning(s), " (13) + six digits +
// " finding(s)" (11) + " (the run failed)" (17) + " — " (3) + the link (URL_MAX) = 294.
export const BODY_MAX = 65536;
export const URL_MAX = 120; // ours
export const LINE_MAX = 300; // ours
export const SECTION_MAX = 60000; // ours: the section's own cap; the body's limit is met below by measuring the first part
const PATH_MAX = 80; // ours
const ROOM_NAME_MAX = 80; // ours (28g): a room's name in its own line, shown whole or as a fixed fallback
// the front-door section's one line when no room is left for it beside the first part (28g); its length is the section's guaranteed minimum (28h)
export const SECTION_NOT_SHOWN = '- (section not shown: the findings above fill the issue body)\n';
// D: an image URL's own alphabet; it leaves out the backtick (it would close the code span), `|`, `<`, `>` and whitespace.
const IMAGE_URL = /^[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]{1,4096}$/;
// D (28d): a warning's file name has its own alphabet and bound, shown whole in a code span or not at all
const FILE_PATH = new RegExp(`^[A-Za-z0-9._/-]{1,${PATH_MAX}}$`);
const FINISHED = new Set(['success', 'failure']); // C: only these carry a count
// item 5 (28d): GitHub's REST reference for workflows (docs.github.com/en/rest/actions/workflows, read 2026-11-28) names a workflow's state as one of
// active, deleted, disabled_fork, disabled_inactivity, disabled_manually; anything but active is a finding by name.
const ACTIVE = 'active';
// item 2 (28d): the template the rooms copy, whose git blob id says whether a room's checker is current
const TEMPLATE_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'published-code', 'scripts', 'front-door-links.mjs');

/** git's own blob id of some bytes: sha1 over "blob <size>", a NUL and the bytes (the id the contents API reports as `sha`). */
export function gitBlobOf(buf) {
  return crypto.createHash('sha1').update(`blob ${buf.length}${String.fromCharCode(0)}`).update(buf).digest('hex');
}

/** item 6 (new point 5): the job is picked by its name; none or more than one is unreadable. */
export function pickFrontDoorJob(jobs) {
  const named = (Array.isArray(jobs) ? jobs : []).filter((j) => j && j.name === WARN_TITLE);
  if (named.length === 1) return { job: named[0] };
  return { why: named.length === 0 ? `no job named ${WARN_TITLE}` : `${named.length} jobs named ${WARN_TITLE}` };
}

/** D (28d): a file name in a code span under its own alphabet, whole, or a fixed fallback; never cut. */
export function quotePath(p) {
  const s = String(p ?? '');
  return FILE_PATH.test(s) ? '`' + s + '`' : '(file not shown)';
}

/** The newest run of a page by created_at, whatever order the API gives it (the order is undocumented); null when none has a readable date. */
export function newestRun(runs) {
  let best = null;
  for (const r of runs || []) {
    const at = r && typeof r.created_at === 'string' && SAFE_DATE.test(r.created_at) ? Date.parse(r.created_at) : NaN;
    if (Number.isFinite(at) && (!best || at > best.at)) best = { at, run: r };
  }
  return best ? best.run : null;
}

/** D: a URL inside a code span, cut BEFORE the span is closed, the cut said in words outside it; outside the alphabet, a fixed fallback.
 *  28g (finding 4): a URL that holds `##[`, the runner's legacy command mark, gets the same fallback, so it never reaches the watcher's own stdout. */
export function quoteUrl(url) {
  const s = String(url ?? '');
  if (!IMAGE_URL.test(s) || s.includes('##[')) return '(address not shown: outside the safe alphabet)';
  const tick = '`';
  return tick + s.slice(0, URL_MAX) + tick + (s.length > URL_MAX ? ' (cut)' : '');
}

/** E: the reason's leading class only; a redirect target, the fixed suffix and anything else are left out. */
function reasonClass(text) {
  // E exact (28d): the code is letters, digits and underscore, at most 40; the kept number is exactly 5xx, 408 or 429, never followed by another digit or letter
  let m = /^no answer \(([A-Za-z0-9_]{1,40})\)/.exec(text);
  if (m) return `no answer (${m[1]})`;
  m = /^HTTP (5\d\d|408|429)(?![A-Za-z0-9_])/.exec(text);
  if (m) return `HTTP ${m[1]}`;
  return '(reason not shown)';
}

/** E: one quoted warning line: the annotation's data split at the first ": " (a URL holds no space), its URL in a code span (D), its reason's class,
 *  its file and line. Every part is bounded, so the line stays within LINE_MAX. */
export function quoteWarning(a) {
  const msg = String(a?.message ?? '');
  const where = `${quotePath(a?.path)}:${Number.isInteger(a?.start_line) && a.start_line >= 0 && a.start_line < 1e6 ? a.start_line : '?'}`;
  const i = msg.indexOf(': ');
  if (i <= 0) return `- (warning not readable) (${where})`;
  return `- ${quoteUrl(msg.slice(0, i))}: ${reasonClass(msg.slice(i + 2))} (${where})`;
}

/** One public room's newest completed scheduled run, read as data. States: workflow-off (item 5: a state other than active), no-run (a), stale (B),
 *  unfinished (C), no-count (neighbour c: the copy the run ran holds no count title, so it cannot print one), unreadable (A: not exactly one count
 *  notice of the whole shape, a copy that holds the count title but whose run printed none, or counts the CLI could not have printed), read.
 *  28f (the auditor's 28c findings 2 and 3, main's ruling (a)): `copyHoldsCount` is the room's scripts/front-door-links.mjs AT THE RUN'S COMMIT asked
 *  whether its text holds COUNT_TITLE (true, false, or null when it could not be read); byte equality with the template is a header count only. A
 *  `failure` conclusion rides on the room in every state below it, so the section names the failure whatever the copy printed (finding 1). */
export function frontDoorRoom({ repo, workflowState = ACTIVE, run, annotations, copyHoldsCount = null, now = Date.now() }) {
  const room = { repo: safeName(repo) };
  if (workflowState !== ACTIVE) return { ...room, state: 'workflow-off', workflowState: safeName(String(workflowState)) };
  if (!run) return { ...room, state: 'no-run' };
  const date = safeDate(run.created_at);
  const url = safeUrl(run.html_url);
  if (!(now - Date.parse(run.created_at) <= STALE_AFTER_DAYS * DAY_MS)) return { ...room, state: 'stale', date, url };
  if (!FINISHED.has(run.conclusion)) return { ...room, state: 'unfinished', conclusion: safeName(String(run.conclusion)), date, url };
  if (annotations === null) return { ...room, state: 'not-read', conclusion: run.conclusion, date, url }; // told as not read by the caller: no word about the count, and a run that failed is still told
  const list = Array.isArray(annotations) ? annotations : [];
  const notes = list.filter((x) => x && x.annotation_level === 'notice' && x.title === COUNT_TITLE);
  const warns = list.filter((x) => x && x.annotation_level === 'warning' && x.title === WARN_TITLE);
  const conclusion = run.conclusion;
  // 28f items 2 and 3: zero count notices, with or without warnings, is (c) while the copy the run ran holds no count title; a copy that holds it and
  // printed none is unreadable
  if (notes.length === 0) {
    if (copyHoldsCount === true) return { ...room, state: 'unreadable', why: 'the checker the run ran prints the count, and the run printed none', conclusion, date, url };
    return { ...room, state: 'no-count', conclusion, date, url };
  }
  const m = notes.length === 1 ? COUNT_SHAPE.exec(String(notes[0].message ?? '')) : null;
  if (!m) return { ...room, state: 'unreadable', why: notes.length === 1 ? 'a count notice of another shape' : `${notes.length} count notices`, conclusion, date, url };
  const findings = Number(m[1]);
  const warnings = Number(m[2]);
  // item 6 (new point 4): counts the CLI cannot have printed
  if (warns.length > warnings) return { ...room, state: 'unreadable', why: 'more warning annotations than the count', conclusion, date, url };
  if (conclusion === 'success' && findings > 0) return { ...room, state: 'unreadable', why: 'findings on a successful run', conclusion, date, url };
  return { ...room, state: 'read', conclusion, date, url, findings, warnings, quotes: warns.slice(0, QUOTE_MAX).map(quoteWarning) };
}

/** The report section and its findings. A room with warnings, a failed, stale or unfinished run, a workflow that is not active, or an unreadable
 *  count is a finding (28d: stale and unfinished, header lines in 28b, are findings for a room that carries the workflow); (a), (c) and (d) are header
 *  lines that never open the issue by themselves. The section is cut at line ends only (D), to fit beside `firstPart`, the report text that comes
 *  before it in the issue body (28g). The findings never depend on `firstPart`. */
export function frontDoorSection(rooms, missing = [], templateCurrent = [], firstPart = '') {
  const by = (state) => rooms.filter((r) => r.state === state);
  const names = (list) => list.map((r) => r.repo).join(', ');
  const findings = [];
  const head = [
    '## front-door-links: the newest completed scheduled run of each public room',
    '',
    `The watcher reads on Monday 02:30 UTC and the check runs on Monday 06:17 UTC, so each run below is about six days and twenty hours old. A newest run older than the watcher's own staleness limit (${STALE_AFTER_DAYS} days, a number of ours) is reported as stale and its warnings are not quoted.`,
    '',
  ];
  const read = by('read');
  head.push(`- ${read.length} room(s) read; ${read.filter((r) => r.warnings > 0).length} with warnings.`);
  if (by('no-run').length) head.push(`- no completed scheduled run in the retention period: ${names(by('no-run'))}`);
  if (by('no-count').length) head.push(`- ${by('no-count').length} room(s) whose checker does not report warnings yet (re-copy owed): ${names(by('no-count'))}`);
  if (missing.length) head.push(`- rooms without the check: ${missing.map((n) => safeName(n)).join(', ')}`);
  // 28f (main's ruling on finding 3): byte equality with the template is a count in the header, never a verdict on a room
  if (templateCurrent.length) head.push(`- ${templateCurrent.length} room(s) carry the template's current \`front-door-links.mjs\` (its library is not compared): ${templateCurrent.map((n) => safeName(n)).join(', ')}`);
  // 28f (LOW 5): one row for one fact. A workflow GitHub disabled for inactivity is already the watcher's first class (disabledWorkflows, with the run's
  // link and the 60-day reason); that line stays, and this section names only the other states, which nothing else reports
  for (const r of by('workflow-off').filter((x) => x.workflowState !== 'disabled_inactivity')) findings.push({ repo: r.repo, kind: 'front-door', text: `front-door-links: the workflow front-door-links.yml is ${r.workflowState}, so its weekly check does not run`, url: '' });
  // C (28d): the line's words say why a cancelled scheduled run is no cause for alarm by itself
  for (const r of by('unfinished')) findings.push({ repo: r.repo, kind: 'front-door', text: `front-door-links: the newest scheduled run did not finish (${r.conclusion}); a scheduled run cancelled by a push was followed by that push's own run (${r.date})`, url: r.url });
  for (const r of by('stale')) findings.push({ repo: r.repo, kind: 'front-door', text: `front-door-links: the newest scheduled run is from ${r.date}, older than the watcher's own staleness limit of ${STALE_AFTER_DAYS} days`, url: r.url });
  for (const r of by('unreadable')) findings.push({ repo: r.repo, kind: 'unreadable', text: `could not read the front-door-links count (${r.why}); this run did NOT check it`, url: r.url });
  // 28f (finding 1, HIGH): a failed run is a finding in every state that carries it (read, no-count, unreadable), whatever the room's copy printed
  for (const r of rooms.filter((x) => x.conclusion === 'failure')) findings.push({ repo: r.repo, kind: 'front-door', text: `front-door-links: the newest scheduled run failed (${r.date})`, url: r.url });
  const body = [];
  for (const r of read) {
    if (r.warnings > 0) findings.push({ repo: r.repo, kind: 'front-door', text: `front-door-links: ${r.warnings} warning(s) on the newest scheduled run (${r.date})`, url: r.url });
    if (r.warnings === 0 && r.conclusion !== 'failure') continue;
    // 28g (LOW 7): the room's own line is bounded by its parts (the size comment at the constants): a name past its bound or a link past URL_MAX is
    // never cut, it is replaced in words
    const name = r.repo.length <= ROOM_NAME_MAX ? r.repo : '(name not shown)';
    const link = !r.url ? '' : ` — ${r.url.length <= URL_MAX ? r.url : '(link not shown)'}`;
    body.push(`- [${name}] run of ${r.date}: ${r.warnings} warning(s), ${r.findings} finding(s)${r.conclusion === 'failure' ? ' (the run failed)' : ''}${link}`);
    for (const q of r.quotes) body.push(`  ${q}`);
    if (r.quotes.length >= QUOTE_MAX) body.push(`  - ${QUOTE_MAX} shown: the runner records at most ${QUOTE_MAX} warnings per step (actions/runner ExecutionContext.cs); the run's log holds them all.`);
  }
  // D: cut at line ends only, with room kept for the line that says so. 28g (LOW 6): the bound that matters is the issue BODY's, so the budget is
  // what the MEASURED first part (and the newline that joins it) leaves under BODY_MAX, never a first part assumed small
  const lines = [...head, '', ...body];
  const out = [];
  let size = 0;
  const reserve = 100;
  const budget = Math.min(SECTION_MAX, BODY_MAX - bytesOf(firstPart) - 1) - reserve;
  if (budget <= 0) return { text: SECTION_NOT_SHOWN, findings };
  for (let i = 0; i < lines.length; i++) {
    if (size + bytesOf(lines[i]) + 1 > budget) { out.push(`- (section cut at a line end: ${lines.length - i} line(s) not shown)`); break; }
    out.push(lines[i]);
    size += bytesOf(lines[i]) + 1;
  }
  return { text: out.join('\n') + '\n', findings };
}

/** The issue body: the report's first part, the joining newline, the front-door section, at or under BODY_MAX UTF-8 bytes for every input (28h, 28i).
 *  THE SPLIT RULE (28i, LOW 2, as the code runs): the first part comes first, with every byte of the body except the joining newline and the
 *  section's one SECTION_NOT_SHOWN line, its rows cut at row ends down to its header, its count line and its one line naming the rows not shown;
 *  the section takes what the first part leaves, down to that one line. Both minimums together are under 500 bytes, so both always fit. The
 *  workflow posts this one file both ways, `gh issue create` and `gh issue comment`, so the bound holds for both paths. */
export function buildBody(findings, counts, rooms, missing = [], templateCurrent = []) {
  const first = buildReport(findings, counts, BODY_MAX - 1 - bytesOf(SECTION_NOT_SHOWN));
  return `${first}\n${frontDoorSection(rooms, missing, templateCurrent, first).text}`;
}

async function get(p) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  try {
    const r = await fetch(API + p, { headers, signal: AbortSignal.timeout(30000) });
    let json = null;
    try { json = await r.json(); } catch {}
    return { status: r.status, json };
  } catch {
    // a timeout or a network error is a status of 0: reported as an unreadable finding, never thrown past the report (the contract is report-only, exit 0; UMB3-006)
    return { status: 0, json: null };
  }
}


/** A read that did not answer 200 is a FINDING, never an empty list: an anonymous rate limit (403) on
 *  the runs endpoint would otherwise read as "nothing queued" (measured 2026-09-25, first live run). */
export function unreadable(repo, what, status) {
  const why = status === 0 ? 'no answer: a timeout or a network error' : typeof status === 'number' ? `HTTP ${status}` : String(status);
  return { repo: safeName(repo), kind: 'unreadable', text: `could not read ${what} (${why}); this run did NOT check it`, url: '' };
}

async function main() {
  const list = await getAllPages(get, `/orgs/${ORG}/repos?type=public`, (j) => j);
  const repos = list.items;
  const workflowsByRepo = {};
  const runsByRepo = {};
  const signalByRepo = {};
  const findings = [];
  const frontDoorRooms = [];
  const frontDoorMissing = [];
  const frontDoorCurrent = [];
  // the template's blob id, read once from this repository's own checkout; unreadable here means every room's copy reads as "not compared"
  let templateBlob = null;
  try { templateBlob = gitBlobOf(fs.readFileSync(TEMPLATE_CLI)); } catch (e) { findings.push(unreadable(ORG, 'the template scripts/front-door-links.mjs', e.code || 'error')); }
  if (list.partial) findings.push(unreadable(ORG, "the organization's public repository list", pageNote(list)));
  let workflowCount = 0;
  for (const r of repos) {
    const base = `/repos/${ORG}/${r.name}`;
    const wf = await getAllPages(get, `${base}/actions/workflows`, (j) => j?.workflows);
    if (wf.partial) findings.push(unreadable(r.name, 'the workflow list', pageNote(wf)));
    workflowsByRepo[r.name] = wf.items;
    workflowCount += workflowsByRepo[r.name].length;
    // 28b: the newest completed scheduled front-door-links run and its annotations (ONE read of the annotations, per_page=100: a job's other steps add their own)
    const fdw = wf.items.find((w) => w && w.path === FRONT_DOOR_WORKFLOW && Number.isInteger(w.id));
    if (!fdw) { if (!wf.partial) frontDoorMissing.push(r.name); } else {
      const fdRuns = await get(`${base}/actions/workflows/${fdw.id}/runs?event=schedule&status=completed&per_page=10`);
      if (fdRuns.status !== 200) findings.push(unreadable(r.name, 'the front-door-links scheduled runs', fdRuns.status));
      else {
        const listed = Array.isArray(fdRuns.json?.workflow_runs);
        if (!listed) findings.push(unreadable(r.name, 'the front-door-links scheduled runs', ODD));
        const run = newestRun(listed ? fdRuns.json.workflow_runs : []);
        let annotations = [];
        if (run && Number.isInteger(run.id) && FINISHED.has(run.conclusion)) {
          const jobs = await get(`${base}/actions/runs/${run.id}/jobs`);
          const picked = jobs.status === 200 ? pickFrontDoorJob(jobs.json?.jobs) : null;
          if (jobs.status !== 200) { findings.push(unreadable(r.name, 'the front-door-links jobs', jobs.status)); annotations = null; }
          else if (picked.why || !Number.isInteger(picked.job.id)) { findings.push(unreadable(r.name, `the front-door-links job (${picked.why || 'its id'})`, 'not one job')); annotations = null; }
          else {
            const a = await get(`${base}/check-runs/${picked.job.id}/annotations?per_page=100`);
            if (a.status !== 200) { findings.push(unreadable(r.name, 'the front-door-links annotations', a.status)); annotations = null; }
            else if (Array.isArray(a.json)) annotations.push(...a.json);
            else { findings.push(unreadable(r.name, 'the front-door-links annotations', ODD)); annotations = null; }
          }
        }
        // 28f (findings 2 and 3): ONE public read of the room's checker AT THE COMMIT THE RUN RAN, its text asked for COUNT_TITLE; a head_sha that is not
        // 40 hex is unreadable and the read is not made. Byte equality with the template only feeds the header count.
        let copyHoldsCount = null;
        if (annotations && run) {
          const headSha = typeof run.head_sha === 'string' && /^[0-9a-f]{40}$/.test(run.head_sha) ? run.head_sha : null;
          if (!headSha) findings.push(unreadable(r.name, "the run's commit (head_sha is not 40 hex), so the room's checker", 'not read'));
          else {
            const c = await get(`${base}/contents/scripts/front-door-links.mjs?ref=${headSha}`);
            const text = c.status === 200 && c.json?.encoding === 'base64' && typeof c.json.content === 'string' ? Buffer.from(c.json.content, 'base64').toString('utf8') : null;
            if (text === null) findings.push(unreadable(r.name, "the room's scripts/front-door-links.mjs at the run's commit", c.status));
            else {
              copyHoldsCount = text.includes(COUNT_TITLE);
              if (templateBlob && c.json.sha === templateBlob) frontDoorCurrent.push(r.name);
            }
          }
        }
        // an unread run list is not "no run"; a workflow that is not active is still named
        if (listed || fdw.state !== ACTIVE) frontDoorRooms.push(frontDoorRoom({ repo: r.name, workflowState: fdw.state, run, annotations, copyHoldsCount, now: Date.now() }));
      }
    }
    const runs = await getAllPages(get, `${base}/actions/runs?status=queued`, (j) => j?.workflow_runs);
    if (runs.partial) findings.push(unreadable(r.name, 'the queued runs', pageNote(runs)));
    runsByRepo[r.name] = runs.items;
    const gb1 = await get(`${base}/contents/.gitbook.yaml`);
    const gb2 = gb1.status === 200 ? { status: 404 } : await get(`${base}/contents/gitbook-docs.yaml`);
    const decode = (j) => (j && j.encoding === 'base64' && typeof j.content === 'string' ? Buffer.from(j.content, 'base64').toString('utf8') : null);
    if (![200, 404].includes(gb1.status) || ![200, 404].includes(gb2.status)) findings.push(unreadable(r.name, 'the GitBook sync file', gb1.status === 200 ? gb2.status : gb1.status));
    if (gb1.status !== 200 && gb2.status !== 200) continue;
    const branch = r.default_branch || 'main';
    const head = await get(`${base}/commits/${branch}`);
    const status = await get(`${base}/commits/${branch}/status`);
    if (head.status !== 200 || status.status !== 200) { findings.push(unreadable(r.name, 'the default-branch head and its statuses', head.status !== 200 ? head.status : status.status)); continue; }
    const committed = Date.parse(head.json?.commit?.committer?.date);
    const files = head.json?.files;
    if (!Number.isFinite(committed) || !Array.isArray(files)) findings.push(unreadable(r.name, 'the default-branch head', ODD));
    const statuses = status.json?.statuses;
    if (!Array.isArray(statuses)) findings.push(unreadable(r.name, 'the head statuses', ODD));
    // which files the space syncs: the config, plus the pages the summary lists (one more read, only for a .gitbook.yaml repo)
    const cfg = decode(gb1.status === 200 ? gb1.json : gb2.json);
    if (cfg === null) findings.push(unreadable(r.name, 'the GitBook sync file', ODD));
    const cfgText = cfg ?? '';
    let summaryText = '';
    const st = gitbookStructure(cfgText);
    const summaryPath = gb1.status === 200 ? st.summary : '';
    const sp = summaryPath && cleanPath(summaryPath) ? joinPath(st.root, cleanPath(summaryPath)) : '';
    if (sp) {
      const sm = await get(`${base}/contents/${sp}`);
      const got = sm.status === 200 ? decode(sm.json) : null;
      if (got === null) findings.push(unreadable(r.name, 'the GitBook summary file', sm.status === 200 ? ODD : sm.status));
      else summaryText = got;
    }
    const touches = touchesSynced(Array.isArray(files) ? files.map((x) => x && x.filename) : undefined, gitbookSyncedFiles(cfgText, summaryText));
    const headAge = Number.isFinite(committed) ? Date.now() - committed : 0;
    signalByRepo[r.name] = Array.isArray(statuses) ? { headAge, touches, statuses } : { headAge, touches: null, statuses: [] };
  }
  // 28g: the section's findings feed the first part, and the first part's measured length bounds the section's text, so the section is asked twice
  // (a pure function of the same rooms; the findings are the same both times)
  findings.push(...disabledWorkflows(workflowsByRepo), ...staleQueuedRuns(runsByRepo), ...gitbookSignal(signalByRepo), ...frontDoorSection(frontDoorRooms, frontDoorMissing, frontDoorCurrent).findings);
  const report = buildBody(findings, { repos: repos.length, workflows: workflowCount, synced: Object.keys(signalByRepo).length }, frontDoorRooms, frontDoorMissing, frontDoorCurrent);
  fs.writeFileSync('org-health-report.md', report);
  process.stdout.write(report);
  for (const f of findings) console.log(`::warning title=org-health-watch ${f.repo}::${f.text}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `has_findings=${findings.length > 0 ? 'true' : 'false'}\n`);
}

// ENTRY GUARD (one text in every canon script that carries it, held equal by TheColliery/.github's scripts/overlay-entry-guards.test.mjs; the ruled shape of e0eba02): entry only, never on import.
// Both sides go through realpath.native (node/runtime.md section 4): a junction, a symlinked folder or a Windows 8.3 name spells one file two ways, and a guard that compares the path as typed
// is false there and the script exits 0 having done nothing. If a side cannot be resolved the guard falls back to file identity and then to the plain paths, so a missing argv path is not this file:
// a guard that answered "the entry" there would run the script on import. A copy, not a module: a script that must stay import-free at its top (node/runtime.md section 1) cannot share one.
const fileIdentity = (p) => { try { const s = fs.statSync(p, { bigint: true }); return s.ino === 0n ? null : `${s.dev}:${s.ino}`; } catch { return null; } };
const isEntry = () => {
  const self = fileURLToPath(import.meta.url);
  try { return fs.realpathSync.native(self) === fs.realpathSync.native(process.argv[1]); } catch {
    const a = fileIdentity(self); const b = fileIdentity(process.argv[1]);
    return a !== null && b !== null ? a === b : path.resolve(self) === path.resolve(process.argv[1]);
  }
};
// END ENTRY GUARD
if (process.argv[1] && isEntry()) {
  main().catch((e) => { console.error(`org-health-watch: ${e.message}`); process.exitCode = 1; });
}
