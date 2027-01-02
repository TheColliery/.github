#!/usr/bin/env node
// Walks every live clone under the umbrella (CoalWorks/*, LLMWorks/*, Articles/* — never
// talongate, a partner workspace outside the series), classifies each by KIND from its
// own files, and reports each skeleton-owned file as identical / DIFFERS (line count) /
// absent (an ORG-DEFAULT file -- CODE_OF_CONDUCT, the PR template -- reads "inherits the org
// default" when absent and NAMED DIVERGENCE when it differs, UMB-177; a change-request article with no git
// remote reads its two workflows N/A, since they could never run, UMB-226). A DERIVING instrument only — it reports drift, it never fixes it (a DIFFERS row
// is a finding for that room's own belt, not this script's to resolve).
//
// ENUMERATION (UMB-054 item 1): a directory is walked when it carries a real `.git` OR at
// least one file from any kind's own skeleton (SKELETON_FILES, lib/skeleton-check-lib.mjs)
// — `.git` is one signal among these, never the sole gate. A folder published by a
// non-git mechanism (a GitBook change request, e.g.) still belongs in the report; see
// lib/skeleton-check-lib.mjs's own `hasAnyKindMarker` for the mechanism + exhibit.
//
// Usage: node scripts/skeleton-check.mjs [--settings] [--clone <kind>=<path>]... | --details | --help
// Exit:  2 on a command line it does not know (lib/cli-args.mjs of the published-code template reads it), before anything is walked; 1 on a read or compare error, a LICENSE finding, a workflow with no concurrency group, and, with --settings, a setting that
//        DIFFERS or a settings read that fails; else 0. File drift is a report line and is not counted.
//   --settings: also diff each live repo's GitHub settings against templates/repo-settings.*.json
//               via REST GET calls, each repository read with the token of its OWNER (lib/read-token.mjs: TheColliery with
//               GITHUB_READ_TOKEN_THECOLLIERY, Kolwen-AI with GITHUB_READ_TOKEN_KOLWEN_AI, HetCreep and any other owner with GITHUB_TOKEN;
//               GET only, and the repository's first settings line names the token; a read-token name that is not set falls to GITHUB_TOKEN, by name; a field the owner's
//               read token leaves out is asked again with GITHUB_TOKEN, GET only, and its line names the token that answered (a field neither returns stays UNREAD; a second ask that fails is a failed read; the rulesets' bypass lists are filled by ruleset id: a list the owner's token answered is kept; a ruleset the two reads describe differently is a FAILED READ at every consumer, counted once, and no ruleset is judged that run);
//               SKIPs, does not fail, when no token of the owner's row is set — an unset token is an expected local condition). A field the
//               answer omits (the token cannot see it) reads UNREAD, never DIFFERS (a pull_request
//               parameter a named divergence states is no such field: omitted, it DIFFERS); the last line
//               counts DIFFERS, failed reads, UNREAD and skipped repositories (UMB4-171). For a
//               published-code repo it also judges the gate ruleset's bypass_actors against the
//               canon value (lib/ruleset-match.mjs GATE_RULESET_BYPASS, from SWEEP-MARKS.md -- UMB-131).
//               A repository the canon states differently (GATE_DIVERGENCES there) has its gate's
//               pull_request rule, that rule's parameters and its bypass list judged against the row.
//               It also judges main-guard and tag-immutable against the spec's rules AND its EMPTY
//               bypass list, and lists a disabled GitHub-created Copilot-review leftover (rulesets
//               canon, 2026-09-24).
//   --details:  its OWN mode (no local walk): one table of every repo in the org -- About description,
//               website, topics, visibility -- diffed against DOC-PATTERN.md §Repo details, a FAIL line
//               per gap, exit 1 on any FAIL (UMB-128). READ-ONLY at the API: it never writes a value --
//               a room's reviewer holds its own About. Needs GITHUB_TOKEN (without it the private repos
//               would silently vanish from the table, so its absence FAILS instead of skipping).
//   --clone <kind>=<path>: an explicit local clone path for one of the three GitHub template
//               repos (published-code/private-working/article), diffed against templates/<kind>/
//               like a live room, EXCEPT that a template repo keeps the source's {{TOKEN}} slots
//               (a file differing only in those slots reads "expected", and the licence-identity
//               check skips a {{TOKEN}} badge/NOTICE value -- UMB-123). Repeatable, one per kind. Replaces the old
//               hardcoded "<umbrellaRoot>/template-<kind>" guess (UMB-045's own named gap,
//               closed here per UMB-048 item 3) — omit a kind to skip its template-repo section.
//
// Every classified room's own .github/workflows/*.yml|yaml is also checked for a top-level `concurrency:` group
// (UMB4-023, the canon's one-per-workflow MUST); each file without one is a `[concurrency]` row and exits 1.
//
// Zero-dependency (Phoenix #2); fail-loud CLI (scripts-quality.md §1).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { findRepos as findReposLib, SKELETON_FILES, TEMPLATE_DIR_FOR_KIND, parseGithubOrigin, matchesWithPlaceholders, placeholderVerdict, formatDetailsTable, liveFileVerdict, gitRemoteState, noRemoteVerdict, workflowsMissingConcurrency, dependabotGap } from './lib/skeleton-check-lib.mjs';
import { isLicenseStub, licenseIdentityMismatches } from './lib/license-check-lib.mjs';
import { compareOverlaySet } from './lib/overlay-set.mjs';
import { pinOnlyDifference, pinLine } from './lib/pin-normalize.mjs';
import { readArgs } from '../templates/published-code/scripts/lib/cli-args.mjs';
import { rulesetMatchesSpec, gateBypassVerdicts, gateCheckSourceVerdicts, leftoverRulesets, gateDivergence, gateDivergenceVerdicts } from './lib/ruleset-match.mjs';
import { readRulesetDetails } from './lib/ruleset-read.mjs';
import { readTokenFor, WRITE_NAME } from './lib/read-token.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const githubRepo = path.resolve(scriptDir, '..');
const umbrellaRoot = path.resolve(githubRepo, '..');
const templatesRoot = path.join(githubRepo, 'templates');

