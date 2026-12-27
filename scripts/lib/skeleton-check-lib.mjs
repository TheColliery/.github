// skeleton-check-lib.mjs — pure repo-discovery + classification logic for
// skeleton-check.mjs, split out for unit testing (UMB-054 item 1's red-first test).
// No network, no file-comparison — just "what repos exist under these zone dirs, and
// what kind (if any) is each one" (+ the `--details` verdicts on a repo's About, UMB-128). skeleton-check.mjs is a plain CLI tool, not a GATE
// under node/runtime.md §1's scope (no enumerate-and-report contract needing dynamic
// lib imports) — this file is imported statically, top-level, by design.

import fs from 'fs';
import path from 'path';
import { isCoalRoomName } from './coal-team.mjs';

// origin URL (read from a repo's own .git/config -- FILE data) -> { owner, repo } | null.
// The pair is spliced into an API request PATH that carries the operator's token, so it
// is parsed by ALLOWLIST, never `[^/]+`: fetch() collapses `..` AND its percent-encoded
// spelling `%2e%2e` (WHATWG dot-segment), so a permissive owner such as `%2e%2e` would
// retarget the request to another API endpoint (`/repos/%2e%2e/user/x` -> `/user/x`).
// GitHub owner names are alphanumerics + hyphens; repo names here stay dot-free, exactly
// as before -- a dotted repo is a SKIP, never a guess.
export function parseGithubOrigin(url) {
  const m = String(url).match(/github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9_-]+?)(?:\.git)?$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

