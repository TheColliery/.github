#!/usr/bin/env node
// Copies a `templates/<kind>/` skeleton (+ an optional overlay) into a fresh directory,
// filling {{PLACEHOLDER}} tokens from CLI flags, and refuses a non-empty target.
//
// A SECOND mode, --apply-settings (UMB-048), reads templates/repo-settings.<kind>.json
// and applies it to a LIVE GitHub repo via REST — the settings half of UMB-045 item 7
// (repo settings live in GitHub, not in files a skeleton can carry). Idempotent: safe to
// re-run against a repo whose settings are already applied (main's own 2026-09-03 REST
// pass against the three template repos, recorded in
// scratchpad/dispatch/template-repos/repo-settings-applied-2026-09-03.json, is NOT
// re-applied by running this — the PATCH/PUT calls below are naturally idempotent, they
// set a value rather than toggling one).
//
// --dry-run (UMB-127) makes the WHOLE apply write-free: every GET still runs, every
// PATCH/PUT is reported as DRY-RUN and never sent. For a published-code PUBLIC Coal*
// room the apply also keeps the GitHub `Coal*` team (lib/coal-team.mjs): the room's
// membership at Read, and the team description regenerated from the team's own repo list.
//
// Zero-dependency (Phoenix #2) — uses Node's built-in global `fetch`, never a library;
// fail-loud CLI (scripts-quality.md §1). GITHUB_TOKEN is read from the environment; per
// house rule the `gh` CLI is never invoked (it belongs to a separate session on this
// machine) — every GitHub op here is a plain REST call.
//
// Usage:
//   node scripts/new-repo.mjs <kind> [--overlay coal-skill|llm-deploy|npm-dependabot] \
//     --name <repo> --license <spdx-or-a-file-path> [--license-id <spdx-or-name>] \
//     [--org TheColliery] [--holder "Name"] [--year 2026] [--directory /<folder>] <target-dir>
//
// --directory belongs to --overlay npm-dependabot only: the folder that holds the repo's package.json, as Dependabot
// reads a path (absolute from the repository root; default /). It stands inside double quotes in the overlay's YAML, so it
// holds no quote, backslash, brace, `..` or empty segment, and only characters libyaml's reader allows (U+0020-U+007E,
// U+00A0-U+D7FF, U+E000-U+FFFD, U+10000-U+10FFFF; never U+2028 or U+2029, which it folds into a space); a value that does is
// refused before anything is written.
// A flag the scaffold does not read (a mistyped --dir, --Directory, --directory=/x, --__proto__) and a third positional word
// (a one-dash -directory /x) are refused too, never read as absent.
// Git Bash rewrites an argument that starts with /, so a caller there sets MSYS_NO_PATHCONV=1 for the command, and then
// must give the target as a relative or `C:/` path (the variable stops the rewrite of the target too).
//
//   node scripts/new-repo.mjs --apply-settings <kind> --repo <owner>/<name> --zone <zone> [--dry-run] [--only rulesets]
//
// --zone (2026-10-21, the org custom properties): a full apply also sets the repository's two org
// custom properties, repo-kind = <kind> and zone = <zone> (CoalWorks | LLMWorks | Articles | org),
// through PATCH /orgs/{org}/properties/values, and reads them back. Both properties are required with
// a default, so a repo created without them carries private-working / org until this run sets the
// real values; a full apply without --zone, or with an unknown one, refuses before any request.
//
// --only rulesets (rulesets canon, 2026-09-24) applies ONLY the ruleset surfaces (main-guard,
// tag-immutable, the leftover deletion) to an EXISTING repo, leaving its repo settings, security
// features, workflow-token permissions and team membership untouched.
//
// <kind> is one of: published-code | private-working | article
//
// --license does DOUBLE DUTY (UMB-054 item 3): a bare SPDX-shaped string (e.g.
// "Apache-2.0") fills the README's {{LICENSE_BADGE}} token only, same as before. A path
// to an EXISTING FILE instead REPLACES the copied LICENSE with that file's content
// before the placeholder fill runs (so a supplied body's own {{YEAR}}/
// {{COPYRIGHT_HOLDER}} tokens still get filled). Refusal: the owner's standing law is
// LICENSE = full text per part, never SPDX-only, never a stub — after copying (and any
// --license file substitution), this refuses to finish scaffolding (fail loud, non-zero
// exit) if the target's own LICENSE is still stub-shaped (lib/license-check-lib.mjs's
// isLicenseStub), leaving the partial copy on disk for the human to fix by hand or
// re-run with a real --license file into a fresh target.
//
// THE LICENCE-IDENTITY TRIANGLE (UMB-058 + UMB-059): the badge/NOTICE and the LICENSE
// body must agree, in BOTH directions. A bare --license STRING that contradicts the
// shipped body's identified licence REFUSES (UMB-058). A --license FILE has its badge
// DERIVED from identifyLicense() over the substituted body, never the hardcoded
// Apache-2.0 default (UMB-059) — an unidentifiable substituted body (a bespoke
// licence outside the flock's 5-licence portfolio) REFUSES unless --license-id names
// it explicitly. --license-id is meaningful ONLY alongside a --license FILE whose body
// identifyLicense() cannot recognize; it is ignored otherwise.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { isLicenseStub, identifyLicense, normalizeLicenseId } from './lib/license-check-lib.mjs';
import { planRulesetSpec, rulesetWriteBody, rulesetMatchesSpec, leftoverRulesets } from './lib/ruleset-match.mjs';
import { readRulesetDetails } from './lib/ruleset-read.mjs';
import { syncCoalTeam } from './lib/coal-team.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const templatesRoot = path.join(scriptDir, '..', 'templates');
const KINDS = ['published-code', 'private-working', 'article'];
// The org custom property zone's allowed values (main created them 2026-10-21; re-derive: GET /orgs/TheColliery/properties/schema).
const ZONES = ['CoalWorks', 'LLMWorks', 'Articles', 'org'];
const OVERLAYS = ['coal-skill', 'llm-deploy', 'npm-dependabot'];
// The flags a scaffold reads (the --apply-settings mode returns before this list is consulted and has its own).
const SCAFFOLD_FLAGS = ['name', 'license', 'license-id', 'org', 'holder', 'year', 'overlay', 'directory'];
// UMB4-207: why a --directory value cannot stand as the overlay's `directory`, or null.
function directoryProblem(v) {
  if (typeof v !== 'string' || v === '') return 'needs a folder, an absolute path such as /ledger/workers';
  if (!v.startsWith('/')) return `must start with / (a path from the repository root; got ${JSON.stringify(v)}; Git Bash rewrites an argument that starts with /, so set MSYS_NO_PATHCONV=1 for the command and give the target as a relative or \`C:/\` path)`;
  // The reader's own allowed set, not a list of what we saw refused (the list was one entry short three times). libyaml (Dependabot's reader, reader.c) allows
  // U+0020-U+007E, U+00A0-U+D7FF, U+E000-U+FFFD and U+10000-U+10FFFF (and tab, newline, carriage return and U+0085, which a quoted value must not hold); it
  // reads U+2028 and U+2029 as line breaks that fold into a space. The quote, the backslash and the braces cannot stand inside the quotes or the placeholder.
  const stands = (cp) => (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
  const bad = [...v].some((ch) => { const cp = ch.codePointAt(0); return !stands(cp) || cp === 0x2028 || cp === 0x2029 || '"\\{}'.includes(ch); });
  if (bad) return `holds a character that cannot stand inside the double quotes of the YAML value (got ${JSON.stringify(v)})`;
  const segments = v.slice(1).split('/');
  if (v !== '/' && segments.includes('')) return `holds an empty segment (a doubled or a trailing slash; got ${JSON.stringify(v)})`;
  if (segments.includes('..')) return `holds a .. segment (got ${JSON.stringify(v)})`;
  return null;
}
const GITHUB_API = 'https://api.github.com';

function parseArgs(argv) {
  // No prototype: `--__proto__ x` assigns an own key here, never the inherited setter, so the unknown-flag refusal sees it.
  const out = Object.create(null);
  out._ = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      // A flag-shaped following token is never swallowed as this flag's value
      // (the M7a class named in CoalTipple's own MEMORY.md).
      if (next === undefined || next.startsWith('--')) {
        out[key] = true;
      } else {
        out[key] = next;
        i++;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

// A bare flag with no following value parses to boolean `true` (parseArgs above) --
// never let that leak into a template placeholder as the literal string "true". Every
// flag feeding the `values` object below is read through this guard.
function asString(v) {
  return typeof v === 'string' ? v : undefined;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

function isEmptyDir(dir) {
  if (!fs.existsSync(dir)) return true;
  return fs.readdirSync(dir).length === 0;
}

function fillPlaceholders(dir, values) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      fillPlaceholders(p, values);
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(p, 'utf8');
    } catch {
      continue; // binary or unreadable; skip silently, this is a text-fill pass only
    }
    let changed = false;
    for (const [key, value] of Object.entries(values)) {
      const token = `{{${key}}}`;
      if (text.includes(token)) {
        text = text.split(token).join(value);
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(p, text, 'utf8');
  }
}

// --apply-settings ------------------------------------------------------------------

async function ghRequest(token, method, urlPath, body) {
  const res = await fetch(GITHUB_API + urlPath, {
    method,
    headers: {
      Authorization: `token ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch {} // a 2xx with no body (some PUT endpoints) is not an error
  return { ok: res.ok, status: res.status, json };
}

// Reports one settings surface's outcome without throwing — a 403/422 on a plan-gated
// endpoint (private_vulnerability_reporting on a private repo, a ruleset without a paid
// org plan) is an EXPECTED outcome for some kinds, per repo-settings.<kind>.json's own
// "n/a" entries, and must read as a named skip, never as a script crash.
async function applySettings(kind, ownerRepo, dry, only, zone) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.error('FAIL: GITHUB_TOKEN is not set in the environment.');
    process.exitCode = 1;
    return;
  }
  const [owner, repo] = ownerRepo.split('/');
  if (!owner || !repo) {
    console.error(`FAIL: --repo must be "<owner>/<name>" (got ${JSON.stringify(ownerRepo)})`);
    process.exitCode = 1;
    return;
  }
  const settingsPath = path.join(templatesRoot, `repo-settings.${kind}.json`);
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (e) {
    console.error(`FAIL: could not read/parse ${settingsPath}: ${e.message}`);
    process.exitCode = 1;
    return;
  }

  const results = [];
  const base = `/repos/${owner}/${repo}`;
  // --dry-run: a read goes out, a write is reported and never sent (one choke point, so no
  // surface below can forget the flag).
  const req = (method, urlPath, body) => (dry && method !== 'GET'
    ? Promise.resolve({ ok: true, status: 'DRY-RUN', json: null })
    : ghRequest(token, method, urlPath, body));

  const rulesetsOnly = only === 'rulesets';
  if (!rulesetsOnly) {
  if (settings.repoPatch) {
    const r = await req('PATCH', base, settings.repoPatch);
    results.push({ surface: 'repoPatch', ok: r.ok, status: r.status });
  }

  // UMB-062: allow_auto_merge used to ride inside repoPatch above, reporting `ok(200)`
  // on a free-org PRIVATE repo where the PATCH silently did nothing (the field reads
  // back false regardless) -- an apply that looked successful and changed nothing.
  // Printed as its own N/A line instead, matching secretScanning/
  // privateVulnerabilityReporting below; never attempted as a live call.
  if (settings.allowAutoMerge?.status === 'n/a') {
    results.push({ surface: 'allowAutoMerge', ok: true, status: 'N/A', reason: settings.allowAutoMerge.reason });
  }

  if (settings.vulnerabilityAlerts?.enable) {
    const r = await req('PUT', `${base}/vulnerability-alerts`);
    results.push({ surface: 'vulnerabilityAlerts', ok: r.ok, status: r.status });
  }

  if (settings.automatedSecurityFixes?.enable) {
    const r = await req('PUT', `${base}/automated-security-fixes`);
    results.push({ surface: 'automatedSecurityFixes', ok: r.ok, status: r.status });
  }

  if (settings.secretScanning?.status === 'enabled') {
    // Secret scanning + push protection are toggled through the repo PATCH endpoint's
    // own security_and_analysis object — not a separate PUT/POST endpoint.
    const r = await req('PATCH', base, {
      security_and_analysis: {
        secret_scanning: { status: 'enabled' },
        secret_scanning_push_protection: { status: settings.secretScanning.pushProtection === 'enabled' ? 'enabled' : 'disabled' },
      },
    });
    results.push({ surface: 'secretScanning', ok: r.ok, status: r.status });
  } else {
    results.push({ surface: 'secretScanning', ok: true, status: 'N/A', reason: settings.secretScanning?.reason });
  }

  if (settings.privateVulnerabilityReporting?.enable) {
    const r = await req('PUT', `${base}/private-vulnerability-reporting`);
    results.push({ surface: 'privateVulnerabilityReporting', ok: r.ok, status: r.status });
  } else {
    results.push({ surface: 'privateVulnerabilityReporting', ok: true, status: 'N/A', reason: settings.privateVulnerabilityReporting?.reason });
  }

  if (settings.actionsWorkflowToken) {
    const r = await req('PUT', `${base}/actions/permissions/workflow`, settings.actionsWorkflowToken);
    results.push({ surface: 'actionsWorkflowToken', ok: r.ok, status: r.status });
  }

  // The org custom properties (2026-10-21): written for this one repository, then read back whole; a 2xx is not the artefact (UMB-050).
  {
    const want = { 'repo-kind': kind, zone };
    const w = await req('PATCH', `/orgs/${owner}/properties/values`, { repository_names: [repo], properties: Object.entries(want).map(([property_name, value]) => ({ property_name, value })) });
    if (w.status === 'DRY-RUN') {
      results.push({ surface: 'customProperties', ok: true, status: 'DRY-RUN', reason: `would set repo-kind=${kind} zone=${zone}` });
    } else if (!w.ok) {
      results.push({ surface: 'customProperties', ok: false, status: w.status, reason: `PATCH /orgs/${owner}/properties/values refused: ${w.json?.message || 'no message'}` });
    } else {
      const rb = await req('GET', `${base}/properties/values`);
      const got = Object.fromEntries((Array.isArray(rb.json) ? rb.json : []).map((p) => [p.property_name, p.value]));
      const held = rb.ok && Object.entries(want).every(([k, v]) => got[k] === v);
      results.push({ surface: 'customProperties', ok: held, status: w.status, note: held ? `repo-kind=${kind} zone=${zone}, read back identical` : `sent, but the read-back holds ${JSON.stringify(got)}` });
    }
  }

  }

  // Rulesets canon (owner 2026-09-24, "setup Repository policies"): main-guard and tag-immutable
  // are APPLIED, not withheld. The earlier rule (UMB-072: an uncovered room is reported PENDING,
  // never created into) guarded a ruleset that could block the maintainer's own direct pushes;
  // the canon's two rulesets block only deletion, force-push and tag rewriting, so they cannot.
  // The required-status-check gate (which CAN make a direct push wait) is NOT in the spec and
  // this script never touches it. Matched by RULES, never by NAME (CWK-069), and now also by the
  // BYPASS list: an admin-bypass main-guard is not the canon and is converged.
  results.push(...await applyRulesetSurfaces(settings, req, base));

  // UMB-127: the GitHub `Coal*` team -- a new-sibling enumeration surface. Only a
  // published-code room can be on it; syncCoalTeam itself declines a private / non-Coal repo.
  if (kind === 'published-code' && !rulesetsOnly) {
    const t = await syncCoalTeam({ call: req, owner, repoName: repo, dry });
    results.push({ surface: 'coalTeam', ...t });
  }

  console.log(`applySettings: ${kind} -> ${owner}/${repo}${dry ? ' (DRY-RUN: no write is sent)' : ''}`);
  for (const r of results) {
    // PENDING (CWK-069/UMB-072): a surface this script deliberately did NOT apply and
    // is returning to the human as a decision -- same reporting tier as N/A (never an
    // HTTP status line, never a FAIL), but semantically distinct: N/A means "nothing to
    // apply here"; PENDING means "something to apply, withheld on purpose."
    let line;
    if (r.status === 'N/A') line = `  ${r.surface}: N/A (${r.reason || 'no reason recorded'})`;
    else if (r.status === 'PENDING') line = `  ${r.surface}: PENDING (${r.reason || 'no reason recorded'})`;
    else if (r.status === 'DRY-RUN' || r.status === 'IN-SYNC') line = `  ${r.surface}: ${r.status} (${r.reason || 'no write made'})`;
    else if (r.reason) line = `  ${r.surface}: ${r.ok ? 'ok' : 'FAIL'} (${r.status === 'FAIL' ? '' : 'HTTP ' + r.status + ', '}${r.reason})`;
    else line = `  ${r.surface}: ${r.ok ? 'ok' : 'FAIL'} (HTTP ${r.status}${r.note ? ', ' + r.note : ''})`;
    console.log(line);
    if (!r.ok) process.exitCode = 1;
  }
}

// One repo's ruleset surfaces: the branch spec (`ruleset`), the tag spec (`tagRuleset`), and the
// GitHub-created leftovers to delete. Every write is read back and compared to the spec (UMB-050's
// rule: the API's 2xx is not the artefact). Under --dry-run `req` sends no write, and the plan is
// reported as DRY-RUN.
async function applyRulesetSurfaces(settings, req, base) {
  const out = [];
  if (!settings.ruleset && !settings.tagRuleset && !settings.leftoverRulesets) return out;
  const repoInfo = await req('GET', base);
  const defaultBranch = repoInfo.ok ? repoInfo.json?.default_branch : undefined;
  const specs = [['ruleset', settings.ruleset], ['tagRuleset', settings.tagRuleset]];
  for (const [surface, s] of specs) if (s?.status === 'n/a') out.push({ surface, ok: true, status: 'N/A', reason: s.reason });
  // a PRIVATE repo of any kind takes the organization ruleset for its default branch and sets no tag ruleset of its own (SERIES-CANON.md, Repository rulesets), so a private article does not get the article canon's tag-immutable; its main-guard is read as held by the organization ruleset (readRulesetDetails includes inherited rulesets)
  const isPrivate = repoInfo.ok && repoInfo.json?.private === true;
  // a repo read that failed leaves visibility UNKNOWN, which must not read as public (a private article would get tag-immutable): the tag ruleset fails closed and nothing is written for it
  const visibilityUnknown = !repoInfo.ok;
  if (visibilityUnknown && specs[1][1]?.name) out.push({ surface: 'tagRuleset', ok: false, status: 'FAIL', reason: `could not read the repository (HTTP ${repoInfo.status}), so whether it is private is unknown and no tag ruleset was planned` });
  if (isPrivate && specs[1][1]?.name) out.push({ surface: 'tagRuleset', ok: true, status: 'N/A', reason: 'a private repo sets no tag ruleset of its own: the private canon is the organization ruleset on the default branch (SERIES-CANON.md, Repository rulesets)' });
  const live = specs.filter(([surface, s]) => s?.name && !((isPrivate || visibilityUnknown) && surface === 'tagRuleset'));
  if (live.length === 0 && !settings.leftoverRulesets) return out;
  // every page of the list and every detail, or a named failure: a ruleset dropped from the picture could make the planner create a duplicate beside it (UMB3-006)
  let details;
  try { details = await readRulesetDetails((p) => req('GET', p), base); } catch (e) {
    out.push({ surface: 'ruleset', ok: false, status: 'FAIL', reason: `could not read the repo rulesets whole (${e.message})` });
    return out;
  }
  for (const [surface, spec] of live) {
    // coverage of a ruleset that excludes a ref is judged against the default branch's name; without it, and with such a ruleset on the repo, nothing is planned (UMB3-006)
    if (!defaultBranch && details.some((rs) => (rs.conditions?.ref_name?.exclude || []).length > 0)) { out.push({ surface, ok: false, status: repoInfo.status, reason: 'the repository read returned no default branch, so no ruleset was planned' }); continue; }
    const plan = planRulesetSpec(details, spec, defaultBranch);
    if (plan.action === 'in-sync') {
      out.push({ surface, ok: true, status: 'IN-SYNC', reason: `"${spec.name}" canon already held (matched by rules ${spec.rules.map((r) => r.type).join('+')} and an empty bypass list)` });
    } else if (plan.action === 'conflict') {
      out.push({ surface, ok: true, status: 'PENDING', reason: `${plan.reason} -- the owner's decision, not overwritten` });
    } else {
      const method = plan.action === 'update' ? 'PUT' : 'POST';
      const url = plan.action === 'update' ? `${base}/rulesets/${plan.id}` : `${base}/rulesets`;
      const w = await req(method, url, rulesetWriteBody(spec));
      if (w.status === 'DRY-RUN') {
        out.push({ surface, ok: true, status: 'DRY-RUN', reason: `would ${method} ${url} (${plan.action} "${spec.name}", bypass list emptied)` });
      } else if (!w.ok) {
        out.push({ surface, ok: false, status: w.status, reason: `${method} ${url} refused: ${w.json?.message || 'no message'}` });
      } else {
        const rb = await req('GET', `${base}/rulesets/${w.json?.id ?? plan.id}`);
        const held = rb.ok && rulesetMatchesSpec(rb.json, spec, defaultBranch);
        out.push({ surface, ok: held, status: w.status, note: held ? `${plan.action === 'update' ? 'converged' : 'created'} "${spec.name}", read back identical` : `${plan.action} sent but the read-back does NOT match the spec` });
      }
    }
  }
  if (settings.leftoverRulesets) {
    const gone = leftoverRulesets(details, settings.leftoverRulesets);
    if (gone.length === 0) out.push({ surface: 'leftoverRulesets', ok: true, status: 'IN-SYNC', reason: 'none present' });
    for (const rs of gone) {
      const w = await req('DELETE', `${base}/rulesets/${rs.id}`);
      out.push(w.status === 'DRY-RUN'
        ? { surface: 'leftoverRulesets', ok: true, status: 'DRY-RUN', reason: `would DELETE ${base}/rulesets/${rs.id} ("${rs.name}", disabled, copilot_code_review only)` }
        : { surface: 'leftoverRulesets', ok: w.ok, status: w.status, note: `deleted "${rs.name}" (id ${rs.id})` });
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args['apply-settings']) {
    // parseArgs swallows the token right after a flag as that flag's VALUE (never pushed
    // to `_`) unless it starts with "--" — so "--apply-settings published-code" lands the
    // kind in args['apply-settings'] itself, not in args._[0].
    const kind = args['apply-settings'];
    if (kind === true || !KINDS.includes(kind)) {
      console.error(`FAIL: --apply-settings needs <kind> as one of ${KINDS.join(', ')} (got ${JSON.stringify(kind)})`);
      process.exitCode = 1;
      return;
    }
    if (!args.repo) {
      console.error('FAIL: --apply-settings needs --repo <owner>/<name>');
      process.exitCode = 1;
      return;
    }
    if (args.only !== undefined && args.only !== 'rulesets') {
      console.error(`FAIL: --only takes "rulesets" (got ${JSON.stringify(args.only)})`);
      process.exitCode = 1;
      return;
    }
    // --dry-run takes no value: `--dry-run yes` parsed to a string, read as NOT a dry run, and the apply went live (UMB3-032 L7567785f2735, 16j)
    if (args['dry-run'] !== undefined && args['dry-run'] !== true) {
      console.error(`FAIL: --dry-run takes no value (got ${JSON.stringify(args['dry-run'])}); a stray value would turn a dry run into a live apply`);
      process.exitCode = 1;
      return;
    }
    // the two org custom properties are required on every repository, so a full apply names the zone; a rulesets-only run touches no property
    if (args.only !== 'rulesets' && !ZONES.includes(args.zone)) {
      console.error(`FAIL: --apply-settings needs --zone <${ZONES.join('|')}> (got ${JSON.stringify(args.zone)}); it sets the org custom property zone beside repo-kind`);
      process.exitCode = 1;
      return;
    }
    await applySettings(kind, args.repo, args['dry-run'] === true, args.only, args.zone);
    return;
  }

  const kind = args._[0];
  const targetDir = args._[1];

  if (!kind || !KINDS.includes(kind)) {
    console.error(`FAIL: <kind> must be one of ${KINDS.join(', ')} (got ${JSON.stringify(kind)})`);
    process.exitCode = 1;
    return;
  }
  // UMB4-207: a flag nothing reads is a typo, and a typo read as absent fills the default (--dir /x writes directory "/"). `--flag=value` is one unknown word here.
  const unknownFlag = Object.keys(args).find((k) => k !== '_' && !SCAFFOLD_FLAGS.includes(k));
  if (unknownFlag !== undefined) {
    console.error(`FAIL: unknown flag --${unknownFlag}; a scaffold reads ${SCAFFOLD_FLAGS.map((f) => `--${f}`).join(', ')} (a flag takes its value as the next word, never after an =).`);
    process.exitCode = 1;
    return;
  }
  // UMB4-227: two positional words only, <kind> <target-dir>. A third is a one-dash flag (`-directory /x` would make a folder of that name) or a stray word, never ignored.
  if (args._.length > 2) {
    console.error(`FAIL: unexpected word ${args._.slice(2).map((w) => JSON.stringify(w)).join(' ')} after <kind> <target-dir> (a flag starts with two dashes, and takes its value as the next word).`);
    process.exitCode = 1;
    return;
  }
  // --license is a file OR an SPDX-shaped string; a string with a path separator or a leading dot is a path, and a path that names no file is a typo, refused before anything is scaffolded (UMB3-032)
  if (typeof args.license === 'string' && /[\\/]|^\./.test(args.license) && !(fs.existsSync(args.license) && fs.statSync(args.license).isFile())) {
    console.error(`FAIL: --license looks like a path but no such file exists: ${JSON.stringify(args.license)}. Give an existing file, or an SPDX identifier such as Apache-2.0.`);
    process.exitCode = 1;
    return;
  }
  if (!targetDir) {
    console.error('FAIL: a target directory is required.');
    process.exitCode = 1;
    return;
  }
  if (args.overlay && !OVERLAYS.includes(args.overlay)) {
    console.error(`FAIL: --overlay must be one of ${OVERLAYS.join(', ')} (got ${JSON.stringify(args.overlay)})`);
    process.exitCode = 1;
    return;
  }
  // UMB4-207: --directory is the npm-dependabot overlay's one variable; a flag nothing reads is a typo, never ignored.
  if (args.directory !== undefined && args.overlay !== 'npm-dependabot') {
    console.error('FAIL: --directory belongs to --overlay npm-dependabot; without that overlay nothing reads it.');
    process.exitCode = 1;
    return;
  }
  const directory = args.overlay === 'npm-dependabot' ? (args.directory === undefined ? '/' : args.directory) : undefined;
  const directoryFault = directory === undefined ? null : directoryProblem(directory);
  if (directoryFault) {
    console.error(`FAIL: --directory ${directoryFault}.`);
    process.exitCode = 1;
    return;
  }

  const absTarget = path.resolve(targetDir);
  if (!isEmptyDir(absTarget)) {
    console.error(`FAIL: ${absTarget} exists and is not empty — new-repo.mjs never overwrites.`);
    process.exitCode = 1;
    return;
  }

  const skeletonDir = path.join(templatesRoot, kind);
  if (!fs.existsSync(skeletonDir)) {
    console.error(`FAIL: no skeleton found at ${skeletonDir}`);
    process.exitCode = 1;
    return;
  }

  // the overlay's file would overwrite the skeleton's own (published-code carries the github-actions one): refused before a byte is written
  if (args.overlay === 'npm-dependabot' && fs.existsSync(path.join(skeletonDir, '.github', 'dependabot.yml'))) {
    console.error(`FAIL: the ${kind} skeleton already ships .github/dependabot.yml; --overlay npm-dependabot would overwrite it. Add an npm entry to that file by hand instead (SERIES-CANON.md, the dependabot.yml row).`);
    process.exitCode = 1;
    return;
  }

  const filesWritten = [];
  copyDirRecursive(skeletonDir, absTarget);
  console.log(`copied skeleton: ${kind} -> ${absTarget}`);

  if (args.overlay) {
    const overlayDir = path.join(templatesRoot, `overlay-${args.overlay}`);
    if (!fs.existsSync(overlayDir)) {
      console.error(`FAIL: no overlay found at ${overlayDir}`);
      process.exitCode = 1;
      return;
    }
    copyDirRecursive(overlayDir, absTarget);
    console.log(`applied overlay: ${args.overlay}`);
  }

  // UMB-054 item 3, part 1: --license as a FILE PATH replaces the copied LICENSE body.
  const licensePath = path.join(absTarget, 'LICENSE');
  const licenseIsFile = typeof args.license === 'string' && fs.existsSync(args.license) && fs.statSync(args.license).isFile();
  if (licenseIsFile) {
    fs.copyFileSync(args.license, licensePath);
    console.log(`LICENSE body supplied from ${args.license}`);
  }

  // UMB-054 item 3, part 2: REFUSE to finish scaffolding a repo whose LICENSE is still
  // a stub (the owner's standing law: full text per part, never SPDX-only, never a
  // stub). The partial copy stays on disk — never overwritten (isEmptyDir above), so a
  // re-run needs a fresh target-dir or a hand-fixed LICENSE in this one.
  let licenseContent = '';
  if (fs.existsSync(licensePath)) {
    licenseContent = fs.readFileSync(licensePath, 'utf8');
    if (isLicenseStub(licenseContent)) {
      console.error(`FAIL: ${licensePath} is still a licence STUB (a name/URL pointer, not the licence's own text).`);
      console.error('Supply a real body with --license <path-to-a-file-with-the-full-licence-text>, or edit LICENSE by hand before shipping.');
      process.exitCode = 1;
      return;
    }
  }

  // UMB-058/059: the licence-identity triangle, both legs. A --license SPDX STRING
  // only fills the README badge/NOTICE text -- it never touches the LICENSE BODY (a
  // FILE path does that, handled separately above). Two shapes, two rules:
  //
  //   - SPDX-STRING leg (UMB-058): a bare `--license MIT` against a kind whose
  //     skeleton ships a full Apache-2.0 body would otherwise ship a repo where the
  //     badge/NOTICE say MIT and the legalcode says Apache-2.0 -- REFUSE on a
  //     contradiction between the claimed string and the identified body.
  //   - FILE leg (UMB-059, UMB-058's own named pending gap): the OPPOSITE failure --
  //     a --license FILE replaces the body outright, but the badge previously fell
  //     back to the hardcoded 'Apache-2.0' default REGARDLESS of what the
  //     substituted body actually was, so a real non-Apache LICENSE (e.g. Chotmeter's
  //     FSL-1.1-Apache-2.0, ChotUnitDatum's CC-BY-4.0) shipped with a badge/NOTICE
  //     that silently lied about it. The badge now DERIVES from identifyLicense()
  //     over the substituted body; an unidentifiable body (a bespoke licence) has no
  //     identity to derive, so the run REFUSES unless the human states one explicitly
  //     via --license-id (never silently defaults again -- a silent default is
  //     exactly the defect this leg exists to close).
  let licenseBadge;
  if (licenseIsFile) {
    const identifiedFromFile = identifyLicense(licenseContent);
    const explicitId = asString(args['license-id']);
    if (identifiedFromFile) {
      licenseBadge = identifiedFromFile;
    } else if (explicitId) {
      licenseBadge = explicitId;
    } else {
      console.error(`FAIL: ${licensePath}'s substituted body (from ${args.license}) does not match any of the flock's recognized licences, and no --license-id was given.`);
      console.error('Supply --license-id <spdx-or-name> to state this licence explicitly for the README badge and NOTICE -- the badge no longer silently defaults to Apache-2.0 for a substituted body.');
      process.exitCode = 1;
      return;
    }
  } else {
    const identifiedFromBody = identifyLicense(licenseContent);
    const explicitBadge = asString(args.license);
    // No --license: the badge follows the shipped body's own identified licence (the article scaffold ships
    // CC BY-NC-ND 4.0, not Apache -- UMB-112 row 13 made that body real, and the hardcoded default then
    // contradicted it); the flock default only backs an unidentifiable body.
    licenseBadge = explicitBadge || identifiedFromBody || 'Apache-2.0';
    if (explicitBadge && identifiedFromBody && normalizeLicenseId(identifiedFromBody) !== normalizeLicenseId(licenseBadge)) {
      console.error(`FAIL: --license ${JSON.stringify(licenseBadge)} contradicts ${licensePath}'s own body, identified as ${identifiedFromBody}.`);
      console.error('The README badge and NOTICE would claim one licence while the legalcode says another. Pass --license matching the body, or supply the body as a FILE (--license <path>) so all three agree.');
      process.exitCode = 1;
      return;
    }
  }

  const now = new Date();
  const values = {
    REPO_NAME: asString(args.name) || path.basename(absTarget),
    ORG: asString(args.org) || 'TheColliery',
    YEAR: asString(args.year) || String(now.getFullYear()),
    COPYRIGHT_HOLDER: asString(args.holder) || 'HetCreep',
    LICENSE_BADGE: licenseBadge,
    ...(directory === undefined ? {} : { DIRECTORY: directory }),
  };
  fillPlaceholders(absTarget, values);
  console.log(`filled placeholders: ${Object.keys(values).join(', ')}`);
  console.log('NOTE: remaining {{PLACEHOLDER}} tokens (content only a human can supply — tagline,');
  console.log('what-it-is, scope) are left in place; grep for "{{" before first push.');

  function listFiles(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = path.join(prefix, entry.name);
      if (entry.isDirectory()) listFiles(path.join(dir, entry.name), rel);
      else filesWritten.push(rel);
    }
  }
  listFiles(absTarget);
  console.log(`\n${filesWritten.length} file(s) written:`);
  for (const f of filesWritten.sort()) console.log(`  ${f}`);
}

main().catch((e) => {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
});