const ZONES = ['CoalWorks', 'LLMWorks', 'Articles']; // talongate deliberately excluded — not in the series

function normalizeLineEndings(buf) {
  // latin1, not utf8: a lossless byte<->char mapping, so a genuinely different byte
  // sequence never false-matches after CRLF normalization (node/runtime.md's own
  // build-dist.mjs precedent — never utf8, which maps invalid bytes to U+FFFD).
  return buf.toString('latin1').replace(/\r\n/g, '\n');
}

// Reads a repo's README.md/NOTICE (either may be absent) and delegates the actual
// comparison to license-check-lib.mjs's pure licenseIdentityMismatches (UMB-058) --
// the fs access lives here, at the gate; the comparison logic lives in the lib,
// where it is directly unit-testable with inline fixtures.
function checkLicenseIdentity(repoDir, licenseContent, opts) {
  const readmePath = path.join(repoDir, 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const noticePath = path.join(repoDir, 'NOTICE');
  const notice = fs.existsSync(noticePath) ? fs.readFileSync(noticePath, 'utf8') : '';
  return licenseIdentityMismatches(licenseContent, readme, notice, opts);
}

function compareFile(templatePath, livePath) {
  if (!fs.existsSync(livePath)) return 'ABSENT';
  const t = fs.readFileSync(templatePath);
  const l = fs.readFileSync(livePath);
  if (Buffer.compare(t, l) === 0) return 'identical';
  const tn = normalizeLineEndings(t);
  const ln = normalizeLineEndings(l);
  if (tn === ln) return 'identical (EOL-only)';
  // A bumped action pin is the room's own Dependabot, not drift (UMB-256): the structure is judged without pins, and a pin-only difference
  // is its own line (pins behind or ahead of the canon), never DIFFERS.
  const pins = pinOnlyDifference(tn, ln);
  if (pins) return pins.same ? 'identical (EOL and pin comments only)' : pinLine(pins.diffs);
  const tLines = tn.split('\n').length;
  const lLines = ln.split('\n').length;
  return `DIFFERS (template ${tLines}L vs live ${lLines}L)`;
}

// A live room fills a template's {{TOKEN}} slots (its name, year, holder, licence), so a filled file is the template, not drift; a slot still
// left unfilled is a finding even where the bytes are otherwise identical (placeholderVerdict, the lib).
function compareLiveFile(templatePath, livePath) {
  const base = compareFile(templatePath, livePath);
  if (base === 'ABSENT') return base;
  const verdict = placeholderVerdict(fs.readFileSync(templatePath, 'utf8'), fs.readFileSync(livePath, 'utf8'));
  if (verdict === 'unfilled') return `${base.startsWith('DIFFERS') ? base : 'DIFFERS'} -- an unfilled {{TOKEN}} slot is left in the live file`;
  if (verdict === 'filled' && base.startsWith('DIFFERS')) return 'identical (its {{TOKEN}} slots filled)';
  return base;
}

// A GitHub TEMPLATE repo keeps the source's `{{TOKEN}}` slots (or fills them: NOTICE reads
// "licensed under the Apache License, Version 2.0."), so a byte compare would call that
// drift forever. Only for a template-repo clone -- a real room is compared exactly.
function compareTemplateRepoFile(templatePath, livePath) {
  const base = compareFile(templatePath, livePath);
  if (!base.startsWith('DIFFERS')) return base;
  const template = fs.readFileSync(templatePath, 'utf8');
  if (!/\{\{[A-Z0-9_]+\}\}/.test(template)) return base;
  return matchesWithPlaceholders(template, fs.readFileSync(livePath, 'utf8'))
    ? 'expected (only {{TOKEN}} slots differ, by design in a template repo)'
    : base;
}

// --settings support ------------------------------------------------------------------

const GITHUB_API = 'https://api.github.com';

// Reads .git/config directly (no shell-out to git, no npm dep) and pulls owner/repo out
// of origin's URL in either https or ssh form. Returns null if origin is missing/unparseable
// — a settings check has nothing to GET without it, reported as SKIP, never guessed.
function getOwnerRepo(repoDir) {
  const cfgPath = path.join(repoDir, '.git', 'config');
  if (!fs.existsSync(cfgPath)) return null;
  const cfg = fs.readFileSync(cfgPath, 'utf8');
  const originBlock = cfg.match(/\[remote "origin"\][^[]*/);
  if (!originBlock) return null;
  const urlMatch = originBlock[0].match(/url\s*=\s*(\S+)/);
  if (!urlMatch) return null;
  // https://github.com/OWNER/REPO(.git) or git@github.com:OWNER/REPO(.git). The pair goes
  // into an API request path with the token attached, so it is allowlist-parsed in the lib.
  return parseGithubOrigin(urlMatch[1]);
}

async function ghGet(token, urlPath) {
  const res = await fetch(GITHUB_API + urlPath, {
    headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github+json' },
  });
  let json = null;
  try { json = await res.json(); } catch {} // a body-less/non-JSON reply is not an error: status + ok still come from the HTTP response
  return { status: res.status, ok: res.ok, json, link: res.headers.get('link') };
}

// --details support (UMB-128) ---------------------------------------------------------

const DETAILS_ORG = 'TheColliery';
const DETAILS_MAX_PAGES = 10; // 1,000 repos; more than that is a loud FAIL, never a silently partial table

// Every repo of the org, private ones included (the token decides), following the Link header.
async function fetchOrgRepos(token) {
  const first = `/orgs/${DETAILS_ORG}/repos?per_page=100&type=all`;
  const repos = [];
  let next = first;
  for (let page = 0; next && page < DETAILS_MAX_PAGES; page++) {
    const r = await ghGet(token, next);
    if (!r.ok || !Array.isArray(r.json)) throw new Error(`GET ${next} -> HTTP ${r.status}`);
    repos.push(...r.json);
    // The next URL is response data that gets the token attached: pin it to this org's list endpoint.
    const m = (r.link || '').match(/<https:\/\/api\.github\.com(\/orgs\/TheColliery\/repos\?[^>]+)>;\s*rel="next"/);
    next = m ? m[1] : null;
  }
  if (next) throw new Error(`the org has more than ${DETAILS_MAX_PAGES} pages of repos -- the details table would be partial`);
  return repos;
}

async function runDetails() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('FAIL: --details needs GITHUB_TOKEN in the environment (without it the private repos are absent from the table).');
    process.exitCode = 1;
    return;
  }
  const { table, fails, summary } = formatDetailsTable(await fetchOrgRepos(token));
  console.log(`Repo details (DOC-PATTERN.md §Repo details) -- every repo of ${DETAILS_ORG}:\n`);
  for (const line of table) console.log(line);
  console.log('');
  for (const line of fails) console.log(line);
  if (fails.length) console.log('');
  console.log(summary);
  if (fails.length) process.exitCode = 1;
}