// A GitHub TEMPLATE repo's copy of a skeleton file is the source with its `{{TOKEN}}`
// slots filled (or left) -- NOTICE reads "licensed under the Apache License, Version 2.0."
// where the source reads "licensed under {{LICENSE_BADGE}}.". True when `liveText` is
// `templateText` with each token replaced by some non-empty text on ONE line: only a slot
// may differ, never the text around it, and a slot cannot swallow a line. A template
// with no tokens is an exact (CRLF-normalized) compare. A slot's fill here may be any text,
// a token included: a template-repo clone keeps its slots on purpose. A real room's file is
// judged by placeholderVerdict (below), where a token left in a slot is a finding.
export function matchesWithPlaceholders(templateText, liveText) {
  const norm = (s) => String(s).replace(/\r\n/g, '\n');
  const parts = norm(templateText).split(/\{\{[A-Z0-9_]+\}\}/);
  if (parts.length === 1) return norm(templateText) === norm(liveText);
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${parts.map(escape).join('[^\\n]+')}$`).test(norm(liveText));
}

// A skeleton file with {{TOKEN}} slots (NOTICE, SECURITY.md, a hook) is filled in by every room, so a byte compare reads DIFFERS forever (15i
// LOW-1). 'unfilled': a template line that holds a slot is still in the live text word for word (the slot never filled), or a slot's fill
// itself holds a {{TOKEN}} (one slot of a line filled and another left: the 4be36a3 review's A-M1); 'filled': the live text is the template with
// each slot filled by text that holds no token; null: the template has no slot, or the live text differs outside its slots (real drift). A live
// line that only MENTIONS a {{TOKEN}} outside a slot (a comment explaining the fill) is not a slot left unfilled.
const SLOT = /\{\{[A-Z0-9_]+\}\}/;
export function placeholderVerdict(templateText, liveText) {
  const norm = (s) => String(s).replace(/\r\n/g, '\n');
  const slotLines = norm(templateText).split('\n').filter((l) => SLOT.test(l));
  if (!slotLines.length) return null;
  const live = new Set(norm(liveText).split('\n'));
  if (slotLines.some((l) => live.has(l))) return 'unfilled';
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fill = '(?:(?!\\{\\{[A-Z0-9_]+\\}\\})[^\\n])+';
  if (new RegExp(`^${norm(templateText).split(SLOT).map(escape).join(fill)}$`).test(norm(liveText))) return 'filled';
  return matchesWithPlaceholders(templateText, liveText) ? 'unfilled' : null;
}

// Skeleton-owned files per kind, relative to templates/<kind>/. A room may carry more
// files than this (its own README body, its own SOURCES.md, ...) — those are not
// skeleton-owned and are out of this instrument's scope by design. The same holds for a GitHub template
// repo: its `README.md` (blob 23018764906e on template-private-working at c24090c) describes the template
// itself and has no counterpart under templates/<kind>/ on purpose, because a repo scaffolded from the
// skeleton (new-repo.mjs) must not be born carrying a README that says it is a template (UMB-257 D).
export const SKELETON_FILES = {
  'published-code': [
    'LICENSE', 'NOTICE', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'PRIVACY.md', 'GOVERNANCE.md',
    '.gitattributes', '.gitignore', '.markdownlint.json',
    '.githooks/pre-commit', '.githooks/pre-push',
    '.github/dependabot.yml',
    '.github/workflows/ci.yml', '.github/workflows/codeql.yml',
    '.github/workflows/dependabot-auto-merge.yml', '.github/workflows/markdownlint.yml',
    '.github/workflows/scorecard.yml',
    '.github/workflows/coverage.yml', '.github/scripts/lcov-to-cobertura.mjs',
    'scripts/macos-legs.mjs', 'scripts/lib/macos-legs.mjs', 'scripts/macos-legs.test.mjs', // ci.yml asks it which pull requests wait for the macOS leg
    '.github/ISSUE_TEMPLATE/bug-report.yml', '.github/ISSUE_TEMPLATE/config.yml',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'ACCESSIBILITY.md', // GitHub's Accessibility tab; an org default (ORG_DEFAULT_FILES), so a live room without one inherits it
    // UMB-282 (a): the house secret scan. The lib and its test are byte-equal in every carrier (the umbrella's
    // scanner-parity.mjs); the gate is the caller, and the hook pair above carries the call.
    'scripts/lib/secret-scan.mjs', 'scripts/secret-scan.test.mjs', 'scripts/secret-gate.mjs', 'scripts/secret-gate.test.mjs',
    'scripts/secret-gate-2.test.mjs', 'scripts/secret-gate-3.test.mjs', 'scripts/secret-gate-4.test.mjs', 'scripts/secret-gate-5.test.mjs', 'scripts/secret-scan-2.test.mjs', 'scripts/secret-scan-3.test.mjs',
    'scripts/lib/owed-tests.mjs', 'scripts/owed-tests.test.mjs', // which of its tests a hook still owes
    'scripts/lib/temp-link.mjs', 'scripts/lib/temp-link.test.mjs', // the test files of a push once more, with the temp folder behind a link
    // UMB3-035 row C9 (16i): the outward links of the front doors, checked on change and weekly; the engine and its test are copied by blob.
    '.github/workflows/front-door-links.yml', 'scripts/front-door-links.mjs', 'scripts/lib/front-door-links.mjs', 'scripts/lib/link-hosts.mjs', 'scripts/front-door-links.test.mjs', 'scripts/lib/read-text.cjs',
    // the links that stay inside the repository; it reads with the outward checker's own reader and decoder, so it travels with them
    '.github/workflows/link-check.yml', 'scripts/lib/link-check.mjs', 'scripts/lib/link-check.test.mjs',
    'scripts/lib/cli-args.mjs', 'scripts/lib/cli-args.test.mjs', // one reading of the command line for every script a person runs by name
  ],
  'private-working': [
    'LICENSE', 'NOTICE', '.gitignore', '.gitattributes',
    '.githooks/pre-push',
    '.github/workflows/gate.yml',
  ],
  article: [
    'LICENSE', 'scripts/LICENSE', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', '.gitbook.yaml', '.gitignore',
    '.github/workflows/check.yml', '.github/workflows/watch-sources.yml',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'ACCESSIBILITY.md', // GitHub's Accessibility tab; an org default (ORG_DEFAULT_FILES), so a live room without one inherits it
    // UMB-282 (a): the house secret scan and the hook pair that runs it (see the published-code row).
    '.gitattributes', '.githooks/pre-commit', '.githooks/pre-push',
    'scripts/lib/secret-scan.mjs', 'scripts/secret-scan.test.mjs', 'scripts/secret-gate.mjs', 'scripts/secret-gate.test.mjs',
    'scripts/secret-gate-2.test.mjs', 'scripts/secret-gate-3.test.mjs', 'scripts/secret-gate-4.test.mjs', 'scripts/secret-gate-5.test.mjs', 'scripts/secret-scan-2.test.mjs', 'scripts/secret-scan-3.test.mjs',
    // BB-19: the Release by the machine, the overlay's bare create-release.yml and the three scripts it runs, byte-identical to the overlay's.
    '.github/workflows/create-release.yml', 'scripts/release-notes.mjs', 'scripts/verify-release-shape.mjs', 'scripts/lib/release-shape.mjs',
  ],
  // UMB-055 item 1 (main's Option-A-amended ruling): a private, unpublished article --
  // never GitBook-synced, cuts no public Release -- declares this with a repo-root
  // marker (ARTICLE_PRIVATE_MARKER below). CONTRIBUTING is dropped (a single-maintainer
  // private spec invites no contribution) and .gitbook.yaml is dropped (a private
  // article never carries GitBook sync files by definition, so listing it would report
  // a permanent, meaningless ABSENT). Workflows + LICENSE are UNCHANGED from the public
  // `article` row on purpose: a private spec with external references still needs
  // watch-sources.yml-shaped staleness checking (SERIES-CANON.md states why), and the
  // LICENSE law binds regardless of visibility.
  'article (private)': [
    'LICENSE', 'CHANGELOG.md', '.gitignore',
    '.github/workflows/check.yml', '.github/workflows/watch-sources.yml',
  ],
  // UMB-060 (Articles head's ARK-042 D-6 residue, main's ruling): a PUBLIC article that
  // publishes to GitBook via a one-off CHANGE REQUEST rather than continuous git-sync --
  // it has no `.git` of its own and, BY DEFINITION, never gains `.gitbook.yaml` (that
  // file is git-sync configuration; a change-request-published room has nothing to
  // configure it with). Exhibit: Articles/GachaRateDesignDatum, which carries a real
  // LICENSE + CHANGELOG.md and its own PUBLISHING.md describing the change-request
  // flow, but neither `.git` nor `.gitbook.yaml` -- classify() returned null for it
  // (UNCLASSIFIED) with no way to say WHICH kind, exactly the gap article (private)
  // closed for the private case. `.gitbook.yaml` is dropped here for the SAME reason
  // as article (private) drops it (structurally impossible, not merely absent) --
  // but CONTRIBUTING.md and the two workflows are KEPT (unlike article (private),
  // which drops CONTRIBUTING for a different reason -- no contributors to invite): a
  // change-request room IS publicly published and DOES want contributors and
  // staleness-watching, so their absence is a real, actionable gap for that room to
  // close, never an instrument artifact to silence.
  'article (change-request)': [
    'LICENSE', 'scripts/LICENSE', 'CONTRIBUTING.md', 'CHANGELOG.md', '.gitignore',
    '.github/workflows/check.yml', '.github/workflows/watch-sources.yml',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'ACCESSIBILITY.md', // GitHub's Accessibility tab; an org default (ORG_DEFAULT_FILES), so a live room without one inherits it
    // BB-19: as the public article row.
    '.github/workflows/create-release.yml', 'scripts/release-notes.mjs', 'scripts/verify-release-shape.mjs', 'scripts/lib/release-shape.mjs',
  ],
};

// UMB-177. Files the org's public `.github` repository serves as DEFAULTS to every repo that ships none of its
// own (docs.github.com, "Creating a default community health file"). For a LIVE room, absence is the intended
// state (it inherits) and a differing file is a deliberate override: a NAMED divergence, never silence. Everything
// else in a skeleton keeps its plain verdict, and a template-repo clone (--clone) is judged by the plain verdict
// too, since a repo born from a template should carry the file.
export const ORG_DEFAULT_FILES = new Set(['CODE_OF_CONDUCT.md', '.github/PULL_REQUEST_TEMPLATE.md', 'GOVERNANCE.md', 'ACCESSIBILITY.md']);

/** The printed verdict for one skeleton file of a LIVE room: compareFile's verdict, restated for org-default files. */
export function liveFileVerdict(rel, verdict) {
  if (!ORG_DEFAULT_FILES.has(rel)) return verdict;
  if (verdict === 'ABSENT') return 'absent: inherits the org default (the .github repo)';
  if (verdict.startsWith('DIFFERS')) return verdict + ' -- NAMED DIVERGENCE: this room overrides the org default';
  return verdict;
}

// The repo-root marker declaring a private, unpublished `article` (UMB-055 item 1).
// An empty sentinel file -- presence is the whole signal, since classify() reads only
// the filesystem, never external metadata. Named for the ONE kind it currently applies
// to (never a generic ".private" -- private-working is already private BY KIND and has
// no use for this marker, so a kind-scoped name avoids a reader wondering if it reaches
// further than it does).
export const ARTICLE_PRIVATE_MARKER = '.article-private';

// UMB-060: the repo-root marker declaring a PUBLIC article that publishes via a
// GitBook change request rather than git-sync. Same shape as ARTICLE_PRIVATE_MARKER
// above (an empty sentinel; presence is the whole signal) -- deliberately a SEPARATE
// marker, not a reuse of the private one, because the two properties are orthogonal:
// this room IS published, just not through git-sync.
export const ARTICLE_CHANGEREQUEST_MARKER = '.article-changerequest';

// UMB-062 (LLM chief r19 finding, Chotmeter): a private-working repo has no
// classify()-visible signature until it actually adopts `gate.yml` -- Chotmeter
// (real, private, has `.git`, zero `.github/workflows/`) read UNCLASSIFIED, so
// `--settings` never printed a block for it and a live drift (`allow_auto_merge`)
// was invisible until a raw REST read caught it. Decision: a repo-root marker,
// same mechanism as the two article markers above, not visibility-based
// auto-classification. Verified against the code and the live org before
// choosing, not merely trusted from the hypothesis handed down: (a) `classify()`
// is a pure, offline, filesystem-only function today (zero network, Phoenix #2) --
// basing it on GitHub's `private` field would need a REST call inside what is
// currently a synchronous local walk, or a local hint that does not exist (GitHub
// visibility is not filesystem-observable without one); (b) visibility and KIND
// are genuinely orthogonal -- CoalGob (`CoalWorks/CoalGob/`, LOCAL ONLY, no remote
// yet) is a real, present-tense counter-example: it is published-code-shaped by
// intent and will very plausibly be pushed PRIVATE at first, the way any repo
// commonly starts before going public. A visibility-based rule would misclassify
// it as private-working the moment it gains a remote, before its own `ci.yml`/
// `codeql.yml` even land. The marker never has this failure mode -- it names
// intent directly instead of inferring it from an orthogonal access-control flag.
export const PRIVATE_WORKING_MARKER = '.private-working';

// Both article variants share the PUBLIC article's own template directory -- the
// files are identical in shape; only which ones are REQUIRED differs, per the
// declared variant. There is no separate `templates/article (private)/` or
// `templates/article (change-request)/` directory.
export const TEMPLATE_DIR_FOR_KIND = {
  'published-code': 'published-code',
  'private-working': 'private-working',
  article: 'article',
  'article (private)': 'article',
  'article (change-request)': 'article',
};

// UMB-226: a workflow runs only from the root of a repo that has a remote. For a no-remote
// change-request article (Articles/GachaRateDesignDatum: a folder inside the umbrella repo,
// which has zero remotes by rule) these three cells (create-release.yml joined them in BB-19) would demand files that can never execute,
// and placing them would turn an honest ABSENT into a green cell for a workflow that never runs.
export const NO_REMOTE_NA_FILES = {
  'article (change-request)': ['.github/workflows/check.yml', '.github/workflows/watch-sources.yml', '.github/workflows/create-release.yml'],
};

// { state: 'none' | 'present' | 'unknown', reason } read from the folder's own files, offline.
// No `.git` of its own = none: GitHub never runs a workflow from a subfolder, whatever the
// enclosing repo's remotes. A `.git` FILE (worktree, submodule) points elsewhere; it is
// 'unknown', never claimed remote-less, so the plain verdict stays.
export function gitRemoteState(repoDir) {
  const gitPath = path.join(repoDir, '.git');
  if (!fs.existsSync(gitPath)) return { state: 'none', reason: 'no .git of its own, so a workflow here can never run' };
  if (!fs.statSync(gitPath).isDirectory()) return { state: 'unknown', reason: '.git is a file (worktree or submodule)' };
  const cfgPath = path.join(gitPath, 'config');
  const cfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
  if (/^\s*\[remote\s+"/m.test(cfg)) return { state: 'present', reason: '' };
  return { state: 'none', reason: 'no [remote] section in .git/config, so a workflow here can never run' };
}

/** The N/A cell for a no-remote repo's workflow, or null when the plain verdict applies. */
export function noRemoteVerdict(kind, rel, remote) {
  if (remote?.state !== 'none') return null;
  if (!(NO_REMOTE_NA_FILES[kind] || []).includes(rel)) return null;
  return `N/A (no git remote: ${remote.reason})`;
}

const ALL_SKELETON_FILE_NAMES = [...new Set(Object.values(SKELETON_FILES).flat())];

// Classification signature per kind — the file whose presence is decisive. Checked in
// this order because article/private-working signatures are more specific than the
// published-code 5-workflow set. A folder with no matching signature returns null
// (UNCLASSIFIED) — never a guess.
export function classify(repoDir) {
  const has = (rel) => fs.existsSync(path.join(repoDir, rel));
  // Checked FIRST and unconditionally: a private, unpublished article never carries
  // GitBook sync files (no .gitbook.yaml, no SUMMARY.md) -- its own marker is the sole
  // signal, and it is the more specific claim.
  if (has(ARTICLE_PRIVATE_MARKER)) return 'article (private)';
  // UMB-060: a change-request-published article ALSO never carries .gitbook.yaml (by
  // definition, same reasoning as the private case) -- checked next, still more
  // specific than the bare .gitbook.yaml signature below.
  if (has(ARTICLE_CHANGEREQUEST_MARKER)) return 'article (change-request)';
  // UMB-062: checked before the structural gate.yml signature below -- the marker is
  // the declared signal and wins if a repo somehow carries both; a repo that has
  // ALREADY adopted gate.yml does not need the marker at all (the structural check
  // still classifies it correctly on its own, unchanged).
  if (has(PRIVATE_WORKING_MARKER)) return 'private-working';
  // The published-code signature is tested BEFORE the bare .gitbook.yaml one (2026-09-25): a code repo
  // that is also GitBook-synced (every Coal* room since the UMB-169 contract) is still a code repo --
  // SERIES-CANON's published-code row carries GitBook as its publishing dialect, not as its kind. With
  // the old order seven rooms read `article` and were diffed against the wrong skeleton.
  if (has('.github/workflows/ci.yml') && has('.github/workflows/codeql.yml')) return 'published-code';
  if (has('.gitbook.yaml')) return 'article';
  if (has('.github/workflows/gate.yml') && !has('.github/workflows/ci.yml')) return 'private-working';
  return null;
}

// UMB-054 item 1: a repo is ENUMERATED when it carries a real `.git` OR at least one
// file from ANY kind's own skeleton — a kind's own spine files are the marker, `.git`
// is one signal among these, never the sole gate. Deliberately broader than classify()'s
// strict per-kind SIGNATURE test: a folder can carry a generic marker (a CHANGELOG.md)
// without carrying the specific combination classify() needs to name WHICH kind it is —
// that folder still belongs in the report, as UNCLASSIFIED, rather than silently
// dropped. Exhibit (fixture-shaped, not a live one — see UMB-060 below for the real
// case this was first measured against): a folder carrying only a root `CHANGELOG.md`
// — one of `article`'s own skeleton files, but not a specific enough combination for
// classify() to say WHICH kind — still belongs in the report as UNCLASSIFIED, never
// silently dropped. GachaRateDesignDatum WAS this exhibit until UMB-060 gave
// change-request-published articles their own marker (`ARTICLE_CHANGEREQUEST_MARKER`
// below) — once that marker is placed on its own folder, classify() names it directly
// and it stops needing this fallback path at all.
export function hasAnyKindMarker(repoDir) {
  if (fs.existsSync(path.join(repoDir, ARTICLE_PRIVATE_MARKER))) return true;
  if (fs.existsSync(path.join(repoDir, ARTICLE_CHANGEREQUEST_MARKER))) return true;
  if (fs.existsSync(path.join(repoDir, PRIVATE_WORKING_MARKER))) return true;
  return ALL_SKELETON_FILE_NAMES.some((rel) => fs.existsSync(path.join(repoDir, rel)));
}

// Enumerates every DIRECTORY under `zonesRoot/<zone>/` (for each zone in `zones`) --
// UMB-060: every one, not only those carrying a signal. Returns { zone, name, dir,
// kind, hasSignal } rows. `hasSignal` distinguishes the two UNCLASSIFIED shapes,
// both `kind: null`, that were previously conflated:
//   - hasSignal=true, kind=null  -- a real project member (`.git` or a skeleton-file
//     marker present) that classify() honestly cannot yet name a KIND for.
//   - hasSignal=false, kind=null -- neither `.git` nor any marker at all. Formerly
//     `continue`d past in total silence (skeleton-check-lib.mjs:113-114 at the time
//     this was reported, ARK-042 D-6) -- a folder the instrument never mentioned
//     could not be distinguished from one it had correctly ruled out, from the
//     report alone. Still reported, per "silence is not none": the walk is bounded
//     to one level per zone, so this never floods the report the way a recursive
//     walk would.
export function findRepos(zonesRoot, zones) {
  const repos = [];
  for (const zone of zones) {
    const zoneDir = path.join(zonesRoot, zone);
    if (!fs.existsSync(zoneDir)) continue;
    for (const entry of fs.readdirSync(zoneDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const repoDir = path.join(zoneDir, entry.name);
      const hasGit = fs.existsSync(path.join(repoDir, '.git'));
      const hasSignal = hasGit || hasAnyKindMarker(repoDir);
      repos.push({
        zone, name: entry.name, dir: repoDir, hasSignal,
        kind: hasSignal ? classify(repoDir) : null,
      });
    }
  }
  return repos;
}

// UMB4-023 -- the canon's `concurrency:` MUST (SKILL-REPO-PATTERN.md, "one per workflow"; SERIES-CANON item 1): a workflow file
// in a repo's .github/workflows/ with no TOP-LEVEL `concurrency:` key is a finding. Top-level = the key at column 0;
// a job-level key is indented, and a comment line starts with `#`, so neither counts. A string group
// (`concurrency: ci-${{ github.ref }}`) is a group too. Only the folder's own files: GitHub reads no subfolder.
export function hasTopLevelConcurrency(text) {
  return /^["']?concurrency["']?[ \t]*:/m.test(text.replace(/\r\n/g, '\n'));
}

// The workflow file names in <repoDir>/.github/workflows/ that lack the group, sorted (node/runtime.md §9).
export function workflowsMissingConcurrency(repoDir) {
  const dir = path.join(repoDir, '.github', 'workflows');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.ya?ml$/.test(e.name))
    .map((e) => e.name)
    .filter((name) => !hasTopLevelConcurrency(fs.readFileSync(path.join(dir, name), 'utf8')))
    .sort();
}

// UMB4-201 -- the canon's `dependabot.yml` row for a private-working repo (SERIES-CANON.md): a repo that holds an npm manifest (a `package.json`)
// carries `.github/dependabot.yml` with an npm entry. The folders holding one, relative, sorted, '.' for the root; `node_modules` and `.git` are
// not the repo's own manifests, a link is not followed, and the walk stops at DEPENDABOT_WALK_DEPTH folders down.
const DEPENDABOT_WALK_DEPTH = 6;
function npmManifestDirs(repoDir) {
  const found = [];
  const walk = (rel, depth) => {
    const abs = path.join(repoDir, rel);
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    if (entries.some((e) => e.isFile() && e.name === 'package.json')) found.push(rel === '' ? '.' : rel.split(path.sep).join('/'));
    if (depth >= DEPENDABOT_WALK_DEPTH) return;
    for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') walk(path.join(rel, e.name), depth + 1);
  };
  walk('', 0);
  return found.sort();
}

// null when the repo holds no npm manifest or carries a dependabot.yml with an npm entry; else the report line. Report only: the caller counts nothing.
// What it does NOT read: whether the entry's `directory` reaches each folder named, any other ecosystem, a manifest more than DEPENDABOT_WALK_DEPTH folders down, or an entry in flow
// style (`updates: [{ package-ecosystem: npm }]` reads as no npm entry). A key may be plain, single-quoted or double-quoted, as YAML allows.
// Each folder name as one JSON string: a name from a scanned tree may hold CR or LF (CWE-117), and one joined raw would write a second line into the report.
export const npmDirsLabel = (dirs) => dirs.map((d) => JSON.stringify(d)).join(', ');
export function dependabotGap(repoDir) {
  const dirs = npmManifestDirs(repoDir);
  if (dirs.length === 0) return null;
  const file = path.join(repoDir, '.github', 'dependabot.yml');
  const where = `a package.json stands at ${npmDirsLabel(dirs)} (SERIES-CANON.md, the dependabot.yml row; report only)`;
  if (!fs.existsSync(file)) return `.github/dependabot.yml is absent, and ${where}`;
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  if (!/^[ \t]*(?:-[ \t]+)?["']?package-ecosystem["']?[ \t]*:[ \t]*["']?npm["']?[ \t]*(?:#.*)?$/m.test(text)) return `.github/dependabot.yml names no npm entry, and ${where}`;
  return null;
}

// UMB-128 -- `--details`: the REPO DETAILS surface (About description · website · topics)
// judged against DOC-PATTERN.md §"Repo details". Pure: the caller fetches the org's repo
// list (`GET /orgs/{org}/repos`) and hands the objects here. The instrument REPORTS; it never
// writes a value -- the room's reviewer holds its own (REPO-DETAILS OWNERSHIP).
//
// DOC-PATTERN defines the floor only for a public Coal* skill room ("the flock base set ...
// the floor--present on every sibling"); for any other kind the section is silent, so no
// floor is invented for it:
//   room          description + website + the six base topics.
//   public-other  description + website + at least one topic. The Website and Topics rows
//                 bind any public front door; the six-token base is the SKILL-SUITE floor
//                 and would be an off-target topic on, say, a model repo -- never demanded.
//   template / private / archived  N/A (reported as a pending decision, not a floor).
export const ORG_LANDING = 'https://github.com/TheColliery';
export const BASE_TOPICS = Object.freeze(['claude-code', 'claude', 'ai-agents', 'agent-skills', 'ai-coding', 'developer-tools']);

// UMB-178 step 4: the docs site is published through the stable link, never through the GitBook host behind it.
const GITBOOK_DOCS_HOST = /^https?:\/\/(thecolliery\.gitbook\.io|docs\.thecolliery\.org)(?:[/:?#]|$)/i;

const DETAILS_NA = {
  archived: 'archived -- not a live front door',
  template: 'template repo -- DOC-PATTERN §Repo details defines no floor for one (decision pending)',
  private: 'private -- no visitor reads its About; DOC-PATTERN §Repo details binds the public card',
};

/** 'archived' | 'template' | 'private' | 'room' | 'public-other' -- first match wins. */
export function detailsKind(repo) {
  if (repo.archived) return 'archived';
  if (repo.is_template) return 'template';
  if (repo.private) return 'private';
  return isCoalRoomName(repo.name) ? 'room' : 'public-other';
}

/** { kind, status: 'OK' | 'FAIL' | 'N/A', reasons: string[] } for one org repo object. */
export function detailsVerdict(repo) {
  const kind = detailsKind(repo);
  if (kind in DETAILS_NA) return { kind, status: 'N/A', reasons: [DETAILS_NA[kind]] };
  const topics = Array.isArray(repo.topics) ? repo.topics : [];
  const reasons = [];
  if (!(repo.description ?? '').trim()) reasons.push('description is empty -- DOC-PATTERN §Repo details: ONE clear About that is accurate and non-stale');
  if (kind === 'room') {
    const missing = BASE_TOPICS.filter((t) => !topics.includes(t));
    if (missing.length) reasons.push(`topics missing the base floor: ${missing.join(', ')}`);
  } else if (topics.length === 0) {
    reasons.push('no topics -- DOC-PATTERN §Repo details: every specific a searcher would type');
  }
  if (!(repo.homepage ?? '').trim()) reasons.push('website is empty -- DOC-PATTERN §Repo details: the org landing unless the tool has a better front door');
  else if (GITBOOK_DOCS_HOST.test(repo.homepage.trim())) reasons.push('website names a GitBook host (a trial-bound custom domain, or a URL that redirects to it) -- publish the stable link https://thecolliery.org/docs (UMB-178 step 4)');
  return { kind, status: reasons.length ? 'FAIL' : 'OK', reasons };
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const sameUrl = (a, b) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

/** One table row per repo (sorted by name), the FAIL lines, and reconciled counts. Does not mutate `repos`. */
export function formatDetailsTable(repos) {
  const rows = [...repos].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((r) => ({ r, v: detailsVerdict(r) }));
  const w = Math.max(24, ...rows.map(({ r }) => r.name.length));
  const table = [`${'REPO'.padEnd(w)} ${'VISIBILITY'.padEnd(10)} ${'KIND'.padEnd(12)} ${'TOPICS'.padEnd(6)} ${'WEBSITE'.padEnd(28)} ${'VERDICT'.padEnd(7)} DESCRIPTION`];
  const fails = [];
  const counts = { ok: 0, fail: 0, na: 0 };
  for (const { r, v } of rows) {
    const site = (r.homepage ?? '').trim();
    const siteCell = !site ? '-' : sameUrl(site, ORG_LANDING) ? 'org landing' : clip(site, 28);
    const desc = (r.description ?? '').trim();
    table.push(`${r.name.padEnd(w)} ${(r.private ? 'private' : 'public').padEnd(10)} ${v.kind.padEnd(12)} ${String((r.topics ?? []).length).padEnd(6)} ${siteCell.padEnd(28)} ${v.status.padEnd(7)} ${desc ? clip(desc, 60) : '-'}`);
    if (v.status === 'FAIL') for (const reason of v.reasons) fails.push(`FAIL ${r.name} (${v.kind}): ${reason}`);
    counts[v.status === 'OK' ? 'ok' : v.status === 'FAIL' ? 'fail' : 'na']++;
  }
  return { table, fails, counts, summary: `${rows.length} repos: ${counts.ok} OK · ${counts.fail} FAIL · ${counts.na} N/A` };
}