// One settings line and its count. 'differs': the live value is read and is not the canon's. 'unread': the answer omits it, so nothing is known.
function settle(counted, state, line) {
  console.log(`    ${line}`);
  if (state !== 'ok') counted[state]++;
}

// Compares one non-N/A settings entry's fields against the live GET response and prints
// identical/DIFFERS/UNREAD lines. `expected` is a plain object of key->value to check against
// `actual` (also a plain object) — used for repoPatch and actionsWorkflowToken, whose
// shape is "several keys on one response object."
function diffFields(counted, label, expected, actual, asked = null) {
  for (const [key, want] of Object.entries(expected)) {
    const got = actual[key];
    const by = asked?.answered.has(key) ? ` [answered by ${asked.name}; ${asked.firstName} left the field out]` : '';
    if (got === undefined) settle(counted, 'unread', `${label}.${key}: UNREAD (the answer omits the field${asked ? `, from ${asked.firstName} and from ${asked.name}: ${asked.why}` : ''}; want ${JSON.stringify(want)})`);
    else if (got === want) settle(counted, 'ok', `${label}.${key}: identical${by}`);
    else settle(counted, 'differs', `${label}.${key}: DIFFERS (want ${JSON.stringify(want)}, live ${JSON.stringify(got)})${by}`);
  }
}

// A read that is not 2xx, or that answers with something other than an object, is a failed read: every per-field line would be judged against nothing (UMB-112 row 22).
async function readObject(get, urlPath) {
  const r = await get(urlPath);
  if (!r.ok) throw new Error(`GET ${urlPath} -> HTTP ${r.status}`);
  if (!r.json || typeof r.json !== 'object' || Array.isArray(r.json)) throw new Error(`GET ${urlPath} -> an answer that is not an object`);
  return r.json;
}


// A ruleset spec against every detail. 'ok', 'unread' (a ruleset carries the spec's rules and its answer lists no bypass, so neither an empty list nor a full one is shown), 'bypassed' or 'missing'.
function specState(details, spec, defaultBranch) {
  const sameRules = details.filter((rs) => rulesetMatchesSpec({ ...rs, bypass_actors: spec.bypass_actors ?? [] }, spec, defaultBranch));
  if (sameRules.some((rs) => Array.isArray(rs.bypass_actors) && rulesetMatchesSpec(rs, spec, defaultBranch))) return 'ok';
  if (sameRules.some((rs) => !Array.isArray(rs.bypass_actors))) return 'unread';
  return sameRules.length ? 'bypassed' : 'missing';
}
const NO_LIST = 'UNREAD (an active ruleset carries the rules and the answer lists no bypass: this token cannot read it)';

// a dotted path ('a.b.c') read from, and written into, a plain object
const pickPath = (o, p) => p.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
function putPath(o, p, v) {
  const ks = p.split('.');
  let at = o;
  for (const k of ks.slice(0, -1)) { if (!at[k] || typeof at[k] !== 'object') at[k] = {}; at = at[k]; }
  at[ks.at(-1)] = v;
}
// what a verdict depends on, written with sorted keys so the order the API answers in never matters
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v) ?? 'undefined');
const VERDICT_FIELDS = ['name', 'target', 'enforcement', 'conditions', 'rules'];
const sameRevision = (a, b) => VERDICT_FIELDS.every((k) => canon(a[k]) === canon(b[k]));
// the bypass lists of two answers, by ruleset id: every list the first answer holds is kept; from the second answer come only the lists the first left out, and only for a ruleset both reads describe alike
// (name, target, enforcement, conditions, rules). A ruleset the second read lists under the same id and describes DIFFERENTLY is two revisions: it is never merged, and it is returned in `disagreed`
// with the fields that differ, for the caller to count as a failed read (a verdict printed from either read alone would contradict the other). A ruleset only the second answer lists is kept.
function mergeBypassLists(first, second) {
  const byId = new Map(second.map((rs) => [rs.id, rs]));
  const disagreed = [];
  let filled = 0;
  const details = first.map((rs) => {
    const other = byId.get(rs.id);
    if (!other) return rs;
    // the compare comes before the owner's list is looked at: a second read is in hand whenever any other ruleset lacks its list, and it must agree with the first on EVERY ruleset it lists
    if (!sameRevision(rs, other)) { disagreed.push({ id: rs.id, name: rs.name, fields: VERDICT_FIELDS.filter((k) => canon(rs[k]) !== canon(other[k])) }); return rs; }
    if (Array.isArray(rs.bypass_actors) || !Array.isArray(other.bypass_actors)) return rs;
    filled++;
    return { ...rs, bypass_actors: other.bypass_actors };
  });
  const seen = new Set(first.map((rs) => rs.id));
  const extra = second.filter((rs) => !seen.has(rs.id));
  const all = [...details, ...extra];
  const gone = new Set(disagreed.map((d) => d.id));
  const unread = { notListed: 0, omitted: 0 };
  for (const rs of all.filter((r) => !Array.isArray(r.bypass_actors) && !gone.has(r.id))) {
    if (byId.has(rs.id)) unread.omitted++;
    else unread.notListed++;
  }
  return { details: all, filled, added: extra.length, firstCount: first.length, unread, disagreed };
}
// what the bracket on the unread line says: one reason per kind of unread ruleset
function unreadWhy(unread, secondCount) {
  if (secondCount === 0) return `${WRITE_NAME} lists no ruleset`;
  if (unread.notListed === 0) return `${WRITE_NAME} omits their lists too`;
  return [
    unread.notListed ? `${WRITE_NAME} does not list ${unread.notListed}` : '',
    unread.omitted ? `${WRITE_NAME} omits the list of ${unread.omitted}` : '',
  ].filter(Boolean).join('; ');
}

// what a settings file must state for each part to be judged (or to be N/A)
const namesKeys = (v) => Object.keys(v).length > 0;
const isNa = (v) => v.status === 'n/a';
const SETTINGS_PARTS = {
  repoPatch: namesKeys,
  actionsWorkflowToken: namesKeys,
  vulnerabilityAlerts: (v) => v.enable,
  privateVulnerabilityReporting: (v) => v.enable || isNa(v),
  secretScanning: (v) => v.status,
  ruleset: (v) => (v.name && v.rules?.length) || isNa(v),
  tagRuleset: (v) => (v.name && v.rules?.length) || isNa(v),
};

async function diffSettings(counted, kind, ownerRepo, settingsPath) {
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const lacking = Object.keys(SETTINGS_PARTS).filter((part) => !SETTINGS_PARTS[part](settings[part] ?? {}));
  // a part that the file does not state is one failed read that names it, and the parts it does state are judged
  if (lacking.length) { console.log(`  [settings]: FAIL (templates/repo-settings.${kind}.json states nothing to judge for: ${lacking.join(', ')})`); counted.read++; }
  if (lacking.length === Object.keys(SETTINGS_PARTS).length) return;
  for (const part of lacking) delete settings[part];
  const { owner, repo } = ownerRepo;
  // The token is picked by the OWNER (lib/read-token.mjs, the twin of the umbrella's gh-token.mjs): it is the FIRST token of every read of this repository, GET only, and the line below names it.
  // A field or a ruleset list it leaves out is asked again with GITHUB_TOKEN below (the fallback), and the line of that read names the token that answered.
  const token = readTokenFor(owner);
  if (!token.value) {
    console.log(`  [settings]: SKIP (${token.names.length > 1 ? `neither ${token.names.join(' nor ')} is set` : `${token.names[0]} is not set`} in the environment)`);
    counted.skipped++;
    return;
  }
  const get = (urlPath) => ghGet(token.value, urlPath);
  // A field the owner's read token leaves out is asked again with GITHUB_TOKEN, GET only, and the line names the token that answered (the read token of an owner can omit what an admin sees,
  // such as the merge-method fields of a repository). With no GITHUB_TOKEN, or when GITHUB_TOKEN already is the token, nothing is asked twice.
  const wideValue = process.env[WRITE_NAME];
  const wide = wideValue && token.name !== WRITE_NAME ? (urlPath) => ghGet(wideValue, urlPath) : null;
  const secondAskFailed = (e) => { console.log(`  [settings]: FAIL (the second ask with ${WRITE_NAME}: ${e.message})`); counted.read++; };
  // reads one object; each wanted path ('a' or 'a.b.c') the answer lacks is asked again with GITHUB_TOKEN from the same path, and only those paths are filled in from its answer: { actual, asked }
  const readAsked = async (urlPath, wanted) => {
    const first = await readObject(get, urlPath);
    const missing = wanted.filter((p) => pickPath(first, p) === undefined);
    if (!wide || missing.length === 0) return { actual: first, asked: null };
    const asked = { name: WRITE_NAME, firstName: token.name, answered: new Set(), why: 'it omits the field too' };
    let other = {};
    try { other = await readObject(wide, urlPath); } catch (e) { asked.why = `${e.message}`; secondAskFailed(e); }
    const actual = structuredClone(first);
    for (const p of missing) { const v = pickPath(other, p); if (v !== undefined) { putPath(actual, p, v); asked.answered.add(p); } }
    return { actual, asked };
  };
  const base = `/repos/${owner}/${repo}`;
  console.log(`  [settings] vs templates/repo-settings.${kind}.json:`);
  console.log(`    [settings] token: ${token.name}${token.name === token.row ? '' : ` (${token.row} is not set)`}, GET only`);

  const { actual: live, asked: liveAsked } = await readAsked(base, [...Object.keys(settings.repoPatch ?? {}), ...(settings.secretScanning && settings.secretScanning.status !== 'n/a' ? ['security_and_analysis.secret_scanning.status'] : [])]);
  if (settings.repoPatch) diffFields(counted, 'repoPatch', settings.repoPatch, live, liveAsked);

  // UMB-062: allow_auto_merge lived inside repoPatch until this unit -- a free-org
  // PRIVATE repo silently ignores the field (PATCH returns 200, GET reads back
  // false), so comparing it there reported a permanent, unclosable DIFFERS. Printed
  // as its own explicit N/A line, the same shape as secretScanning/
  // privateVulnerabilityReporting below -- never silently dropped from the report.
  if (settings.allowAutoMerge?.status === 'n/a') {
    console.log(`    allowAutoMerge: N/A (${settings.allowAutoMerge.reason})`);
  }

  if (settings.secretScanning?.status === 'n/a') {
    console.log(`    secretScanning: N/A (${settings.secretScanning.reason})`);
  } else if (settings.secretScanning) {
    const got = live.security_and_analysis?.secret_scanning?.status;
    const want = settings.secretScanning.status;
    const by = liveAsked?.answered.has('security_and_analysis.secret_scanning.status') ? ` [answered by ${liveAsked.name}; ${liveAsked.firstName} left the field out]` : '';
    if (got === undefined) settle(counted, 'unread', `secretScanning: UNREAD (the answer omits security_and_analysis.secret_scanning${liveAsked ? `, from ${liveAsked.firstName} and from ${liveAsked.name}: ${liveAsked.why}` : ''}; want ${want})`);
    else settle(counted, got === want ? 'ok' : 'differs', `secretScanning: ${got === want ? 'identical' : `DIFFERS (want ${want}, live ${got})`}${by}`);
  }

  // One read of one setting that fails is counted and costs its own lines only: the reads after it are still judged.
  const attempt = async (fn) => {
    try { await fn(); } catch (e) { console.log(`  [settings]: FAIL (${e.message})`); counted.read++; }
  };

  if (settings.vulnerabilityAlerts?.enable) await attempt(async () => {
    const r = await get(`${base}/vulnerability-alerts`);
    // 204 is on and 404 is off; any other refusal is a read that failed, not a setting that differs
    if (!r.ok && r.status !== 404) throw new Error(`GET ${base}/vulnerability-alerts -> HTTP ${r.status}`);
    settle(counted, r.status === 204 ? 'ok' : 'differs', `vulnerabilityAlerts: ${r.status === 204 ? 'identical (enabled)' : `DIFFERS (HTTP ${r.status}, expected 204 enabled)`}`);
  });

  if (settings.privateVulnerabilityReporting?.status === 'n/a') {
    console.log(`    privateVulnerabilityReporting: N/A (${settings.privateVulnerabilityReporting.reason})`);
  } else if (settings.privateVulnerabilityReporting?.enable) await attempt(async () => {
    // Unlike vulnerability-alerts (204/404), this endpoint returns 200 with a JSON body
    // {"enabled": bool} — confirmed live 2026-09-03 (a 200/enabled:false reply on a repo
    // where the feature was never turned on, not a 404).
    const { actual: answer, asked } = await readAsked(`${base}/private-vulnerability-reporting`, ['enabled']);
    const by = asked?.answered.has('enabled') ? ` [answered by ${asked.name}; ${asked.firstName} left the field out]` : '';
    if (answer.enabled === undefined) settle(counted, 'unread', `privateVulnerabilityReporting: UNREAD (the answer omits enabled${asked ? `, from ${asked.firstName} and from ${asked.name}: ${asked.why}` : ''}; want true)`);
    else settle(counted, answer.enabled === true ? 'ok' : 'differs', `privateVulnerabilityReporting: ${answer.enabled === true ? 'identical (enabled)' : `DIFFERS (body ${JSON.stringify(answer)})`}${by}`);
  });

  if (settings.actionsWorkflowToken) await attempt(async () => {
    const { actual, asked } = await readAsked(`${base}/actions/permissions/workflow`, Object.keys(settings.actionsWorkflowToken));
    diffFields(counted, 'actionsWorkflowToken', settings.actionsWorkflowToken, actual, asked);
  });

  if (settings.ruleset?.status === 'n/a') {
    console.log(`    ruleset: N/A (${settings.ruleset.reason})`);
    if (settings.tagRuleset?.status === 'n/a') console.log(`    tagRuleset: N/A (${settings.tagRuleset.reason})`);
  } else if (settings.ruleset?.name) {
    // CWK-069 (the CoalWorks chief's own instrument ruling): matched by RULES, never by
    // NAME. A room commonly already carries an active branch ruleset enforcing the same
    // rules under a name of its own choosing (its own CI-required ruleset, say) -- a
    // name-only compare reported that room as "missing main-guard" when it was already
    // fully covered. The list endpoint returns no `rules` array; each active
    // ruleset is re-fetched for its own detail before comparing.
    //
    // Rulesets canon (owner 2026-09-24): the spec's bypass list is EMPTY and is judged too -- an
    // active ruleset that covers the same rules but lets an admin bypass it (the Coal* rooms'
    // original main-guard) reads as DIFFERS, never as covered.
    const wantedTypes = (settings.ruleset.rules || []).map((rule) => rule.type);
    // the list follows its pages and every detail is read, or the read fails by name: an unsuccessful list read used to be an empty set and a failed detail was dropped (UMB3-006)
    let details = await readRulesetDetails(get, base);
    let disagreed = [];
    if (wide && details.some((rs) => !Array.isArray(rs.bypass_actors))) {
      const noList = details.filter((rs) => !Array.isArray(rs.bypass_actors)).length;
      let again = [];
      let failed = null;
      try { again = await readRulesetDetails(wide, base); } catch (e) { failed = e.message; secondAskFailed(e); }
      const merged = mergeBypassLists(details, again);
      const why = failed ?? unreadWhy(merged.unread, again.length);
      details = merged.details;
      disagreed = merged.disagreed;
      const left = merged.unread.notListed + merged.unread.omitted;
      console.log(`    [settings] rulesets: ${noList} of ${merged.firstCount} ruleset(s) came back from ${token.name} with no bypass list; asked again with ${WRITE_NAME}: it answered ${merged.filled}${merged.added ? ` and lists ${merged.added} more ruleset(s)` : ''}${merged.disagreed.length ? `; ${merged.disagreed.length} disagree between the two reads` : ''}; ${left} stay unread${left ? ` (${why})` : ''}`);
    }
    // A ruleset the two tokens describe differently is two revisions of it, and every consumer below (the guard line, the tag line, the gate's bypass verdict and its check-source verdict) would judge
    // one of the two reads as if it were the only one: one state at all four, a failed read, counted once per ruleset, and no ruleset is judged this run (run it again).
    if (disagreed.length) {
      for (const d of disagreed) {
        console.log(`    ruleset "${d.name}" (id ${d.id}): FAIL (the two reads disagree on ${d.fields.join(', ')}: run again)`);
        counted.read++;
      }
      console.log('    rulesets: not judged this run (a ruleset read twice describes two revisions)');
      return;
    }
    const defaultBranch = live.default_branch;
    const guard = specState(details, settings.ruleset, defaultBranch);
    const guardLine = {
      ok: `identical (covered by an existing active ruleset, matched by rules and an empty bypass list -- not necessarily named "${settings.ruleset.name}")`,
      unread: NO_LIST,
      bypassed: `DIFFERS (an active ruleset covers ${wantedTypes.join('+')} but its bypass list is not empty -- the canon removes every bypass)`,
      missing: `DIFFERS (no active branch ruleset on the default branch covers ${wantedTypes.join('+')})`,
    }[guard];
    settle(counted, guard === 'ok' || guard === 'unread' ? guard : 'differs', `ruleset (rules: ${wantedTypes.join('+')}, empty bypass): ${guardLine}`);
    if (settings.tagRuleset?.status === 'n/a') console.log(`    tagRuleset: N/A (${settings.tagRuleset.reason})`);
    else if (settings.tagRuleset?.name) {
      const tagWanted = settings.tagRuleset.rules.map((rule) => rule.type).join('+');
      const tag = specState(details, settings.tagRuleset);
      const tagLine = { ok: 'identical', unread: NO_LIST, bypassed: `DIFFERS (an active tag ruleset covers ${tagWanted} but its bypass list is not empty -- the canon removes every bypass)`, missing: 'DIFFERS (no active tag ruleset covers it)' }[tag];
      settle(counted, tag === 'ok' || tag === 'unread' ? tag : 'differs', `tagRuleset (rules: ${tagWanted}, refs: ${settings.tagRuleset.conditions.ref_name.include.join(',')}, empty bypass): ${tagLine}`);
    }
    for (const rs of leftoverRulesets(details, settings.leftoverRulesets)) settle(counted, 'differs', `leftoverRuleset "${rs.name}" (id ${rs.id}): DIFFERS (a disabled GitHub-created leftover; new-repo.mjs --apply-settings --only rulesets deletes it)`);
    // UMB-131: the gate ruleset's bypass list -- a room can pass the coverage row above and still have
    // lost its admin bypass (CoalMine, 2026-09-17 org transfer); judged against the canon value.
    // Only published-code: the gate exists for dependabot-auto-merge.yml, which article repos do not ship
    // (a "no gate" line there would be a false positive -- measured on SpriteDesignDatum).
    // a repository the canon states differently (GATE_DIVERGENCES) is judged against what its row states: the pull_request rule, its parameters and the bypass list
    const divergence = kind === 'published-code' ? gateDivergence(`${owner}/${repo}`) : null;
    const gate = (v) => settle(counted, v.ok ? 'ok' : v.unread ? 'unread' : 'differs', v.text);
    if (kind === 'published-code') for (const v of divergence ? gateDivergenceVerdicts(details, divergence, defaultBranch) : gateBypassVerdicts(details, undefined, defaultBranch)) gate(v);
    // UMB-216 (c): the gate's required checks name their source (GitHub Actions), never "any source".
    if (kind === 'published-code') for (const v of gateCheckSourceVerdicts(details, defaultBranch)) gate(v);
  }
}

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);
const TEMPLATE_KINDS = [...new Set(Object.values(TEMPLATE_DIR_FOR_KIND))];
const USAGE = `usage: ${SELF} [--settings] [--clone <kind>=<path>]... | --details | --help
  It compares every clone under the umbrella with the template of its kind and prints one line for each file. It changes nothing.
  --settings             also compare each repository's GitHub settings (GET calls only; the header of this file names the tokens)
  --clone <kind>=<path>  also compare a clone of a GitHub template repository; <kind> is ${TEMPLATE_KINDS.join(', ')}; once for each kind
  --details              instead of all that: the description, website and topics of every repository of the organization
  example: ${SELF} --settings
  exit 0 nothing counted · 1 something was · 2 a command line it does not know`;

// The "--clone kind=path" pairs as a Map<kind, path>, or null after the one that cannot be read is named.
function cloneMap(pairs) {
  const clones = new Map();
  for (const pair of pairs) {
    const eq = pair.indexOf('='), kind = pair.slice(0, eq);
    if (eq === -1 || eq === pair.length - 1 || !TEMPLATE_KINDS.includes(kind) || clones.has(kind)) {
      console.error(`--clone takes <kind>=<path>, once for each kind (${TEMPLATE_KINDS.join(', ')}), and not ${JSON.stringify(pair)}\n${USAGE.split('\n')[0]}`);
      return null;
    }
    clones.set(kind, pair.slice(eq + 1));
  }
  return clones;
}

async function main() {
  const args = readArgs(process.argv.slice(2), { usage: USAGE, flags: { '--settings': 'flag', '--details': 'flag', '--clone': 'values' } });
  if (args.end !== null) { process.exitCode = args.end; return; }
  if (args.flags['--details'] && (args.flags['--settings'] || args.flags['--clone'].length)) { console.error(`--details stands alone, without --settings and --clone\n${USAGE.split('\n')[0]}`); process.exitCode = 2; return; }
  const clones = cloneMap(args.flags['--clone']);
  if (!clones) { process.exitCode = 2; return; }
  if (args.flags['--details']) {
    await runDetails();
    return;
  }
  const withSettings = args.flags['--settings'];

  // UMB-060: findReposLib now enumerates every directory per zone, signal or not
  // (the silent-skip fix) -- "repo(s)" in the summary line keeps meaning what it
  // always meant (a signal-bearing member), stated beside the true total scanned.
  const repos = findReposLib(umbrellaRoot, ZONES);
  const signalCount = repos.filter((r) => r.hasSignal).length;
  const noKind = repos.filter((r) => r.hasSignal && !r.kind).map((r) => `${r.zone}/${r.name}`);
  const noZone = ZONES.filter((z) => !fs.existsSync(path.join(umbrellaRoot, z)));
  console.log(`Found ${signalCount} repo(s) under ${ZONES.join(', ')} (${repos.length} director${repos.length === 1 ? 'y' : 'ies'} scanned)${noKind.length ? `; ${noKind.length} with no kind, compared with nothing: ${noKind.join(', ')}` : ''}${noZone.length ? `; no folder for zone(s): ${noZone.join(', ')}` : ''}.\n`);

  // what raises the exit, class by class; `unread` and `skipped` are named in the --settings line and raise nothing
  const counted = { compare: 0, license: 0, concurrency: 0, differs: 0, read: 0, unread: 0, skipped: 0 };
  for (const repo of repos) {
    const kind = repo.kind;
    if (!repo.hasSignal) {
      // UMB-060 item 2: previously dropped here in total silence (no `.git`, no
      // skeleton-file marker) -- printed now so a reader can tell "correctly ruled
      // out" apart from "the instrument never looked."
      console.log(`## ${repo.zone}/${repo.name} — kind: UNCLASSIFIED (no signal)`);
      console.log('  (no .git and no skeleton-file marker — not a project member)\n');
      continue;
    }
    console.log(`## ${repo.zone}/${repo.name} — kind: ${kind ?? 'UNCLASSIFIED'}`);
    if (!kind) {
      console.log('  (no skeleton-file table to compare — unclassified)\n');
      continue;
    }
    const files = SKELETON_FILES[kind];
    const templateDir = TEMPLATE_DIR_FOR_KIND[kind];
    const remote = gitRemoteState(repo.dir);
    for (const rel of files) {
      const templatePath = path.join(templatesRoot, templateDir, rel);
      const livePath = path.join(repo.dir, rel);
      // UMB-226: a workflow that can never run is N/A, even if a copy is present.
      const na = noRemoteVerdict(kind, rel, remote);
      if (na) {
        console.log(`  ${rel}: ${na}`);
        continue;
      }
      try {
        if (fs.existsSync(templatePath)) console.log(`  ${rel}: ${liveFileVerdict(rel, compareLiveFile(templatePath, livePath))}`);
        else {
          console.log(`  ${rel}: FAIL comparing (the template file templates/${templateDir}/${rel} is missing)`);
          counted.compare++;
        }
        // UMB-054 item 3: the owner's standing law is LICENSE = full text per part,
        // never SPDX-only, never a stub -- checked independently of the template diff
        // above (a live LICENSE identical to a STUB template is exactly the failure
        // this refuses, which `compareFile`'s identical/DIFFERS verdict alone cannot
        // say). REFUSES: counted so the run exits non-zero.
        if (rel === 'LICENSE' && fs.existsSync(livePath)) {
          const liveContent = fs.readFileSync(livePath, 'utf8');
          if (isLicenseStub(liveContent)) {
            console.log('  LICENSE: STUB (a name/URL pointer, not the licence\'s own text -- replace with a full licence body)');
            counted.license++;
          } else {
            // UMB-058: a real, identifiable body -- check it against the surfaces
            // that CLAIM a licence (the README badge, NOTICE) rather than reproduce it.
            const mismatches = checkLicenseIdentity(repo.dir, liveContent);
            for (const m of mismatches) {
              console.log(`  LICENSE: badge/notice mismatch (${m})`);
              counted.license++;
            }
          }
        }
      } catch (e) {
        console.log(`  ${rel}: FAIL comparing (${e.message})`);
        counted.compare++;
      }
    }
    // UMB4-023: the canon's `concurrency:` MUST (one top-level group per workflow), checked on the room's OWN workflow folder,
    // every file in it, not only the skeleton's; a gap is counted, like a LICENSE stub. The fix is the room's belt.
    try {
      for (const wf of workflowsMissingConcurrency(repo.dir)) {
        console.log(`  [concurrency] .github/workflows/${wf}: no top-level concurrency: group (SKILL-REPO-PATTERN.md, one per workflow)`);
        counted.concurrency++;
      }
    } catch (e) {
      console.log(`  [concurrency]: FAIL reading .github/workflows (${e.message})`);
      counted.compare++;
    }
    // UMB4-201: a private-working room that holds an npm manifest carries a dependabot.yml with an npm entry (SERIES-CANON.md). A report line,
    // counted into nothing: the two rooms the census found carry none until their own belt adds it, and a count would fail the run for them.
    if (kind === 'private-working') {
      try {
        const gap = dependabotGap(repo.dir);
        if (gap) console.log(`  [dependabot] ${gap}`);
      } catch (e) {
        console.log(`  [dependabot]: FAIL reading the tree (${e.message})`);
        counted.compare++;
      }
    }
    // UMB-348: an overlay is adopted as ONE set. A room carrying a canon release workflow is judged on every file the workflow runs
    // (derived from the workflow, scripts/lib/overlay-set.mjs), by blob id; a stale or missing script is a named row, not a failed tag run.
    if (kind === 'published-code') {
      try {
        const ov = compareOverlaySet(repo.dir, path.join(templatesRoot, 'overlay-coal-skill'));
        // a file that the canon's own overlay lacks is a comparison not made, so it is counted; the rows of the room are shown all the same
        if (ov.missing?.length) { console.log(`  [overlay]: FAIL (${ov.problem})`); counted.compare++; } else if (ov.problem) console.log(`  [overlay]: ${ov.problem}`);
        if (ov.carried.length === 1) {
          const bad = ov.rows.filter((r) => r.status !== 'identical' && r.status !== 'present (room-owned)');
          const own = ov.rows.filter((r) => r.status.endsWith('(room-owned)')).length;
          const n = (pred) => ov.rows.filter(pred).length;
          const head = `  [overlay ${ov.carried[0]}] ${ov.rows.length - own} files + ${own} room-owned: `;
          const ownAbsent = n((r) => r.status === 'ABSENT (room-owned)');
          console.log(bad.length ? `${head}${n((r) => r.status.startsWith('DIFFERS'))} DIFFERS, ${n((r) => r.status === 'ABSENT')} ABSENT${n((r) => r.status.startsWith('PINS ONLY')) ? `, ${n((r) => r.status.startsWith('PINS ONLY'))} PINS ONLY` : ''}${ownAbsent ? `, ${ownAbsent} room-owned ABSENT` : ''}` : `${head}all identical`);
          for (const r of bad) console.log(`    ${r.file}: ${r.status}`);
        }
      } catch (e) {
        console.log(`  [overlay]: FAIL comparing (${e.message})`);
        counted.compare++;
      }
    }
    if (withSettings) {
      const settingsPath = path.join(templatesRoot, `repo-settings.${kind}.json`);
      if (!fs.existsSync(settingsPath) && kind === templateDir) {
        console.log(`  [settings]: FAIL (templates/repo-settings.${kind}.json is missing)`);
        counted.read++;
      } else if (!fs.existsSync(settingsPath)) {
        console.log(`  [settings]: N/A — no repo-settings.${kind}.json in templates/`);
      } else {
        const ownerRepo = getOwnerRepo(repo.dir);
        if (!ownerRepo) {
          console.log('  [settings]: SKIP (no parseable "origin" remote in .git/config)');
          counted.skipped++;
        } else {
          try {
            await diffSettings(counted, kind, ownerRepo, settingsPath);
          } catch (e) {
            console.log(`  [settings]: FAIL (${e.message})`);
            counted.read++;
          }
        }
      }
    }
    console.log('');
  }

  // Also diff the three GitHub template repos against their source dirs, per UMB-045 step 6
  // — only for a kind an explicit `--clone kind=path` named (UMB-048 item 3: no more guessing
  // "<umbrellaRoot>/template-<kind>" — the caller states where each template repo is cloned).
  // Iterates the three REAL template directories only (never `article (private)` -- there
  // is no separate GitHub template repo for it; TEMPLATE_DIR_FOR_KIND's own values are
  // exactly the three real dirs, deduped).
  for (const kind of TEMPLATE_KINDS) {
    const templateRepoDir = clones.get(kind);
    if (!templateRepoDir) continue;
    if (!fs.existsSync(path.join(templateRepoDir, '.git'))) {
      console.log(`## template-${kind}: FAIL, --clone path ${templateRepoDir} has no .git: nothing was compared\n`);
      counted.compare++;
      continue;
    }
    console.log(`## template-${kind} (GitHub template repo, local clone at ${templateRepoDir}) vs templates/${kind}/`);
    for (const rel of SKELETON_FILES[kind]) {
      const templatePath = path.join(templatesRoot, kind, rel);
      const clonePath = path.join(templateRepoDir, rel);
      try {
        if (fs.existsSync(templatePath)) console.log(`  ${rel}: ${compareTemplateRepoFile(templatePath, clonePath)}`);
        else {
          console.log(`  ${rel}: FAIL comparing (the template file templates/${kind}/${rel} is missing)`);
          counted.compare++;
        }
        if (rel === 'LICENSE' && fs.existsSync(clonePath)) {
          const cloneContent = fs.readFileSync(clonePath, 'utf8');
          if (isLicenseStub(cloneContent)) {
            console.log('  LICENSE: STUB (a name/URL pointer, not the licence\'s own text -- replace with a full licence body)');
            counted.license++;
          } else {
            const mismatches = checkLicenseIdentity(templateRepoDir, cloneContent, { templateRepo: true });
            for (const m of mismatches) {
              console.log(`  LICENSE: badge/notice mismatch (${m})`);
              counted.license++;
            }
          }
        }
      } catch (e) {
        console.log(`  ${rel}: FAIL comparing (${e.message})`);
        counted.compare++;
      }
    }
    console.log('');
  }

  const { compare, license, concurrency, differs, read, unread, skipped } = counted;
  if (withSettings) console.log(`--settings: ${differs} DIFFERS, ${read} failed read(s), ${unread} UNREAD (the answer omits the field: not counted), ${skipped} repositor(ies) skipped`);
  const failed = compare + license + concurrency + differs + read;
  if (failed > 0) {
    console.error(`FAIL: ${failed} counted -- ${compare} read or compare error(s), ${license} LICENSE finding(s), ${concurrency} workflow(s) with no concurrency group, ${differs} --settings DIFFERS, ${read} failed --settings read(s). The lines above name each. UNREAD fields and file drift are not counted.`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
});
