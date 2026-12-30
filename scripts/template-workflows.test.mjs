import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandboxEnv, SANDBOX_KEYS as BOX_KEYS } from './lib/sandbox-env.mjs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizePins, pinsOf } from './lib/pin-normalize.mjs';
import { scanGitSpawns, gitBlobId } from '../templates/overlay-coal-skill/scripts/lib/git-env-census.mjs';
import { checkConfigKeys } from '../templates/overlay-coal-skill/scripts/lib/config-keys.mjs';

// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const PROBE_BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-probe-box-'));
test.after(() => fs.rmSync(PROBE_BOX, { recursive: true, force: true }));
// every folder this file makes is removed when the file ends, even where a failed assertion skipped the test's own removal; each removal is attempted and a failed one is thrown, never swallowed
const MADE = [];
test.after(() => {
  const errors = [];
  for (const dir of MADE) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw new AggregateError(errors, `could not remove ${errors.length} scratch folder(s)`);
});

// GitHub's own context-availability table (docs: contexts.md, "jobs.<job_id>.if") allows only
// always/cancelled/success/failure at JOB level -- hashFiles is available at STEP level only.
// A job-level `if: hashFiles(...)` makes the whole workflow file invalid: a run with ZERO jobs,
// named by its own file path, concluding "failure" (measured on template-published-code, every
// CodeQL run from the 2026-09-03 seed through 2026-09-19). Skeleton workflows carry that gate
// so a bare "Use this template" click skips cleanly -- it must sit on the STEPS.
const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.join(here, '..', 'templates');

function workflowFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...workflowFiles(p));
    else if (/\.ya?ml$/.test(e.name) && p.includes(`${path.sep}workflows${path.sep}`)) out.push(p);
  }
  return out;
}

// Every skeleton workflow indents 2 spaces per level, so a job-level key sits at 4 spaces
// (jobs: / <job>: / <key>:) and a step-level key at 8 (list dash at 6).
const JOB_LEVEL_IF_HASHFILES = /^ {4}if:.*hashFiles\(/;

test('the scan finds the skeleton workflows it is meant to police (not vacuous)', () => {
  const files = workflowFiles(TEMPLATES).map((f) => path.basename(f));
  for (const expected of ['ci.yml', 'codeql.yml', 'coverage.yml', 'gate.yml', 'check.yml']) {
    assert.ok(files.includes(expected), `${expected} not scanned -- got ${files.join(', ')}`);
  }
});

test('no skeleton workflow gates a JOB with hashFiles() -- it is step-level only (RED against the 2026-09-03 codeql.yml)', () => {
  const offenders = [];
  for (const f of workflowFiles(TEMPLATES)) {
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (JOB_LEVEL_IF_HASHFILES.test(line)) offenders.push(`${path.relative(TEMPLATES, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `job-level if: hashFiles() makes the workflow invalid (0 jobs, run fails): ${offenders.join(', ')}`);
});

test('the pattern itself: matches a job-level gate, ignores a step-level one', () => {
  assert.equal(JOB_LEVEL_IF_HASHFILES.test("    if: hashFiles('**/*.js') != ''"), true);
  assert.equal(JOB_LEVEL_IF_HASHFILES.test("        if: hashFiles('scripts/test.mjs') != ''"), false);
});

// UMB-112 residue (6): the overlay's publish-pypi.yml claimed to be "sourced verbatim" from Kolwen's
// live workflow and was not -- it lacked the LWK-135 gate (only a SIGNED ANNOTATED tag may publish), the
// workflow_dispatch tag input, the constant never-cancel concurrency group and the gated checkout ref,
// i.e. every line that stops an irreversible publish from an unattributable tree. Each load-bearing
// piece is pinned here by its own marker, and the one declared divergence (job-level contents: read,
// which a private repo needs and Kolwen, being public, does not) is pinned too.
test('overlay-llm-deploy publish-pypi.yml carries the signed-annotated-tag gate and its companions (UMB-112 residue 6)', () => {
  const p = path.join(TEMPLATES, 'overlay-llm-deploy', '.github', 'workflows', 'publish-pypi.yml');
  const y = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  assert.match(y, /- name: Require a signed annotated tag/, 'the gate step');
  assert.match(y, /git\/ref\/tags\/\$TAG/, 'the gate resolves the tag ref at the API');
  assert.match(y, /\.verification\.verified/, 'the gate reads the signature verdict');
  assert.match(y, /LIGHTWEIGHT tag/, 'a lightweight tag fails the gate');
  assert.match(y, /inputs:\n {6}tag:\n[\s\S]*?required: true/, 'workflow_dispatch takes the tag to publish');
  assert.match(y, /concurrency:\n {2}group: publish-pypi\n {2}cancel-in-progress: false/, 'constant never-cancel group');
  assert.match(y, /own check \(gpgverify_error, gpgverify_unavailable\), run it again/, 'the refusal says what to do where the check itself failed');
  assert.match(y, /ref: \$\{\{ steps\.gate\.outputs\.commit \}\}/, 'checkout builds the commit the gate verified');
  assert.match(y, /TAG: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.tag \|\| github\.ref_name \}\}/, 'the tag reaches the script through env, never inlined');
  const jobPerms = y.match(/\n {4}permissions:\n((?: {6}.*\n)+)/);
  assert.ok(jobPerms, 'the publish job has a job-level permissions block');
  assert.match(jobPerms[1], /contents: read/, 'job-level contents: read (the declared divergence from Kolwen: a private repo needs it)');
  assert.match(jobPerms[1], /id-token: write/);
  assert.doesNotMatch(y, /Sourced verbatim/, 'the false "verbatim" claim must be gone');
  assert.doesNotMatch(y, /(^|[^A-Za-z0-9{}])py-v/m, "Kolwen's own tag prefix must not leak into the template (use {{TAG_PREFIX}})");
  assert.doesNotMatch(y, /working-directory: py\n|packages-dir: py\//, "Kolwen's own package directory must not leak (use {{PY_DIR}})");
});

// ---- UMB-112 residue 10 + 11: the private-working scaffold's fence and gate ------------------------
// (10) git skips a hook that is not executable on POSIX -- with a hint on stderr, and the push goes
// through -- so a template hook committed as mode 100644 is a fence that is silently absent on every
// Linux/macOS clone (Bankfire and Kolwen carry theirs that way). And a hook whose working-tree copy is
// CRLF is "bad interpreter" there. Both are properties of the TEMPLATE bytes, so both are pinned here.
// The behavioural half: published-code's gate fails CLOSED when it cannot run; private-working's
// pre-push exited 0 ("gate SKIPPED") when node was missing -- a fence that skips when it cannot run
// is no fence (hooks-safety.md 1.0: a git pre-* hook MUST be able to abort).

const ROOT = path.join(here, '..');
const hasTool = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 30000 }); return !r.error && r.status === 0; };
const PW_PREPUSH = path.join(TEMPLATES, 'private-working', '.githooks', 'pre-push');

test('every template git hook is committed executable (100755) and pinned eol=lf', () => {
  const ls = spawnSync('git', ['ls-files', '-s', '--', 'templates/*/.githooks/*'], { cwd: ROOT, encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 30000 });
  assert.equal(ls.status, 0, ls.stderr);
  const rows = ls.stdout.split('\n').filter(Boolean).map((l) => ({ mode: l.split(/\s+/)[0], file: l.split('\t')[1] }));
  assert.ok(rows.length >= 3, 'template hooks found: ' + rows.map((r) => r.file).join(', '));
  const notExec = rows.filter((r) => r.mode !== '100755').map((r) => r.file + ' (' + r.mode + ')');
  assert.deepEqual(notExec, [], 'git skips a non-executable hook on POSIX: the fence would be silently absent');
  const notLf = rows.filter((r) => {
    const a = spawnSync('git', ['check-attr', 'eol', '--', r.file], { cwd: ROOT, encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 30000 });
    return !/: eol: lf\s*$/.test(a.stdout.trim());
  }).map((r) => r.file);
  assert.deepEqual(notLf, [], 'a CRLF working copy of a /bin/sh hook is "bad interpreter" on POSIX');
});

test('private-working pre-push fails CLOSED when node is missing (exit 1, says so), never "gate SKIPPED" with exit 0', (t) => {
  if (!hasTool('sh', ['-c', 'exit 0'])) { t.skip('no sh on PATH'); return; }
  // A PATH that holds no node, set INSIDE the shell (so the shell itself is found the normal way and no
  // shell-specific trick is needed: dash on a Linux runner and bash on Windows both honour it).
  const r = spawnSync('sh', ['-c', 'PATH=/nonexistent-dir; . "$1"', 'sh', PW_PREPUSH], { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 30000 });
  assert.equal(r.status, 1, 'exit ' + r.status + ' stderr=' + r.stderr);
  assert.match(r.stderr, /node not found/);
  assert.doesNotMatch(r.stderr, /SKIPPED/);
});

test('private-working pre-push refuses (exit 1) and names scripts/gate.mjs when the scaffold has no gate script yet', (t) => {
  if (!hasTool('sh', ['-c', 'exit 0']) || !hasTool('git', ['--version'])) { t.skip('no sh or git on PATH'); return; }
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-prepush-'));
  MADE.push(repo);
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, env: sandboxEnv(repo), timeout: 30000 }).status, 0);
    // the hook looks for \`node\` on PATH: a runner has it there; a shell that started this node by its absolute path (a WSL clone, 2026-11-12) does not, and the hook then says "node not found" instead
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
    const env = sandboxEnv(repo, { [pathKey]: path.dirname(process.execPath) + path.delimiter + (process.env[pathKey] ?? '') });
    const r = spawnSync('sh', [PW_PREPUSH], { cwd: repo, encoding: 'utf8', timeout: 30000, env });
    assert.equal(r.status, 1, 'exit ' + r.status + ' stderr=' + r.stderr);
    assert.match(r.stderr, /scripts\/gate\.mjs/);
    assert.doesNotMatch(r.stderr, /MODULE_NOT_FOUND|Cannot find module/, 'a human message, not a node stack trace');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// UMB-232 (P-4, the Bankfire head via the LLM chief): the hook passes the gate what git hands it -- the remote name
// as $1 and the pushed refs on stdin -- so a gate can scan the added lines of the push and judge a new branch
// against the right remote. Bankfire carried it as a named divergence; the template now carries it.
test('private-working pre-push runs the gate with --pre-push, --remote=$1 and --url=$2', () => {
  const hook = fs.readFileSync(PW_PREPUSH, 'utf8');
  assert.match(hook, /^node "\$gate" --pre-push "--remote=\$1" "--url=\$2" \|\| \{$/m);
});

test('private-working template ships the canonical .gitattributes, byte-identical to published-code\'s (UMB-232)', () => {
  const pw = path.join(TEMPLATES, 'private-working', '.gitattributes');
  assert.ok(fs.existsSync(pw), 'templates/private-working/.gitattributes is missing');
  assert.equal(fs.readFileSync(pw, 'utf8').replace(/\r\n/g, '\n'), fs.readFileSync(path.join(TEMPLATES, 'published-code', '.gitattributes'), 'utf8').replace(/\r\n/g, '\n'));
});

// (11) gate.yml's checkout persists the workflow token into .git/config by default, where every later
// step -- including the third-party markdownlint action -- can read it. This workflow pushes nothing.
test('private-working gate.yml checks out with persist-credentials: false (a non-pushing checkout)', () => {
  const y = fs.readFileSync(path.join(TEMPLATES, 'private-working', '.github', 'workflows', 'gate.yml'), 'utf8').replace(/\r\n/g, '\n');
  const step = y.match(/- uses: actions\/checkout@[^\n]*\n((?: {8,}[^\n]*\n)*)/);
  assert.ok(step, 'a checkout step exists');
  assert.match(step[1], /persist-credentials: false/);
});

// ---- UMB-216 (b)(c)(d) + the timeout-minutes canon: every workflow this repo ships or runs ----------
// The templates are the machine-checkable embodiment of SKILL-REPO-PATTERN.md's Layer 5; this repo's own
// .github/workflows/ is held to the same shape (it is the org's face and ships nothing a room lacks).
const OWN_WF = path.join(ROOT, '.github', 'workflows');
const ALL_WORKFLOWS = () => [...workflowFiles(TEMPLATES), ...fs.readdirSync(OWN_WF).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join(OWN_WF, f))];
const rel = (f) => path.relative(ROOT, f).replace(/\\/g, '/');
const lines = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/);
// The one workflow that pushes: it checks out with a PAT on purpose and keeps it for its push step.
const PUSHING = new Set(['.github/workflows/update-readme.yml']);

// The jobs of one workflow file that carry no timeout-minutes, as [line number, job name]. A job that CALLS a reusable workflow (`uses:` at the job's own level) is exempt: GitHub lists the keywords such a job may carry and
// timeout-minutes is not among them (SKILL-REPO-PATTERN.md, the timeout-minutes bullet), so the limit lives in the called workflow, whose own jobs this rule reads.
const jobsMissingTimeout = (ls) => {
  const missing = [];
  const jobsAt = ls.indexOf('jobs:');
  for (let i = jobsAt + 1; i < ls.length; i++) {
    if (!/^  [a-z][a-z0-9_-]*:$/.test(ls[i])) continue;
    let j = i + 1;
    let found = false;
    let calls = false;
    while (j < ls.length && !/^  [a-z][a-z0-9_-]*:$/.test(ls[j])) {
      if (/^    timeout-minutes: \d+( #.*)?$/.test(ls[j])) found = true;
      if (/^    uses: \S+/.test(ls[j])) calls = true;
      j++;
    }
    if (!found && !calls) missing.push([i + 1, ls[i].trim()]);
  }
  return missing;
};
test('every job in every template workflow, and in this repo\'s own, declares timeout-minutes (testing.md: a finite clock; RED before UMB-216), a job that calls a reusable workflow excepted', () => {
  const planted = ['name: x', 'jobs:', '  plain:', '    runs-on: ubuntu-latest', '  clocked:', '    timeout-minutes: 5', '  calls:', '    uses: ./.github/workflows/called.yml', '    with:', '      a: b'];
  assert.deepEqual(jobsMissingTimeout(planted), [[3, 'plain:']], 'a plain job with no clock is missing one, a clocked job and a reusable-workflow call are not');
  const missing = [];
  for (const f of ALL_WORKFLOWS()) {
    const ls = lines(f);
    assert.ok(ls.indexOf('jobs:') >= 0, `${rel(f)} has a jobs: block`);
    for (const [at, name] of jobsMissingTimeout(ls)) missing.push(`${rel(f)}:${at} ${name}`);
  }
  assert.deepEqual(missing, [], 'a job with no timeout-minutes can hold a runner for 360 minutes');
});

// CW-103 (c), order 27a: a REQUIRED workflow carries no path filter on its pull_request trigger. GitHub's troubleshooting page for
// required status checks (read 2026-11-27, the "Handling skipped but required checks" table): "A workflow is skipped by path filtering,
// branch filtering, or a commit message" -> "Associated checks stay in a "Pending" state and block merging" -> "Avoid requiring workflows
// that can be skipped"; "A job is skipped by a conditional" -> "The job reports "Success"". So the docs-only skip of a required workflow
// lives in a job-level gate inside a run that started, never on the trigger (SKILL-REPO-PATTERN.md, the required-workflow MUST).
// The contexts the house requires: SWEEP-MARKS.md's dependabot-auto-merge-gate row (all-green and analyze (javascript); verify for this
// repository) and SKILL-REPO-PATTERN.md's link-check line (check, or gate). A job counts by the name it REPORTS (its name: line, else its id), or by its id.
const REQUIRED_CONTEXTS = new Set(['all-green', 'analyze (javascript)', 'verify', 'check', 'gate']);
// The scan reads YAML as lines, so it fails CLOSED (27b, the auditor's findings 1 and 2): a comment line is skipped before indentation is read, the
// indentation of a block is learned from its first line instead of assumed, and what it cannot attribute counts against the workflow.
const isBlankOrComment = (l) => /^\s*(#.*)?$/.test(l);
const stripComment = (l) => l.replace(/\s+#.*$/, '');
const indentOf = (l) => l.match(/^ */)[0].length;
const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
function requiredJobsOf(ls) {
  const out = [];
  // 27d (the auditor's 27e LOW 4): jobs written as a flow mapping on the jobs: line are not read, so they count as carrying a required job (the safe side)
  if (ls.some((l) => /^(["']?)jobs\1\s*:\s*\{/.test(stripComment(l)))) return ['(jobs in flow form: not read, counted as required)'];
  const jobsAt = ls.findIndex((l) => /^(["']?)jobs\1\s*:\s*(#.*)?$/.test(l));
  if (jobsAt < 0) return out;
  let jobIndent = -1;
  for (let i = jobsAt + 1; i < ls.length; i++) {
    if (isBlankOrComment(ls[i])) continue;
    const line = stripComment(ls[i]);
    const ind = indentOf(line);
    if (ind === 0) break;
    if (jobIndent < 0) jobIndent = ind;
    if (ind !== jobIndent) continue;
    const id = line.trim().match(/^(["']?)([A-Za-z_][\w-]*)\1\s*:\s*(\{.*)?$/);
    if (!id) continue;
    let name = null;
    let bodyIndent = -1;
    for (let j = i + 1; j < ls.length; j++) {
      if (isBlankOrComment(ls[j])) continue;
      const b = stripComment(ls[j]);
      const bi = indentOf(b);
      if (bi <= jobIndent) break;
      if (bodyIndent < 0) bodyIndent = bi;
      if (bi !== bodyIndent) continue;
      const n = b.trim().match(/^name\s*:\s*(.+)$/);
      if (n) { name = unquote(n[1].trim()); break; }
    }
    const reported = name ?? id[2];
    // a name built by an expression cannot be read here, so it counts as required: counting too many workflows is the safe side
    if (REQUIRED_CONTEXTS.has(reported)) out.push(reported);
    else if (REQUIRED_CONTEXTS.has(id[2])) out.push(id[2]);
    else if (reported.includes('${{')) out.push(reported);
  }
  return out;
}
// The 1-based line of a paths or paths-ignore key that can skip a pull request run, or 0 when there is none. pull_request_target runs on a pull request
// too, so it is held to the same rule; a paths key under no trigger the scan can name, or in a flow mapping on the on: line, counts as one.
const PR_TRIGGERS = new Set(['pull_request', 'pull_request_target']);
const PATHS_ANYWHERE = /(^|[\s{,])["']?paths(-ignore)?["']?\s*:/;
const MERGE_KEY = /(^|[\s{,])<<\s*:/;
// 27d (the auditor's 27e LOW 2 and 3): a flow mapping on the on: line is read by trigger, so a filter on push alone stays fine, while a filter on a
// pull request trigger, an alias or a merge key there, or a mapping the scan cannot balance, counts against the workflow.
function flowHasPrFilter(text) {
  let depth = 0;
  for (const ch of text) {
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    if (depth < 0) return true;
  }
  if (depth !== 0) return true;
  for (const t of PR_TRIGGERS) {
    const re = new RegExp(`(^|[{,\\s])["']?${t}["']?\\s*:\\s*`, 'g');
    let m;
    while ((m = re.exec(text))) {
      const at = m.index + m[0].length;
      if (text[at] === '*') return true;
      if (text[at] !== '{') continue;
      let d = 0;
      let end = at;
      for (; end < text.length; end++) {
        if (text[end] === '{' || text[end] === '[') d++;
        else if ((text[end] === '}' || text[end] === ']') && --d === 0) break;
      }
      const value = text.slice(at, end + 1);
      if (PATHS_ANYWHERE.test(value) || MERGE_KEY.test(value)) return true;
    }
  }
  return false;
}
function pullRequestPathFilterLine(ls) {
  const onAt = ls.findIndex((l) => /^(["']?)on\1\s*:/.test(stripComment(l)));
  if (onAt < 0) return 0;
  const rest = stripComment(ls[onAt]).replace(/^(["']?)on\1\s*:/, '').trim();
  if (rest) return flowHasPrFilter(rest) ? onAt + 1 : 0; // `on: pull_request`, `on: [push, pull_request]`, or a flow mapping
  let triggerIndent = -1;
  let trigger = null;
  for (let i = onAt + 1; i < ls.length; i++) {
    if (isBlankOrComment(ls[i])) continue;
    const line = stripComment(ls[i]);
    const ind = indentOf(line);
    if (ind === 0) break;
    if (triggerIndent < 0) triggerIndent = ind;
    if (ind === triggerIndent) {
      // 27d (the auditor's 27e LOW 1): an event list item (`- push`) names an event and can carry no filter
      if (/^-\s+["']?[A-Za-z_]+["']?$/.test(line.trim())) { trigger = null; continue; }
      const m = line.trim().match(/^(["']?)([A-Za-z_]+)\1\s*:(.*)$/);
      trigger = m && !/^paths(-ignore)?$/.test(m[2]) ? m[2] : null;
      if (trigger === null) return i + 1; // a paths key, or a line the scan cannot read, at trigger level
      // `pull_request: { paths: [...] }`, and an alias the scan cannot resolve (`pull_request: *docs`, the auditor's F1)
      if (PR_TRIGGERS.has(trigger) && flowHasPrFilter(`${trigger}: ${m[3].trim()}`)) return i + 1;
      continue;
    }
    if (ind < triggerIndent) trigger = null;
    if ((PATHS_ANYWHERE.test(line) || MERGE_KEY.test(line)) && (trigger === null || PR_TRIGGERS.has(trigger))) return i + 1;
  }
  return 0;
}
test('the required-workflow scan reads what it must: a pull_request filter is found, a push-only filter is not, and the required jobs are named by what they report (not vacuous)', () => {
  const wf = (...xs) => xs.join('\n').split('\n');
  assert.equal(pullRequestPathFilterLine(wf('on:', '  push:', '    paths-ignore:', "      - 'README.md'", '  pull_request:', '    branches: [main]', 'jobs:')), 0, 'a push-only filter is allowed');
  assert.equal(pullRequestPathFilterLine(wf('on:', '  push:', '  pull_request:', '    branches: [main]', '    paths-ignore:', "      - 'README.md'", 'jobs:')), 5, 'a pull_request filter is found');
  assert.equal(pullRequestPathFilterLine(wf('on:', '  pull_request:', '    paths:', "      - '**.md'")), 3);
  assert.equal(pullRequestPathFilterLine(wf('on: pull_request', 'jobs:')), 0);
  assert.deepEqual(requiredJobsOf(wf('jobs:', '  gate:', '    name: gate (${{ matrix.os }})', '  all-green:', '    name: all-green', '  analyze:', '    name: analyze (javascript)', '  verify:', '    runs-on: x')), ['gate', 'all-green', 'analyze (javascript)', 'verify']);
  const carriers = ALL_WORKFLOWS().filter((f) => requiredJobsOf(lines(f)).length).map(rel);
  for (const want of ['templates/published-code/.github/workflows/ci.yml', 'templates/published-code/.github/workflows/codeql.yml', 'templates/private-working/.github/workflows/gate.yml', 'templates/article/.github/workflows/check.yml', '.github/workflows/verify-landing.yml']) {
    assert.ok(carriers.includes(want), `${want} carries a required job, so the scan must see it -- got ${carriers.join(', ')}`);
  }
});
// 27b (the umbrella auditor's INSPECT of PR #244, findings 1 and 2): the scan read the on: block by exact two-space indentation and the job ids by an
// exact line, so a filtered required workflow written another legal way passed it. Each shape below is a real YAML form GitHub accepts. The scan now
// fails CLOSED: a paths key it cannot attribute to a trigger it knows is an offender, and a job name built by an expression counts as required.
test('the required-workflow scan catches a pull_request filter in every form the house writes, and a required job in the forms it reads (RED before 27b: M1 to M9)', () => {
  const wf = (...xs) => xs.join('\n').split('\n');
  const jobs = ['jobs:', '  all-green:', '    runs-on: ubuntu-latest'];
  const caught = (name, ls) => {
    assert.ok(requiredJobsOf(ls).length > 0, `${name}: the required job is seen`);
    assert.ok(pullRequestPathFilterLine(ls) > 0, `${name}: the pull_request filter is found`);
  };
  caught('B0 block form', wf('on:', '  push:', '  pull_request:', '    branches: [main]', '    paths-ignore:', "      - 'README.md'", ...jobs));
  caught('M1 flow-form filter', wf('on:', '  push:', '  pull_request: { branches: [main], paths-ignore: [README.md] }', ...jobs));
  caught('M2 four-space indent', wf('on:', '    push:', '    pull_request:', '        paths-ignore:', "            - 'README.md'", ...jobs));
  caught('M3 quoted on key', wf('"on":', '  pull_request:', '    paths-ignore:', "      - 'README.md'", ...jobs));
  caught('M4 job id with a trailing comment', wf('on:', '  pull_request:', '    paths-ignore:', "      - 'README.md'", 'jobs:', '  all-green: # the gate', '    runs-on: ubuntu-latest'));
  caught('M5 a column-0 comment inside the on block', wf('on:', '  pull_request:', '# why', '    paths-ignore:', "      - 'README.md'", ...jobs));
  caught('M6 a required job named by an expression', wf('on:', '  pull_request:', '    paths-ignore:', "      - '**.md'", 'jobs:', '  analyze:', '    name: analyze (${{ matrix.language }})', '    runs-on: ubuntu-latest'));
  caught('M7 pull_request_target', wf('on:', '  pull_request_target:', '    paths:', "      - 'x'", ...jobs));
  caught('M8 a two-space comment between pull_request and its filter', wf('on:', '  pull_request:', '  # docs never run the gate', '    paths-ignore:', "      - 'README.md'", ...jobs));
  caught('M9 on: after jobs:', wf('jobs:', '  all-green:', '    runs-on: x', 'on:', '  pull_request:', '    paths-ignore:', "      - 'README.md'"));
  caught('M10 a flow-mapping on: line', wf('on: { pull_request: { paths: [README.md] } }', ...jobs));
  caught('M11 a paths key no trigger owns', wf('on:', '    paths-ignore:', "      - 'README.md'", '  pull_request:', ...jobs));
  // and the forms that are fine stay fine
  assert.equal(pullRequestPathFilterLine(wf('on:', '  push:', '    # docs only', '    paths-ignore:', "      - 'README.md'", '  pull_request:', '    branches: [main]', ...jobs)), 0, 'a push-only filter with a comment');
  assert.equal(pullRequestPathFilterLine(wf('on: [push, pull_request]', ...jobs)), 0);
  assert.equal(pullRequestPathFilterLine(wf('on:', '  push:', '    branches: [main]', '  pull_request:', '    branches: [main]', '  workflow_dispatch:', ...jobs)), 0);
  assert.deepEqual(requiredJobsOf(wf('jobs:', '  lint:', '    name: lint', '  front-door-links:', '    runs-on: x')), [], 'a job no ruleset names is not counted');
});
// 27d (the umbrella auditor's 27e LOW notes 1 to 4): two legitimate shapes the 27b scan cried on, and two filtered forms it missed.
test('the required-workflow scan reads an event list and a flow mapping by trigger, and fails closed on an alias and on jobs it cannot read (RED before 27d: L1, L2, F1, F2)', () => {
  const wf = (...xs) => xs.join('\n').split('\n');
  const jobs = ['jobs:', '  all-green:', '    runs-on: ubuntu-latest'];
  // L1 and L2: no path filter on pull_request, so no offender
  assert.equal(pullRequestPathFilterLine(wf('on:', '  - push', '  - pull_request', ...jobs)), 0, 'L1 an event list in block form');
  assert.equal(pullRequestPathFilterLine(wf("on: { push: { paths-ignore: ['README.md'] }, pull_request: {} }", ...jobs)), 0, 'L2 a flow mapping whose filter is on push only');
  assert.equal(pullRequestPathFilterLine(wf("on: { push: {}, pull_request: { branches: [main], paths-ignore: ['README.md'] } }", ...jobs)), 1, 'the same flow form with the filter on pull_request is still caught');
  assert.equal(pullRequestPathFilterLine(wf("on: { push: {}, pull_request: { branches: [main", ...jobs)), 1, 'a flow mapping the scan cannot balance counts against the workflow');
  // F1: an alias on a pull request trigger cannot be resolved here, so it counts
  assert.ok(pullRequestPathFilterLine(wf('on:', '  push: &docs', '    paths-ignore:', "      - 'README.md'", '  pull_request: *docs', ...jobs)) > 0, 'F1 pull_request: *docs');
  assert.ok(pullRequestPathFilterLine(wf('on:', '  pull_request:', '    <<: *docs', ...jobs)) > 0, 'F1 a merge key under pull_request');
  assert.equal(pullRequestPathFilterLine(wf('on:', '  push: &docs', '    paths-ignore:', "      - 'README.md'", '  pull_request:', '    branches: [main]', ...jobs)), 0, 'an anchor under push alone stays fine');
  // F2: jobs written as a one-line flow mapping cannot be read here, so they count as carrying a required job
  assert.ok(requiredJobsOf(wf('on:', '  pull_request:', '    paths-ignore:', "      - 'x'", 'jobs: { all-green: { runs-on: ubuntu-latest } }')).length > 0, 'F2 jobs in flow form');
});
test('no workflow that carries a required check filters its pull_request trigger by path: a skipped workflow leaves the check Pending and blocks the merge (RED before 27a, CW-103 (c))', () => {
  const offenders = [];
  for (const f of ALL_WORKFLOWS()) {
    const ls = lines(f);
    const req = requiredJobsOf(ls);
    const at = pullRequestPathFilterLine(ls);
    if (req.length && at) offenders.push(`${rel(f)}:${at} (requires ${req.join(', ')})`);
  }
  assert.deepEqual(offenders, [], 'a required workflow skips its docs-only work in a job-level gate inside the run, never with a trigger-level path filter on pull_request');
});

// Code scanning alert 36 (js/file-system-race, 27a): a template script that checks a path (existsSync, accessSync, statSync, lstatSync) and then
// uses the same name (reads, opens, lists, resolves or writes it) answers from a state that may have changed in between, and the check adds nothing
// the use's own error does not already say. The use is attempted once and its error judged by its code (ENOENT is "absent"), or the type is
// read from the listing itself (a Dirent). The class as written in the templates: one identifier checked then used within a short window, and a
// listing filtered by a stat of each name. lib/wave-run.mjs's existsSync(path.resolve(cwd, f)) is NOT this shape and is left: it decides
// which row reads "missing" before a later child process runs the file, which no single use in this script can replace.
// What the scan does NOT see (27b, the auditor's finding 3): a check and a use on a path written inline (path.join(...)) or held under two names, and a
// folder listed by a recursive call after an lstat. It reads the shape by identifier, so it is a guard on the template scripts, not a proof.
const CHECK_THEN_USE = /\b(?:existsSync|accessSync|statSync|lstatSync)\(\s*([A-Za-z_$][\w$]*)\s*[,)][\s\S]{0,1200}?\b(?:readFileSync|openSync|readdirSync|realpathSync(?:\.native)?|writeFileSync|copyFileSync|createReadStream|createWriteStream)\(\s*\1\s*[,)]/g;
const LIST_THEN_STAT = /readdirSync\([^)]*\)\s*\.filter\([^)]*\bstatSync\(/g;
function raceShapes(text) {
  const t = text.replace(/^\s*\/\/.*$/gm, '');
  const hits = [];
  for (const re of [CHECK_THEN_USE, LIST_THEN_STAT]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(t))) hits.push(m[0].split(/\r?\n/)[0].trim());
  }
  return hits;
}
test('the file-race shape scan finds a check followed by a use of the same name, and passes the read-once and Dirent forms (not vacuous)', () => {
  assert.equal(raceShapes("const x = p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;").length, 1);
  assert.equal(raceShapes("try { fs.accessSync(f, fs.constants.W_OK); fs.closeSync(fs.openSync(f, 'r+')); } catch {}").length, 1);
  assert.equal(raceShapes("if (!fs.existsSync(dir)) { fail(); }\nfor (const e of fs.readdirSync(dir)) {}").length, 1);
  assert.equal(raceShapes("const files = readdirSync(D).filter(f => statSync(`${D}/${f}`).isFile());").length, 1);
  assert.equal(raceShapes("let x = null; try { x = fs.readFileSync(p, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }").length, 0);
  assert.equal(raceShapes("const files = readdirSync(D, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);").length, 0);
  assert.equal(raceShapes("const st = fs.lstatSync(s); if (st.isFile()) fs.copyFileSync(s, d);").length, 1, 'a copy is a use (27b, finding 3)');
  assert.equal(raceShapes("// fs.existsSync(p) ? fs.readFileSync(p) is the old form").length, 0, 'a comment is not code');
});
test('no template script checks a path and then uses the same name: the read is attempted once and judged by its error code (RED before 27a, code scanning alert 36)', () => {
  const scripts = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.m?js$/.test(e.name) && !/\.test\.m?js$/.test(e.name)) scripts.push(p); } };
  walk(TEMPLATES);
  assert.ok(scripts.length > 20, `the walk reads the template scripts (${scripts.length})`);
  const offenders = [];
  for (const f of scripts.sort()) for (const h of raceShapes(fs.readFileSync(f, 'utf8'))) offenders.push(`${rel(f)}: ${h.slice(0, 80)}`);
  assert.deepEqual(offenders, []);
});

test('every checkout in a workflow that pushes nothing sets persist-credentials: false; the pushing one keeps its token (RED before UMB-216 (d))', () => {
  const bad = [];
  for (const f of ALL_WORKFLOWS()) {
    const ls = lines(f);
    ls.forEach((l, i) => {
      if (!/^\s*- (name: [^\n]*\n\s*)?uses: actions\/checkout@/.test(l) && !/^\s*uses: actions\/checkout@/.test(l)) return;
      // The step's own keys sit two columns right of its "- "; a `uses:` under a `- name:` line shares that column.
      const stepIndent = l.match(/^\s*/)[0].length - (l.trim().startsWith('- ') ? 0 : 2);
      let j = i + 1;
      let persist = null;
      while (j < ls.length && (ls[j].trim() === '' || (ls[j].match(/^\s*/)[0].length > stepIndent && !/^\s*- /.test(ls[j])))) { const m = ls[j].match(/^\s*persist-credentials: (true|false)/); if (m) persist = m[1]; j++; }
      const shouldPersist = PUSHING.has(rel(f));
      if (!shouldPersist && persist !== 'false') bad.push(`${rel(f)}:${i + 1} pushes nothing but persists the token`);
      if (shouldPersist && persist === 'false') bad.push(`${rel(f)}:${i + 1} pushes but dropped its credential`);
    });
  }
  assert.deepEqual(bad, []);
});

// 21a item 1 (the Chotmeter head's canon proposal (a)): the test above reads a checkout only in the two block forms it matches, so a step written in a form it cannot read
// (flow style, a quoted uses:) was skipped, never judged, and a persisting checkout in that form passed. A non-comment line that names actions/checkout@ and is not one of
// the two readable forms is now a FAIL, the same rule the Chotmeter room's gate.mjs holds. The limit stays stated: a line scan.
const checkoutScan = (text) => {
  const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l));
  const mentions = code.filter((l) => /actions\/checkout@/i.test(l)).length;
  const read = code.filter((l) => /^\s*(?:- )?uses: actions\/checkout@/.test(l)).length;
  return { mentions, read, unreadable: mentions - read };
};
test('a checkout written in a form the line scan cannot read is a FAIL, never a skip: flow style and a quoted uses: are caught, a comment is not (the Chotmeter proposal (a), 21a)', () => {
  const unread = ALL_WORKFLOWS().map((f) => [rel(f), checkoutScan(fs.readFileSync(f, 'utf8')).unreadable]).filter(([, n]) => n !== 0);
  assert.deepEqual(unread, [], 'every workflow\'s checkout is a block step the persist-credentials test reads');
  assert.equal(checkoutScan('steps:\n  - {uses: actions/checkout@abc, with: {persist-credentials: true}}\n').unreadable, 1, 'flow style');
  assert.equal(checkoutScan('steps:\n  - uses: "actions/checkout@abc"\n').unreadable, 1, 'quoted');
  assert.equal(checkoutScan('steps:\n  # - uses: actions/checkout@abc\n  - uses: actions/checkout@abc\n').unreadable, 0, 'a comment is not a step, a block step is read');
  assert.equal(checkoutScan('steps:\n  - name: x\n    uses: actions/checkout@abc\n').unreadable, 0, 'the key under a named step is read');
});

// 21a item 1 (proposal (b)): the private-working gate workflow must still RUN the gate and its test file. The template's two steps are guarded by hashFiles (a bare "Use this template" click
// stays green until the room's own gate lands), so the guard is allowed; a deleted or commented-out run: line is not. Limit, stated: a line scan, a step that is present but disabled
// (if: false, continue-on-error: true, || true) is not seen.
const runLineMissing = (text, cmds) => cmds.filter((c) => !text.split(/\r?\n/).some((l) => !/^\s*#/.test(l) && /^\s*(?:- )?run:/.test(l) && l.includes(c)));
test('the private-working gate.yml keeps a non-comment run: line for the gate and for its test file; a deleted or commented-out line is caught (the Chotmeter proposal (b), 21a)', () => {
  const y = fs.readFileSync(path.join(TEMPLATES, 'private-working', '.github', 'workflows', 'gate.yml'), 'utf8');
  const CMDS = ['node --test scripts/gate.test.mjs', 'node scripts/gate.mjs'];
  assert.deepEqual(runLineMissing(y, CMDS), []);
  assert.deepEqual(runLineMissing(y.replace(/^(\s*)run: node scripts\/gate\.mjs/m, '$1# run: node scripts/gate.mjs'), CMDS), ['node scripts/gate.mjs'], 'commented out');
  assert.deepEqual(runLineMissing(y.replace(/^\s*run: node --test scripts\/gate\.test\.mjs\r?\n/m, ''), CMDS), ['node --test scripts/gate.test.mjs'], 'deleted');
  assert.deepEqual(runLineMissing(y.replace(/run: node scripts\/gate\.mjs --verbose/, 'run: echo ok'), CMDS), ['node scripts/gate.mjs'], 'a run that no longer names it');
});

test('dependabot-auto-merge (template and this repo\'s copy): the PR URL reaches gh through env PR_URL, never interpolated into run: (RED before UMB-216 (c))', () => {
  for (const f of [path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'dependabot-auto-merge.yml'), path.join(OWN_WF, 'dependabot-auto-merge.yml')]) {
    const y = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(y, /run:[^\n]*\$\{\{ github\.event\.pull_request\.html_url \}\}/, `${rel(f)}: a context inside run: is the script-injection shape`);
    assert.match(y, /PR_URL: \$\{\{ github\.event\.pull_request\.html_url \}\}/, `${rel(f)}: PR_URL env`);
    assert.match(y, /gh pr merge --squash --auto "\$PR_URL"/, `${rel(f)}: the merge reads the env var`);
  }
});

// UMB-256: the structure is byte-identical; each copy's action pins stay its own Dependabot's (dependabot.yml scans / only, so a bump
// reaches the live file and never the template, and the byte-for-byte form turned `verify` red on every bump). The pin normaliser is
// shared with skeleton-check and the overlay compare (scripts/lib/pin-normalize.mjs, held by pin-normalize.test.mjs).
// The CoalBoard head's courier: a room's dependabot.yml said "Human still merges" while dependabot-auto-merge.yml merges patch and minor bumps once the checks pass. The canon's two texts say what the workflow does (the old text is what
// the rooms still carry until their next re-copy); this pins them so the old sentence cannot come back.
// The SkillEvaluator pin is a uses: commit and an image digest that move together; the bot reaches only the first. The comment in a carried file reads true in the repository that holds the copy.
test('the template dependabot.yml leaves the SkillEvaluator pin to the repository and speaks of no skeleton, a thing a copy does not hold -- RED before UMB4-253', () => {
  const t = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'dependabot.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(t, /^    ignore:\n      - dependency-name: "NVIDIA\/SkillEvaluator\/\.github\/workflows\/evaluate-skills\.yml"$/m);
  assert.doesNotMatch(t, /skeleton/i);
});

test('dependabot.yml (the template and this repo\'s own copy) says what dependabot-auto-merge.yml does: a patch or minor pull request merges itself once the checks pass, and a major one waits for a human -- the old "Human still merges" is refused', () => {
  const OLD_TEXT = '# a "participating" event, delivered at any watch level). Human still merges.';
  assert.match(OLD_TEXT, /human still merges/i, 'the pin is not vacuous: it refuses the old text');
  for (const f of ['.github/dependabot.yml', 'templates/published-code/.github/dependabot.yml']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(t, /human still merges/i, f);
    assert.match(t, /merges itself once the required checks pass \(dependabot-auto-merge\.yml\)/, f + ': says what the workflow does');
    assert.match(t, /major bump[^\n]*waits for a human|waits for a human/, f + ': a major bump waits');
  }
});

test('this repo carries the template scorecard.yml with every action pin normalised: same structure, each copy keeps its own pins (RED before UMB-216 (b), pin-normalised since UMB-256)', () => {
  const own = path.join(OWN_WF, 'scorecard.yml');
  assert.ok(fs.existsSync(own), '.github/workflows/scorecard.yml is missing');
  const template = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'scorecard.yml'), 'utf8');
  assert.equal(normalizePins(fs.readFileSync(own, 'utf8')), normalizePins(template));
  assert.ok(pinsOf(template).length >= 2, 'the normaliser sees the template pins (not vacuous)');
});

test('update-readme.yml: an empty top-level permissions block, the write declared at the job only (RED before UMB-216 (b))', () => {
  const ls = lines(path.join(OWN_WF, 'update-readme.yml'));
  assert.ok(ls.includes('permissions: {}'), 'top-level permissions: {}');
  assert.ok(ls.includes('      contents: write   # least-privilege: granted at the JOB, not the whole workflow'), 'the job-level write stays');
  assert.doesNotMatch(ls.join('\n'), /no app installed on the org/, 'the false "no app installed" comment is gone');
});

// ---- AR-46: the canon .coderabbit.yaml (measured trial) --------------------------------------------
// The lint job is a GATE (no continue-on-error since the canon of 2026-12-01) and the workflow file is in its own `paths`, so the commit that changes it runs it. The umbrella auditor's 01l 1.a: nothing pinned either rail, and two
// mutants (the path line gone from the org copy only; the comment no longer saying the job blocks) kept every suite green. The org copy and the template are twins.
test('markdownlint.yml is a gate: the org copy and the template are byte-equal, each trigger lists the workflow file under its paths, no continue-on-error stands in the code, and the comment says the job blocks -- RED before 12-02a (01l 1.a)', () => {
  const own = fs.readFileSync(path.join(OWN_WF, 'markdownlint.yml'), 'utf8').replace(/\r\n/g, '\n');
  const tpl = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'markdownlint.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(own, tpl, 'the org copy and the template are one file');
  for (const ev of ['push', 'pull_request']) {
    const block = new RegExp(`^ {2}${ev}:\\n((?: {4}.*\\n)+)`, 'm').exec(tpl);
    assert.ok(block, `${ev} has a block`);
    const paths = /^ {4}paths:\n((?: {6}- .*\n)+)/m.exec(block[1]);
    assert.ok(paths, `${ev} has a paths list`);
    assert.ok(paths[1].split('\n').includes("      - '.github/workflows/markdownlint.yml'"), `${ev} lists the workflow file itself`);
    // a nested configuration file (the template's own .markdownlint.json) applies to the markdown beside it, so a change to it starts the gate too (CodeRabbit on #287, answered 12-02a)
    for (const cfg of ["'.markdownlint.json'", "'.markdownlint-cli2.jsonc'", "'**/.markdownlint.json'", "'**/.markdownlint-cli2.jsonc'"]) assert.ok(paths[1].split('\n').includes(`      - ${cfg}`), `${ev} lists ${cfg}`);
  }
  // the pattern file says what the workflow does: it filters both triggers by path, so no ruleset may require it (the old sentence said it carried no filter "by design")
  const pat = fs.readFileSync(path.join(ROOT, 'SKILL-REPO-PATTERN.md'), 'utf8');
  assert.doesNotMatch(pat, /`markdownlint\.yml` carries none by design/, 'the pattern file no longer claims markdownlint.yml has no path filter');
  assert.match(pat, /`markdownlint\.yml` filters both triggers by path[^.]*so no ruleset may require it/, 'it says the filter, and the consequence');
  assert.doesNotMatch(tpl.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'), /continue-on-error/, 'the job blocks');
  assert.match(tpl, /# This job BLOCKS \(no continue-on-error since the canon of 2026-12-01\)/, 'the comment says so where the switch stood');
});

// No YAML parser is available without an npm install (Phoenix #2), so the file is read with a dumb line
// check, and the check says what it is: it proves the SHAPE the owner signed, not that the vendor's
// schema accepts it (that is read back with "@coderabbitai configuration" on the first review).
// The shape: profile assertive; path_instructions that each name the rule they restate; nothing that
// is a preference (no tone_instructions -- keep-the-inspector-fresh); the .github repo's own copy is
// the template's, byte for byte, but for the scanner block: this repository writes those files, every other one copies them.
const CR_TEMPLATE = path.join(TEMPLATES, 'published-code', '.coderabbit.yaml');
const CR_OWN = path.join(ROOT, '.coderabbit.yaml');
const crLines = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split('\n');

const CR_SCANNER = '    - path: "scripts/{lib/secret-scan.mjs,secret-scan.test.mjs,secret-scan-[2-9].test.mjs,secret-gate.mjs,secret-gate.test.mjs,secret-gate-[2-9].test.mjs}"';
test('.coderabbit.yaml: the .github repo own copy is the template byte for byte, but for the scanner block', () => {
  const [a, b] = [CR_TEMPLATE, CR_OWN].map((p) => { const text = crLines(p).join('\n'); const block = crBlock(crLines(p), CR_SCANNER); assert.equal(text.split(block).length, 2, p); return text.replace(block, () => ''); });
  assert.equal(a, b);
});

test('.coderabbit.yaml: the signed shape -- assertive, inheritance, the knowledge_base posture, five traced path_instructions, no tone_instructions', () => {
  const lines = crLines(CR_TEMPLATE);
  const code = lines.filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  assert.ok(!lines.some((l) => l.includes('\t')), 'no tab characters (YAML forbids them for indentation)');
  assert.equal(code.filter((l) => /^\S/.test(l)).map((l) => l.split(':')[0]).join(','), 'inheritance,knowledge_base,reviews', 'top-level keys');
  assert.ok(lines.includes('inheritance: true'), 'without it the file REPLACES the org settings (vendor: disabled by default)');
  assert.ok(lines.includes('  profile: assertive'));
  assert.ok(!lines.some((l) => /tone_instructions/.test(l) && !l.trim().startsWith('#')), 'a preference, never a contract');
  const paths = lines.map((l, i) => ({ l, i })).filter((x) => /^ {4}- path: /.test(x.l));
  assert.deepEqual(paths.map((x) => x.l.trim()), [
    '- path: "hooks/**"', '- path: "scripts/**"', '- path: "{README,SECURITY,CONTRIBUTING}.md"', '- path: ".github/workflows/**"',
    '- path: "scripts/{lib/secret-scan.mjs,secret-scan.test.mjs,secret-scan-[2-9].test.mjs,secret-gate.mjs,secret-gate.test.mjs,secret-gate-[2-9].test.mjs}"',
  ]);
  for (const x of paths) {
    assert.match(lines[x.i - 1], /^ {4}# Restates /, 'the line above ' + x.l.trim() + ' must name the rule it restates');
    assert.equal(lines[x.i + 1], '      instructions: |', 'literal block for ' + x.l.trim());
    assert.match(lines[x.i + 2], /^ {8}\S/, 'a non-empty instruction body for ' + x.l.trim());
  }
  const bodyLines = code.filter((l) => /^ {8}\S/.test(l));
  assert.ok(!bodyLines.some((l) => /\b(style|structure|tone|nits?)\b/i.test(l)), 'no taste in any block: ' + bodyLines.filter((l) => /\b(style|structure|tone|nits?)\b/i.test(l)).join(' | '));
  assert.ok(code.every((l) => (l.match(/^ */)[0].length % 2) === 0), 'indentation is a multiple of two');
});

// BB-82 (owner 2026-10-08): the teaching posture in every repo kind's .coderabbit.yaml. The published-code canon is the source; the article kind is derived from it
// (the hooks and scripts blocks dropped; the doc, workflow and parity-held scanner blocks and the knowledge_base block kept, because the article scaffold carries the
// scanner and gate copies); the private-working kind keeps the knowledge base off. Each of the four files states the owner's law in its header.
const CR_PRIVATE = path.join(TEMPLATES, 'private-working', '.coderabbit.yaml');
const CR_ARTICLE = path.join(TEMPLATES, 'article', '.coderabbit.yaml');
const CR_CODE = (p) => crLines(p).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
const OWNER_LAW = 'ถ้าจะสอน CodeRabbit อย่าสอนให้เข้าพวก เพราะตัวตรวจจับ จะไม่เป็นตัวตรวจจับอีกต่อไป';
// One path_instructions block: its "# Restates" comment line through the line before the next block's comment (or the end).
function crBlock(lines, pathLine) {
  const at = lines.indexOf(pathLine);
  assert.ok(at > 0, 'the block exists: ' + pathLine);
  let end = at + 1;
  while (end < lines.length && !/^ {4}# Restates /.test(lines[end])) end++;
  return lines.slice(at - 1, end).join('\n').trimEnd();
}

test('.coderabbit.yaml, every kind: the owner\'s law on teaching is stated in the header comment, verbatim -- RED before BB-82', () => {
  for (const p of [CR_TEMPLATE, CR_OWN, CR_PRIVATE, CR_ARTICLE]) {
    assert.ok(fs.existsSync(p), 'missing ' + p);
    const header = crLines(p).filter((l) => l.startsWith('#')).join('\n');
    assert.ok(header.includes(OWNER_LAW), p + ' carries the law');
  }
});

test('.coderabbit.yaml knowledge_base: the public kinds keep Learnings repository-local behind the maximum approval delay and never flip the data switch; the private kind opts out -- RED before BB-82', () => {
  for (const p of [CR_TEMPLATE, CR_ARTICLE]) {
    const c = CR_CODE(p);
    const at = c.indexOf('knowledge_base:');
    assert.ok(at >= 0, p + ' has the block');
    assert.deepEqual(c.slice(at, at + 4), ['knowledge_base:', '  learnings:', '    scope: local', '    approval_delay: 30']);
    assert.ok(!c.some((l) => /opt_out/.test(l)), p + ': the switch is the owner\'s dashboard click, a repository file never flips it');
  }
  assert.deepEqual(CR_CODE(CR_PRIVATE), ['inheritance: true', 'knowledge_base:', '  opt_out: true', '  code_guidelines:', '    enabled: false']);
});

// UMB3-066 (2), the owner's "ทำ 2 ข้อ" of 2026-10-21: the code guidelines are off in every kind (the product under review must not become the reviewer's own rule, the owner's law of
// 2026-10-08) and the key sits INSIDE the one knowledge_base block, never a second top-level key. The block is byte-equal across the canon, the article kind and this repo's own file.
test('.coderabbit.yaml, every kind: knowledge_base.code_guidelines.enabled is false inside the one knowledge_base block, and the block is byte-equal across the kinds -- RED before UMB3-066 (2)', () => {
  const block = (ls) => { const at = ls.indexOf('  code_guidelines:'); assert.ok(at > 0); return ls.slice(at, ls.indexOf('    enabled: false', at) + 1).join('\n'); };
  const canon = block(crLines(CR_TEMPLATE));
  for (const p of [CR_TEMPLATE, CR_OWN, CR_ARTICLE, CR_PRIVATE]) {
    const ls = crLines(p);
    const c = CR_CODE(p);
    assert.equal(c.filter((l) => /^knowledge_base:/.test(l)).length, 1, p + ': one knowledge_base key');
    const at = c.indexOf('  code_guidelines:');
    assert.ok(at > c.indexOf('knowledge_base:'), p + ': nested under knowledge_base');
    assert.equal(c[at + 1], '    enabled: false', p);
    assert.equal(c.filter((l) => /^\S/.test(l) && l.split(':')[0] !== 'inheritance' && l.split(':')[0] !== 'knowledge_base' && l.split(':')[0] !== 'reviews').length, 0, p + ': no stray top-level key');
    assert.equal(block(ls), canon, p + ': the block is the canon\'s');
  }
});

// The comment above `enabled: false` says what the vendor's page says on the day it was read (read 2026-12-02): an Agent Skill is read by default only from the six agent skill folders at the root, and a plain skills/<name>/SKILL.md only when an
// AGENTS.md links it or filePatterns names it. The comment once said a plain skills/<name>/ was read since 2026-10-05, which the page does not say (a head's courier).
test('.coderabbit.yaml, every kind: the comment on code_guidelines states the vendor\'s reading of 2026-12-02 and no longer says a plain skills/<name>/SKILL.md is read by default -- RED before 12-02a (e)', () => {
  for (const p of [CR_TEMPLATE, CR_OWN, CR_ARTICLE, CR_PRIVATE]) {
    const text = crLines(p).join('\n');
    assert.doesNotMatch(text, /since 2026-10-05 CodeRabbit reads a SKILL\.md at skills\/<name>\//, p + ': the claim the page does not make');
    assert.match(text, /read 2026-12-02/, p + ': dated');
    assert.match(text, /a plain skills\/<name>\/SKILL\.md is not, until an AGENTS\.md links[\s\S]{0,40}it or filePatterns names it/, p + ': the plain folder is not read by itself');
    for (const dir of ['.agents', '.claude', '.codex', '.cursor', '.gemini', '.github']) assert.ok(text.includes(dir), p + ': names ' + dir);
  }
});

test('.coderabbit.yaml article kind: derived from the canon -- no hooks block, the scripts block with its one named path divergence, the doc, workflow and scanner blocks byte-equal to the canon\'s, the same knowledge_base block -- RED before BB-82', () => {
  const canon = crLines(CR_TEMPLATE);
  const art = crLines(CR_ARTICLE);
  assert.equal(CR_CODE(CR_ARTICLE).filter((l) => /^\S/.test(l)).map((l) => l.split(':')[0]).join(','), 'inheritance,knowledge_base,reviews');
  assert.ok(art.includes('inheritance: true') && art.includes('  profile: assertive'));
  const paths = art.filter((l) => /^ {4}- path: /.test(l)).map((l) => l.trim());
  assert.deepEqual(paths, [
    '- path: "{scripts,tools}/**"', '- path: "{README,SECURITY,CONTRIBUTING}.md"', '- path: ".github/workflows/**"',
    '- path: "scripts/{lib/secret-scan.mjs,secret-scan.test.mjs,secret-scan-[2-9].test.mjs,secret-gate.mjs,secret-gate.test.mjs,secret-gate-[2-9].test.mjs}"',
  ]);
  for (const p of paths) {
    const line = '    ' + p;
    // the one named divergence: the article scripts block is the canon's scripts/** block with the path widened to {scripts,tools}/** (Sprite keeps its checkers in tools/)
    const canonLine = p === '- path: "{scripts,tools}/**"' ? '    - path: "scripts/**"' : line;
    let want = crBlock(canon, canonLine).replace(canonLine, line);
    if (p === '- path: "{scripts,tools}/**"') {
      // the second named divergence (2026-12-01h, the Articles head's finding): the zero-dependency bullet names the one exception the article's own check workflow makes (npx prettier@3), so the
      // instruction is not contradicted by the workflow beside it. It is the canon's bullet with that one sentence after it, and nothing else.
      const zero = '        - Node built-in modules only: no npm install, no dependency declared in a manifest.';
      assert.ok(want.includes(zero + '\n'), 'the canon bullet is where the divergence is applied');
      want = want.replace(zero + '\n', zero + ' The one named exception is the corpus checker (tools/check.mjs), which may call npx prettier@3 on demand, as the check workflow says; that is not a declared dependency.\n');
    }
    assert.equal(crBlock(art, line), want, 'the block is the canon\'s, never retyped: ' + p);
  }
  const kb = (ls) => ls.slice(ls.indexOf('knowledge_base:'), ls.indexOf('knowledge_base:') + 4).join('\n');
  assert.equal(kb(art), kb(canon));
});

test('.coderabbit.yaml scanner block: it restates the parity contract (the fix lands at the canon\'s source) and never lowers a finding -- a contract, not a suppression -- RED before BB-82', () => {
  for (const p of [CR_TEMPLATE, CR_OWN, CR_ARTICLE]) {
    const text = crBlock(crLines(p), CR_SCANNER);
    assert.match(text, /report every finding at its severity/);
    if (p === CR_OWN) { // here the files are the reference, and the text says so
      assert.match(text, /they are written and changed in this repository/);
      assert.match(text, /a pull request that moves one and not the others is a defect/);
      assert.doesNotMatch(text, /arrives here/);
    } else {
      assert.match(text, /^ {4}# Restates the scanner canon's parity contract/m);
      assert.match(text, /the fix is made at the canon's source and arrives here by blob id at the next sync/);
      assert.match(text, /Never lower a severity, drop a finding or accept a local patch because the file is a copy/);
    }
    assert.ok(!/\b(ignore|suppress|stay quiet|do not report|no finding)\b/i.test(text.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')), 'no instruction to stay quiet');
  }
});

test('.coderabbit.yaml, every kind: no string value holds a double quote or a backslash (the settings editor mangles both) -- RED before BB-82', () => {
  for (const p of [CR_TEMPLATE, CR_OWN, CR_PRIVATE, CR_ARTICLE]) {
    for (const l of CR_CODE(p)) {
      // A path value is a quoted scalar: only its inside counts, the delimiters are YAML's own.
      const value = l.replace(/^( *- path: )"(.*)"$/, '$1$2');
      assert.ok(!/["\\]/.test(value), p + ': ' + l.trim());
    }
  }
});

// UMB-182: the five Coal* rooms that ship no claude.ai ZIPs get a bare tag-push create-release.yml beside the
// overlay's claude-ai-zips.yml. Both are the SOLE Release creator in their room, so the derive / create / re-read
// steps must stay the same lines in both files (one flock, one color), and neither may drop the UMB-182 parts.
const OVERLAY_WF = path.join(TEMPLATES, 'overlay-coal-skill', '.github', 'workflows');
const wfLines = (name) => fs.readFileSync(path.join(OVERLAY_WF, name), 'utf8').split(/\r?\n/);
// One step, from its `- name:` line up to the next `- name:`/`- uses:` line or a comment at step indent.
function stepBlock(lines, name) {
  const start = lines.indexOf(`      - name: ${name}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^ {6}(- |# )/.test(lines[end])) end++;
  return lines.slice(start, end).join('\n').trimEnd();
}
const SHARED_STEPS = [
  'Ensure the GitHub Release exists, with the derived canon title + body',
  'Publish the Release last (after its re-read and any assets), and re-read that it is no longer a draft',
  'Read the previous stable tag and the current Latest release',
  'Derive the canon Release title + body from CHANGELOG.md',
  'Verify the published Release matches the derived title + body (byte-exact re-read)',
];

test('create-release.yml exists in the overlay and carries every UMB-182 part -- RED before UMB-182', () => {
  assert.ok(fs.existsSync(path.join(OVERLAY_WF, 'create-release.yml')), 'templates/overlay-coal-skill/.github/workflows/create-release.yml is missing');
  const text = wfLines('create-release.yml').join('\n');
  assert.match(text, /^ {6}- 'v\*'$/m, 'tag-push trigger');
  assert.match(text, /^ {2}cancel-in-progress: false$/m, 'a job that writes a Release is never cancelled');
  assert.match(text, /^ {10}fetch-depth: 0 /m, 'the walk over the tags needs the full history for the heading-continuity check (C-2)');
  assert.ok(text.includes("--decorate-refs='refs/tags/*' --format=%D"), 'the previous tag is the previous STABLE tag of the line, found by one walk over the reachable tags (UMB3-193 round 2), never a glob');
  assert.match(text, /releases\/latest/, 'the current Latest is read before create (default-Latest)');
  const code = wfLines('create-release.yml').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /\bzip\b|gh release upload|SHA256SUMS/, 'no packaging, no assets in the bare workflow');
});

test('both overlay workflows pass --latest and --prerelease where the Release is finalized, and share the read / derive / re-read steps line for line', () => {
  const a = wfLines('create-release.yml');
  const b = wfLines('claude-ai-zips.yml');
  // both files: nothing before the publish step passes --latest: the Release it writes may be a draft (UMB-182 D2: create-release.yml drafts too).
  assert.equal(a.filter((l) => l.includes('--latest="$(cat release-latest.txt)"')).length, 1, 'create-release.yml: --latest on the publish step alone');
  assert.equal(b.filter((l) => l.includes('--latest="$(cat release-latest.txt)"')).length, 1, 'claude-ai-zips.yml: --latest on the publish step alone');
  for (const [name, lines] of [['create-release.yml', a], ['claude-ai-zips.yml', b]]) {
    assert.ok(lines.some((l) => /^ {10}fetch-depth: 0 /.test(l)), `${name}: fetch-depth 0`);
    // the re-point step edits the OLD tag's Release (draft, move its tag) and publishes nothing, so it carries no --prerelease
    assert.ok(lines.filter((l) => /gh release (create|edit) /.test(l) && !l.includes('"${OLD_TAG}"')).every((l) => l.includes('--prerelease="$(cat release-prerelease.txt)"')), `${name}: --prerelease on every create/edit`);
  }
  for (const step of SHARED_STEPS) {
    const sa = stepBlock(a, step);
    assert.ok(sa, `create-release.yml has no step "${step}"`);
    assert.equal(stepBlock(b, step), sa, `step "${step}" differs between create-release.yml and claude-ai-zips.yml`);
  }
  // the create step differs by exactly the draft flag and the --latest it cannot carry
  const createLine = (lines) => lines.find((l) => l.includes('gh release create'));
  const norm = (l) => l.replace(' --draft', '').replace(' --latest="$(cat release-latest.txt)"', '').trim();
  assert.equal(norm(createLine(b)), norm(createLine(a)), 'the create command is the same apart from --draft and --latest');
});

// UMB-182 posting path for a tag that already exists (a workflow_dispatch run from the DEFAULT BRANCH with a `tag`
// input and a `launch_form` flag), in BOTH canon workflows. The input is untrusted text; these tests hold the shape.
const stepBySubstr = (lines, sub) => {
  const start = lines.findIndex((l) => /^ {6}- name: /.test(l) && l.includes(sub));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !/^ {6}(- |# )/.test(lines[end])) end++;
  return lines.slice(start, end);
};
const runBody = (stepLines) => {
  const i = stepLines.findIndex((l) => /^ {8}run: \|$/.test(l));
  assert.ok(i >= 0, 'the step has a run: | block');
  return stepLines.slice(i + 1).map((l) => l.replace(/^ {10}/, '')).join('\n');
};
const GATE_NAME = 'Resolve the tag this run posts';
const BOTH = ['create-release.yml', 'claude-ai-zips.yml'];

test('both canon workflows take a dispatch `tag` input (required string) and a `launch_form` boolean (default false) -- RED before the posting path', () => {
  for (const name of BOTH) {
    const t = wfLines(name).join('\n');
    assert.match(t, /^ {2}workflow_dispatch:\n {4}inputs:\n {6}tag:\n(?: {8}.*\n)*? {8}required: true\n {8}type: string\n {6}launch_form:\n(?: {8}.*\n)*? {8}required: false\n {8}type: boolean\n {8}default: false\n/m, `${name}: dispatch inputs`);
    assert.match(t, /^ {2}group: [a-z-]+-\$\{\{ inputs\.tag \|\| github\.ref_name \}\}$/m, `${name}: the concurrency group is keyed on the tag the run posts`);
  }
});

test('the dispatch inputs reach the shell through env ONLY, never interpolated into a run: line (the input is untrusted text)', () => {
  for (const name of BOTH) {
    const lines = wfLines(name).filter((l) => !l.trim().startsWith('#'));
    const using = lines.filter((l) => /\$\{\{\s*(github\.event\.)?inputs\./.test(l));
    assert.ok(using.length >= 3, `${name}: found ${using.length} expression lines`);
    for (const l of using) {
      assert.ok(/^ {10}INPUT_(TAG|LAUNCH): \$\{\{ inputs\.(tag|launch_form) \}\}$/.test(l) || /^ {2}group: .*\$\{\{ inputs\.tag \|\| github\.ref_name \}\}$/.test(l), `${name}: an input is used outside env and the concurrency key: ${l.trim()}`);
    }
    assert.ok(!lines.some((l) => /github\.event\.inputs|github\.head_ref/.test(l)), `${name}: no other untrusted context`);
  }
});

test('the posting-path gate step is the same lines in both workflows, runs only from the default branch, and refuses anything but a real tag', () => {
  const a = stepBySubstr(wfLines('create-release.yml'), GATE_NAME);
  const b = stepBySubstr(wfLines('claude-ai-zips.yml'), GATE_NAME);
  assert.ok(a && b, 'the gate step exists in both');
  assert.equal(a.join('\n'), b.join('\n'));
  const body = runBody(a);
  assert.match(body, /\[\[ "\$\{REF_TYPE\}" != "branch" \|\| "\$\{REF_NAME\}" != "\$\{DEFAULT_BRANCH\}" \]\]/, 'a dispatch off the default branch is refused');
  assert.ok(body.includes('^v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$'), 'the strict tag pattern');
  assert.ok(body.includes('git/matching-refs/tags/${tag}') && body.includes('grep -Fxq -- "refs/tags/${tag}"'), 'the tag must exist in the repository, compared by exact ref name (a prefix match is not a tag)');
  assert.ok(!body.includes('git/ref/tags/'), 'git/ref/tags answers 200 for a mere prefix, so it is never the existence check');
  assert.ok(body.includes('launch_form'), 'a pre-release tag needs the launch form flag');
  assert.ok(body.includes("releases?per_page=100") && body.includes("--jq '.[].tag_name'"), 'the launch form reads every Release tag (drafts included, paginated), not a count');
  assert.ok(body.includes('compare/${old}...${tag}') && body.includes('!= "ahead"'), 'a re-point needs the compare API to call the new tag ahead of the old');
});

test('both workflows check out the canon scripts and the tag separately, and derive from the TAG tree with the canon scripts (a back-filled tag may predate the scripts)', () => {
  for (const name of BOTH) {
    const t = wfLines(name).join('\n');
    assert.match(t, /^ {10}path: canon$/m, `${name}: canon checkout`);
    assert.match(t, /^ {10}ref: refs\/tags\/\$\{\{ steps\.gate\.outputs\.tag \}\}$/m, `${name}: the tag checkout`);
    assert.match(t, /^ {10}path: tag-src$/m, `${name}: tag-src path`);
    assert.ok(t.includes('run: node ../canon/scripts/release-notes.mjs'), `${name}: derive with the canon script`);
    assert.ok(t.includes('node ../canon/scripts/verify-release-shape.mjs'), `${name}: re-read with the canon script`);
  }
});

test('claude-ai-zips.yml publishes in the right order: draft create, re-read, assets attached, THEN published (CWK-119); zip/cd/sha256sum carry -- guards', () => {
  const lines = wfLines('claude-ai-zips.yml');
  const t = lines.join('\n');
  const idx = (re) => lines.findIndex((l) => re.test(l));
  const create = idx(/gh release create .* --draft /);
  const reread = idx(/gh release view .*--json name,body/);
  const upload = idx(/gh release upload /);
  const publish = idx(/gh release edit .* --draft=false /);
  assert.ok(create > 0 && reread > create && upload > reread && publish > upload, `order: create ${create}, re-read ${reread}, upload ${upload}, publish ${publish}`);
  assert.ok(lines.filter((l) => l.includes('gh release create')).every((l) => !l.includes('--latest')), 'a draft create never passes --latest (a draft cannot be Latest)');
  assert.ok(publish > 0 && lines[publish].includes('--latest="$(cat release-latest.txt)"') && lines[publish].includes('--prerelease="$(cat release-prerelease.txt)"'), 'the publish step applies Latest and prerelease');
  assert.ok(t.includes('"cd -- dist-claude-ai"'.slice(1, -1)) && t.includes('find "${name}" -type f | LC_ALL=C sort | zip -X -D -@ "${name}.zip"') && t.includes('sha256sum -- *.zip'), '-- guards on cd and sha256sum; the skill FOLDER is zipped from its parent (UMB-333; 09g: as a sorted list of the folder\'s files)');
  assert.ok(!/zip -r --/.test(t), 'zip refuses "--" before the archive name (zip error: can\'t use -- before archive name, measured on the runner 2026-10-02): a leading-dash name is refused by a name check instead');
  assert.ok(t.includes('^[A-Za-z0-9][A-Za-z0-9._-]*$'), 'the staged directory name is checked before it reaches zip as an argument');
  assert.ok(t.includes('isDraft') && t.includes('is still a draft after the publish step'), 'the run re-reads that the Release is no longer a draft');
});

// UMB-182 D2 (auditor F-2): common/git-workflow.md's MUST -- a release workflow creates the Release as a DRAFT and publishes last --
// holds on the no-asset file too, so a body the API mangled is never public between the create and the failed re-read.
test('create-release.yml publishes in the right order: draft create, byte re-read, THEN published and re-read as no longer a draft', () => {
  const lines = wfLines('create-release.yml');
  const idx = (re) => lines.findIndex((l) => re.test(l));
  const create = idx(/gh release create .* --draft /);
  const reread = idx(/gh release view .*--json name,body/);
  const publish = idx(/gh release edit .* --draft=false /);
  assert.ok(create > 0 && reread > create && publish > reread, `order: create ${create}, re-read ${reread}, publish ${publish}`);
  assert.ok(lines.filter((l) => l.includes('gh release create')).every((l) => !l.includes('--latest')), 'a draft create never passes --latest (a draft cannot be Latest)');
  assert.ok(lines[publish].includes('--latest="$(cat release-latest.txt)"') && lines[publish].includes('--prerelease="$(cat release-prerelease.txt)"'), 'the publish step applies Latest and prerelease');
  const t = lines.join('\n');
  assert.ok(t.includes('isDraft') && t.includes('is still a draft after the publish step'), 'the run re-reads that the Release is no longer a draft');
});

test('claude-ai-zips.yml: a back-filled tag older than the packaging scripts gets a Release WITHOUT ZIPs, said out loud; a pushed tag without them fails', () => {
  const lines = wfLines('claude-ai-zips.yml');
  const step = stepBySubstr(lines, 'Check the tag carries its own packaging scripts');
  assert.ok(step, 'the packaging-scripts check exists');
  const s = step.join('\n');
  assert.ok(s.includes('predates the packaging scripts') && s.includes('WITHOUT ZIP assets'), 'the notice');
  assert.ok(s.includes('EVENT') && s.includes('"push"') && s.includes('exit 1'), 'a push without the scripts is an error');
  for (const n of ['Verify plugin/ dist is current', 'Stage trimmed-description', 'Zip each staged skill', 'Check each ZIP holds its skill folder', 'Generate SHA256SUMS', 'Attach ZIPs']) {
    const st = stepBySubstr(lines, n);
    assert.ok(st && st.some((l) => l.includes("steps.pkg.outputs.package == 'true'")), `${n}: gated on the packaging check`);
  }
});

// Behaviour, not text: the gate step's own bash, run against a stub `gh`, for every case the path must get right.
const bashProbe = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 20000 });
const HAS_BASH = bashProbe.status === 0 && bashProbe.stdout.trim() === 'ok';
const GH_STUB = [
  'gh() {',
  '  case "$*" in',
  '    *git/ref/tags/*) a="$*"; name="${a##*git/ref/tags/}"; name="${name%% *}"; for t in ${FAKE_TAGS-v2.6.0 v1.0.0 v0.1.0-beta.1}; do [[ "$t" == "$name"* ]] && return 0; done; return 1 ;;', // GitHub: 200 on a prefix match
  // the kind read (UMB3-193 round 4): "<ref> <object type> <object sha>" per tag the name starts; type "tag" is annotated, "commit" is lightweight (FAKE_LIGHT names the lightweight ones)
  '    *git/matching-refs/tags/*"object.type"*) [[ "${FAKE_KIND_FAIL:-no}" == "yes" ]] && return 1; a="$*"; name="${a##*git/matching-refs/tags/}"; name="${name%% *}"; for t in ${FAKE_TAGS-v2.6.0 v1.0.0 v0.1.0-beta.1}; do [[ "$t" == "$name"* ]] || continue; k=tag; for l in ${FAKE_LIGHT-}; do [[ "$l" == "$t" ]] && k=commit; done; echo "refs/tags/$t $k 0123456789abcdef0123456789abcdef01234567"; done; return 0 ;;',
  '    *git/tags/*) [[ "${FAKE_SIG_FAIL:-no}" == "yes" ]] && return 1; echo "${FAKE_SIG-true valid}"; return 0 ;;', // the tag object\'s verification: "<verified> <reason>"
  '    *git/matching-refs/tags/*) [[ "${FAKE_API_FAIL:-no}" == "yes" ]] && return 1; a="$*"; name="${a##*git/matching-refs/tags/}"; name="${name%% *}"; for t in ${FAKE_TAGS-v2.6.0 v1.0.0 v0.1.0-beta.1}; do [[ "$t" == "$name"* ]] && echo "refs/tags/$t"; done; return 0 ;;',
  '    *"releases?per_page=100"*) [[ "${FAKE_LIST_FAIL:-no}" == "yes" ]] && return 1; for t in ${FAKE_RELEASES-}; do echo "$t"; done; return 0 ;;', // the tag names of the repository\'s Releases, drafts included
  '    *compare/*) echo "${FAKE_COMPARE-ahead}"; return 0 ;;', // the compare API\'s status of NEW against OLD
  '    *) echo "unexpected gh call: $*" >&2; return 99 ;;',
  '  esac',
  '}',
].join('\n');
function runGate(env, body = runBody(stepBySubstr(wfLines('create-release.yml'), GATE_NAME))) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-run-'));
  MADE.push(dir);
  const outFile = path.join(dir, 'output.txt');
  fs.writeFileSync(outFile, '');
  // The script goes to bash as a FILE, not as `-c <text>`: the gate step passed Git Bash's 8,186-character limit on one argument (AGENTS.md, Hard-won lessons), and a cut
  // argument reads as "unexpected end of file" on a line that is innocent. The runner executes the same text from a file as well.
  const scriptFile = path.join(dir, 'gate.sh');
  fs.writeFileSync(scriptFile, `${GH_STUB}\n${body}\n`);
  const r = spawnSync('bash', [scriptFile], {
    encoding: 'utf8', timeout: 30000, cwd: dir,
    // the sandbox is here, once, so every call has it: the child's home, config and temp folders are its own scratch folder, never the developer's
    env: sandboxEnv(dir, { GITHUB_OUTPUT: outFile, GITHUB_REPOSITORY: 'TheColliery/Example', DEFAULT_BRANCH: 'main', EVENT: 'workflow_dispatch', REF_TYPE: 'branch', REF_NAME: 'main', INPUT_TAG: '', INPUT_LAUNCH: 'false', ...env }),
  });
  const out = fs.readFileSync(outFile, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out, err: r.stderr + r.stdout };
}

// CodeRabbit on #288: runGate handed the gate's bash the developer's own home and temp folders (it spread process.env and set neither). The sandbox is in the helper, so every call has it.
test('the gate step runs in a sandbox: HOME, USERPROFILE, XDG_CONFIG_HOME, TEMP, TMP and TMPDIR are its own scratch folder, whatever the parent holds -- RED before 03d', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const names = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR'];
  const probe = 'for v in ' + names.join(' ') + '; do if [[ -n "${!v-}" && "${!v}" -ef "$PWD" ]]; then echo "inside $v"; else echo "outside $v"; fi; done';
  const r = runGate({}, probe);
  assert.equal(r.code, 0, r.err);
  assert.deepStrictEqual(r.err.split('\n').filter((l) => /^(inside|outside) /.test(l)), names.map((v) => 'inside ' + v));
});

test('gate behaviour: a stable tag push posts; a pre-release tag push and a branch push do not; nothing is written to the repository', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  // a pushed tag exists in the repository, and the gate reads its kind from the API (UMB3-193 round 4), so the fake repository holds it
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.3' });
  assert.equal(r.code, 0); assert.match(r.out, /post=true\ntag=v1\.2\.3\nlaunch=false/);
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3-beta.1' });
  assert.equal(r.code, 0); assert.match(r.out, /post=false/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ EVENT: 'push', REF_TYPE: 'branch', REF_NAME: 'main' });
  assert.equal(r.code, 0); assert.match(r.out, /post=false/);
});

test('gate behaviour: a dispatch for an existing stable tag from the default branch posts that tag', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const r = runGate({ INPUT_TAG: 'v2.6.0' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v2\.6\.0\nlaunch=false/);
});

// The Kolwen head's finding (2026-12-02): SKILL-REPO-PATTERN.md said the gate ruleset is `required_status_checks` + no-force-push while SWEEP-MARKS.md said required status checks only. The text follows the machine: the gate carries
// `required_status_checks` and nothing else (a ruleset made by hand, judged by skeleton-check, never applied by new-repo.mjs), and the force-push and deletion guard is `main-guard`, whose rules the settings spec holds.
test('the standing branch-protection row says what the machine applies: the gate is required_status_checks only, main-guard is deletion + non_fast_forward with no bypass, and no release branch is claimed -- RED before 12-02b', () => {
  const spec = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'repo-settings.published-code.json'), 'utf8'));
  assert.deepStrictEqual(spec.ruleset.rules.map((r) => r.type).sort(), ['deletion', 'non_fast_forward'], 'the machine: main-guard');
  assert.deepStrictEqual(spec.ruleset.bypass_actors, [], 'the machine: no bypass');
  assert.match(spec.$gateRulesetNote, /NOT applied by new-repo\.mjs/, 'the machine: the gate is made by hand');
  const row = fs.readFileSync(path.join(ROOT, 'SKILL-REPO-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n').split('\n').find((l) => l.startsWith('- **Branch protection is a STANDING row'));
  assert.ok(row, 'the standing row');
  assert.doesNotMatch(row, /no-force-push/, 'the gate does not carry a force-push rule');
  assert.doesNotMatch(row, /any release branch/, 'no ruleset covers a release branch');
  for (const want of ['`required_status_checks` and nothing else', '`main-guard`', '`non_fast_forward` + `deletion`', 'an empty bypass list', 'never applied by `new-repo.mjs`']) assert.ok(row.includes(want), 'the row says: ' + want);
  const gate = fs.readFileSync(path.join(ROOT, 'SWEEP-MARKS.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('| Ruleset `dependabot-auto-merge-gate`'));
  assert.ok(gate && gate.includes('required_status_checks'), 'SWEEP-MARKS.md\'s gate row names the required checks');
  assert.ok(!/force-push|non_fast_forward/.test(gate.split('Kolwen')[0]), 'the canon part of the gate row (before Kolwen\'s named divergence) gives the gate no force-push rule');
});

// 2026-12-03 (main's order 03a): on the owner's signatures of the day every required check of every gate names its source, the GitHub Actions app (integration_id 15368): the org repo (card BB-713), the eight Coal* rooms (BB-721) and Kolwen
// (BB-711), read back at the API; CoalGob has the gate (card BB-709, id 28600463). Kolwen's bypass list is EMPTY on purpose (BB-711 (1)). The canon says the dated fact, and the three comments that said "all nine gates carried null as read
// on 2026-09-25" say it as history.
test('the canon states the gates\' source as a dated fact, names CoalGob among the rooms that carry the gate, and writes Kolwen\'s empty bypass as a named divergence with its card -- RED before 2026-12-03', () => {
  const marks = fs.readFileSync(path.join(ROOT, 'SWEEP-MARKS.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('| Ruleset `dependabot-auto-merge-gate`'));
  const pat = fs.readFileSync(path.join(ROOT, 'SKILL-REPO-PATTERN.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('- **Branch protection is a STANDING row'));
  assert.ok(marks && pat, 'both rows');
  for (const [name, row] of [['SWEEP-MARKS.md', marks], ['SKILL-REPO-PATTERN.md', pat]]) {
    assert.match(row, /Kolwen/, name + ': names Kolwen');
    assert.match(row, /BB-711/, name + ': the divergence carries its card');
    assert.match(row, /bypass list is EMPTY|EMPTY bypass list/i, name + ': says the bypass list is empty there');
  }
  assert.match(marks, /read at the API on 2026-12-03/i, 'SWEEP-MARKS: the source is a dated reading');
  assert.match(marks, /BB-713/, 'SWEEP-MARKS: the org repo\'s card');
  assert.match(marks, /BB-721/, 'SWEEP-MARKS: the rooms\' card');
  assert.match(marks, /CoalGob[^.]*BB-709/, 'SWEEP-MARKS: CoalGob carries the gate, by its card');
  for (const rel of ['scripts/gate-check-source.mjs', 'scripts/lib/ruleset-match.mjs', 'scripts/ruleset-match.test.mjs']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /As read on 2026-09-25 all nine gates carried|Read live the same day: all nine gates carried|The live shape on all nine gates, read 2026-09-25/, rel + ': the stale present-tense reading is gone');
    assert.match(text, /2026-12-03/, rel + ': the dated fact stands');
  }
});

// Card BB-722 (1), 2026-12-03: Kolwen's gate gained a pull_request rule. An empty bypass list alone requires no pull request (CodeRabbit on #288); it only makes the gate's rules bind the owner too.
test('both rows say what holds Kolwen\'s main: the pull_request rule and the two required checks, and name an empty bypass list for what it is -- RED before 03d', () => {
  const marks = fs.readFileSync(path.join(ROOT, 'SWEEP-MARKS.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('| Ruleset `dependabot-auto-merge-gate`'));
  const rows = fs.readFileSync(path.join(ROOT, 'SKILL-REPO-PATTERN.md'), 'utf8').split(/\r?\n/);
  const pat = rows.find((l) => l.startsWith('- **Branch protection is a STANDING row'));
  assert.ok(marks && pat, 'both rows');
  for (const [name, row] of [['SWEEP-MARKS.md', marks], ['SKILL-REPO-PATTERN.md', pat]]) {
    for (const want of ['`pull_request` rule', 'BB-722', '`all-green`', '`analyze (javascript)`', 'by itself']) assert.ok(row.includes(want), name + ': ' + want);
    assert.match(row, /by itself[^.]*requires no pull request/, name + ': the empty list alone requires none');
    assert.doesNotMatch(row, /so every change to `main` goes through a pull request and its checks|\(card BB-711 \(1\)\): no direct push/, name + ': the old claim is gone');
  }
  for (const want of ['`required_approving_review_count` 0', '`allowed_merge_methods` `merge`, `squash` and `rebase`', '`require_extra_approval_for_unattributed_changes` true']) assert.ok(marks.includes(want), 'the parameters: ' + want);
  const pair = rows.find((l) => l.startsWith('- **Two more rulesets are MUST'));
  assert.match(pair, /Kolwen's gate carries a required pull request/, 'the not-adopted list names its one exception');
  // the claim sweep of 03e: every sentence that gives the gate an admin bypass, or counts its required checks, says so truly beside Kolwen's gate
  assert.match(pair, /KEEPS its admin always-bypass on every gate but Kolwen's/, 'the always-bypass sentence names its exception');
  assert.match(pat, /admin bypass for the maintainer's own direct pushes \(one named divergence, below\)/, 'the standing row\'s first mention of the bypass');
  assert.match(marks, /\(actor_id 5, `always`\)\*\* on every gate but the one named divergence below/, 'SWEEP-MARKS: the bypass the gate row gives');
  const job = fs.readFileSync(path.join(ROOT, 'NEW-REPO-WIZARD.md'), 'utf8').split(/\r?\n/).find((l) => l.includes('`all-green` summary job**'));
  assert.ok(job, 'the wizard\'s all-green step');
  assert.doesNotMatch(job, /single required check/, 'a skill repo\'s gate requires more than one check');
  assert.match(job, /one of the checks the branch ruleset/, 'it is one of them');
});

// The CoalMine reviewer's finding 1: the gate verifies the tag as an OBJECT (annotated, signed where the room requires it) and the checkout then fetched it by its NAME, which a holder of tag-write permission can move in between.
// The gate hands the verified object id on (tagobj, its last output) and a step right after the checkout refuses a tag that names another object.
test('gate behaviour: the verified tag object is handed on as tagobj, the last output, for a push and for a dispatch -- RED before 2026-12-02 (C1)', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.3' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /\npkg=[^\n]*\ntagobj=0123456789abcdef0123456789abcdef01234567\n$/);
  r = runGate({ INPUT_TAG: 'v2.6.0' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /\ntagobj=0123456789abcdef0123456789abcdef01234567\n$/);
});

const MOVED_NAME = 'Check the tag still names the object that was verified';
test('both canon workflows check, right after the tag checkout and before anything reads the tag\'s tree, that the tag still names the object the gate verified; the id reaches the shell through env -- RED before 2026-12-02 (C1)', () => {
  for (const f of BOTH) {
    const lines = wfLines(f);
    const at = lines.findIndex((l) => l.includes('- name: ' + MOVED_NAME));
    const checkout = lines.findIndex((l) => l.includes('- name: Check out the tag being posted'));
    const node = lines.findIndex((l) => /uses: actions\/setup-node@/.test(l));
    assert.ok(checkout > 0 && at > checkout && node > at, f + ': the step sits between the tag checkout and setup-node');
    const step = stepBySubstr(lines, MOVED_NAME);
    assert.ok(step, f);
    const s = step.join('\n');
    assert.match(s, /if: steps\.gate\.outputs\.post == 'true'/, f);
    assert.match(s, /VERIFIED_OBJ: \$\{\{ steps\.gate\.outputs\.tagobj \}\}/, f + ': from the gate\'s output, by env');
    assert.doesNotMatch(runBody(step), /\$\{\{/, f + ': nothing is interpolated into the script');
  }
});

test('the moved-tag step: a tag that still names the verified object passes, a tag moved to another object fails and says so, and no verified object (a name outside the form) leaves the refusal to the derive step', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  for (const f of BOTH) {
    const body = runBody(stepBySubstr(wfLines(f), MOVED_NAME));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moved-tag-'));
    MADE.push(dir);
    try {
      const env = { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, SYSTEMROOT: process.env.SYSTEMROOT, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, TEMP: dir, TMP: dir, TMPDIR: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'gc') };
      fs.writeFileSync(path.join(dir, 'gc'), '');
      const repo = path.join(dir, 'tag-src'); fs.mkdirSync(repo);
      const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...a], { encoding: 'utf8', timeout: 30000, env });
      assert.equal(git('init', '-q').status, 0);
      fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); git('add', '--', 'a.txt'); assert.equal(git('commit', '-q', '-m', 'one').status, 0);
      assert.equal(git('tag', '-a', 'v1.0.0', '-m', 'first').status, 0);
      const verified = git('rev-parse', 'refs/tags/v1.0.0').stdout.trim();
      assert.match(verified, /^[0-9a-f]{40,64}$/);
      const script = path.join(dir, 'moved.sh'); fs.writeFileSync(script, body + '\n');
      const run = (obj) => spawnSync('bash', [script], { encoding: 'utf8', timeout: 30000, cwd: dir, env: { ...env, POST_TAG: 'v1.0.0', VERIFIED_OBJ: obj } });
      let r = run(verified);
      assert.equal(r.status, 0, f + ': ' + r.stderr + r.stdout);
      r = run('');
      assert.equal(r.status, 0, f + ': an empty verified object is left to the derive step: ' + r.stderr + r.stdout);
      // the tag moves: a second commit, the same name re-pointed to an unsigned annotated tag
      fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n'); git('add', '--', 'a.txt'); assert.equal(git('commit', '-q', '-m', 'two').status, 0);
      assert.equal(git('tag', '-a', '-f', 'v1.0.0', '-m', 'second').status, 0);
      r = run(verified);
      assert.equal(r.status, 1, f + ': a moved tag is refused: ' + r.stderr + r.stdout);
      assert.match(r.stdout + r.stderr, /v1\.0\.0 named the object [0-9a-f]+ when it was verified and names [0-9a-f]+ now/, f);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }); }
  }
});

test('gate behaviour: a dispatch is refused off the default branch, for a malformed or shell-shaped tag, and for a tag that does not exist', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ INPUT_TAG: 'v2.6.0', REF_TYPE: 'tag', REF_NAME: 'v2.6.0' });
  assert.equal(r.code, 1); assert.match(r.err, /default branch/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'dev-branch', REF_NAME: 'dev', REF_TYPE: 'branch' });
  assert.equal(r.code, 1); assert.match(r.err, /default branch/);
  for (const bad of ['v2.6.0; echo pwned', '$(id)', 'v2.6', 'main', 'v2.6.0-', 'v2.6.0 -beta', '']) {
    r = runGate({ INPUT_TAG: bad });
    assert.equal(r.code, 1, JSON.stringify(bad)); assert.match(r.err, /not a vX\.Y\.Z/, JSON.stringify(bad)); assert.ok(!r.out.includes('post=true'));
  }
  r = runGate({ INPUT_TAG: 'v9.9.9' });
  assert.equal(r.code, 1); assert.match(r.err, /not a tag of this repository/);
});

// UMB-182 D2 (auditor F-1): GitHub's "get a reference" answers 200 for a PREFIX of an existing ref, so v1.2.3 used to pass
// the gate when only v1.2.30 and v1.2.3-beta.1 existed and the run died later, in checkout, with checkout's words.
test('gate behaviour: a tag that only PREFIX-matches an existing ref is refused by the gate itself, and an exact tag beside a longer one still posts', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ INPUT_TAG: 'v1.2.3', FAKE_TAGS: 'v1.2.30 v1.2.3-beta.1' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /not a tag of this repository/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'v1.2.3', FAKE_TAGS: 'v1.2.30 v1.2.3 v1.2.3-beta.1' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v1\.2\.3\nlaunch=false/);
  r = runGate({ INPUT_TAG: 'v1.2.3', FAKE_TAGS: '' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /not a tag of this repository/);
});

test('gate behaviour: the launch form posts a pre-release tag only with the flag, never for a stable tag, and a first launch (no Release of another tag) posts without a re-point', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ INPUT_TAG: 'v0.1.0-beta.1' });
  assert.equal(r.code, 1); assert.match(r.err, /launch_form/);
  r = runGate({ INPUT_TAG: 'v0.1.0-beta.1', INPUT_LAUNCH: 'true', FAKE_RELEASES: '' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v0\.1\.0-beta\.1\nlaunch=true\nrepoint=\n/);
  r = runGate({ INPUT_TAG: 'v1.0.0', INPUT_LAUNCH: 'true' });
  assert.equal(r.code, 1); assert.match(r.err, /stable/);
});

// BB-112 (a), CoalLedger issue 25: a later pre-release tag used to be tag-only, so a repository whose only Release is the
// launch-form pre-release could never carry newer ZIPs. The ONE launch-form Release is now RE-POINTED to the newer
// pre-release tag, and only while no stable Release exists.
test('gate behaviour: a re-run for the tag the launch-form Release already carries posts without a re-point', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const r = runGate({ INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: 'v0.1.0-beta.1 v0.1.0-beta.2', FAKE_RELEASES: 'v0.1.0-beta.2' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v0\.1\.0-beta\.2\nlaunch=true\nrepoint=\n/);
});

test('gate behaviour: the ONE launch-form Release of an older pre-release tag is re-pointed to a NEWER pre-release tag, and the old tag is handed to the re-point step', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const r = runGate({ INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: 'v0.1.0-beta.1 v0.1.0-beta.2', FAKE_RELEASES: 'v0.1.0-beta.1', FAKE_COMPARE: 'ahead' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v0\.1\.0-beta\.2\nlaunch=true\nrepoint=v0\.1\.0-beta\.1\n/);
  const again = runGate({ INPUT_TAG: 'v0.1.0-beta.3', INPUT_LAUNCH: 'true', FAKE_TAGS: 'v0.1.0-beta.1 v0.1.0-beta.2 v0.1.0-beta.3', FAKE_RELEASES: 'v0.1.0-beta.2 v0.1.0-beta.1' });
  assert.equal(again.code, 1, 'two pre-release Releases is not the launch form'); assert.match(again.err, /ONE pre-release Release/);
});

test('gate behaviour: a re-point is refused when the tag is not NEWER than the Release it would replace, when a stable Release exists, and when the lists cannot be read', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const base = { INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: 'v0.1.0-beta.1 v0.1.0-beta.2' };
  for (const status of ['behind', 'identical', 'diverged', '']) {
    const r = runGate({ ...base, FAKE_RELEASES: 'v0.1.0-beta.1', FAKE_COMPARE: status });
    assert.equal(r.code, 1, JSON.stringify(status)); assert.match(r.err, /not newer/); assert.ok(!r.out.includes('post=true'));
  }
  let r = runGate({ ...base, FAKE_RELEASES: 'v0.1.0' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /stable Release/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ ...base, FAKE_RELEASES: 'v0.1.0-beta.1 v0.1.0' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /stable Release/);
  r = runGate({ ...base, FAKE_LIST_FAIL: 'yes' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /could not list/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ ...base, FAKE_RELEASES: 'launch-draft' }); // a hyphenated name that is no vX.Y.Z-label tag: refused before it is compared or handed on
  assert.equal(r.code, 1, r.err); assert.match(r.err, /not a vX\.Y\.Z-label pre-release tag/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ ...base, FAKE_RELEASES: 'v0.1.0-beta.1; echo pwned' });
  assert.equal(r.code, 1, r.err); assert.ok(!r.out.includes('post=true'));
});

const REPOINT_NAME = 'Re-point the launch-form Release';
const REPOINT_GH = [
  'gh() {',
  '  echo "gh $*" >> "$CALLS"',
  '  case "$*" in',
  '    "release view "*"--json assets"*) [[ "${FAKE_VIEW_FAIL:-no}" == "yes" ]] && return 1; for a in ${FAKE_ASSETS-}; do echo "$a"; done; return 0 ;;',
  '    "release delete-asset "*) [[ "${FAKE_DELETE_FAIL:-no}" == "yes" ]] && return 1; return 0 ;;',
  '    "release edit "*"--draft=true"*) [[ "${FAKE_DRAFT_FAIL:-no}" == "yes" ]] && return 1; return 0 ;;',
  '    "release edit "*"--tag "*) [[ "${FAKE_RETAG_FAIL:-no}" == "yes" ]] && return 1; return 0 ;;',
  '    *) echo "unexpected gh call: $*" >&2; return 99 ;;',
  '  esac',
  '}',
].join('\n');
function runRepoint(wfName, env) {
  const body = runBody(stepBySubstr(wfLines(wfName), REPOINT_NAME));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repoint-run-'));
  MADE.push(dir);
  const calls = path.join(dir, 'calls.txt');
  fs.writeFileSync(calls, '');
  const r = spawnSync('bash', ['-c', `${REPOINT_GH}\n${body}`], { encoding: 'utf8', timeout: 30000, cwd: dir, env: sandboxEnv(dir, { CALLS: calls, OLD_TAG: 'v0.1.0-beta.1', RELEASE_TAG: 'v0.1.0-beta.2', ...env }) });
  const log = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, log, err: r.stderr + r.stdout };
}

test('re-point step (both canon workflows): the old Release goes back to a draft, its assets are emptied, THEN it takes the new tag -- and nothing past a failure runs', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  for (const name of BOTH) {
    let r = runRepoint(name, { FAKE_ASSETS: 'a.zip b.zip SHA256SUMS.txt' });
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    const verbs = r.log.map((l) => l.replace(/^gh release /, '').split(' ').slice(0, 1).join('')).join(',');
    assert.equal(verbs, 'edit,view,delete-asset,delete-asset,delete-asset,edit', `${name}: the order of the calls`);
    assert.match(r.log[0], /^gh release edit v0\.1\.0-beta\.1 --draft=true$/);
    assert.deepEqual(r.log.filter((l) => l.includes('delete-asset')).map((l) => l.split(' ').pop()), ['a.zip', 'b.zip', 'SHA256SUMS.txt']);
    assert.match(r.log.at(-1), /^gh release edit v0\.1\.0-beta\.1 --tag v0\.1\.0-beta\.2 --verify-tag$/);
    r = runRepoint(name, {});
    assert.equal(r.code, 0, `${name} (a Release with no assets): ${r.err}`); assert.match(r.log.at(-1), /--tag v0\.1\.0-beta\.2 --verify-tag$/);
    for (const [flag, calls] of [['FAKE_DRAFT_FAIL', 1], ['FAKE_VIEW_FAIL', 2], ['FAKE_DELETE_FAIL', 3], ['FAKE_RETAG_FAIL', 4]]) {
      r = runRepoint(name, { FAKE_ASSETS: 'a.zip', [flag]: 'yes' });
      assert.equal(r.code, 1, `${name} ${flag}`); assert.match(r.err, /::error::/); assert.equal(r.log.length, calls, `${name} ${flag}: stops at the failing call`);
      assert.ok(!r.log.some((l) => /--draft=false/.test(l)), 'a re-point never publishes');
    }
  }
});

function runEnsure(wfName, env) {
  const body = runBody(stepBySubstr(wfLines(wfName), 'Ensure the GitHub Release exists'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-run-'));
  MADE.push(dir);
  const calls = path.join(dir, 'calls.txt');
  fs.writeFileSync(calls, '');
  for (const [f, text] of [['release-title.txt', 'v0.1.0-beta.2 - summary'], ['release-body.md', 'body'], ['release-prerelease.txt', 'true'], ['release-latest.txt', 'false']]) fs.writeFileSync(path.join(dir, f), text);
  // what gh 2.108.0 answers to this `release view`: the tag's name, or "release not found" on stderr with exit 1; anything else is trouble (run against the real API with a read token, 2026-12-25)
  const gh = ['gh() {', '  echo "gh $*" >> "$CALLS"', '  if [[ "$1 $2" == "release view" ]]; then', '    [[ "${FAKE_VIEW:-none}" == "there" ]] && { echo "${RELEASE_TAG}"; return 0; }', '    [[ "${FAKE_VIEW:-none}" == "none" ]] && echo "release not found" >&2 || echo "${FAKE_VIEW}" >&2', '    return 1', '  fi',
    '  [[ "$1 $2" == "release create" && "${FAKE_CREATE_FAIL:-no}" == "yes" ]] && return 1', '  return 0', '}'].join('\n');
  const r = spawnSync('bash', ['-e', '-c', `${gh}\n${body}`], { encoding: 'utf8', timeout: 30000, cwd: dir, env: sandboxEnv(dir, { CALLS: calls, RELEASE_TAG: 'v0.1.0-beta.2', REPOINTED: '', ...env }) });
  const log = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, log, err: r.stderr + r.stdout };
}

test('ensure step: it looks for the Release first; a first run creates the draft, a repeated run edits the one that is there and creates none, an answer that is not "release not found" stops it, and nothing here passes --latest', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const VIEW = /^gh release view v0\.1\.0-beta\.2 --json tagName --jq \.tagName$/, EDIT = /^gh release edit v0\.1\.0-beta\.2 --title v0\.1\.0-beta\.2 - summary --notes-file release-body\.md --prerelease=true$/;
  for (const name of BOTH) {
    let r = runEnsure(name, {});
    assert.equal(r.code, 0, r.err); assert.equal(r.log.length, 2, name); assert.match(r.log[0], VIEW); assert.match(r.log[1], /^gh release create v0\.1\.0-beta\.2 --verify-tag --draft .*--prerelease=true$/); assert.ok(!r.log[1].includes('--latest'));
    r = runEnsure(name, { FAKE_VIEW: 'there' }); // a repeated run
    assert.equal(r.code, 0, r.err); assert.equal(r.log.length, 2, name); assert.match(r.log[0], VIEW); assert.match(r.log[1], EDIT);
    for (const trouble of ['HTTP 502: Bad Gateway', 'HTTP 401: Bad credentials', 'release not found in the cache of a proxy']) {
      r = runEnsure(name, { FAKE_VIEW: trouble });
      assert.equal(r.code, 1, trouble); assert.equal(r.log.length, 1, 'nothing is written on an answer nobody can read'); assert.ok(r.err.includes('::error::could not read whether v0.1.0-beta.2 has a Release: ' + trouble), r.err);
    }
    r = runEnsure(name, { FAKE_CREATE_FAIL: 'yes' });
    assert.equal(r.code, 1, 'a create that fails is a red run, never an edit of something else'); assert.equal(r.log.length, 2, name); assert.match(r.err, /::error::could not create the draft Release of v0\.1\.0-beta\.2/);
    r = runEnsure(name, { REPOINTED: 'v0.1.0-beta.1' });
    assert.equal(r.code, 0, r.err); assert.equal(r.log.length, 1, `${name}: exactly one call`); assert.match(r.log[0], EDIT);
  }
});

// The publish step, with the real release-notes.mjs beside it: `latest` is what the repository answers at that moment, `before` what the run read some steps ago.
function runPublish(wfName, { tag = 'v3.0.1', before, latest, event = 'push', tagChangelog = true }) {
  const step = stepBySubstr(wfLines(wfName), 'Publish the Release last'); const body = runBody(step);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-run-'));
  MADE.push(dir);
  const calls = path.join(dir, 'calls.txt'), src = path.join(dir, 'tag-src'), canon = path.join(dir, 'canon');
  fs.writeFileSync(calls, ''); fs.mkdirSync(src); fs.cpSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts'), path.join(canon, 'scripts'), { recursive: true });
  const log = '# Changelog\n\n## [3.0.1] - 2026-01-02\n\nA fix.\n\n### Fixed\n\n- One.\n\n## [2.0.2] - 2026-01-01\n\nAn older fix.\n\n### Fixed\n\n- Two.\n';
  fs.writeFileSync(path.join(canon, 'CHANGELOG.md'), log); if (tagChangelog) fs.writeFileSync(path.join(src, 'CHANGELOG.md'), '# Changelog\n\n' + log.slice(log.indexOf(`## [${tag.slice(1)}]`)));
  for (const [f, text] of [['release-latest.txt', 'stale'], ['release-prerelease.txt', 'false']]) fs.writeFileSync(path.join(src, f), text);
  const gh = ['gh() {', '  echo "gh $*" >> "$CALLS"', '  case "$*" in', '    "api repos/o/r/releases/latest --jq .tag_name") [[ "${FAKE_LATEST}" == HTTP* ]] && { echo "gh: ${FAKE_LATEST}" >&2; return 1; }; echo "${FAKE_LATEST}" ;;', '    "release view "*) echo false ;;', '  esac', '}'].join('\n');
  // the expression of the step's own env, answered as the runner answers it
  const fallback = /^ {10}CHANGELOG_FALLBACK: \$\{\{ github\.event_name == 'workflow_dispatch' && '([^']+)' \|\| '' \}\}$/m.exec(step.join ? step.join('\n') : step)?.[1];
  const r = spawnSync('bash', ['-e', '-c', `${gh}\n${body}`], { encoding: 'utf8', timeout: 30000, cwd: src, env: sandboxEnv(dir, { CALLS: calls, GITHUB_REPOSITORY: 'o/r', RELEASE_TAG: tag, LAUNCH_FORM: 'false', PREVIOUS_STABLE_TAG: '', LATEST_TAG: before, FAKE_LATEST: latest, CHANGELOG_FALLBACK: event === 'workflow_dispatch' ? fallback ?? '' : '' }) });
  const out = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.status, log: out, err: r.stderr + r.stdout };
}

test('publish step: whether the Release is Latest is decided by what the repository answers at that moment, never by what the run read some steps before', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const edit = (tag, flag) => `gh release edit ${tag} --draft=false --latest=${flag} --prerelease=false`;
  for (const name of BOTH) {
    // two tags: v3.0.1 came out after the older one's run had read v2.0.1
    let r = runPublish(name, { tag: 'v2.0.2', before: 'v2.0.1', latest: 'v3.0.1' });
    assert.equal(r.code, 0, r.err); assert.deepEqual(r.log.slice(0, 2), ['gh api repos/o/r/releases/latest --jq .tag_name', edit('v2.0.2', 'false')], name);
    r = runPublish(name, { tag: 'v3.0.1', before: 'v2.0.1', latest: 'v2.0.2' });
    assert.equal(r.code, 0, r.err); assert.equal(r.log[1], edit('v3.0.1', 'true'), 'the ordinary order, the older one first: the newer one takes Latest');
    r = runPublish(name, { tag: 'v3.0.1', before: 'v3.0.1', latest: 'v3.0.1' });
    assert.equal(r.code, 0, r.err); assert.equal(r.log[1], edit('v3.0.1', 'true'), 'a repeated run of the newest tag keeps Latest');
    r = runPublish(name, { tag: 'v3.0.1', before: '', latest: 'HTTP 404: Not Found (https://api.github.com/repos/o/r/releases/latest)' });
    assert.equal(r.code, 0, r.err); assert.equal(r.log[1], edit('v3.0.1', 'true'), 'the first Release of all');
    r = runPublish(name, { tag: 'v3.0.1', before: 'v2.0.1', latest: 'HTTP 502: Bad Gateway' });
    assert.equal(r.code, 1); assert.equal(r.log.length, 1, 'an unreadable Latest publishes nothing'); assert.match(r.err, /::error::could not read the current Latest release; the publish step of v3\.0\.1 did not run, so run it again/);
    // a tag older than its own CHANGELOG entry, posted by a dispatch: the entry comes from the default branch here too
    r = runPublish(name, { tag: 'v2.0.2', before: '', latest: 'v3.0.1', event: 'workflow_dispatch', tagChangelog: false });
    assert.equal(r.code, 0, r.err); assert.equal(r.log[1], edit('v2.0.2', 'false'));
  }
});

test('RELEASE-PATTERN.md and the overlay README state that a newer pre-release tag re-points the ONE launch-form Release, and that the first stable closes it -- RED before BB-112 (a)', () => {
  const rp = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8');
  assert.match(rp, /A NEWER pre-release tag RE-POINTS that one Release while no stable Release exists/);
  assert.match(rp, /the compare API calls the new tag ahead/);
  assert.match(rp, /a path that Immutable Releases closes once the owner switches it on \(AR-71 \(a1\), unsigned today\), so the launch form is re-decided before that switch, never after it/);
  assert.match(fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'OVERLAY-README.md'), 'utf8'), /Immutable Releases closes, so the launch form is re-decided before Immutable Releases is switched on/);
  assert.match(rp, /after which no re-point is possible/);
  assert.doesNotMatch(rp, /while any other tag already has a Release/, 'the old refusal sentence is gone');
  assert.match(fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'OVERLAY-README.md'), 'utf8'), /newer pre-release tag re-points/);
});

test('re-point step: same lines in both canon workflows, gated on the gate\'s repoint output, runs AFTER everything that builds or checks and BEFORE the Release is created, and the old tag reaches it through env only', () => {
  const a = stepBySubstr(wfLines('create-release.yml'), REPOINT_NAME);
  const b = stepBySubstr(wfLines('claude-ai-zips.yml'), REPOINT_NAME);
  assert.ok(a && b, 'the re-point step exists in both');
  assert.equal(a.join('\n'), b.join('\n'));
  const s = a.join('\n');
  assert.ok(s.includes("if: steps.gate.outputs.post == 'true' && steps.gate.outputs.repoint != ''"), 'only when the gate found a Release to re-point');
  assert.ok(s.includes('OLD_TAG: ${{ steps.gate.outputs.repoint }}'), 'the old tag arrives through env');
  assert.ok(!runBody(a).includes('${{'), 'no expression inside the run block');
  for (const name of BOTH) {
    const names = wfLines(name).filter((l) => /^ {6}- (name|uses): /.test(l));
    const at = names.findIndex((l) => l.includes(REPOINT_NAME));
    const ensure = names.findIndex((l) => l.includes('Ensure the GitHub Release exists'));
    assert.ok(at > 0 && ensure === at + 1, `${name}: the re-point step sits directly before the Release is ensured`);
  }
  const zips = wfLines('claude-ai-zips.yml').filter((l) => /^ {6}- name: /.test(l));
  assert.ok(zips.findIndex((l) => l.includes('Generate SHA256SUMS.txt')) < zips.findIndex((l) => l.includes(REPOINT_NAME)), 'the ZIPs are built and checked before the old Release is touched');
});

// UMB-333: claude.ai's page says the ZIP must hold the skill FOLDER as its top level (<name>/SKILL.md); a SKILL.md at the
// archive root "isn't recognized as a skill". The overlay used to zip the folder's CONTENTS ("cd name && zip -r ../name.zip .").
// Archives here are built by a tiny stored-ZIP writer so the check step's own bash is exercised without the zip binary.
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const local = []; const central = []; let offset = 0;
  for (const [name, text] of entries) {
    const n = Buffer.from(name, 'utf8'); const data = Buffer.from(text, 'utf8'); const crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    local.push(lh, n, data); central.push(ch, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, eocd]);
}
const haveTool = (cmd) => HAS_BASH && spawnSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 20000 }).status === 0;
const HAS_UNZIP = haveTool('unzip');
const HAS_ZIP = haveTool('zip');
const stepRun = (name) => runBody(stepBySubstr(wfLines('claude-ai-zips.yml'), name));
function inTemp(prefix, setup, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  MADE.push(dir);
  try {
    fs.mkdirSync(path.join(dir, 'dist-claude-ai'));
    setup(path.join(dir, 'dist-claude-ai'));
    return spawnSync('bash', ['-c', body], { encoding: 'utf8', env: sandboxEnv(dir), timeout: 30000, cwd: dir });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('claude-ai-zips.yml zips the skill FOLDER from its parent, never its contents (RED before UMB-333)', () => {
  const body = stepRun('Zip each staged skill');
  assert.ok(body.includes('find "${name}" -type f | LC_ALL=C sort | zip -X -D -@ "${name}.zip"'), 'the folder name is the argument of the file list, so every entry keeps the <name>/ prefix');
  assert.ok(!/cd -- "\$name" &&/.test(body), 'no subshell that enters the skill folder before zipping');
  assert.ok(!body.includes('"../${name}.zip" .'), 'never zip "." inside the folder');
});

test('the Zip step builds <name>/SKILL.md at the top level of a real archive', { skip: !(HAS_ZIP && HAS_UNZIP) && 'no zip and unzip on this machine (CI has both)' }, () => {
  const r = inTemp('zip-build-', (dist) => {
    fs.mkdirSync(path.join(dist, 'demo-skill', 'references'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\n---\n');
    fs.writeFileSync(path.join(dist, 'demo-skill', 'references', 'a.md'), 'a');
    fs.writeFileSync(path.join(dist, 'demo-skill', '.hidden'), 'x');
  }, `${stepRun('Zip each staged skill')}\nunzip -Z1 demo-skill.zip`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const listed = r.stdout.split(/\r?\n/).filter((l) => l.startsWith('demo-skill/'));
  assert.ok(listed.includes('demo-skill/SKILL.md') && listed.includes('demo-skill/references/a.md'), r.stdout);
  assert.ok(!r.stdout.split(/\r?\n/).includes('SKILL.md'), 'no SKILL.md at the archive root');
  assert.ok(!r.stdout.includes('.hidden'), 'a top-level dotfile stays out, as before');
});

// the check step on one archive, for an event, beside the tag's own staging script (its text)
const STAGER = fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'build-claude-ai-zips.mjs'), 'utf8');
const zipCheck = (event, stager) => (entries) => inTemp('zip-check-', (dist) => {
  fs.writeFileSync(path.join(dist, 'demo-skill.zip'), makeZip(entries));
  fs.mkdirSync(path.join(dist, '..', 'scripts')); fs.writeFileSync(path.join(dist, '..', 'scripts', 'build-claude-ai-zips.mjs'), stager);
}, `EVENT=${event}\n${stepRun('Check each ZIP holds its skill folder')}`);

test('the ZIP check reads the event from GitHub: its step hands it over under the name the script asks for', () => {
  const step = /- name: Check each ZIP holds its skill folder[\s\S]*?\n {8}run: \|/.exec(lfRead(path.join(TEMPLATES, 'overlay-coal-skill', '.github', 'workflows', 'claude-ai-zips.yml')))[0];
  assert.match(step, /\n {8}env:\n {10}EVENT: \$\{\{ github\.event_name \}\}\n/); assert.match(stepRun('Check each ZIP holds its skill folder'), /"\$\{EVENT\}" != "push"/);
});

test('the ZIP check asks each archive for LICENSE and NOTICE by name; an older tag posted by hand, whose own script stages neither, keeps its bytes and is told; a pushed one is refused', { skip: !HAS_UNZIP && 'no unzip on this machine (CI has it)' }, () => {
  const all = ['LICENSE', 'NOTICE', 'SKILL.md'].map((f) => ['demo-skill/' + f, 'x']); const OLD = 'export const older = true;\n';
  for (const event of ['push', 'workflow_dispatch']) {
    assert.equal(zipCheck(event, STAGER)(all).status, 0, event);
    for (const [i, f] of ['LICENSE', 'NOTICE'].entries()) { const r = zipCheck(event, STAGER)(all.toSpliced(i, 1)); assert.equal(r.status, 1, event + ' ' + f); assert.match(r.stdout, new RegExp(`^::error::demo-skill\\.zip has no demo-skill/${f}$`, 'm')); }
    // a name in another place is not the file, nor is a longer name that begins with it
    for (const near of ['demo-skill/references/LICENSE', 'demo-skill/LICENSE.txt', 'demo-skill/a/demo-skill/LICENSE']) assert.equal(zipCheck(event, STAGER)([[near, 'x'], ...all.slice(1)]).status, 1, event + ' ' + near);
  }
  let r = zipCheck('workflow_dispatch', OLD)(all.slice(2));
  assert.deepEqual([r.status, /^::notice::this tag's own staging script puts no LICENSE and no NOTICE into its ZIPs/m.test(r.stdout)], [0, true], r.stdout + r.stderr);
  r = zipCheck('push', OLD)(all.slice(2));
  assert.deepEqual([r.status, /^::error::scripts\/build-claude-ai-zips\.mjs of this tag puts no LICENSE and no NOTICE into a ZIP/m.test(r.stdout)], [1, true], r.stdout + r.stderr);
});

test('the layout check passes a folder-rooted archive and fails one whose SKILL.md sits at the root or whose top level is another folder', { skip: !HAS_UNZIP && 'no unzip on this machine (CI has it)' }, () => {
  const run = zipCheck('push', STAGER); const licences = [['demo-skill/LICENSE', 'l'], ['demo-skill/NOTICE', 'n']];
  let r = run([['demo-skill/', ''], ...licences, ['demo-skill/SKILL.md', 'x'], ['demo-skill/references/', ''], ['demo-skill/references/a.md', 'a']]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  r = run([['SKILL.md', 'x'], ['references/', ''], ['references/a.md', 'a']]);
  assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /demo-skill\.zip has an entry outside demo-skill\//);
  r = run([['other-skill/SKILL.md', 'x']]);
  assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /outside demo-skill\//);
  r = run([['demo-skill/README.md', 'x']]);
  assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /no demo-skill\/SKILL\.md/);
  r = run([['demo-skill/SKILL.md', 'x'], ['SKILL.md', 'y']]);
  assert.equal(r.status, 1, 'one stray root entry fails the whole archive');
});

// UMB-334 (2): testing.md, every test run has a finite clock. A spawn with no timeout can hold a runner for the job's
// whole 360 minutes and report nothing. This reads every spawn call in a template's test files (a skeleton or overlay a
// room copies), through to the closing parenthesis of its arguments, and fails on one that names no timeout.
test('every spawn in a test file passes a timeout, and a node child in this repository itself also runs under a heap cap (testing.md: every test run has a finite clock; RED before UMB-334 and UMB-365 J)', () => {
  const missingTimeout = []; const missingHeap = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === '.claude') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.test.mjs')) continue;
      const t = fs.readFileSync(p, 'utf8');
      const rel = path.relative(ROOT, p).replace(/\\/g, '/');
      for (const m of t.matchAll(/\b(spawnSync|execFileSync|execSync|spawn)\(/g)) {
        let depth = 1; let i = m.index + m[0].length;
        for (; i < t.length && depth > 0; i++) { if (t[i] === '(') depth++; else if (t[i] === ')') depth--; }
        const call = t.slice(m.index, i); const at = rel + ':' + t.slice(0, m.index).split('\n').length;
        if (!/timeout/.test(call)) missingTimeout.push(at);
        // templates are copied into rooms and blob-pinned by them, and scripts/secret-gate.test.mjs and scripts/secret-scan.test.mjs are byte-equal to the templates copies (the latter to Bankfire's source): a heap cap there is a named decision, not part of this walk
        if (!rel.startsWith('templates/') && rel !== 'scripts/secret-gate.test.mjs' && rel !== 'scripts/secret-scan.test.mjs' &&/process\.execPath/.test(call) && !/max-old-space-size/.test(call)) missingHeap.push(at);
      }
    }
  };
  for (const top of ['templates', 'scripts', 'benchmarks']) walk(path.join(ROOT, top));
  assert.deepEqual(missingTimeout, [], 'spawn calls with no timeout: ' + missingTimeout.join(', '));
  assert.deepEqual(missingHeap, [], 'node children with no heap cap: ' + missingHeap.join(', '));
});

// 2026-11-02a (c), the CoalLedger head's T-19 courier (its nine canon-copied tests): a child a template's test spawns is handed an explicit environment (each file's own
// sandbox: HOME, USERPROFILE, TEMP, TMP and TMPDIR in its scratch folder), never the parent's whole one, which carries the developer's real home and temp folders.
test('every spawn in a template test file hands the child an explicit env, never the parent\'s whole one -- RED before 2026-11-02a (c)', () => {
  const missing = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.test.mjs')) continue;
      const t = fs.readFileSync(p, 'utf8');
      const rel = path.relative(ROOT, p).replace(/\\/g, '/');
      for (const m of t.matchAll(/\b(spawnSync|execFileSync|execSync|spawn|execFile|fork)\(/g)) {
        let depth = 1; let i = m.index + m[0].length;
        for (; i < t.length && depth > 0; i++) { if (t[i] === '(') depth++; else if (t[i] === ')') depth--; }
        if (!/\benv\b/.test(t.slice(m.index, i))) missing.push(rel + ':' + t.slice(0, m.index).split('\n').length);
      }
    }
  };
  walk(path.join(ROOT, 'templates'));
  assert.deepEqual(missing, [], 'spawn calls that hand the child the parent\'s whole environment: ' + missing.join(', '));
});

// AX-3 (owner-signed 2026-10-03): the article template's CI fails a push to the default branch that carries a commit made by
// GitBook (a subject starting GITBOOK-), so the rule GOVERNANCE.md states in prose is a check. Behaviour, not text: the guard
// step's own bash runs against a throwaway repository for every case.
const ART_CHECK = path.join(TEMPLATES, 'article', '.github', 'workflows', 'check.yml');
const artLines = () => fs.readFileSync(ART_CHECK, 'utf8').replace(/\r\n/g, '\n').split('\n');
const GUARD_NAME = 'Refuse a commit made by GitBook on the default branch';

test('article check.yml carries the GitBook-commit guard: a default-branch push job, env-only inputs, full history, no token left behind, a clock, and no cancelling of a default-branch run (RED before AX-3)', () => {
  const t = artLines().join('\n');
  assert.match(t, /^ {2}gitbook-commit-guard:$/m, 'the job exists');
  assert.match(t, /if: github\.event_name == 'push' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/, 'only a push to the default branch');
  const step = stepBySubstr(artLines(), GUARD_NAME);
  assert.ok(step, 'the guard step exists');
  const body = runBody(step);
  assert.ok(!/\$\{\{/.test(body), 'no expression inside the run: block (env only)');
  const job = t.slice(t.indexOf('  gitbook-commit-guard:'));
  assert.match(job, /timeout-minutes: \d+/, 'a finite clock');
  assert.match(job, /persist-credentials: false/, 'no token left in .git/config');
  assert.match(job, /fetch-depth: 0/, 'the whole pushed range is present');
  assert.match(t, /cancel-in-progress: \$\{\{ github\.ref != format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\) \}\}/, 'a superseded run on the default branch must not be cancelled, or its commits escape the guard');
});

const gitIn = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(dir, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }) });
function guardRun(subjects, mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitbook-guard-'));
  MADE.push(dir);
  try {
    gitIn(dir, 'init', '-q', '-b', 'main'); gitIn(dir, 'config', 'commit.gpgsign', 'false');
    const shas = subjects.map((s, i) => { fs.writeFileSync(path.join(dir, 'f.txt'), String(i)); gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-q', '-m', s); return gitIn(dir, 'rev-parse', 'HEAD').stdout.trim(); });
    const before = mode === 'first' ? '0'.repeat(40) : shas[0];
    const body = runBody(stepBySubstr(artLines(), GUARD_NAME));
    return spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', timeout: 30000, env: sandboxEnv(dir, { BEFORE: before, AFTER: shas[shas.length - 1] }) });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the GitBook-commit guard: a pushed range holding a GITBOOK- subject fails (hash only in the message); a clean range passes; a first push reads the tip only', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = guardRun(['base', 'GITBOOK-12: edit a page', 'fix: a normal commit']);
  assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout + r.stderr, /commit made by GitBook is on the default branch/); assert.ok(!/edit a page/.test(r.stdout + r.stderr), 'the subject is never echoed');
  r = guardRun(['base', 'docs: one', 'fix: two']);
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /no commit in this push was made by GitBook/);
  r = guardRun(['base', 'a subject that merely mentions GITBOOK-1 in the middle']);
  assert.equal(r.status, 0, 'only a subject that STARTS with GITBOOK- counts');
  r = guardRun(['GITBOOK-1: old history', 'fix: tip'], 'first');
  assert.equal(r.status, 0, 'a first push reads the tip only, never the whole history');
  r = guardRun(['fix: old', 'GITBOOK-2: tip'], 'first');
  assert.equal(r.status, 1, 'a first push whose tip is a GitBook commit fails');
});

// UMB-364: the maintainer's publishing runbook (PUBLISHING.md) is kept out of a published article repository. An untracked file
// that is not ignored is one `git add -A` from public, and a clone-local exclude is lost with the clone, so the template's own
// .gitignore names it.
test("the article template's .gitignore names PUBLISHING.md (the maintainer's runbook, never published) -- RED before UMB-364", () => {
  const g = fs.readFileSync(path.join(TEMPLATES, 'article', '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(g.includes('PUBLISHING.md'), 'PUBLISHING.md must be an ignore line of its own');
  assert.ok(!g.some((l) => /Push-ToGitBook/.test(l)), 'a retired one-repository script is not a canon line');
});

// UMB-365 (5): an overlay is adopted as the WHOLE set, never a pair (two blobs alone broke a room's tag-push run at its derive
// step). The set is closed: every script a workflow of the overlay runs, and every file those scripts import, is a file of the
// overlay itself or a room-owned file OVERLAY-README.md names (desc-cap, claude-ai-trim, the room's own verify.mjs), so a room that
// copies the files the overlay lists, and writes the ones the README names, has everything the workflow needs. The adoption line
// says so.
test('the overlay is a closed set: every script its workflows run, and every file those import, is in the overlay or a room-owned file OVERLAY-README names; SKILL-REPO-PATTERN says it is adopted whole by blob id (RED before UMB-365)', () => {
  const OV = path.join(TEMPLATES, 'overlay-coal-skill');
  const readme = fs.readFileSync(path.join(OV, 'OVERLAY-README.md'), 'utf8');
  const roomOwned = (rel) => ['scripts/verify.mjs', 'scripts/lib/desc-cap.mjs', 'scripts/lib/claude-ai-trim.mjs'].includes(rel) && readme.includes(path.posix.basename(rel));
  const have = (rel) => fs.existsSync(path.join(OV, rel)) || roomOwned(rel);
  const seen = new Set(); const missing = [];
  const visit = (rel) => {
    if (seen.has(rel)) return; seen.add(rel);
    if (!have(rel)) { missing.push(rel); return; }
    if (!fs.existsSync(path.join(OV, rel))) return; // a room-owned file: named by the README, written by the room
    const t = fs.readFileSync(path.join(OV, rel), 'utf8');
    for (const m of t.matchAll(/from\s+['"](\.{1,2}\/[^'"]+\.mjs)['"]|import\(\s*['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) visit(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1] || m[2])));
  };
  for (const wf of ['claude-ai-zips.yml', 'create-release.yml']) {
    const y = fs.readFileSync(path.join(OV, '.github', 'workflows', wf), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    for (const m of y.matchAll(/scripts\/([A-Za-z0-9._\/-]+\.mjs)/g)) visit('scripts/' + m[1]);
  }
  assert.deepEqual(missing, [], 'the workflows need files the overlay does not carry: ' + missing.join(', '));
  assert.ok(seen.size >= 6, 'the walk found the closure (not vacuous): ' + [...seen].join(', '));
  const t = fs.readFileSync(path.join(ROOT, 'SKILL-REPO-PATTERN.md'), 'utf8');
  assert.match(t, /adopted as the WHOLE set, by blob id, never a pair/, 'the adoption line');
});

// UMB-365 (4) / CoalHearth: RELEASE-PATTERN.md said "Condensing is allowed" for Part 2 while the derivation posts the entry's
// sections UNCHANGED, and it listed Parts 3-5 after Part 2 without saying where the CHANGELOG entry carries them. The derivation
// drops everything between the summary line and the first "### " heading, so a Part 3-5 block placed there never reaches the body.
test('RELEASE-PATTERN.md: condensing happens in the CHANGELOG entry, never at release time; Parts 3-5 go AFTER the last "### " section (a block before the first one is dropped) (RED before UMB-365)', async () => {
  const t = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8');
  assert.doesNotMatch(t, /Condensing is allowed;/, 'the unqualified permission contradicts the unchanged derivation');
  assert.match(t, /condensed when the CHANGELOG entry is written, never when the Release is posted/, 'where condensing happens');
  assert.match(t, /after the last `###` section of the entry/, 'where Parts 3-5 go');
  const lib = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'release-shape.mjs')).href);
  const entry = (block) => `## [1.2.3] - 2026-10-03\n\nA lead sentence.\n\n${block.before}### Fixed\n- a fix\n\n${block.after}\n## [1.2.2] - 2026-09-01\n\nOld.\n\n### Fixed\n- old\n`;
  const before = lib.extractChangelogEntry(entry({ before: '**What you need to do:** run the update.\n\n', after: '' }), '1.2.3');
  assert.ok(!before.sectionsBody.includes('run the update'), 'a Part 3 block before the first ### heading is dropped by the derivation');
  const after = lib.extractChangelogEntry(entry({ before: '', after: '**What you need to do:** run the update.\n' }), '1.2.3');
  assert.ok(after.sectionsBody.includes('run the update'), 'a Part 3 block after the last section rides into the body');
});

// CWK-186 (UMB-365 H): "the tool ships no tagged releases" is false (NVIDIA/skillspector tags and releases; a scan pins a COMMIT and
// names its relation to the tags). UMB-365 I (CoalFace M1): the SkillSpector comment called the re-scan "automatic" while the
// E2 machinery is wired in no room, so the template says what is true today.
test('published-code SECURITY.md: the SkillSpector pin names a commit and its relation to the tags, and the re-scan is not called automatic (RED before UMB-365 H/I)', () => {
  const t = fs.readFileSync(path.join(TEMPLATES, 'published-code', 'SECURITY.md'), 'utf8');
  assert.ok(!t.includes('ships no tagged releases'), 'upstream does tag and release');
  assert.ok(t.includes('{{SCANNER_COMMIT}}') && t.includes('{{SCANNER_TAG_RELATION}}'), 'the pin names a commit and its relation to the tags');
  assert.doesNotMatch(t, /re-scan is automatic|automatic on one event/i, 'no room has the automatic re-scan wired');
  assert.match(t, /wired in no room yet|not yet wired/i, 'the comment says what is true today');
});

// UMB-367 ruling 4: a doc claims only shipped behaviour. The SkillSpector re-scan on a room's version bump (E2) is wired in no room
// yet, so SWEEP-MARKS.md Event 3 says planned, not automatic, until the machinery lands.
test('SWEEP-MARKS.md Event 3 says the E2 re-scan is planned and wired in no room yet, never "automatic since" (RED before UMB-367)', () => {
  const t = fs.readFileSync(path.join(ROOT, 'SWEEP-MARKS.md'), 'utf8');
  const ev3 = t.slice(t.indexOf('## Event 3'), t.indexOf('## Event 4'));
  assert.ok(ev3.length > 200, 'the Event 3 section was found');
  assert.doesNotMatch(ev3, /automatic since/i);
  assert.match(ev3, /wired in no room yet/);
});

// UMB-334 / CoalGob H2: a hook or gate comment never claims the scan catches a form it misses. The scanner has no rule for a
// credential inside a URL (scheme://user:pass@host) and none for an HTTP authentication header as such, so no template hook or
// gate may name a connection string or an authentication header as something it catches; each says what the scan catches and
// that those forms are not covered.
test('no template hook or secret gate claims the scan catches a connection string or an HTTP authentication header (RED before the H2 batch)', () => {
  const files = [
    'templates/published-code/.githooks/pre-commit', 'templates/published-code/.githooks/pre-push',
    'templates/article/.githooks/pre-commit', 'templates/article/.githooks/pre-push',
    'templates/published-code/scripts/secret-gate.mjs', 'templates/article/scripts/secret-gate.mjs', 'scripts/secret-gate.mjs',
  ];
  for (const f of files) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r?\n# ?|\r?\n\/\/ ?/g, ' ');
    assert.ok(/does NOT catch a credential inside a URL/.test(t), f + ': it must say what the scan does not catch');
    assert.ok(!/but not the generic kinds|a connection string or an HTTP\s+authentication header is a "generic" pattern/.test(t), f + ': the old coverage claim is still there');
    // CoalWash F-08b-2 and CoalMine LOW-1 (08b/08c, measured against the scanner): a provider-shaped token is found ANYWHERE on a line, a URL or an HTTP header included, so the
    // limit is stated for a credential that is NOT provider-shaped, and an authentication header whose value is a scheme and a token (a Bearer value) is missed even under a secret-named header.
    assert.match(t, /a provider-shaped token anywhere on a line/, f + ': the catch side names the provider-shaped token anywhere on a line');
    assert.match(t, /\(scheme:\/\/user:pass@host\) unless the credential is provider-shaped/, f + ': the URL limit carries the provider-shaped exception');
    assert.match(t, /whose value is a scheme and a token \(Authorization: Bearer <key>, X-Api-Token: Bearer <key>\) unless that token is provider-shaped/, f + ': the header limit names the Bearer shape and the exception');
  }
  const canon = fs.readFileSync(path.join(ROOT, 'SERIES-CANON.md'), 'utf8').replace(/\r?\n/g, ' ');
  assert.match(canon, /a provider-shaped token anywhere on a line/, 'SERIES-CANON.md: the Secret scan row states the same limit');
  assert.match(canon, /unless that token is provider-shaped/, 'SERIES-CANON.md: the header limit carries the exception');
});

test('the layout check runs after the zip step and before the Release is created or any asset is attached', () => {
  const lines = wfLines('claude-ai-zips.yml');
  const at = (sub) => lines.findIndex((l) => /^ {6}- name: /.test(l) && l.includes(sub));
  const zip = at('Zip each staged skill'); const check = at('Check each ZIP holds its skill folder'); const sums = at('Generate SHA256SUMS'); const create = at('Ensure the GitHub Release exists'); const attach = at('Attach ZIPs');
  assert.ok(zip > 0 && check > zip && sums > check && create > check && attach > create, `order: zip ${zip}, check ${check}, sums ${sums}, create ${create}, attach ${attach}`);
});

// UMB-324: when the API read itself fails (a 5xx, a rate limit) the gate says so; it must not claim the tag does not exist.
test('gate behaviour: a failed tag-list read is reported as a failed read, not as "not a tag of this repository"; both still refuse', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ INPUT_TAG: 'v2.6.0', FAKE_API_FAIL: 'yes' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /could not read this repository's tags/); assert.ok(!/not a tag of this repository/.test(r.err)); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'v9.9.9' });
  assert.equal(r.code, 1); assert.match(r.err, /not a tag of this repository/); assert.ok(!/could not read/.test(r.err));
});

// UMB-379 (12): the monthly source sweep writes REVALIDATION.md and the upload step keeps it. A sweep step that fails (a source
// moved, the very thing the sweep exists to report) skipped the upload under the default success() condition, so the report of the
// failure was lost with it. The upload takes !cancelled(): it runs after a failed sweep, not after a cancelled run, and still
// waits for the room's own sweeper to exist.
test("the article template's watch-sources upload step runs after a failed sweep (!cancelled()) and still waits for the sweeper -- RED before UMB-379", () => {
  const wf = fs.readFileSync(path.join(TEMPLATES, 'article', '.github', 'workflows', 'watch-sources.yml'), 'utf8').split(/\r?\n/);
  const at = wf.findIndex((l) => /uses:\s*actions\/upload-artifact@/.test(l));
  assert.ok(at > 0, 'the upload step exists');
  const cond = wf.slice(at, at + 3).find((l) => /^\s+if:/.test(l));
  assert.ok(cond, 'the upload step has an if: line');
  assert.match(cond, /!cancelled\(\)/);
  assert.match(cond, /hashFiles\('tools\/watch-sources\.mjs'\) != ''/);
});

// UMB-347: the canon makes a concurrency: group a MUST for every workflow (SKILL-REPO-PATTERN.md, the concurrency bullet; the test is
// ATOMICITY). Four of this repo's own workflows carried none. The sizing, by what a killed run leaves behind: a read-only run
// (markdownlint, verify-landing) cancels; enabling auto-merge is idempotent inside one PR's own group, so it cancels per PR number;
// update-readme pushes a commit to main and is a schedule-driven publish whose overlap costs nothing to queue, so it never cancels.
test("this repo's own workflows each carry a top-level concurrency group, sized by atomicity (RED before UMB-347)", () => {
  const want = {
    'dependabot-auto-merge.yml': { group: /^dependabot-auto-merge-\$\{\{ github\.event\.pull_request\.number \}\}$/, cancel: 'true' },
    'markdownlint.yml': { group: /^markdownlint-\$\{\{ github\.ref \}\}$/, cancel: 'true' },
    'zizmor.yml': { group: /^zizmor-\$\{\{ github\.ref \}\}$/, cancel: 'true' },
    'verify-landing.yml': { group: /^verify-landing-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name \}\}$/, cancel: 'true' },
    'update-readme.yml': { group: /^update-readme$/, cancel: 'false' },
  };
  for (const [name, w] of Object.entries(want)) {
    const ls = lines(path.join(OWN_WF, name));
    const at = ls.indexOf('concurrency:');
    assert.ok(at >= 0, `${name}: a top-level concurrency: block`);
    const group = ls[at + 1].match(/^ {2}group: (.+)$/);
    const cancel = ls[at + 2].match(/^ {2}cancel-in-progress: (.+)$/);
    assert.ok(group && w.group.test(group[1]), `${name}: group ${group && group[1]}`);
    assert.equal(cancel && cancel[1], w.cancel, `${name}: cancel-in-progress`);
    assert.ok(at < ls.indexOf('jobs:'), `${name}: the block sits before jobs:`);
  }
  // every workflow this repo runs has a block (a fifth added later cannot skip the canon)
  const bare = fs.readdirSync(OWN_WF).filter((f) => /\.ya?ml$/.test(f)).filter((f) => !lines(path.join(OWN_WF, f)).includes('concurrency:'));
  assert.deepEqual(bare, []);
});

// UMB-348 (b): CoalFace adopted claude-ai-zips.yml without the release-notes.mjs it runs (its own copy was an older blob), the derive step
// wrote no release files, and the run died at the Release step with a gh usage dump. A check right after the derive step stops the run
// with a message that names the stale script, before any gh release call. Both canon workflows carry it, line for line.
const DERIVE_NAME = 'Derive the canon Release title + body from CHANGELOG.md';
const DERIVE_CHECK = 'Check the derive step wrote its four release files';
const FOUR = ['release-title.txt', 'release-body.md', 'release-prerelease.txt', 'release-latest.txt'];
test('both canon workflows check the four derived release files in the step right after the derive step, before any gh release call -- RED before UMB-348', () => {
  for (const name of BOTH) {
    const ls = wfLines(name);
    const derive = ls.findIndex((l) => /^ {6}- name: /.test(l) && l.includes(DERIVE_NAME));
    const chk = ls.findIndex((l) => /^ {6}- name: /.test(l) && l.includes(DERIVE_CHECK));
    assert.ok(derive >= 0 && chk > derive, `${name}: the check step follows the derive step`);
    assert.equal(ls.slice(derive + 1, chk).filter((l) => /^ {6}- name: /.test(l)).length, 0, `${name}: no other step between them`);
    const firstGh = ls.findIndex((l) => !l.trim().startsWith('#') && /\bgh release\b/.test(l));
    assert.ok(chk < firstGh, `${name}: the check comes before the first gh release call`);
    assert.equal(stepBlock(ls, stepBySubstr(ls, DERIVE_CHECK)[0].replace(/^ {6}- name: /, '')), stepBlock(wfLines('create-release.yml'), stepBySubstr(wfLines('create-release.yml'), DERIVE_CHECK)[0].replace(/^ {6}- name: /, '')), `${name}: same lines in both workflows`);
  }
});

test('derive check behaviour: all four files present passes; any one missing or empty stops with a message naming the file and release-notes.mjs', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const body = runBody(stepBySubstr(wfLines('claude-ai-zips.yml'), DERIVE_CHECK));
  const probe = (omit, emptyOne) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'derive-check-'));
    MADE.push(dir);
    for (const f of FOUR) if (f !== omit) fs.writeFileSync(path.join(dir, f), f === emptyOne ? '' : 'x\n');
    const r = spawnSync('bash', ['-c', body], { encoding: 'utf8', env: sandboxEnv(dir), timeout: 30000, cwd: dir });
    fs.rmSync(dir, { recursive: true, force: true });
    return { code: r.status, err: r.stderr + r.stdout };
  };
  assert.equal(probe(null, null).code, 0);
  for (const f of FOUR) {
    for (const r of [probe(f, null), probe(null, f)]) {
      assert.equal(r.code, 1, f);
      assert.ok(r.err.includes(f), `${f}: the message names the file`);
      assert.match(r.err, /release-notes\.mjs/, `${f}: the message names the stale script`);
    }
  }
});

// UMB-392 E-1 and UMB-395 3(a): the GITBOOK- subject prefix is a format measured once (2026-10-03, n = 1), so the guard says so beside
// itself and a format change reads as a fact to re-measure; and a public template file carries no internal ticket id (AX-3 was a sheet
// id, no reader's key), so the comment states in plain words what the guard protects.
test("the article template's check.yml dates the GITBOOK- prefix as measured (2026-10-03, n = 1) and names no internal ticket id -- RED before UMB-392/395", () => {
  const text = fs.readFileSync(path.join(TEMPLATES, 'article', '.github', 'workflows', 'check.yml'), 'utf8');
  const comments = text.split(/\r?\n/).filter((l) => l.trim().startsWith('#')).join('\n');
  assert.match(comments, /GITBOOK- subject prefix is the format measured on 2026-10-03 \(n = 1[:)]/);
  assert.match(comments, /re-measure/);
  assert.doesNotMatch(text, /\b(AX|AW|AR|UMB|CWK|LWK|BA|BB)-\d+\b/, 'an internal ticket or sheet id is no reader\'s key on a public file');
});

// UMB-393: the deploy-check overlay is a post-deploy prober (it reads the served page and compares), publishes nothing, and a newer push
// supersedes the page it was probing, so a superseded run is cancelled (SKILL-REPO-PATTERN.md's concurrency bullet, the ci.yml class).
test("the overlay-llm-deploy deploy-check.yml carries a concurrency group, cancel-in-progress true (a prober reads and compares) -- RED before UMB-393", () => {
  const ls = fs.readFileSync(path.join(TEMPLATES, 'overlay-llm-deploy', '.github', 'workflows', 'deploy-check.yml'), 'utf8').split(/\r?\n/);
  const at = ls.indexOf('concurrency:');
  assert.ok(at >= 0 && at < ls.indexOf('jobs:'), 'a top-level concurrency: block before jobs:');
  assert.match(ls[at + 1], /^ {2}group: deploy-check-\$\{\{ github\.ref \}\}$/);
  assert.equal(ls[at + 2], '  cancel-in-progress: true');
});

// UMB-392 / BA-14: the canon says where the title bound lives (the CHANGELOG summary line), what the band is, and where a longer
// explanation goes; the numbers in the text are the ones the script uses.
test('a script of a template that prints the name of RELEASE-PATTERN.md prints its address, and its example names no repository', () => {
  const address = 'github.com/TheColliery/.github/blob/main/RELEASE-PATTERN.md';
  const codeOf = (f) => lfRead(f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const scripts = fs.readdirSync(TEMPLATES, { recursive: true }).filter((f) => /\.[cm]?js$/.test(f) && !/\.test\.[cm]?js$/.test(f));
  assert.deepEqual(scripts.filter((f) => codeOf(path.join(TEMPLATES, f)).replaceAll(address, '').includes('RELEASE-PATTERN.md')), [], 'the bare name');
  for (const kind of ['overlay-coal-skill', 'article']) for (const f of ['release-notes.mjs', 'verify-release-shape.mjs', 'lib/release-shape.mjs']) {
    const code = codeOf(path.join(TEMPLATES, kind, 'scripts', f));
    assert.ok(code.includes(address), `${kind}/${f}`);
    const examples = code.match(/example: .*/gi) ?? [];
    assert.equal(examples.length, f === 'release-notes.mjs' ? 1 : 0, `${kind}/${f}`);
    assert.doesNotMatch(examples.join('\n'), /--repo/, `${kind}/${f}`);
  }
});

test('RELEASE-PATTERN.md states the summary band from release-shape.mjs (aim 60, 45 to 75), the named warning and the lead paragraph -- RED before UMB-392', async () => {
  const { SUMMARY_AIM, SUMMARY_BAND } = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'release-shape.mjs')).href);
  const t = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(t.includes(`aim for ${SUMMARY_AIM} characters, ${SUMMARY_BAND[0]} to ${SUMMARY_BAND[1]} passes clean`), 'the CHANGELOG-summary bullet states the band');
  assert.ok(t.includes(`The summary aims at ${SUMMARY_AIM} characters; ${SUMMARY_BAND[0]} to ${SUMMARY_BAND[1]} passes clean.`), 'the title table states the band');
  assert.match(t, /release-title-band/);
  assert.match(t, /lead paragraph directly under the summary line/);
  assert.doesNotMatch(t, /drops what sits between the summary line/, 'the old statement that the lead text is dropped is gone');
  assert.match(fs.readFileSync(path.join(ROOT, 'RELEASE-NOTES-TEMPLATE.md'), 'utf8'), /OPTIONAL lead paragraph/);
});

// UMB-433 / pass 15 A-2, A-3: the canon names the opener ceiling and the announcement title ceiling, and the builder's comment is not stale.
test('RELEASE-PATTERN.md names the opener ceiling (a one-capital proper noun lowers) and the 200-character announcement ceiling with the pre-tag --check; the builder carries no stale paragraph -- RED before pass 15', () => {
  const t = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(t, /a summary that opens with a proper noun of ONE leading capital \("Windows", "Linux", "Cloudflare"\) is lowered/, 'A-2: the ceiling');
  assert.match(t, /verb first/);
  assert.match(t, /release-title-cap/);
  assert.match(t, /node scripts\/release-notes\.mjs --check/);
  assert.match(t, /200-character/);
  const src = fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'release-shape.mjs'), 'utf8');
  assert.doesNotMatch(src, /an ordinary word has at most one leading capital/, 'A-3: the df60cba paragraph is gone');
  assert.doesNotMatch(src, /whose first\s+\/\/ TWO characters are both capitals/);
  assert.match(src, /THE CEILING, named/);
});

// BB-19 (signed (1) by the owner): the article repositories' Releases are made by the machine too. The article template carries the SAME bare
// create-release.yml and the three scripts it runs, byte-identical to the overlay's (never a second parser), and its CHANGELOG heading is the
// canon form the one parser reads ("## [X.Y.Z] - YYYY-MM-DD"). The template's own heading used to be "## {{VERSION}}—{{DATE}}": a repository
// born from it could never be parsed (Sprite, born that way, writes "## 2.0.5—2026-10-03").
const lfRead = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const ARTICLE_RELEASE_FILES = ['.github/workflows/create-release.yml', 'scripts/release-notes.mjs', 'scripts/verify-release-shape.mjs', 'scripts/lib/release-shape.mjs'];

test('the article template carries create-release.yml and the three scripts it runs, byte-identical to the overlay (one parser, no second copy of the logic) -- RED before BB-19', () => {
  for (const rel of ARTICLE_RELEASE_FILES) {
    const art = path.join(TEMPLATES, 'article', rel);
    assert.ok(fs.existsSync(art), 'the article template is missing ' + rel);
    assert.equal(lfRead(art), lfRead(path.join(TEMPLATES, 'overlay-coal-skill', rel)), rel + ' differs from the overlay copy');
  }
});

test('the article template\'s CHANGELOG heading is the canon "## [X.Y.Z] - YYYY-MM-DD" with a summary line, and the one parser reads a filled-in copy -- RED before BB-19', async () => {
  const { extractChangelogEntry } = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'release-shape.mjs')).href);
  const raw = lfRead(path.join(TEMPLATES, 'article', 'CHANGELOG.md'));
  assert.match(raw, /^## \[\{\{VERSION\}\}\] - \{\{DATE\}\}$/m, 'the canon heading, a hyphen and brackets');
  assert.doesNotMatch(raw, /^## .*—/m, 'no em-dash version heading');
  const filled = raw.replace('{{VERSION}}', '1.0.0').replace('{{DATE}}', '2026-10-04').replace('{{SUMMARY}}', 'The first published draft of the standard.');
  const e = extractChangelogEntry(filled, '1.0.0');
  assert.equal(e.summary, 'The first published draft of the standard.');
  assert.match(e.sectionsBody, /^### Added/);
});

test('the article skeleton rows own the release workflow and its three scripts, and a no-remote change-request room reads the workflow N/A -- RED before BB-19', async () => {
  const { SKELETON_FILES, NO_REMOTE_NA_FILES } = await import(pathToFileURL(path.join(here, 'lib', 'skeleton-check-lib.mjs')).href);
  for (const kind of ['article', 'article (change-request)']) for (const rel of ARTICLE_RELEASE_FILES) assert.ok(SKELETON_FILES[kind].includes(rel), kind + ' lacks ' + rel);
  for (const kind of ['article (private)', 'private-working']) assert.ok(!SKELETON_FILES[kind].includes('scripts/release-notes.mjs'), kind + ' cuts no public Release and lists no release script');
  assert.ok(NO_REMOTE_NA_FILES['article (change-request)'].includes('.github/workflows/create-release.yml'));
});

test('RELEASE-PATTERN.md says an article repository that cuts version tags carries the same create-release.yml from the article template, one parser, one heading form -- RED before BB-19', () => {
  const t = lfRead(path.join(ROOT, 'RELEASE-PATTERN.md'));
  assert.match(t, /An article repository that cuts version tags carries the same bare `create-release\.yml`/);
  assert.match(t, /templates\/article\//);
});

// UMB-427 ruling 1, second half: Phoenix #10 (hooks-safety.md, amended 2026-10-04, umbrella 75660c42) lets a tool write its OWN project-scoped state
// folder through a realpath-containment helper. The canon .coderabbit.yaml restates the rule for the hooks block, so a patrol stops crying on the
// sanctioned write while it still cries on every other project write. The line carries the conditions, not only the permission.
test('.coderabbit.yaml hooks block: the Sandboxed line names the own project-scoped state folder, the realpath-containment conditions and the shipped-text naming; any other project write stays a finding -- RED before UMB-427', () => {
  const lines = crLines(CR_TEMPLATE);
  const at = lines.findIndex((l) => /^ {8}- Sandboxed:/.test(l));
  assert.ok(at > 0, 'the Sandboxed line exists');
  const line = lines[at];
  assert.match(line, /<project root>\/\.<agent-dir>\/<tool>\//, 'the folder, anchored at the project root');
  assert.match(line, /fs\.realpathSync\.native/, 'resolves both sides the platform way');
  assert.match(line, /both the project root and the candidate/);
  assert.match(line, /not inside that folder itself/, 'containment in the folder, never merely the project root');
  assert.match(line, /fails closed/);
  assert.match(line, /SECURITY\.md or the README/, 'named in the room\'s shipped text');
  assert.match(line, /a delete under it pins each owned directory to its literal realpath and sweeps nothing in a directory it refuses/, 'the delete clause of the amended Phoenix #10 (UMB-456 (1) ix)');
  assert.match(line, /Any other write to the project is a finding/);
  assert.match(line, /except reading the project's own config file from the project root/, 'the older exception is kept');
  assert.ok(!/[\\"]/.test(line), 'no double quote or backslash: the settings editor mangles both');
  assert.equal(lines[at - 1].trim().startsWith('- Deterministic'), true, 'the neighbouring lines did not move');
});

// UMB-456 (4) and UMB2-013: two canon rows in SKILL-REPO-PATTERN.md's Layer 5. The template's gate job already fetches full history; the row says why it must
// and a test holds the template. The `parallel:` row is a PREFER with its measurement beside it (never a MUST: Windows was inside the noise).
const PATTERN = fs.readFileSync(path.join(here, '..', 'SKILL-REPO-PATTERN.md'), 'utf8');
test('published-code ci.yml: the gate job checkout fetches full history and tags (fetch-depth: 0), the shallow default would skip a tag-form check', () => {
  const ci = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'ci.yml'), 'utf8');
  const gate = ci.slice(ci.indexOf('\n  gate:'));
  const checkout = gate.slice(gate.indexOf('actions/checkout'), gate.indexOf('actions/setup-node'));
  assert.match(checkout, /^ {10}fetch-depth: 0$/m);
});

test('SKILL-REPO-PATTERN.md Layer 5 carries the fetch-depth row (MUST where a gate reads a tag) and the parallel row (a PREFER with its measurement, no sweep) -- RED before UMB-456 (4) and UMB2-013', () => {
  const rows = PATTERN.split('\n').filter((l) => l.startsWith('- **'));
  const depth = rows.find((l) => /fetch-depth: 0/.test(l) && /^- \*\*`fetch-depth: 0`/.test(l));
  assert.ok(depth, 'the fetch-depth row exists');
  assert.match(depth, /tag-form check/);
  assert.match(depth, /MUST/);
  const par = rows.find((l) => /^- \*\*`parallel:`/.test(l));
  assert.ok(par, 'the parallel row exists');
  assert.match(par, /prefer/i);
  assert.match(par.split(';')[0], /\(prefer, never MUST$/, 'the headline is a PREFER, stated as one');
  assert.match(par, /Ubuntu 5 to 7 s a job/);
  assert.match(par, /macOS 0 to 3 s/);
  assert.match(par, /Windows inside the noise/);
  assert.match(par, /80 to 168 s/);
  assert.match(par, /five attempts|5 attempts/);
  assert.match(par, /a32338f7/, 'the exemplar');
  assert.match(par, /next `ci\.yml` touch/);
  assert.match(par, /no (dedicated )?sweep/i);
  assert.match(par, /a step that writes the tree another step reads stays sequential/);
});

// CoalBoard's canon half (the CoalWorks chief's 08b, routed 2026-10-08): the auto-merge carve-out is PATCH and MINOR (AGENTS.md, Autonomous GitHub management), so the
// enable step names those two and nothing else. `!= semver-major` let an EMPTY update-type through (a grouped or unclassified PR has none) and any value added later.
test('dependabot-auto-merge (template and this repo\'s copy): the enable step is an allowlist of PATCH and MINOR, never a "not major" test -- RED before the CoalBoard canon ticket', () => {
  for (const f of [path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'dependabot-auto-merge.yml'), path.join(OWN_WF, 'dependabot-auto-merge.yml')]) {
    const ifLine = fs.readFileSync(f, 'utf8').split(/\r?\n/).find((l) => /^ {8}if: .*steps\.meta\.outputs\.update-type/.test(l));
    assert.ok(ifLine, f + ': the enable step has an update-type condition');
    assert.match(ifLine, /steps\.meta\.outputs\.update-type == 'version-update:semver-patch'/);
    assert.match(ifLine, /steps\.meta\.outputs\.update-type == 'version-update:semver-minor'/);
    assert.doesNotMatch(ifLine, /!=|semver-major/, f + ': a "not major" test lets an empty update-type through');
  }
});

// CoalBoard PR 19 #12: the header said every step is gated on scripts/test.mjs, and the checkout step is not (the skip decision needs the tree). The sentence follows the file.
test('coverage.yml: the header says the steps AFTER the checkout are gated, and every step after the checkout is -- RED before the CoalBoard canon ticket', () => {
  const text = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'coverage.yml'), 'utf8').replace(/\r\n/g, '\n');
  const comment = text.slice(0, text.indexOf('\non:\n'));
  assert.doesNotMatch(comment, /Every step is gated/);
  assert.match(comment, /Every step after the checkout is gated on scripts\/test\.mjs existing/);
  const steps = text.slice(text.indexOf('\n    steps:\n')).split(/\n {6}- (?=name:|uses:)/).slice(1);
  assert.ok(steps.length >= 5, 'the steps were found');
  assert.doesNotMatch(steps[0], /^uses: actions\/checkout[^\n]*\n(?:.*\n)*?\s+if:/, 'the checkout carries no gate');
  for (const s of steps.slice(1)) assert.match(s, /\n {8}if: hashFiles\('scripts\/test\.mjs'\) != ''/, 'a gated step: ' + s.split('\n')[0]);
});

// BB-87 (owner 2026-10-08): the wave runner is a canon file pair, and the pattern says what it is and what it refuses. The pair lives in the overlay's lib folder and is outside the
// overlay SET (no workflow runs it), so this row is where a room learns it exists.
test('SKILL-REPO-PATTERN.md Layer 4 carries the wave-run row: waves by the live reading, the room\'s own numbers, VACUOUS as a status, the core never edited in a room -- RED before BB-87', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/wave-run.mjs`'));
  assert.ok(row, 'the row exists');
  assert.match(row, /scripts\/lib\/machine-reading\.mjs/);
  assert.match(row, /templates\/overlay-coal-skill\/scripts\/lib\//, 'adopted by blob id from the overlay lib folder');
  assert.match(row, /fresh reading of the machine says BREATHE/);
  assert.match(row, /the first always runs/);
  assert.match(row, /a run with no finite clock is refused/);
  assert.match(row, /VACUOUS, its own status beside PASS, FAIL, SKIP and NOT-RUN/);
  assert.match(row, /never edited in a room/);
  assert.match(row, /scripts\/lib\/stdout-sync\.mjs/, 'the preload is named');
  assert.match(row, /a POSIX pipe/, 'the tail loss is named');
  assert.match(row, /--file-clock-ms N/, 'the file clock is named');
  assert.match(row, /prefer, after the umbrella auditor's pass/);
  for (const f of ['wave-run.mjs', 'wave-run.test.mjs', 'machine-reading.mjs', 'stdout-sync.mjs']) {
    assert.ok(fs.existsSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', f)), f + ' is in the overlay lib folder');
  }
});

// 08d K1-K3 (order 09f, 2026-10-09): the first POSIX runs of the runner found three defects in it, and the canon's own CI ran no macOS leg to see them first. The row carries what a room
// learned and two opens that are named and not built; node/runtime.md section 6 makes the three-OS matrix a MUST, and this repo's gate job now has the macOS leg.
test('the wave-run row names the TODO rule, the process.exitCode wiring, the floor and the named open; verify-landing.yml runs its tests on macOS too -- RED before 09f', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/wave-run.mjs`'));
  assert.ok(row, 'the row exists');
  assert.match(row, /# TODO/, 'a failing test marked TODO is not a failure');
  assert.match(row, /process\.exitCode/, 'a room entry that ends with process.exit() carries the POSIX pipe hazard itself');
  assert.match(row, /VACUOUS covers only a file with zero tests; [^|]*caught by its floor/, 'a file that loses some tests is the floor\'s to catch');
  assert.match(row, /NAMED OPEN, a canon TODO, not built: [^|]*TAP of a PASS file/, 'the TAP of a PASS file is kept nowhere');
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'verify-landing.yml'), 'utf8').replace(/\r\n/g, '\n');
  // 09g item 12 (d): the Windows leg joins (node/runtime.md section 6 asks for all three), so the matrix names the three and the bash step says it runs under bash
  assert.match(wf, /^ {6}matrix:\n {8}os: \[ubuntu-latest, macos-latest, windows-latest\]$/m, 'the gate job runs on a matrix of the three runners');
  assert.match(wf, /- name: Unit-test every scripts\/\*\.test\.mjs[^\n]*\n {8}shell: bash\n/, 'the unit-test step is a bash loop, so it names its shell for the Windows leg');
  assert.match(wf, /^ {4}runs-on: \$\{\{ matrix\.os \}\}$/m);
  // 19c: the Node 24 legs join; a Node 22 leg keeps its name (the ubuntu one is the required check `verify`), a Node 24 leg is `verify (<os>, node 24)`. 29e: Node 26 joins (Active LTS since 2026-10-28, the Release WG
  // schedule.json read 2026-11-29) and every leg that is not Node 22 carries its Node in its name, so a Node 26 leg can never take the name of the Node 22 leg or of another system's leg.
  assert.match(wf, /^ {8}os: \[ubuntu-latest, macos-latest, windows-latest\]\n {8}node: \[22, 24, 26\]$/m, 'every runner runs Node 22, Node 24 and Node 26');
  assert.match(wf, /^ {10}node-version: \$\{\{ matrix\.node \}\}$/m, 'setup-node takes the leg\'s Node');
  assert.match(wf, /^ {4}name: \$\{\{ matrix\.node != 22 && format\('verify \(\{0\}, node \{1\}\)', matrix\.os, matrix\.node\) \|\| \(matrix\.os == 'ubuntu-latest' && 'verify' \|\| format\('verify \(\{0\}\)', matrix\.os\)\) \}\}$/m, 'the ubuntu leg on Node 22 keeps the check name verify');
  for (const step of ['Secret scan', 'Doc references', 'Verify the landing']) {
    assert.match(wf, new RegExp('- name: ' + step + '[^\\n]*\\n(?: {8}[^\\n]*\\n)*? {8}if: matrix\\.os == \'ubuntu-latest\' && matrix\\.node == 22$', 'm'), step + ' runs on the ubuntu leg on Node 22 only');
  }
});

// 09f item 11, CoalTipple t34: create-release.yml is the workflow of a room that ships NO claude.ai ZIPs, so apart from the sentence that says so it never names a ZIP (the re-point comment was copied
// from claude-ai-zips.yml). The census file's own comments are held to the pointer gate every room runs: no path-shaped token that resolves nowhere, and no count without the command that re-derives it.
test('create-release.yml names no ZIP except where it says it ships none; the census comments carry no path-shaped placeholder and no unsourced count -- RED before 09f', () => {
  for (const dir of ['overlay-coal-skill', 'article']) {
    const lines = fs.readFileSync(path.join(TEMPLATES, dir, '.github', 'workflows', 'create-release.yml'), 'utf8').split(/\r?\n/);
    const named = lines.map((l, i) => [i + 1, l]).filter(([, l]) => /\bZIPs?\b/.test(l) && !/ships NO claude\.ai ZIPs/.test(l));
    assert.deepEqual(named, [], dir + '/create-release.yml names a ZIP in a workflow that ships none');
  }
  const census = fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'git-env-census.mjs'), 'utf8');
  assert.ok(!census.includes('`scripts/lib/...`'), 'the census comment cites scripts/lib/..., a token a room pointer gate refuses');
  assert.ok(!/the same twelve in the same four pinned files/.test(census), 'the header count names no tree and no deriving command');
  assert.ok(!/is pinned in git-env-census\.test\.mjs/.test(census), 'CENSUS_EXEMPT names a pin the canon test does not carry');
});

// 09f item 9 (the umbrella auditor's pass 25, routed through main): the NEVER of "A published version is immutable" names its exceptions inline or has none (AGENTS.md FORCE VOCABULARY), and the posting
// path edits the title, body and tag of a published launch-form Release. The section names that re-point as the second carve-out, only while no stable Release exists, and says the form is re-decided before Immutable Releases.
test('RELEASE-PATTERN.md: the NEVER of the immutability section names the launch-form re-point as its second carve-out, only while no stable Release exists -- RED before 09f', () => {
  const t = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = t.indexOf('## A published version is immutable—NEVER');
  const end = t.indexOf('\n## ', start + 5);
  assert.ok(start >= 0 && end > start, 'the section exists');
  const sec = t.slice(start, end);
  assert.doesNotMatch(sec, /The one sanctioned exception/, 'two carve-outs are named, so "the one" is false');
  assert.match(sec, /two sanctioned exceptions/);
  assert.match(sec, /Back-filling a missed Release/);
  assert.match(sec, /launch-form re-point/);
  assert.match(sec, /the only edit of a published Release's tag the house allows/);
  assert.match(sec, /only while no stable Release exists/);
  assert.match(sec, /Immutable Releases/);
  assert.match(sec, /AR-71 \(a1\)/);
});

// 09g item 12 (b), CoalFace T4 (main's ruling 2026-10-09): the census trusts the room's `gitEnv()` by name and import path and never opens the helper, so a helper that returned process.env
// would pass. The cheaper cure is a row sentence, no interface change: the room keeps a behaviour test of its own helper. R6 (a variable second argument) names the same guard.
test('the census row of SKILL-REPO-PATTERN.md says a room keeps a behaviour test of its git-env.mjs helper, whose gitEnv() never returns process.env -- RED before 09g', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/git-env-census.mjs`'));
  assert.ok(row, 'the row exists');
  assert.match(row, /a room adopting the census keeps a behaviour test of its `git-env\.mjs` helper \(its `gitEnv\(\)` never returns `process\.env`\)/);
  assert.match(row, /trusts the helper by its name and import path and never opens it/, 'the reason is stated beside the sentence');
});

// 14h item 14 (6), CoalFace #1 = CoalLedger #4 (Major): "gh release download ... 2>/dev/null || true" turned an API or network failure into "no prior sums", and decide-upload then answered
// upload-clobber over published assets. The step now lists the Release's assets first: an API failure fails the step, an absent SHA256SUMS.txt is the first-run answer, and a listed one that
// cannot be downloaded fails too. A fake gh stands in for the API, each answer chosen by the test.
const FAKE_GH = [
  '#!/usr/bin/env bash',
  'case "$1 $2" in',
  '  "release view") case "$*" in *isDraft*) if [ -n "${FAKE_STATE_FAIL:-}" ]; then echo "HTTP 502: Bad Gateway" >&2; exit 1; fi; printf "%s\\n" "${FAKE_STATE:-draft 0 0}"; exit 0;; esac; if [ -n "${FAKE_VIEW_FAIL:-}" ]; then echo "HTTP 502: Bad Gateway" >&2; exit 1; fi; printf "%s\\n" "${FAKE_ASSETS:-}"; exit 0;;',
  '  "release download") if [ -n "${FAKE_DL_FAIL:-}" ]; then echo "download failed" >&2; exit 1; fi; out=""; while [ $# -gt 0 ]; do if [ "$1" = "-O" ]; then out="$2"; fi; shift; done; printf "abc  x.zip\\n" > "$out"; exit 0;;',
  'esac',
  'exit 99',
  '',
].join(String.fromCharCode(10));
function existingSums(env, stale = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zips-sums-'));
  MADE.push(dir);
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    if (stale) { fs.writeFileSync(path.join(dir, 'existing-SHA256SUMS.txt'), 'leftover  old.zip\n'); fs.writeFileSync(path.join(dir, 'release-state.txt'), 'draft 9 9\n'); }
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    const r = spawnSync('bash', ['-c', 'PATH="$PWD/bin:$PATH"\n' + stepRun('Check for an already-published SHA256SUMS.txt')], { encoding: 'utf8', timeout: 30000, cwd: dir, env: sandboxEnv(dir, { RELEASE_TAG: 'v1.0.0', ...env }) });
    const stateFile = path.join(dir, 'release-state.txt');
    return { r, downloaded: fs.existsSync(path.join(dir, 'existing-SHA256SUMS.txt')), state: fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : null };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('the already-published SHA256SUMS.txt check tells "asset absent" from "the API failed": a failed listing fails the step (it must never read as a first run) -- RED before 14h (6)', { skip: !HAS_BASH && 'no bash' }, () => {
  const { r, downloaded } = existingSums({ FAKE_VIEW_FAIL: '1' });
  assert.notEqual(r.status, 0, 'a listing that failed is not "no prior sums": ' + r.stdout);
  assert.equal(downloaded, false);
  assert.match(r.stdout + r.stderr, /could not list the assets/);
});
test('the check: a Release with no SHA256SUMS.txt (a first run, or only a similarly named file) succeeds with no file; a listed one is downloaded', { skip: !HAS_BASH && 'no bash' }, () => {
  const none = existingSums({ FAKE_ASSETS: 'a.zip\nSHA256SUMS.txt.bak' });
  assert.equal(none.r.status, 0, none.r.stderr);
  assert.equal(none.downloaded, false, 'SHA256SUMS.txt.bak is not SHA256SUMS.txt');
  const empty = existingSums({ FAKE_ASSETS: '' });
  assert.equal(empty.r.status, 0, empty.r.stderr);
  assert.equal(empty.downloaded, false);
  const there = existingSums({ FAKE_ASSETS: 'a.zip\nSHA256SUMS.txt' });
  assert.equal(there.r.status, 0, there.r.stderr);
  assert.equal(there.downloaded, true);
});
test('the check removes a leftover existing-SHA256SUMS.txt before it looks: a re-run on a workspace that still holds one must not read it as the Release\'s', { skip: !HAS_BASH && 'no bash' }, () => {
  const { r, downloaded } = existingSums({ FAKE_ASSETS: 'a.zip' }, true);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(downloaded, false);
});
// C-t417-12: the check reads the Release's STATE in the same step (draft or published, how many assets, how many ZIPs) and writes it where decide-upload reads it. A failed read fails the step, as the listing does, and a state left by
// an earlier run on the same workspace is removed before the look.
test('the check writes the Release state beside the sums: a draft, and a published one with its asset and ZIP counts; a leftover state file is replaced', { skip: !HAS_BASH && 'no bash' }, () => {
  assert.equal(existingSums({ FAKE_ASSETS: '' }).state, 'draft 0 0\n', 'a draft with nothing on it');
  assert.equal(existingSums({ FAKE_ASSETS: 'a.zip', FAKE_STATE: 'published 1 1' }).state, 'published 1 1\n');
  assert.equal(existingSums({ FAKE_ASSETS: '', FAKE_STATE: 'published 0 0' }).state, 'published 0 0\n');
  assert.equal(existingSums({ FAKE_ASSETS: 'a.zip' }, true).state, 'draft 0 0\n', 'the state left by an earlier run is not read');
});
// CodeRabbit on #287 (RELEASE-PATTERN.md, the back-fill sentence): the quoted reason belongs to the Release with no asset at all, and the other two published cases have their own reasons in the decision's module.
test('RELEASE-PATTERN.md gives each published-without-sums reason to its own case, and the reasons it names are the module\'s (RED before 12-02a)', async () => {
  const doc = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  const para = doc.split('\n').find((l) => l.startsWith('A back-fill meets one more case'));
  assert.ok(para, 'the back-fill paragraph');
  assert.match(para, /for one with no asset at all, "published without assets: this version ships without ZIPs"/);
  assert.match(para, /for one that holds ZIPs, that it is published and holds ZIPs but no `SHA256SUMS\.txt` beside them/);
  assert.match(para, /for one that holds other assets and no ZIP, that it holds assets but no ZIPs and no sums/);
  const { decideUpload } = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'asset-upload-mode.mjs')).href);
  assert.match(decideUpload(null, 'x', { draft: false, assets: 0, zips: 0 }).reason, /^published without assets: this version ships without ZIPs/);
  assert.match(decideUpload(null, 'x', { draft: false, assets: 2, zips: 1 }).reason, /published and holds ZIPs but no SHA256SUMS\.txt beside them/);
  assert.match(decideUpload(null, 'x', { draft: false, assets: 1, zips: 0 }).reason, /holds assets but no ZIPs and no SHA256SUMS\.txt/);
});

// CodeRabbit on #288: the back-fill paragraph listed a tag that predates the packaging scripts among the cases the ZIP workflow answers "fail". Neither path reaches the decide step.
test('RELEASE-PATTERN.md says what a tag that predates the packaging scripts gets, on both paths, and the packaging step behaves so -- RED before 03d', { skip: !HAS_BASH && 'no bash' }, () => {
  const lines = fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8').split(/\r?\n/);
  const backFill = lines.find((l) => l.startsWith('A back-fill meets one more case'));
  assert.ok(backFill, 'the back-fill paragraph');
  assert.doesNotMatch(backFill, /predates the packaging scripts, or/, 'that tag is not listed among the cases answered "fail"');
  assert.match(backFill, /Where the tag carries its own packaging scripts/);
  const older = lines.find((l) => l.startsWith('A tag that PREDATES the packaging scripts'));
  assert.ok(older, 'its own paragraph');
  for (const want of [/`package=false`/, /notice/, /not a tag push/, /title and body/, /`exit 1` at the packaging check/, /`scripts\/verify\.mjs`/, /`scripts\/build-claude-ai-zips\.mjs`/, /before any Release is written/]) assert.match(older, want);
  const body = stepRun('Check the tag carries its own packaging scripts');
  for (const [event, scripts, status, output] of [['push', false, 1, ''], ['workflow_dispatch', false, 0, 'package=false\n'], ['push', true, 0, 'package=true\n']]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-step-'));
    MADE.push(dir);
    try {
      if (scripts) { fs.mkdirSync(path.join(dir, 'scripts')); for (const f of ['verify.mjs', 'build-claude-ai-zips.mjs']) fs.writeFileSync(path.join(dir, 'scripts', f), ''); }
      const out = path.join(dir, 'output.txt'); fs.writeFileSync(out, '');
      const env = { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, SYSTEMROOT: process.env.SYSTEMROOT, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir, EVENT: event, RELEASE_TAG: 'v0.0.1', GITHUB_OUTPUT: out };
      const r = spawnSync('bash', ['-c', body], { encoding: 'utf8', timeout: 30000, cwd: dir, env });
      assert.equal(r.status, status, event + ': ' + r.stdout + r.stderr);
      assert.equal(fs.readFileSync(out, 'utf8'), output, event);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

// The umbrella auditor's 01l 1.e: the line printed for a Release with no sums states the fact and leaves the verdict to the decide step, so a published Release the decide step is about to fail is never called "a first run".
test('the check line for a Release with no SHA256SUMS.txt states the fact and not the verdict: a published one is not called a first run', { skip: !HAS_BASH && 'no bash' }, () => {
  for (const state of ['draft 0 0', 'published 1 1', 'published 0 0']) {
    const r = existingSums({ FAKE_ASSETS: state === 'published 1 1' ? 'a.zip' : '', FAKE_STATE: state }).r;
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no SHA256SUMS\.txt on the Release of v1\.0\.0/, state);
    assert.doesNotMatch(r.stdout, /first run/, state + ': the step does not rule');
  }
});
test('the check: a Release state that cannot be read fails the step and leaves no state file, never a draft by default', { skip: !HAS_BASH && 'no bash' }, () => {
  const { r, state } = existingSums({ FAKE_ASSETS: 'a.zip', FAKE_STATE_FAIL: '1' });
  assert.notEqual(r.status, 0, r.stdout);
  assert.equal(state, null);
  assert.match(r.stdout + r.stderr, /could not read the state of the Release/);
});
test('the decide step hands decide-upload the state file the check wrote', () => {
  const wf = fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', '.github', 'workflows', 'claude-ai-zips.yml'), 'utf8');
  assert.match(wf, /decide-upload\.mjs dist-claude-ai\/SHA256SUMS\.txt existing-SHA256SUMS\.txt --state-file release-state\.txt/);
});
test('the check: a SHA256SUMS.txt that is listed but cannot be downloaded fails the step, never "no prior sums" -- RED before 14h (6)', { skip: !HAS_BASH && 'no bash' }, () => {
  const { r, downloaded } = existingSums({ FAKE_ASSETS: 'SHA256SUMS.txt', FAKE_DL_FAIL: '1' });
  assert.notEqual(r.status, 0);
  assert.equal(downloaded, false);
  assert.match(r.stdout + r.stderr, /could not be downloaded/);
});

// 14h item 14 (9), CoalLedger #5 (Major) and CoalBoard's canon-deferred thread: the canon fixed the `!= semver-major` hole in c015c4b, but seven of the eight rooms still carry it (CoalMine's allowlist is written with
// contains(fromJSON(...))). The class is now a standing row of the pattern, so a room reading it has the rule and not only the template, and the canon's two copies are held to the env-var URL as well.
test('SKILL-REPO-PATTERN.md states the auto-merge enable step as an allowlist the rooms take, and both canon copies pass the PR URL through env -- RED before 14h (9)', () => {
  const bullet = PATTERN.split('\n').find((l) => l.startsWith('- **`dependabot-auto-merge.yml`'));
  assert.ok(bullet, 'the bullet exists');
  assert.match(bullet, /ALLOWLIST of patch and minor/);
  assert.match(bullet, /`version-update:semver-patch` and `version-update:semver-minor`/);
  assert.match(bullet, /`!= version-update:semver-major` .*empty update-type/);
  assert.match(bullet, /`PR_URL`/);
  assert.match(bullet, /`timeout-minutes`/);
  for (const f of ['.github/workflows/dependabot-auto-merge.yml', 'templates/published-code/.github/workflows/dependabot-auto-merge.yml']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.match(text, /run: gh pr merge --squash --auto "\$PR_URL"/, f + ': the URL goes through the environment');
    assert.doesNotMatch(text, /run: gh pr merge[^\n]*\$\{\{/, f + ': no expression is interpolated into the script');
  }
});

// 14h item 14 (11) G-1, CoalTipple t24 row 3 (zizmor, cache-poisoning): actions/setup-node enables a package-manager cache by default when it can, and a cache restored into a job that holds
// `contents: write` and publishes a Release is a poisoning path from a less-privileged run. Every setup-node step of a workflow whose job writes contents opts out (input `package-manager-cache`,
// verified in the action.yml of the pinned commit 820762786026740c76f36085b0efc47a31fe5020, read 2026-10-14).
test('every actions/setup-node step in a workflow whose job holds contents: write sets package-manager-cache: false -- RED before 14h (11)', () => {
  const files = ['templates/overlay-coal-skill/.github/workflows/create-release.yml', 'templates/overlay-coal-skill/.github/workflows/claude-ai-zips.yml', 'templates/article/.github/workflows/create-release.yml', '.github/workflows/update-readme.yml'];
  for (const rel of files) {
    const lines = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n').split('\n');
    assert.ok(lines.some((l) => /^\s+contents: write/.test(l)), rel + ' holds a write job');
    const at = lines.map((l, i) => [l, i]).filter(([l]) => /uses: actions\/setup-node@/.test(l)).map(([, i]) => i);
    assert.ok(at.length >= 1, rel + ' sets up node');
    for (const i of at) {
      let end = i + 1;
      while (end < lines.length && !/^\s{6}- /.test(lines[end]) && !/^\s{4}\S/.test(lines[end])) end++;
      assert.ok(lines.slice(i, end).some((l) => /^\s+package-manager-cache: false\s*(#.*)?$/.test(l)), `${rel}:${i + 1}: setup-node without package-manager-cache: false in a job that can write contents`);
    }
  }
});

test('zizmor.yml runs the workflow analyser over this repository\'s workflows and the canon templates, read-only, from the one SHA-256-pinned wheel, report-only by one flag (G-1; 14h3: no third-party action)', () => {
  const t = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'zizmor.yml'), 'utf8').replace(/\r\n/g, '\n');
  const code = t.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(code, /zizmorcore\//, 'the org allowlist refuses that action: the run never started (14h3)');
  assert.match(code, /zizmor==\d+\.\d+\.\d+ --hash=sha256:[0-9a-f]{64}\b/, 'zizmor itself is pinned by version and by the wheel hash');
  assert.match(code, /pip" install [^\n]*--require-hashes[^\n]*--only-binary=:all:/, 'pip refuses an unhashed or source install');
  assert.match(code, /-path '\*\.github\/workflows\/\*'/, 'the find reaches this repository\'s own .github/workflows and the templates\' (a `*/.github` pattern misses the root one)');
  assert.match(code, /find \.github\/workflows templates /, 'the canon templates are scanned beside this repository\'s own workflows');
  assert.match(code, /--offline --no-exit-codes --format=plain/);
  assert.match(code, /--offline --no-exit-codes --format=github/);
  assert.doesNotMatch(code, /security-events: write|contents: write/, 'a read-only job');
  assert.doesNotMatch(code, /continue-on-error/, 'report-only is the one flag --no-exit-codes: a real error of the tool is still red');
  assert.match(code, /workflow_dispatch:/);
  assert.match(code, /persist-credentials: false/);
  assert.match(code, /timeout-minutes: \d+/);
  assert.match(code, /group: zizmor-\$\{\{ github\.ref \}\}\n\s+cancel-in-progress: true/);
  assert.match(t, /delete `--no-exit-codes` from the step/, 'the header names the one-flag switch');
});

test('SKILL-REPO-PATTERN.md states the workflow analyser (G-1): where it runs, that it is report-only with a one-line switch, and the setup-node opt-out -- RED before 14h (11)', () => {
  const bullet = PATTERN.split('\n').find((l) => l.startsWith('- **A workflow static analyser runs in CI'));
  assert.ok(bullet, 'the bullet exists');
  assert.match(bullet, /`\.github\/workflows\/zizmor\.yml`/);
  assert.match(bullet, /REPORT-ONLY for its first runs \(`markdownlint\.yml` was too, until its whole list was answered and its report-only switch came off\)/);
  assert.match(bullet, /`--no-exit-codes`/);
  assert.match(bullet, /SHA-256/);
  assert.match(bullet, /org's allowlist/);
  assert.match(bullet, /`package-manager-cache: false`/);
});

// 14h item 14 (1), CoalBoard t34 (a): create-release.yml is the workflow of a room with NO build step, so its re-point comment must not say the step sits "after every build" (CodeRabbit's wording was accurate;
// the sentence was copied from claude-ai-zips.yml, which does build). Both copies of create-release.yml say what is true; claude-ai-zips.yml keeps its sentence.
test('create-release.yml does not claim a build step the file does not have -- RED before 14h (1)', () => {
  for (const rel of ['templates/overlay-coal-skill/.github/workflows/create-release.yml', 'templates/article/.github/workflows/create-release.yml']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(text, /after every build/, rel);
    assert.match(text, /after every check above \(the derive step and its file check\), so a failed derive leaves the old Release as it/, rel);
  }
  assert.match(fs.readFileSync(path.join(ROOT, 'templates/overlay-coal-skill/.github/workflows/claude-ai-zips.yml'), 'utf8'), /after every build and check above/);
});

// 14h item 14 (8): a file the rooms copy by blob names no path that only the umbrella holds. The census vectors cited a chief's scratchpad list, which no clone can open; the list is the file now.
test('the census files the rooms copy cite no scratchpad path (a path no clone can open) -- RED before 14h (8)', () => {
  for (const name of ['git-env-census.mjs', 'git-env-census.vectors.mjs', 'git-env-census.test.mjs']) {
    const rel = `templates/overlay-coal-skill/scripts/lib/${name}`;
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, rel), 'utf8'), /scratchpad[\\/]/, rel);
  }
});

// 14h item 14 (10 #3), CoalLedger PR #20: the workflow header called 200 characters claude.ai's cap, while the build script beside it says claude.ai's page states 1,024 and 200 is a conservative trim kept until a real
// upload at the longer length is on record (UMB-333). A comment that contradicts the script beside it misleads whoever reads the workflow alone, so the two say one thing.
test('claude-ai-zips.yml names 200 as the conservative trim and 1,024 as the stated platform limit, as build-claude-ai-zips.mjs does -- RED before 14h (10 #3)', () => {
  const wf = fs.readFileSync(path.join(ROOT, 'templates/overlay-coal-skill/.github/workflows/claude-ai-zips.yml'), 'utf8').split(/\r?\n/).slice(0, 12).join('\n');
  const build = fs.readFileSync(path.join(ROOT, 'templates/overlay-coal-skill/scripts/build-claude-ai-zips.mjs'), 'utf8').split(/\r?\n/).slice(0, 14).join('\n');
  assert.match(build, /1,024-char limit, so the 200 trim is conservative/, 'the script says it');
  assert.doesNotMatch(wf, /skill-listing description cap is 200/, 'the header no longer calls 200 the cap');
  assert.match(wf, /1,024/, 'the header names the stated limit');
  assert.match(wf, /conservative/, 'the header names 200 as a conservative trim');
  assert.match(wf, /until one real upload at the/, 'the header names what keeps the trim');
});

// BB-98 (b), 2026-10-09: GitHub's default policy blocks the `pull_request_target` event in public repositories (workflow execution protections; from 2026-12-02 since the move of 29d). The
// canon says no new workflow adopts it, and the templates and this repo's own workflows carry none (a grep over 85 workflows of the org, its templates and the rooms found none).
test('no template or own workflow uses the pull_request_target event, and SKILL-REPO-PATTERN.md bans adopting it -- RED before BB-98 (b)', () => {
  const offenders = ALL_WORKFLOWS().filter((f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).some((l) => !l.trim().startsWith('#') && /\bpull_request_target\b/.test(l)));
  assert.deepEqual(offenders.map((f) => path.relative(ROOT, f)), []);
  const row = PATTERN.split('\n').find((l) => /^- \*\*`pull_request_target` is never adopted/.test(l));
  assert.ok(row, 'the row exists');
  assert.match(row, /public repositories from 2026-12-02/);
  assert.doesNotMatch(row, /from 2026-11-02/, 'GitHub moved enforcement from 2026-11-02 to 2026-12-02 (changelog of 2026-11-02, read 2026-11-29)');
  assert.match(row, /a new workflow never adopts it/);
  assert.match(row, /a job that must read a secret on an outside pull request waits for the belt's own event policy/);
});

// BB-98 (c), 2026-10-09: the two org defaults a new repository is born under are written where the canon lists what a repo inherits, so nobody re-derives them from the dashboard.
test('SERIES-CANON.md records the org defaults a new repo inherits: Dependabot malware alerts (public only) and commit comments disabled -- RED before BB-98 (c)', () => {
  const rows = fs.readFileSync(path.join(ROOT, 'SERIES-CANON.md'), 'utf8').split(/\r?\n/);
  const mal = rows.find((l) => l.startsWith('| Org default: Dependabot malware alerts |'));
  assert.ok(mal, 'the malware row exists');
  assert.match(mal, /TheColliery baseline/);
  assert.match(mal, /not available for the private configuration on the Free plan/i);
  const cc = rows.find((l) => l.startsWith('| Org default: commit comments |'));
  assert.ok(cc, 'the commit-comments row exists');
  assert.match(cc, /Disabled by default/);
  assert.match(cc, /a repository may override/);
  assert.match(cc, /existing comments stay/);
  for (const r of [mal, cc]) assert.equal(r.split('|').length, 6, 'four cells, one per column (the kind column and three kinds)');
});

// ---- 08d D1/D3 (2026-10-09): the git-spawn census is a canon file set, and the canon's own carriers pass it ----
// The portable part (the witness list as a corpus) is templates/overlay-coal-skill/scripts/lib/git-env-census.test.mjs; what needs the .github repository's own files is here.
const CARRIER_DIRS = ['scripts', 'templates/published-code/scripts', 'templates/article/scripts'];
const readText = (rel) => fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
// The canon secret gate keeps GIT_INDEX_FILE BY DESIGN (commit mode reads the commit's own index, which a hook names through that variable), and GIT_INDEX_FILE is outside the three
// GIT_ names the rule allows, so its two git spawns are findings the census is right to give. It is the ONE pinned carrier, at this blob; any edit spends the pin. The Bankfire source test was
// the second until Bankfire returned gitEnv()'s literal alone (bd328f2e, 2026-10-09): it now passes the census with no pin, like the gate test.
const GATE_PIN = { rel: 'scripts/secret-gate.mjs', blob: 'b91dc4bcfcaba12c9822b3bbe0e6aaf6d9ba24fb', why: 'canon secret gate: keeps GIT_INDEX_FILE and GIT_CEILING_DIRECTORIES by design (its gitEnv() copies process.env minus the other GIT_ names); the census counts gitIn\'s execFileSync, the one finding, and the streamed cat-file child (started by spawn, which the census does not count, its rule 5) takes the same gitEnv()' };

test('the canon secret-gate test passes the canon census with no pin: it builds every git environment from named keys, in all three places it lives -- RED before 08d D3', () => {
  for (const dir of CARRIER_DIRS) {
    const rel = `${dir}/secret-gate.test.mjs`;
    const r = scanGitSpawns([{ rel, text: readText(rel) }], []);
    assert.deepEqual(r.findings, [], `${rel} is refused by the census`);
    assert.ok(r.calls >= 3, `${rel}: the census counted ${r.calls} git spawns`);
    assert.equal(r.safe, r.calls, rel);
  }
});

test('the Bankfire source test passes the canon census with no pin, in all three places it lives: gitEnv() returns its literal of named keys alone -- RED while the pinned copy (cc3939db) stood', () => {
  for (const dir of CARRIER_DIRS) {
    const rel = `${dir}/secret-scan.test.mjs`;
    const text = readText(rel);
    const r = scanGitSpawns([{ rel, text }], []);
    assert.deepEqual(r.findings, [], `${rel} is refused by the census`);
    assert.ok(r.calls >= 5, `${rel}: the census counted ${r.calls} git spawns`);
    assert.equal(r.safe, r.calls, rel);
    assert.ok(!/\.\.\.process\.env|Object\.entries\(process\.env\)/.test(text), `${rel} copies no process environment`);
  }
});

// UMB4-253 (1): the carried link test gave its git children the node children's helper, which spreads its parameter; the census refuses that (a caller could hand it the whole environment).
test('the carried front-door-links test passes the canon census with no pin, in both places it lives, and a git spawn in it handed a whole environment is still refused -- RED before UMB4-253', () => {
  for (const dir of ['scripts', 'templates/published-code/scripts']) {
    const rel = `${dir}/front-door-links.test.mjs`;
    const text = readText(rel);
    const r = scanGitSpawns([{ rel, text }], []);
    assert.deepEqual(r.findings, [], `${rel} is refused by the census`);
    assert.equal(r.calls, 4, `${rel}: the census counted ${r.calls} git spawns`);
    assert.equal(r.safe, r.calls, rel);
    // the control: the probe's environment swapped for the whole one, directly and through the helper that spreads its parameter
    const probe = "spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 10000, env: ";
    const at = text.indexOf(probe) + probe.length;
    assert.ok(at >= probe.length, `${rel}: the git probe is where it was`);
    const end = text.indexOf(' });', at);
    for (const env of ['process.env', 'childEnv(process.env)', '{ ...process.env }']) {
      const planted = scanGitSpawns([{ rel, text: text.slice(0, at) + env + text.slice(end) }], []);
      assert.equal(planted.findings.length, 1, `${rel}: env: ${env} is refused`);
    }
  }
});

test('the canon secret gate is the ONE pinned carrier: unpinned its counted git spawn is a finding, its uncounted streamed spawn takes the same gitEnv(), pinned at its blob it is exempt and says so, and an edit spends the pin', () => {
  for (const dir of CARRIER_DIRS) {
    const rel = `${dir}/secret-gate.mjs`;
    const text = readText(rel);
    const bare = scanGitSpawns([{ rel, text }], []);
    assert.equal(bare.findings.length, 1, `${rel}: the gate's one counted spawn, no more`);
    assert.ok(bare.findings.every((f) => /execFileSync\('git'/.test(f)), rel);
    // the census does not count a spawn call (its rule 5), so the streamed cat-file child is held here by its text: one, and on the same gitEnv()
    const streamed = text.match(/\bspawn[(]'git', [^\n]*/g) || [];
    assert.equal(streamed.length, 1, `${rel}: one streamed git spawn`);
    assert.match(streamed[0], /env: gitEnv\(\) \}\);\r?$/, `${rel}: the streamed child takes gitEnv()`);
    assert.equal(gitBlobId(text), GATE_PIN.blob, `${rel} changed: re-read the pin's reason, then update GATE_PIN`);
    const pinned = scanGitSpawns([{ rel, text }], [{ ...GATE_PIN, rel }]);
    assert.deepEqual([pinned.findings, pinned.exempted], [[], 1], rel);
    assert.ok(scanGitSpawns([{ rel, text: text + '\n' }], [{ ...GATE_PIN, rel }]).findings.length === 1, 'one added byte spends the pin');
  }
});

test('the canon release-notes.mjs and its test (the list\'s P1 and P2) read clean with no pin, and are counted', () => {
  for (const rel of ['templates/overlay-coal-skill/scripts/release-notes.mjs', 'templates/overlay-coal-skill/scripts/release-notes.test.mjs']) {
    const r = scanGitSpawns([{ rel, text: readText(rel) }], []);
    assert.deepEqual(r.findings, [], rel);
    assert.ok(r.calls >= 1 && r.safe === r.calls, rel);
  }
});

test('the three places a secret-scan or secret-gate file lives hold the same bytes, and the secret-scan test is the canon\'s carried file (a room adds its own cases in a file of its own name, 21j): the scanner parity contract -- RED before 08d D3', () => {
  for (const name of ['secret-scan.test.mjs', 'secret-gate.test.mjs', 'secret-gate.mjs', 'secret-gate-2.test.mjs', 'secret-gate-3.test.mjs', 'secret-gate-4.test.mjs', 'secret-gate-5.test.mjs', 'secret-scan-2.test.mjs', 'secret-scan-3.test.mjs']) {
    const blobs = CARRIER_DIRS.map((d) => gitBlobId(readText(`${d}/${name}`)));
    assert.equal(new Set(blobs).size, 1, `${name} differs between the three places: ${blobs.join(' ')}`);
  }
  assert.ok(gitBlobId(readText('scripts/secret-scan.test.mjs')).startsWith('22ebc5ee'), 'the carried secret-scan test changed: the canon owns it, so move this pin in the same unit and re-copy it byte for byte into the three places');
});

// THE ONE TEXT of the update step: the two constants and the three lines below, as this file has them on the default branch. A room copies them from there, letter for letter, and from no earlier commit.
test('the update command and the line a hook prints when a check is due are one agreed text, whole, and neither names another way to check', () => {
  const text = readText('templates/overlay-coal-skill/commands/update.md').replace(/\s+/g, ' ');
  const sentence = "Read the newest published version from the repository's GitHub releases page or API. If only git is at hand, change to your home folder first (in cmd with `cd /d \"%USERPROFILE%\"`) and, only if that worked, run `git --git-dir=/dev/null ls-remote --refs --tags --sort=-v:refname https://github.com/TheColliery/{{TOOL}}.git` there, in the same shell call; in PowerShell or cmd on Windows, run the same line with `--git-dir=NUL` instead. Never run it from the folder of the project you are working in; where that is your home folder, do not ask git: step 1 has no answer.";
  const later = "With no network, or no answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy), without asking for it now";
  assert.equal(text.split(sentence).length, 2, 'the sentence stands once, letter for letter');
  assert.doesNotMatch(text.replace(sentence, ''), /\bgit (?:-|[a-z])/, 'no second git command beside it');
  assert.ok(text.includes(later + '; step 3 needs no network. Never assume git, a network or a version.'), 'every reader has a next step, and the cadence can be set with no network');
  assert.ok(text.includes("with the `version` in the installed plugin's own `.claude-plugin/plugin.json` (the plugin's folder, never the project's)"), 'the installed version is read in the plugin, never in the project');
  assert.match(text, /OFFER `claude plugin update/, 'the update itself is offered, never run');
  const steps = 'steps 1 and 2 of the /{{TOOL}}:update command (`commands/update.md` in the plugin\'s folder) as they are written there, and check in no other way. ' + later + '. The hook only scheduled this.';
  assert.deepEqual(readText('templates/overlay-coal-skill/OVERLAY-README.md').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('[self-update due]')), [
    '[self-update due] Offer the update check; on a yes, do ' + steps,
    '[self-update due] Standing consent for the check (updateMode auto): do now ' + steps,
    '[self-update due] Reminder only (updateMode remind): tell the user in one line that an update check is due and that /{{TOOL}}:update runs it. Do not check and do not ask.',
  ], 'the three lines of the hook, letter for letter: they send the reader to the command and tell no check of their own');
});

test('the public hooks say what the secret scan does NOT catch, including a token header with a scheme word: the answer to CoalMine LOW-1 -- the scan-limit sentence', () => {
  for (const rel of ['templates/published-code/.githooks/pre-commit', 'templates/published-code/.githooks/pre-push', 'templates/article/.githooks/pre-commit', 'templates/article/.githooks/pre-push']) {
    const text = readText(rel).replace(/\r?\n#\s*/g, ' ');
    assert.match(text, /an HTTP authentication header whose value is a scheme and a token \(Authorization: Bearer <key>, X-Api-Token: Bearer <key>\) unless that token is provider-shaped/, rel);
    assert.match(text, /does NOT catch a credential inside a URL or connection string/, rel);
  }
});

test('SKILL-REPO-PATTERN.md Layer 4 carries the git-env-census row: one rule, the token census, the witness corpus, no pin shipped, the two ceilings, adopted by blob -- RED before 08d D3', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/git-env-census.mjs`'));
  assert.ok(row, 'the row exists');
  for (const re of [/git-env-census\.vectors\.mjs/, /git-env-census\.test\.mjs/, /GIT_CONFIG_NOSYSTEM: '1'/, /never a copy, a spread or a filter of `process\.env`/, /TOKEN census/, /F1-F60/, /R1-R5/, /P1-P7/, /ships NO pin/, /R4 a spawner written with a unicode escape/, /R5 a command built by concatenation/, /adopted by blob id from `templates\/overlay-coal-skill\/scripts\/lib\/`/, /MUST for the rule \(UMB-456 \(2\)\)/]) {
    assert.match(row, re);
  }
  for (const f of ['git-env-census.mjs', 'git-env-census.vectors.mjs', 'git-env-census.test.mjs']) {
    assert.ok(fs.existsSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', f)), f + ' is in the overlay lib folder');
  }
});

// 14h3 (zizmor startup_failure, run 38565145841, 2026-10-14): the org allows an action only if it is owned by TheColliery, created by GitHub, or matches the org's patterns, and every action must be
// pinned to a full SHA. A workflow that names any other action never starts: GitHub refuses it before a job exists, so no step of a run can show it. The patterns below are read from the org's own
// refusal text on that run (the org policy is the owner's, GET /orgs/TheColliery/actions/permissions); a new pattern the owner adds is added here in the same unit.
const ORG_ALLOWED_ACTIONS = [/^TheColliery\//, /^actions\//, /^github\//, /^DavidAnson\/markdownlint-cli2-action$/, /^dependabot\/fetch-metadata$/, /^ossf\/scorecard-action$/, /^pypa\/gh-action-pypi-publish$/];
test('every action this repository\'s workflows and the canon templates use is one the org allows, pinned to a full SHA -- RED while zizmor.yml named zizmorcore/zizmor-action (a startup failure no step can show) -- 14h3', () => {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const p = `${dir}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) files.push(p); } };
  walk('.github/workflows'); walk('templates');
  assert.ok(files.length >= 20, 'the walk finds the workflows it polices: ' + files.length);
  const bad = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    for (const m of text.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
      const ref = m[1];
      if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
      const [name, pin] = ref.split('@');
      const repo = name.split('/').slice(0, 2).join('/');
      if (!ORG_ALLOWED_ACTIONS.some((re) => re.test(repo))) bad.push(`${f}: ${repo} is not on the org's allowlist`);
      if (!/^[0-9a-f]{40}$/.test(pin || '')) bad.push(`${f}: ${ref} is not pinned to a full commit SHA`);
    }
  }
  assert.deepEqual(bad, []);
});

// 2026-11-02b (AR-71 (b) VM-01.01, the owner's 2026-09-29 signature, and the absence line of BB-386 (d)): the response-time sentence, word for word, in every file that
// states the security response line; the fixed-SLA wording is gone from all of them.
test('the response-time sentence (AR-71 (b) VM-01.01) is word for word in the org default SECURITY.md, the published-code SECURITY.md and DOC-PATTERN row 2, the sentence on a vulnerability still unfixed stands right behind it, and no fixed-SLA wording remains there -- RED before 2026-11-02b, and before 2026-12-30g for the second sentence', () => {
  const SENT = "We acknowledge a report within 5 days, send an assessment within 10 days, and disclose publicly once the fix ships, or at 90 days at most. During an absence announced on the maintainer's GitHub profile, the 5 days count from the first day back."
    + " A vulnerability still unfixed at 90 days is disclosed in the same places and by the same rule as a fixed one, and the entry says that no fix exists yet.";
  for (const rel of [path.join('.github', 'SECURITY.md'), path.join('templates', 'published-code', 'SECURITY.md'), 'DOC-PATTERN.md']) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(t.includes(SENT), rel + ' carries the two sentences word for word');
    assert.doesNotMatch(t, /fixed[ -]SLA|fixed response[ -]time/i, rel + ' keeps no fixed-SLA wording');
  }
});
test('DOC-PATTERN: contributions come under the outbound licence, and a repository under a proprietary licence states its own terms -- RED before 2026-12-30g', () => {
  const row = fs.readFileSync(path.join(ROOT, 'DOC-PATTERN.md'), 'utf8').split('\n').filter((l) => l.startsWith('| 7 | License & Conduct |'));
  assert.equal(row.length, 1);
  assert.match(row[0], /inbound contributions are licensed under that same outbound licence.*; a repository under a proprietary licence states its own terms for contributions instead, /);
});

// 2026-12-03h (UMB4-168): the two-gate advisory rule. Gate one decides the CHANGELOG heading, gate two whether an advisory is drafted too; the two SECURITY.md files say it to a reporter.
const TWO_GATE_PROMISE = 'disclosed once a fix ships: every fixed vulnerability is named under Security in the changelog, and one that breaks a security promise the project makes is also published as a GitHub security advisory, unless its impact is limited or it reaches a niche configuration only.';
const TWO_GATE_SCOPE = 'A vulnerability an outsider can reach is always named under Security in the changelog; it gets an advisory as well when it breaks a security promise the project states or plainly implies, its impact is not limited, and it reaches more than a niche configuration.';

// SECURITY.md promises that a vulnerability still unfixed at 90 days is disclosed by the same rule as a fixed one, so the advisory's own pattern has to let one out without a patched version.
test('ADVISORY-PATTERN.md carries an advisory for a vulnerability that is still unfixed at 90 days -- RED before 2026-12-31a', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); const text = read('ADVISORY-PATTERN.md');
  for (const s of [
    'Never empty for a fixed vulnerability. For one still unfixed at 90 days it stays empty, the body says that no fix exists yet, and it is set the day a fix ships.',
    'for the patched version of a fixed vulnerability, for at least one CWE',
    'and to any other vulnerability a room would announce, fixed or still unfixed at 90 days.',
    'every field set (the patched version is empty only for a vulnerability still unfixed at 90 days, and the body then says that no fix exists yet)',
  ]) assert.ok(text.includes(s), s);
  assert.doesNotMatch(text, /no house advisory leaves it empty/);
  assert.ok(read('DOC-PATTERN.md').includes('A security advisory a room drafts follows [ADVISORY-PATTERN.md]'));
});

test('ADVISORY-PATTERN.md holds two gates, cites the CVE program\'s rules 4.2.1 and names the five rulings -- RED before UMB4-168', () => {
  const text = fs.readFileSync(path.join(ROOT, 'ADVISORY-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  for (const h of ['## The gates: is this finding a vulnerability, and does it also get an advisory', '### Gate one: is it a vulnerability', '### Gate two: does the entry also get an advisory']) assert.ok(lines.includes(h), 'the heading: ' + h);
  const gates = text.slice(text.indexOf('\n## The gates:'), text.indexOf('\n## What GitHub says'));
  assert.match(gates, /CVE Numbering Authority Operational Rules, version 4\.2\.1\]/);
  assert.doesNotMatch(text, /(?:v|version )4\.1\.0\b/, 'the superseded edition is cited nowhere');
  const rulings = gates.slice(gates.indexOf('**The five rulings under this gate**'));
  assert.deepStrictEqual(rulings.split('\n').filter((l) => l.startsWith('| Co')).map((l) => /(BB-\d+|GHSA-[0-9a-z-]{14})/.exec(l)?.[1]), ['BB-708', 'BB-718', 'BB-717', 'BB-684', 'GHSA-gmqp-9mmj-9grj']);
});

test('the CHANGELOG rule, the release body row and the index line carry the two gates -- RED before UMB4-168', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'DOC-PATTERN.md'), 'utf8');
  assert.match(doc, /\*\*Which heading a fix goes under is one question: is the defect a vulnerability \(MUST\)\.\*\*/);
  assert.match(doc, /\*\*A fixed vulnerability is always named under `### Security` in the CHANGELOG/);
  assert.match(fs.readFileSync(path.join(ROOT, 'RELEASE-PATTERN.md'), 'utf8'), /names it under its own `### Security` heading, with the advisory or the assigned CVE where one exists/);
  assert.ok(doc.includes('or by crossing a security boundary (network to machine, one user to another)'), 'the CHANGELOG rule names both routes of gate one');
  assert.ok(doc.includes('A fix that fails the first gate (the defect is not a vulnerability') && doc.includes('it makes no security promise of the product untrue, its impact is limited, or it reaches a niche configuration only'), 'row 2 states both gates as the advisory pattern does');
  assert.match(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), /the two gates that say whether a finding is a vulnerability and whether it also gets one/);
});

test('both public SECURITY.md files tell a reporter the two gates, with no card id -- RED before UMB4-168', () => {
  for (const rel of ['.github/SECURITY.md', 'templates/published-code/SECURITY.md']) {
    const text = fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8');
    assert.ok(text.includes(TWO_GATE_PROMISE), rel + ': what a reporter can expect');
    assert.ok(text.includes(TWO_GATE_SCOPE), rel + ': the scope paragraph');
    assert.doesNotMatch(text, /\b(?:BB|UMB)\d?-\d+/, rel + ' carries no card id');
  }
  const tpl = fs.readFileSync(path.join(ROOT, 'templates', 'published-code', 'SECURITY.md'), 'utf8');
  assert.ok(tpl.includes('its Security entry in the CHANGELOG is its disclosure') && tpl.includes('it stopped at the second gate: no security promise broken, a limited impact, or a niche configuration only'), 'the template comment: a vulnerability with no advisory, and the three ways gate two stops one');
});

// 14h3, UMB3-020 (card BB-162 (ก), the owner 2026-10-14: "ต่อจากนี้ให้โพสต์ช่อง GHSA"): where a fixed vulnerability is announced. One rule, stated where a room reads it (the SECURITY.md row of DOC-PATTERN.md),
// carried into the template a new repo is stamped from and the org default file, so the pattern and what ships say the same thing.
// 2026-11-06a (UMB3-175, the owner the same day: SECURITY.md had grown past reading in every room, and the Advisories tab already shows each advisory): the file links the tab
// ONCE and holds the LATEST scan only. The per-advisory line of 14h3 and every accumulated scan are gone from the pattern, the template and the org default.
test('a fixed vulnerability is announced as a GitHub security advisory: DOC-PATTERN.md row 2 states it (the room drafts, main publishes, SECURITY.md links the Advisories tab once), and the published-code template and the org SECURITY.md say it too -- RED before 14h3 (UMB3-020), the one-link shape RED before 2026-11-06a', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'DOC-PATTERN.md'), 'utf8').replace(/\r\n/g, '\n');
  const row = doc.split('\n').find((l) => l.startsWith('| 2 | Reporting a Vulnerability |'));
  assert.ok(row, 'row 2 of the SECURITY.md table exists');
  assert.match(row, /announced as a GitHub repository security advisory \(GHSA\)/);
  assert.match(row, /room DRAFTS it/);
  assert.match(row, /main publishes it through REST and reads it back/); // 2026-11-02b: the owner's publish line, BB-162 (was: OWNER publishes it and requests its CVE)
  assert.ok(row.includes('ONE LINE in all, linking the repository\'s Security Advisories tab (`<repo-url>/security/advisories`)'), 'row 2: one link to the tab');
  assert.ok(row.includes('never one line per advisory and never an advisory\'s write-up'), 'row 2: no per-advisory line, no write-up');
  assert.ok(!/ONE LINE per published advisory/i.test(row), 'row 2 keeps no per-advisory line');
  const tpl = fs.readFileSync(path.join(ROOT, 'templates', 'published-code', 'SECURITY.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(tpl.includes(TWO_GATE_PROMISE), 'the stamped template');
  assert.ok(tpl.includes('(https://github.com/{{ORG}}/{{REPO_NAME}}/security/advisories)'), 'the template links the Advisories tab');
  assert.ok(!/one line per published advisory/i.test(tpl), 'the template keeps no per-advisory line');
  const org = fs.readFileSync(path.join(ROOT, '.github', 'SECURITY.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(org.includes(TWO_GATE_PROMISE), 'the org default file');
  assert.ok(org.includes('under Advisories'), 'the org default says where published advisories are listed');
  // the scan section: the latest scan only, in the pattern, at the re-scan event and in the stamped template
  const row5 = doc.split('\n').find((l) => l.startsWith('| 5 | Independent Scanning'));
  assert.ok(row5 && row5.includes('the LATEST scan only') && row5.includes('REPLACES the previous scan\'s text') && row5.includes('never an accumulating history'), 'row 5: latest scan only');
  const marks = fs.readFileSync(path.join(ROOT, 'SWEEP-MARKS.md'), 'utf8').replace(/\r\n/g, '\n');
  const ev3 = marks.slice(marks.indexOf('## Event 3'), marks.indexOf('## Event 4'));
  assert.ok(ev3.includes('REPLACES the previous scan\'s text'), 'SWEEP-MARKS Event 3 mark 1: a re-scan replaces, never appends');
  const scan = tpl.slice(tpl.indexOf('## Independent Scanning'), tpl.indexOf('## Structural Safety'));
  assert.ok(scan.includes('Earlier scans are in this file\'s git history'), 'the template says where earlier scans live');
  assert.equal((scan.match(/^Last scan:/gm) || []).length, 1, 'the template holds one scan');
  // 2026-11-06b (the owner on the scan entry: the new replaces the old, the water cut and the meat kept): the one entry is lean. A reason per finding is what grew a
  // room's entry past 25,000 characters; the file keeps one line per finding CLASS, and the per-finding reasons live in the commit that records the scan.
  assert.ok(row5.includes('each finding CLASS (a rule and its count) with ONE line of reason, nothing per finding'), 'row 5: one line per class');
  assert.ok(row5.includes('the count of real findings'), 'row 5: the entry states how many findings are real');
  assert.ok(!row5.includes('Every finding gets a per-finding false-positive reason'), 'row 5 no longer asks for a reason per finding in the file');
  const marker = tpl.slice(tpl.indexOf('<!-- version-transition: SkillSpector scan'), tpl.indexOf('## Independent Scanning'));
  assert.ok(marker.includes('one line per finding class') && marker.includes('commit body'), 'the template marker says the entry is lean');
  // 2026-11-06c (main's five rulings on the umbrella auditor's read of the six rooms that shipped under these rows): the same five facts in the pattern, at the
  // re-scan event and in the stamped template.
  const sec = doc.slice(doc.indexOf('\n## SECURITY.md\n'), doc.indexOf('\n## CONTRIBUTING.md\n'));
  // (1) the size signal
  assert.ok(sec.includes('about 12,000 characters for the whole file and about 2,000 for the scan entry') && sec.includes('a SIGNAL, never a cap') && sec.includes('states the reason in its commit body'), 'the pattern states the size signal');
  assert.ok(ev3.includes('about 2,000 characters') && ev3.includes('signal'), 'SWEEP-MARKS Event 3 mark 1 states the entry\'s size signal');
  assert.ok(marker.includes('about 2,000 characters') && marker.includes('about 12,000') && marker.includes('a signal, not a cap'), 'the template marker states the size signal');
  // (2) the unpublished case
  assert.ok(row.includes('While its advisory is still a draft, the write-up of a fix stays in `SECURITY.md` under ONE heading') && row.includes('leaves in the commit that follows the publish'), 'row 2: where a write-up waits while its advisory is a draft');
  assert.ok(row.includes('has no advisory and no write-up, only its `CHANGELOG.md` line'), 'row 2: a fix screened as not attackable');
  const tplReport = tpl.slice(tpl.indexOf('## Reporting a Vulnerability'), tpl.indexOf('## What counts as a vulnerability'));
  assert.ok(tplReport.includes('<!--') && tplReport.includes('until its advisory is published'), 'the template says where a write-up waits');
  // (3) per finding, or per class with every location
  assert.ok(row5.includes('one reason per finding, or one per class where one cause produced many findings, provided every finding\'s file and line is listed under its class') && row5.includes('Reasons by class with no locations do not meet this row'), 'row 5: the per-class form needs every location');
  // (4) every commit that changes the entry
  assert.ok(row5.includes('in the body of EVERY commit that changes the scan entry in `SECURITY.md`') && row5.includes('not only the first'), 'row 5: every commit that changes the entry carries its reasons');
  assert.ok(!row5.includes('in the body of the commit that records the scan in `SECURITY.md`'), 'row 5 no longer names one commit');
  assert.ok(ev3.includes('every commit that changes the entry') && ev3.includes('file and line'), 'SWEEP-MARKS Event 3 mark 1 names the same place and form');
  assert.ok(marker.includes('every commit that changes this entry') && marker.includes('file and line'), 'the template marker names the same place and form');
  // (5) the coverage line
  assert.ok(row5.includes('the coverage (files scanned out of the total, a line a trim keeps)'), 'row 5: the coverage line');
  assert.ok(ev3.includes('coverage') && marker.includes('files scanned out of the total'), 'the coverage line at the event and in the template');
});

// UMB3-131 (card BB-316 (4), the owner 2026-10-28: "เราเลือก GHSA ที่ใช้โจมตีได้จะดีกว่าไหมอ่ะ" then "ตามนี้"): which finding is announced as an advisory. The stamped template carries the signed line as its own section,
// so a room states the same bar its reviewers triage against.
test('the published-code SECURITY.md template carries "What counts as a vulnerability": the shipped code and the maintainer tooling are both in scope, an advisory needs an outsider-reachable input, and an unsure flaw counts as reachable -- RED before UMB3-131 (29c)', () => {
  const tpl = fs.readFileSync(path.join(ROOT, 'templates', 'published-code', 'SECURITY.md'), 'utf8').replace(/\r\n/g, '\n');
  const at = tpl.indexOf('\n## What counts as a vulnerability\n');
  assert.ok(at >= 0, 'the section exists');
  const rest = tpl.slice(at + 1);
  const body = rest.slice(0, rest.indexOf('\n## ', 4) < 0 ? undefined : rest.indexOf('\n## ', 4));
  assert.match(body, /The shipped code is in scope/);
  assert.match(body, /maintainer's checkout/);
  assert.match(body, /fixed as hardening/);
  assert.match(body, /published advisory only when an outsider can reach the flaw, through input they control/);
  assert.match(body, /a pull request from a fork/);
  assert.match(body, /only the maintainer or the user feeds does not get one/);
  assert.match(body, /counts as reachable until the maintainers have decided/);
  assert.doesNotMatch(body, /CoalBoard|UMB3|BB-3/, 'no house jargon in the shipped text');
  assert.ok(tpl.indexOf('## Reporting a Vulnerability') < at && at < tpl.indexOf('## Commit & Tag Signatures'), 'it sits between the reporting section and the signatures');
});


function sectionOf(text) {
  const at = text.indexOf('\n## What counts as a vulnerability\n');
  if (at < 0) return null;
  const rest = text.slice(at + 1);
  const next = rest.indexOf('\n## ', 4);
  return (next < 0 ? rest : rest.slice(0, next + 1)).trimEnd();
}

// 29d (a), ONE FLOCK ONE COLOR: the org default SECURITY.md (served for every org repo that ships none of its own) carries the same scope section as the template, word for word.
test('the org default SECURITY.md carries the same "What counts as a vulnerability" section as the published-code template, word for word -- RED before 29d (a)', () => {
  const tpl = sectionOf(fs.readFileSync(path.join(ROOT, 'templates', 'published-code', 'SECURITY.md'), 'utf8').replace(/\r\n/g, '\n'));
  const org = sectionOf(fs.readFileSync(path.join(ROOT, '.github', 'SECURITY.md'), 'utf8').replace(/\r\n/g, '\n'));
  assert.ok(tpl, 'the template has the section');
  assert.ok(org, 'the org default has the section');
  assert.equal(org, tpl, 'the section text is the same in both files');
});

// 15h item 2(b), CWK2-020 (1) across the flock (the CoalWorks chief's 14a return D2, D3 item 2; CoalWash v1.12.2 measured the cure, CoalMine v3.23.2 measured the Antigravity twin): a hook entry in a Coal* repo's
// `hooks/hooks.json` is the EXEC form (the program in `command`, the script in `args`, no shell), because a command STRING runs under the host's shell, and on Windows without Git for Windows that shell is PowerShell, where
// `${CLAUDE_PLUGIN_ROOT}` comes out empty and the hook fails (closed, from Claude Code 2.1.299, for a guard). The Antigravity `plugin/hooks.json` KEEPS the shell string: the exec form did not fire on agy 1.3.2 (0 of 3,
// measured by CoalMine's head) and AG's `args` schema is unmeasured. The canon names both forms, so a new sibling inherits them.
test('SKILL-REPO-PATTERN.md Layer 2 says that plugin/ carries the root\'s LICENSE and NOTICE, who copies and compares them, and that a room\'s page on its drawings goes with them -- RED before 2026-12-31d', () => {
  const layer = PATTERN.replace(/\r\n/g, '\n').split('\n## ').find((s) => s.startsWith('Layer 2'));
  for (const s of [
    '**Every room\'s `plugin/` carries the root\'s `LICENSE` and `NOTICE`, byte for byte, at its top level. `build-plugin.mjs` copies them, refuses to build where the root lacks one, and the dist check compares them like any other file.**',
    'The rule reaches the two texts and not the drawings. Where a room keeps its drawings out of the licence, as CoalMine does, the page that says so has to stand in `plugin/` too, beside them.',
  ]) assert.ok(layer.includes(s), s);
});

test('SKILL-REPO-PATTERN.md Layer 2 states the hook wiring in both forms: the exec form for hooks/hooks.json, the shell string kept for the Antigravity plugin/hooks.json, each with its reason -- RED before 15h (2b)', () => {
  const bullet = PATTERN.split('\n').find((l) => l.startsWith('- `hooks/hooks.json` wires'));
  assert.ok(bullet, 'the Layer 2 hooks.json bullet exists');
  assert.match(bullet, /EXEC FORM/);
  assert.match(bullet, /"command": "node", "args": \["\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/<file>\.js"\]/, 'the shape of one entry');
  assert.match(bullet, /no `shell`/);
  assert.match(bullet, /PowerShell/);
  assert.match(bullet, /Git for Windows/);
  assert.match(bullet, /2\.1\.299/, 'the host version that made the string form fail closed');
  assert.match(bullet, /2\.1\.139/, 'the floor CoalWash names for the exec form');
  assert.match(bullet, /Antigravity `plugin\/hooks\.json`/);
  assert.match(bullet, /KEEPS the shell string/);
  assert.match(bullet, /agy 1\.3\.2/);
  assert.match(bullet, /0 of 3/);
  assert.match(bullet, /`verify\.mjs`, or a test the gate runs, checks `type === 'command'`/, 'the wiring gate reads the type as well as the command and args (16j: a room may hold the check in a test)');
  assert.doesNotMatch(bullet, /CoalFace and CoalMine lack that check/, 'the stale sentence (both rooms shipped the check before 16j)');
});

// 15h item 2(b), CoalHearth's t90 #3 (the CoalWorks chief's 14a return D3 item 1): the census header's ceiling item 5 listed `const run = spawnSync` among the shapes that "are not counted", but the census reports a spawner
// named other than as a call as a FINDING, an alias included (vector B8's family; witness: calls 0, findings 1, with a clean env too). A header that calls a refused shape a ceiling tells a room it may write it.
test('the census header says that `const run = spawnSync` is a finding (X3, B8), not a shape that goes uncounted and unreported -- RED before 15h (2b)', () => {
  const census = fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'git-env-census.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const flat = census.split('\n').slice(0, 90).map((l) => l.replace(/^\/\/\s*/, '')).join(' ').replace(/\s+/g, ' ');
  assert.doesNotMatch(flat, /a spawn reached by `const run = spawnSync` or by member access/, 'the alias is not listed among the uncounted shapes');
  assert.match(flat, /\(an import or a destructure under another name, or `const run = spawnSync`, IS a finding, X3, B8\)/);
  for (const env of ['{ env: { ...process.env } }', "{ env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } }"]) {
    const r = scanGitSpawns([{ rel: 'scripts/x.mjs', text: `import { spawnSync } from 'node:child_process';\nconst run = spawnSync;\nrun('git', ['status'], ${env});\n` }], []);
    assert.equal(r.calls, 0, 'the aliased spawn is not counted');
    assert.equal(r.findings.length, 1, 'but the alias IS a finding, whatever the env');
  }
});

// 15h item 2(c), mark 6 of SWEEP-MARKS Event 2 for the CoalFace tags v0.14.3 and v0.14.4: the org's three copies of the CoalFace wallet claim said the swarm is "bounded by the estimated solo $-cost" with no condition. The room's
// own README (the wallet paragraph, the source of this claim) says it fits inside the solo DOLLAR cost only when worker tiers are cheaper than main; with the default main-equivalent workers it can exceed it and no budget stop
// exists; the room's reviewer re-checked the same correction for the About text (CoalFace 14a/about.txt). The landing says what the room's README says.
test('the org landing, the org README and the installer blurb state CoalFace\'s dollar bound as conditional on cheaper worker tiers, as the room\'s README does -- RED before 15h (2c)', () => {
  const profile = fs.readFileSync(path.join(ROOT, 'profile', 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('| **[CoalFace]'));
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').split('\n').find((l) => l.startsWith('* **[CoalFace]'));
  const installer = fs.readFileSync(path.join(ROOT, 'install.mjs'), 'utf8').split('\n').find((l) => l.includes("name: 'CoalFace'"));
  for (const [name, line] of [['profile/README.md', profile], ['README.md', readme], ['install.mjs', installer]]) {
    assert.ok(line, name + ' carries the CoalFace line');
    assert.doesNotMatch(line, /bounded by the estimated solo \$-cost/, name + ': no unconditional bound');
    assert.doesNotMatch(line, /solo-cost bound\b/, name + ': no unconditional bound');
    assert.match(line, /cheaper (worker )?tiers|worker tiers are cheaper than main/, name + ': the condition is stated');
  }
  assert.match(profile, /can exceed it/, 'the landing names the other side');
  assert.match(profile, /no budget stop/, 'and that nothing stops it');
});

// 2026-11-06d (the umbrella's foreign-box install check, lane record `ma-install-check-2026-11-06`, each point re-read at source by the deputy): the claude.ai install page
// must say what was measured. The plain `sha256sum -c` fails on a folder holding one ZIP; the Releases carry no attestation; the latest CoalMine and CoalFace ZIPs
// already hold `<skill>/SKILL.md`; and the two 2026-10-09 uploads are the only ones on record.
test('CLAUDE-AI-INSTALL.md states the measured install facts: the one-ZIP checksum form, no attestation on the Releases, the ZIP layout as shipped, and the two recorded uploads -- RED before 2026-11-06d', () => {
  const t = fs.readFileSync(path.join(ROOT, 'CLAUDE-AI-INSTALL.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(!t.includes('not yet run end-to-end on claude.ai'), 'no blanket "not yet run" claim survives beside the recorded uploads');
  assert.ok(t.includes('Only the two ZIPs named in the box above have had a real upload end-to-end'), 'the honest frame names the two uploads');
  assert.ok(!/\(`sha256sum -c SHA256SUMS\.txt` or your OS/.test(t), 'the plain -c form is no longer the one-ZIP instruction');
  assert.ok(t.includes('sha256sum --ignore-missing -c SHA256SUMS.txt') && t.includes('grep " <name>.zip$" SHA256SUMS.txt | sha256sum -c -'), 'both forms are named');
  assert.ok(t.includes('carry no build attestation, so no attestation check applies yet'), 'the attestation status is stated');
  assert.ok(!t.includes('the corrected ZIPs arrive with each room\'s next Release'), 'the stale ZIP-layout caveat is gone');
  assert.ok(t.includes('already hold `<skill-name>/SKILL.md`'), 'the layout is stated as shipped');
});

// UMB3-193 (2026-11-09): the multi-package form in both canon workflows. A repository that ships more than one package on independent version lines
// (Kolwen: PyPI and npm) tags each line `<pkg>-vX.Y.Z`; the gate reads the package off the tag, judges stable against pre-release and the launch
// form per package line, and the previous-stable read describes within the line. The single-package path is the same lines, judged by the tests above.
test('UMB3-193: both canon workflows trigger on a `<pkg>-v*` tag push beside `v*`, the dispatch input names the form, the gate hands the package on, and the previous-stable read describes within the package line', () => {
  for (const name of BOTH) {
    const lines = wfLines(name);
    const t = lines.join('\n');
    assert.match(t, /^ {6}- 'v\*'\n {6}- '\*-v\*'$/m, `${name}: the two tag-push patterns`);
    assert.match(t, /description: "An EXISTING tag \(vX\.Y\.Z, or <pkg>-vX\.Y\.Z in a multi-package repository\)/, `${name}: the tag input names the form`);
    const gate = runBody(stepBySubstr(lines, GATE_NAME));
    assert.ok(gate.includes('^([a-z][a-z0-9]*)-(v.+)$'), `${name}: the package prefix is read off the tag by one grammar`);
    assert.ok(gate.includes('out "pkg=${pkg}"'), `${name}: the package is a gate output`);
    const prev = stepBlock(lines, 'Read the previous stable tag and the current Latest release');
    assert.ok(prev.includes('POST_PKG: ${{ steps.gate.outputs.pkg }}'), `${name}: the package reaches the previous-stable read through env`);
    assert.ok(prev.includes('stable_re="^${POST_PKG:+${POST_PKG}-}v[0-9]+\\.[0-9]+\\.[0-9]+$"'), `${name}: the previous stable tag is the same package line's, in the strict stable grammar (round 2)`);
    assert.ok(prev.includes("--decorate-refs='refs/tags/*' --format=%D \"${POST_TAG}^\""), `${name}: one topological walk over the reachable tags`);
  }
});

test('gate behaviour (UMB3-193): a <pkg>-vX.Y.Z push posts with its package; a <pkg>-vX.Y.Z-label push does not; a hyphenated tag outside the form stays a quiet notice', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'py-v0.0.1', FAKE_TAGS: 'py-v0.0.1' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=py-v0\.0\.1\nlaunch=false\nrepoint=\npkg=py\n/);
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.3' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v1\.2\.3\nlaunch=false\nrepoint=\npkg=\n/, 'a bare tag carries an empty package');
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'py-v0.0.1-beta.1' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=false/); assert.ok(!r.out.includes('post=true')); assert.match(r.err, /pre-release tag/);
  for (const odd of ['release-v1', 'py-v0.0.1.dev1', 'Py-v0.0.1']) {
    r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: odd });
    assert.equal(r.code, 0, odd + ': ' + r.err); assert.match(r.out, /post=false/, odd); assert.ok(!r.out.includes('post=true'), odd);
  }
});

test('gate behaviour (UMB3-193): a dispatch for an existing <pkg>-vX.Y.Z tag posts it with its package; one that only prefixes a longer tag is refused; a package name outside the grammar is refused as not a tag of the form', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const tags = 'py-v0.0.1 npm-v0.0.2 py-v0.0.1.dev1 py-v0.0.0-lightweight-gate-test';
  let r = runGate({ INPUT_TAG: 'py-v0.0.1', FAKE_TAGS: tags });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=py-v0\.0\.1\nlaunch=false\nrepoint=\npkg=py\n/);
  r = runGate({ INPUT_TAG: 'npm-v0.0.2', FAKE_TAGS: tags });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=npm-v0\.0\.2\nlaunch=false\nrepoint=\npkg=npm\n/);
  r = runGate({ INPUT_TAG: 'py-v0.0.1', FAKE_TAGS: 'py-v0.0.10 py-v0.0.1.dev1' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /not a tag of this repository/); assert.ok(!r.out.includes('post=true'));
  for (const bad of ['Py-v0.0.1', 'my_pkg-v1.0.0', 'my-pkg-v1.0.0', 'py-v0.0.1.dev1', 'py-0.0.1', 'py-v0.0.1; echo pwned']) {
    r = runGate({ INPUT_TAG: bad, FAKE_TAGS: tags + ' ' + bad.split(';')[0] });
    assert.equal(r.code, 1, JSON.stringify(bad)); assert.match(r.err, /not a vX\.Y\.Z/, JSON.stringify(bad)); assert.ok(!r.out.includes('post=true'), JSON.stringify(bad));
  }
});

test('gate behaviour (UMB3-193): the launch form is judged per package line: another line\'s stable Release does not close it, the same line\'s does, and a re-point stays within the line', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const tags = 'py-v0.1.0-beta.1 py-v0.1.0-beta.2 npm-v0.0.2 py-v0.0.1';
  let r = runGate({ INPUT_TAG: 'py-v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'npm-v0.0.2' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=py-v0\.1\.0-beta\.2\nlaunch=true\nrepoint=\npkg=py\n/);
  r = runGate({ INPUT_TAG: 'py-v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'npm-v0.0.2 py-v0.0.1' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /stable Release exists/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'py-v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'npm-v0.0.2 py-v0.1.0-beta.1', FAKE_COMPARE: 'ahead' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=py-v0\.1\.0-beta\.2\nlaunch=true\nrepoint=py-v0\.1\.0-beta\.1\npkg=py\n/);
  r = runGate({ INPUT_TAG: 'py-v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'npm-v0.1.0-beta.1', FAKE_COMPARE: 'behind' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /repoint=\npkg=py\n/, 'another line\'s launch Release is never re-pointed');
  r = runGate({ INPUT_TAG: 'py-v0.1.0-beta.2', FAKE_TAGS: tags });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /launch_form/);
});

test('RELEASE-PATTERN.md names the multi-package form: the tag and heading grammar, the title, per-line stable and Latest, and which repository kinds may use it -- RED before UMB3-193', () => {
  const rp = lfRead(path.join(ROOT, 'RELEASE-PATTERN.md'));
  assert.match(rp, /^## The multi-package form$/m);
  assert.match(rp, /`<pkg>-vX\.Y\.Z`/);
  assert.match(rp, /`## \[<pkg> X\.Y\.Z\] - YYYY-MM-DD`/);
  assert.match(rp, /`<pkg> vX\.Y\.Z - <summary>`/);
  assert.match(rp, /`\^\[a-z\]\[a-z0-9\]\*\$`/, 'the package-name grammar is written down');
  assert.match(rp, /Latest[^.]*moves only within/i);
});

// UMB3-193 round 2 (2026-11-09): the previous stable tag is the nearest tag reachable from the tag's parent that matches the STRICT stable grammar of its
// line (`<pkg>-vX.Y.Z`, or bare `vX.Y.Z`, nothing after the patch), whatever other tags sit between: Kolwen's `py-v0.0.1.dev1` (PEP 440 dev form) and its
// lightweight `py-v0.0.0-lightweight-gate-test` are passed over, never retagged. A glob (`git describe --match/--exclude`) cannot say "nothing after the patch".
const PREV_NAME = 'Read the previous stable tag and the current Latest release';
const PREV_GH = ['gh() {', '  case "$*" in', '    *releases/latest*) echo "HTTP 404: Not Found" >&2; return 1 ;;', '    *) echo "unexpected gh call: $*" >&2; return 99 ;;', '  esac', '}'].join('\n');
function prevStableRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prev-stable-'));
  MADE.push(dir);
  const g = (...a) => { const r = gitIn(dir, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a); assert.equal(r.status, 0, a.join(' ') + ': ' + r.stderr); };
  g('init', '-q');
  const commit = (m) => g('commit', '-q', '--allow-empty', '-m', m);
  const tag = (name, annotated = true) => (annotated ? g('tag', '-a', name, '-m', name) : g('tag', name));
  commit('c1'); tag('py-v0.0.0-lightweight-gate-test', false); tag('v1.2.3');
  commit('c2'); tag('py-v0.0.1.dev1'); tag('v1.2.3.dev1');
  commit('c3'); tag('npm-v0.0.1');
  commit('c4'); tag('py-v0.0.1'); tag('v1.2.4');
  commit('c5'); tag('npm-v0.0.2');
  return dir;
}
function runPrevStable(dir, env) {
  const body = runBody(stepBySubstr(wfLines('create-release.yml'), PREV_NAME));
  const envFile = path.join(dir, 'github-env.txt');
  fs.writeFileSync(envFile, '');
  const r = spawnSync('bash', ['-c', `${PREV_GH}\n${body}`], { encoding: 'utf8', timeout: 60000, cwd: dir, env: sandboxEnv(dir, { GITHUB_ENV: envFile, GITHUB_REPOSITORY: 'TheColliery/Example', POST_LAUNCH: 'false', POST_PKG: '', ...env }) });
  return { code: r.status, env: fs.readFileSync(envFile, 'utf8'), err: r.stderr + r.stdout };
}

test('prev-stable step behaviour (UMB3-193 round 2): the nearest reachable tag in the strict stable grammar of the line; a .dev1 tag, a lightweight test tag and another line\'s tags are passed over, and the launch form has none -- RED before the round', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const dir = prevStableRepo();
  try {
    let r = runPrevStable(dir, { POST_TAG: 'py-v0.0.1', POST_PKG: 'py' });
    assert.equal(r.code, 0, r.err); assert.match(r.env, /^PREVIOUS_STABLE_TAG=$/m, 'py-v0.0.1 has no previous stable tag: ' + r.env); assert.match(r.env, /^LATEST_TAG=$/m);
    r = runPrevStable(dir, { POST_TAG: 'npm-v0.0.2', POST_PKG: 'npm' });
    assert.equal(r.code, 0, r.err); assert.match(r.env, /^PREVIOUS_STABLE_TAG=npm-v0\.0\.1$/m, r.env);
    r = runPrevStable(dir, { POST_TAG: 'v1.2.4' });
    assert.equal(r.code, 0, r.err); assert.match(r.env, /^PREVIOUS_STABLE_TAG=v1\.2\.3$/m, 'the bare line passes over v1.2.3.dev1: ' + r.env);
    r = runPrevStable(dir, { POST_TAG: 'py-v0.0.1', POST_PKG: 'py', POST_LAUNCH: 'true' });
    assert.equal(r.code, 0, r.err); assert.match(r.env, /^PREVIOUS_STABLE_TAG=$/m, 'the launch form has no previous stable tag');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// UMB3-193 round 3 (2026-11-09), item 2: the previous-stable walk is topological, so the answer depends on the graph and never on committer dates (clock
// skew, or a merged side branch whose commits are newer). Without --topo-order git log shows the newer date first, and the same graph reads two answers.
function dated(dir, when, ...a) {
  const env = sandboxEnv(dir, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
  const r = spawnSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { encoding: 'utf8', timeout: 30000, env });
  assert.equal(r.status, 0, a.join(' ') + ': ' + r.stderr);
  return r.stdout.trim();
}
function mergedRepo(sideWhen, mainWhen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'topo-order-'));
  MADE.push(dir);
  dated(dir, '2020-01-01T00:00:00Z', 'init', '-q', '-b', 'main');
  dated(dir, '2020-01-01T00:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'A');
  dated(dir, '2020-01-02T00:00:00Z', 'checkout', '-q', '-b', 'side');
  dated(dir, sideWhen, 'commit', '-q', '--allow-empty', '-m', 'S'); dated(dir, sideWhen, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
  dated(dir, '2020-01-02T00:00:00Z', 'checkout', '-q', 'main');
  dated(dir, mainWhen, 'commit', '-q', '--allow-empty', '-m', 'B'); dated(dir, mainWhen, 'tag', '-a', 'v1.0.1', '-m', 'v1.0.1');
  dated(dir, '2020-06-01T00:00:00Z', 'merge', '-q', '--no-ff', '-m', 'M', 'side');
  dated(dir, '2020-06-02T00:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'release'); dated(dir, '2020-06-02T00:00:00Z', 'tag', '-a', 'v1.2.0', '-m', 'v1.2.0');
  return dir;
}

test('prev-stable step behaviour (UMB3-193 round 3): with a merged side branch the answer does not depend on committer dates -- RED before --topo-order', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const answers = [];
  for (const [sideWhen, mainWhen] of [['2020-03-01T00:00:00Z', '2020-02-01T00:00:00Z'], ['2020-02-01T00:00:00Z', '2020-03-01T00:00:00Z']]) {
    const dir = mergedRepo(sideWhen, mainWhen);
    try {
      const r = runPrevStable(dir, { POST_TAG: 'v1.2.0' });
      assert.equal(r.code, 0, r.err);
      answers.push(/^PREVIOUS_STABLE_TAG=(.*)$/m.exec(r.env)?.[1]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  assert.ok(answers[0] && answers[0].startsWith('v1.'), 'a previous stable tag is found: ' + answers.join(' / '));
  assert.equal(answers[0], answers[1], 'the same graph gives the same answer whichever side branch commit is newer: ' + answers.join(' / '));
});

// UMB3-193 round 3, item 1: the back-fill of a tag cut before its entry. Only the dispatch run gets the default branch's CHANGELOG as a fallback, and only the
// derive step carries it; the push path has none, so a tag whose tree has no entry still stops there. The assets and the tag's tree are untouched.
test('UMB3-193 round 3: both canon workflows give the derive step CHANGELOG_FALLBACK on a dispatch only, pointing at the canon checkout (the workflow\'s own commit), through env', () => {
  for (const name of BOTH) {
    const lines = wfLines(name);
    const step = stepBySubstr(lines, 'Derive the canon Release title + body from CHANGELOG.md');
    assert.ok(step, `${name}: the derive step exists`);
    const s = step.join('\n');
    assert.ok(s.includes("CHANGELOG_FALLBACK: ${{ github.event_name == 'workflow_dispatch' && '../canon/CHANGELOG.md' || '' }}"), `${name}: the fallback is set on a dispatch only`);
    assert.ok(s.includes('working-directory: tag-src') && s.includes('run: node ../canon/scripts/release-notes.mjs'), `${name}: still derived in the tag's tree by the canon script`);
    assert.ok(!lines.filter((l) => !l.trim().startsWith('#')).some((l) => /CHANGELOG_FALLBACK/.test(l) && !step.includes(l)), `${name}: no other step sets it`);
  }
});

test('RELEASE-PATTERN.md says a dispatch for a tag cut before its entry reads that version\'s entry from the default branch, names the source in the log, and never on a push -- RED before UMB3-193 round 3', () => {
  const rp = lfRead(path.join(ROOT, 'RELEASE-PATTERN.md'));
  assert.match(rp, /A tag cut BEFORE its CHANGELOG entry existed is posted from the default branch's entry/);
  assert.match(rp, /the dispatch's own commit/);
  assert.match(rp, /The push path never falls back/);
  assert.match(rp, /assets still come from the tag's own tree/);
});

// UMB3-193 round 4 (2026-11-09), item 1: a Release is posted only for an ANNOTATED tag, canon-wide, on the push path and the dispatch path alike. A lightweight
// tag is a bare pointer to a commit (no tagger, no message, no signature of its own); a registry that publishes only from a signed annotated tag could be outrun
// by a Release for one (Kolwen issue 156). The kind is read from the API by the tag's exact ref name, never from the tag's text.
test('gate behaviour (UMB3-193 round 4): a lightweight tag is refused by name on the push path and the dispatch path, bare and prefixed, stable and launch form; an annotated tag beside it still posts -- RED before the round', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.3', FAKE_LIGHT: 'v1.2.3' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /::error::v1\.2\.3 is a lightweight tag/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'py-v0.0.1', FAKE_TAGS: 'py-v0.0.1', FAKE_LIGHT: 'py-v0.0.1' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /py-v0\.0\.1 is a lightweight tag/);
  r = runGate({ INPUT_TAG: 'v2.6.0', FAKE_LIGHT: 'v2.6.0' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /v2\.6\.0 is a lightweight tag/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'v0.1.0-beta.1', INPUT_LAUNCH: 'true', FAKE_RELEASES: '', FAKE_LIGHT: 'v0.1.0-beta.1' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /v0\.1\.0-beta\.1 is a lightweight tag/, 'the launch form needs an annotated tag too');
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.30 v1.2.3', FAKE_LIGHT: 'v1.2.30' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v1\.2\.3\n/, 'the longer lightweight tag that only starts with the name is not the tag');
  r = runGate({ INPUT_TAG: 'v2.6.0' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v2\.6\.0\n/, 'an annotated tag posts as before');
});

test('gate behaviour (UMB3-193 round 4): a kind that cannot be read stops the run (fail closed, run it again); a pushed tag outside the form is not looked up', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'v1.2.3', FAKE_TAGS: 'v1.2.3', FAKE_KIND_FAIL: 'yes' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /could not read whether v1\.2\.3 is an annotated or a lightweight tag.*run it again/); assert.ok(!r.out.includes('post=true'));
  r = runGate({ INPUT_TAG: 'v2.6.0', FAKE_KIND_FAIL: 'yes' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /run it again/);
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'vfoo', FAKE_KIND_FAIL: 'yes' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=vfoo\n/, 'no API call for a tag that is not vX.Y.Z (the derive step refuses it by name)');
});

// UMB3-193 round 4, item 2: the signature as a per-repo switch, default OFF. The switch is the repository variable RELEASE_REQUIRE_SIGNED_TAG (a variable, not a
// workflow input: it works on the push path too, and a room sets it in its repository settings, so the workflow file stays the canon's byte-identical copy).
// Only the value `true` turns it on. On, a tag whose signature GitHub does not report as verified is refused by name. Off, nothing about the tag's signature is read.
test('gate behaviour (UMB3-193 round 4): with the switch on, a tag GitHub does not report as verified is refused naming the reason; a verified one posts; off (unset, false, any other value) reads nothing and posts as today -- RED before the round', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  let r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'py-v0.0.1', FAKE_TAGS: 'py-v0.0.1', REQUIRE_SIGNED: 'true', FAKE_SIG: 'false unsigned' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /::error::GitHub reports no verified signature for py-v0\.0\.1 \(its reason: 'unsigned'\).*RELEASE_REQUIRE_SIGNED_TAG/); assert.ok(!r.out.includes('post=true'));
  // GitHub's own service was down: refused as well, and no word says that the tag is not signed
  r = runGate({ EVENT: 'push', REF_TYPE: 'tag', REF_NAME: 'py-v0.0.1', FAKE_TAGS: 'py-v0.0.1', REQUIRE_SIGNED: 'true', FAKE_SIG: 'false gpgverify_unavailable' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /\(its reason: 'gpgverify_unavailable'\).*run it again/); assert.ok(!/not signed|unsigned/i.test(r.err) && !r.out.includes('post=true'), r.err);
  r = runGate({ INPUT_TAG: 'v2.6.0', REQUIRE_SIGNED: 'true', FAKE_SIG: 'false unknown_key' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /reason: 'unknown_key'/);
  r = runGate({ INPUT_TAG: 'v2.6.0', REQUIRE_SIGNED: 'true', FAKE_SIG: 'true valid' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v2\.6\.0\n/);
  for (const off of ['', 'false', 'yes', 'TRUE', '1']) {
    r = runGate({ INPUT_TAG: 'v2.6.0', REQUIRE_SIGNED: off, FAKE_SIG: 'false unsigned', FAKE_SIG_FAIL: 'yes' });
    assert.equal(r.code, 0, JSON.stringify(off) + ': ' + r.err); assert.match(r.out, /post=true\ntag=v2\.6\.0\n/, 'off reads no signature at all (even a failing read changes nothing): ' + JSON.stringify(off));
  }
  r = runGate({ INPUT_TAG: 'v2.6.0', REQUIRE_SIGNED: 'true', FAKE_SIG_FAIL: 'yes' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /could not read the signature verification of v2\.6\.0.*run it again/);
  r = runGate({ INPUT_TAG: 'v2.6.0', REQUIRE_SIGNED: 'true', FAKE_LIGHT: 'v2.6.0' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /lightweight tag/, 'lightweight is refused before any signature is read');
});

test('UMB3-193 round 4: both canon workflows read the switch from the repository variable RELEASE_REQUIRE_SIGNED_TAG into the gate step through env only, and the gate\'s run block holds no expression', () => {
  for (const name of BOTH) {
    const step = stepBySubstr(wfLines(name), GATE_NAME);
    const s = step.join('\n');
    assert.ok(s.includes('REQUIRE_SIGNED: ${{ vars.RELEASE_REQUIRE_SIGNED_TAG }}'), `${name}: the variable reaches the gate through env`);
    assert.ok(runBody(step).includes('"${REQUIRE_SIGNED:-}" == "true"'), `${name}: only the value true turns it on`);
    assert.ok(!runBody(step).includes('${{'), `${name}: no expression inside the run block`);
  }
});

test('RELEASE-PATTERN.md names the annotated-tag rule and the signature switch: its name, where a room sets it, why a variable, and that off changes nothing -- RED before UMB3-193 round 4', () => {
  const rp = lfRead(path.join(ROOT, 'RELEASE-PATTERN.md'));
  assert.match(rp, /A Release is posted only for an ANNOTATED tag/);
  assert.match(rp, /lightweight tag/);
  assert.match(rp, /`RELEASE_REQUIRE_SIGNED_TAG`/);
  assert.match(rp, /repository variable/);
  assert.match(rp, /default is off/i);
  assert.match(rp, /not a workflow input/);
});

// UMB3-193 round 4, item 3: the org's claude.ai install page tells a claude.ai user which ZIP to start with, level with CoalMine's README (Option A3 and its
// claude.ai row, commit 7953b7d), the figures verbatim.
test('CLAUDE-AI-INSTALL.md says which ZIP a claude.ai user starts with: rot-canary.zip, why, and what is and is not tested, level with CoalMine\'s Option A3 -- RED before UMB3-193 round 4', () => {
  const t = lfRead(path.join(ROOT, 'CLAUDE-AI-INSTALL.md'));
  assert.match(t, /^### Which ZIP to start with$/m);
  assert.ok(t.includes('start with `rot-canary.zip`, the general code-health scan and the ZIP confirmed by upload'), 'CoalMine\'s own words for the starting ZIP');
  assert.ok(t.includes('Each ZIP is named after its canary (`rot-canary.zip` holds `rot-canary`)'), 'the naming rule');
  assert.ok(t.includes('`rot-canary.zip` (the v3.22.2 asset, one of nine ZIPs built the same way)') && t.includes('in two accounts: accepted, security scan passed, listed under "Created by you"'), 'the recorded upload, verbatim');
  assert.ok(t.includes('Not tested: a lower-case `skill.md`, the 201-byte description case (`telemetry-canary`), and the other eight ZIPs'), 'the untested cases, verbatim');
  assert.strictEqual(t.split('accepted for a ZIP of this layout, packed on Windows').length, 3, 'both places record the one upload of a ZIP that holds the licence files, and how that ZIP was packed');
  assert.ok(t.includes('no upload of a ZIP that the workflow itself packed is on record yet') && t.includes('The ZIPs that the workflow packs on its runner have not been uploaded yet'), 'and what it does not answer for; they change when such an upload is on record');
  assert.ok(t.includes('Manual invocation only'), 'manual invocation');
  // where the ZIP is: asserted as the markdown link the page uses, anchored on its text and its closing parenthesis, so the URL standing in prose or inside a longer link does not pass (CodeQL #32)
  assert.match(t, /\[CoalMine's Releases\]\(https:\/\/github\.com\/TheColliery\/CoalMine\/releases\)/, 'the ZIP is linked from CoalMine\'s Releases');
});

// UMB3-193 round 3 follow-up (2026-11-09, the macOS leg of run 42535764327): the previous-stable walk runs under `set -u`, and a commit with no tag gives an empty
// decoration line, so `read -ra names` leaves an EMPTY array. A bare "${names[@]}" on it is "unbound variable" in bash 3.2 (macOS /bin/bash) and before 4.4, and fine
// in bash 4.4 and later (the Windows and Linux legs). The step must not depend on a bash version. This box has bash 5, so the behaviour cannot go red here: the text
// pin below is the witness that fails on the old form, and the repo test runs the walk over a tag-less stretch so the macOS leg proves the behaviour.
test('the gate and previous-stable steps of both canon workflows never expand an array bare under set -u: every "${x[@]}" sits inside the ${x[@]+"${x[@]}"} form, and the walk skips an empty decoration line -- RED before the macOS fix', () => {
  for (const name of BOTH) {
    for (const stepName of [GATE_NAME, 'Read the previous stable tag and the current Latest release']) {
      const body = runBody(stepBySubstr(wfLines(name), stepName));
      assert.ok(/^set -u/m.test(body), `${name}: ${stepName.slice(0, 20)} runs under set -u`);
      // an expansion "${x[@]}" not preceded by `+` (the guarded form's own second half is) is bare
      const code = body.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'); // a comment may quote the bad form in prose
      const bare = [...code.matchAll(/(?<!\+)"\$\{(\w+)\[@\]\}"/g)].map((m) => m[1]);
      assert.deepEqual(bare, [], `${name}: a bare "\${x[@]}" expansion under set -u (unbound for an empty array in bash 3.2)`);
    }
    const prev = runBody(stepBySubstr(wfLines(name), 'Read the previous stable tag and the current Latest release'));
    assert.ok(prev.includes('for name in ${names[@]+"${names[@]}"}; do'), `${name}: the walk expands names in the form bash 3.2 accepts`);
    assert.ok(prev.includes('[[ -z "${decorations}" ]] && continue'), `${name}: the walk skips a commit with no tag before splitting its line`);
  }
});

test('prev-stable step behaviour (UMB3-193): a stretch of tag-less commits between two stable tags is walked past, and a tag-less parent of the tag is no error (the macOS leg proves it on bash 3.2) -- regression witness', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagless-'));
  MADE.push(dir);
  try {
    const g = (...a) => { const r = gitIn(dir, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a); assert.equal(r.status, 0, a.join(' ') + ': ' + r.stderr); };
    g('init', '-q');
    g('commit', '-q', '--allow-empty', '-m', 'c1'); g('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
    for (const m of ['c2', 'c3', 'c4']) g('commit', '-q', '--allow-empty', '-m', m);
    g('commit', '-q', '--allow-empty', '-m', 'release'); g('tag', '-a', 'v1.1.0', '-m', 'v1.1.0');
    const r = runPrevStable(dir, { POST_TAG: 'v1.1.0' });
    assert.equal(r.code, 0, r.err); assert.match(r.env, /^PREVIOUS_STABLE_TAG=v1\.0\.0$/m, r.env);
    const first = runPrevStable(dir, { POST_TAG: 'v1.0.0' });
    assert.equal(first.code, 0, first.err);
    assert.match(first.env, /^PREVIOUS_STABLE_TAG=$/m, 'the first stable tag has none (its parent does not exist, so the walk is empty)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the walk to the project root is the ruled blob, the same in every room that carries the walk, and the canon row names it', () => {
  assert.equal(gitBlobId(fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'project-root.cjs'), 'utf8')), '4dadee89b4af21d5641769d3f355dc790b104814');
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/project-root.cjs`'));
  for (const re of [/with or without a `package\.json`/, /on Windows only inside the home folder/, /FOURTH TENSE/]) assert.match(row ?? '', re);
});

// UMB4-390: the flock's text decoder is one blob. A change to it is made in its first home and carried here with both ids moved, never edited in the template alone.
test('the text decoder and its table of forms are the ruled blobs, and the canon row names the three files', () => {
  const lib = (f) => gitBlobId(fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', f), 'utf8'));
  assert.equal(lib('read-text.cjs'), 'cafaff451a1f6e92e7cca56ea6221c52c4ad774f');
  assert.equal(lib('read-text-forms.mjs'), 'b8403cf51da905d4f815ea1ec08e8b25955eb2f4');
  for (const f of ['scripts/lib/read-text.cjs', 'templates/published-code/scripts/lib/read-text.cjs']) assert.equal(gitBlobId(fs.readFileSync(path.join(ROOT, f), 'utf8')), lib('read-text.cjs'), f);
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/read-text.cjs`'));
  for (const re of [/read-text-forms\.mjs/, /read-text\.test\.mjs/, /written back only when it decoded/, /a backup copies the bytes/]) assert.match(row ?? '', re);
});

// UMB3-193 round 5 (2026-11-09): the CI check for the class "a test hands a child process the real environment" (main's ruling on CodeRabbit's three cries in one CoalWash review).
// The canon held instances, so it is a RATCHET: a file that cannot be fixed yet is pinned here by blob id with its reason ({ rel, blob, why }); an edit to it spends the
// pin and the file is read again. The ratchet closed at 21i: the scanner gate test (scripts/ and its two template copies) writes TEMP, TMP and TMPDIR out in its gate
// environment, so no pin is left. Everything in scripts/ and templates/ must be clean: a new test with `env: process.env`, or HOME and USERPROFILE without TEMP, TMP and
// TMPDIR, fails here. Since 03e a COPY of process.env that leaves one of the five unset fails here too (the census counts it by default and finds it when asked).
const { scanChildEnv } = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'child-env-census.mjs')).href);
const { collectScriptsMjs } = await import(pathToFileURL(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', 'git-env-census.mjs')).href);
const CHILD_ENV_PINS = [];
// `unread` calls, file by file: the census reads `ok` only for the closed set of shapes it can prove (its header), and none of these calls is written in one. A RATCHET: a count moves only
// with the edit that moves it. WHAT A COUNT IS: calls not yet written in a shape the census proves, never exposures (the whole-question read above finds nothing in these files, and each
// group below names what sandboxes its children). BRINGING ONE DOWN means rewriting a call so that its environment is a literal at the call with the five keys last, or `sandboxEnv` there;
// a count never falls because the census was made to read more as `ok`. 2026-12-04l (UMB4-192): the counts of four files moved UP, by 7 calls on the tree it was measured on (the map below is the tree's own reading, re-measured at each rebase): a key whose folder name the
// file did not make (a parameter, a name destructured from an object, a name a helper returns) was read `ok` and is `unread`; the whole-question read above still finds nothing. 2026-12-06: `scripts/skeleton-check.test.mjs` moved UP by 1 (8 to 9), the one new call being the control that a workflow with no concurrency group is the whole reason a run over the shared room exits 1; its environment is `sandboxEnv`, as its neighbours' are. 2026-12-17: the overlay's `wave-run.test.mjs` moved UP by 1 (39 to 40), the one new call being the run whose slow test is read; its literal writes the five keys last, and it is `unread` because no `runWaves` call of that file is proved. 2026-12-23: the overlay's `configure.test.mjs` moved UP by 1 (5 to 6), the one new call being the `mkfifo` of the pipe rows, with the environment its neighbour `icacls` has. Why they stand, by file group:
//   the scanner family (secret-gate and secret-scan tests, here and in the two templates): carried from the scanner canon and not changed here; their environments are built by
//   gitEnv(), gateEnv() and childEnv(), and the last two write the caller's object after the keys. The gate test moved UP by 1 on 2026-12-23 (24 to 25, in all three copies): a real `git push` through the hook, under `gitEnv()`; and by 1 on 2026-12-24 (25 to 26, in all three copies): the gate started with its list of refs handed over in two parts, under `gateEnv()`; and the copies test by 1 (1 to 2), its git calls through each stopped hook, under `sandboxEnv`; and by 2 in each of the two places the owed-tests test lives: its git call and its call of the command, each with an environment of named keys in the test's own folder; and by 1, new, in the link checker's test: its one child, whose named keys in a folder of its own come after the caller's;
//   decide-upload, prune-release-zips, release-notes and verify-release-shape: a childEnv that lets a case override a sandbox key it names in `allow`, refused at run time otherwise;
//   every other file: an environment held in a name, built by a helper of the file, or spread, which is sandboxed by its own test and not by a shape the census proves.
const CHILD_ENV_UNREAD = {
  'scripts/front-door-links.test.mjs': 9,
  'scripts/gate-check-source.test.mjs': 1,
  'scripts/gate-test-run.test.mjs': 9,
  'scripts/new-repo.test.mjs': 1,
  'scripts/overlay-entry-guards.test.mjs': 2,
  'scripts/owed-tests.test.mjs': 3, // the third starts the suite again with a home and a repository planted on purpose, both in its own folder
  'scripts/secret-gate.test.mjs': 26,
  'scripts/secret-scan-copies.test.mjs': 4,
  'scripts/secret-scan.test.mjs': 10,
  'scripts/skeleton-check.test.mjs': 10, // the tenth is the one spawn of its command-line tests, with sandboxEnv over its own made umbrella
  'scripts/template-workflows.test.mjs': 9,
  'templates/article/scripts/secret-gate.test.mjs': 26,
  'templates/article/scripts/secret-scan.test.mjs': 10,
  'templates/overlay-coal-skill/scripts/build-claude-ai-zips.test.mjs': 14,
  'templates/overlay-coal-skill/scripts/configure.test.mjs': 6,
  'templates/overlay-coal-skill/scripts/decide-upload.test.mjs': 1,
  'templates/overlay-coal-skill/scripts/lib/wave-run.test.mjs': 43, // the 41st is refused for its clock before any child starts; the 42nd asks the reader for its own ranges and the 43rd starts the runner with its output closed, both in the sandbox's environment
  'templates/overlay-coal-skill/scripts/prune-release-zips.test.mjs': 1,
  'templates/overlay-coal-skill/scripts/release-notes.test.mjs': 5, // the fifth asks git, with no home on purpose, whether it still answers; its temp folder is its own
  'templates/overlay-coal-skill/scripts/verify-release-shape.test.mjs': 1,
  'templates/overlay-llm-deploy/scripts/post-deploy-check.test.mjs': 2,
  'templates/published-code/scripts/front-door-links.test.mjs': 9,
  'templates/published-code/scripts/lib/link-check.test.mjs': 1,
  'templates/published-code/scripts/lib/temp-link.test.mjs': 1, // its one runner, for git and for the command: the home and the temp folder are its own
  'templates/published-code/scripts/macos-legs.test.mjs': 1, // its one runner, for git and for the command: the five keys are its own folder
  'templates/published-code/scripts/owed-tests.test.mjs': 3, // the third starts the suite again with a home and a repository planted on purpose, both in its own folder
  'templates/published-code/scripts/secret-gate.test.mjs': 26,
  'templates/published-code/scripts/secret-scan.test.mjs': 10,
};
function childEnvFiles() {
  const files = [];
  for (const root of ['', 'templates/overlay-coal-skill', 'templates/article', 'templates/published-code', 'templates/private-working', 'templates/overlay-llm-deploy']) {
    const dir = path.join(ROOT, ...root.split('/').filter(Boolean));
    if (!fs.existsSync(path.join(dir, 'scripts'))) continue;
    for (const f of collectScriptsMjs(dir)) if (f.rel.endsWith('.test.mjs')) files.push({ rel: (root ? root + '/' : '') + f.rel, text: f.text });
  }
  const records = path.join(ROOT, 'benchmarks');
  for (const name of fs.readdirSync(records, { recursive: true }).map(String).sort()) if (name.endsWith('.test.mjs')) files.push({ rel: 'benchmarks/' + name.replace(/\\/g, '/'), text: fs.readFileSync(path.join(records, name), 'utf8') });
  return files;
}

// the ratchet's one comparison: the unread calls of a reading, file by file, against a map
function holdsUnread(reading, map) {
  const unread = {};
  for (const l of reading.unreadList) { const rel = l.slice(0, l.indexOf(':')); unread[rel] = (unread[rel] || 0) + 1; }
  assert.deepEqual(unread, map, 'a call the census cannot prove sandboxed: write the environment in a shape of the closed set, or move this count with the reason');
}

test('the child-env ratchet turns red when one count of its map is one lower than the reading (2026-12-04)', () => {
  const reading = scanChildEnv(childEnvFiles(), CHILD_ENV_PINS, { reach: 'finding' });
  holdsUnread(reading, CHILD_ENV_UNREAD);
  const [rel, count] = Object.entries(CHILD_ENV_UNREAD)[0];
  assert.throws(() => holdsUnread(reading, { ...CHILD_ENV_UNREAD, [rel]: count - 1 }), /cannot prove sandboxed/);
});

test('the child-env census, asked the whole question over every test file of this repository, finds nothing, and the calls it cannot prove sandboxed are counted file by file -- RED before 03g', () => {
  const files = childEnvFiles();
  assert.ok(files.length >= 56, 'the walk finds the tests it polices: ' + files.length);
  assert.ok(files.some((f) => f.rel.startsWith('benchmarks/')), 'the benchmark scorers\' tests too');
  const r = scanChildEnv(files, CHILD_ENV_PINS, { reach: 'finding' });
  assert.deepEqual(r.findings, [], 'a test leaves a child able to resolve the operator\'s home or temp folder (give it sandboxEnv, or HOME, USERPROFILE, TEMP, TMP and TMPDIR in the test\'s own folder)');
  holdsUnread(r, CHILD_ENV_UNREAD);
  for (const n of ['decide-upload', 'prune-release-zips', 'release-notes', 'verify-release-shape']) assert.match(files.find((f) => f.rel === `templates/overlay-coal-skill/scripts/${n}.test.mjs`).text, /childEnv: the caller overrides sandbox key/, n + ' still refuses an override nobody named');
  assert.equal(r.exempted, CHILD_ENV_PINS.length, 'every pin is used');
  assert.ok(r.calls >= 80 && r.withEnv >= 60 && r.ok >= 40, 'the census reads the spawns it polices: ' + JSON.stringify({ calls: r.calls, withEnv: r.withEnv, ok: r.ok }));
});

// A hook of a commit made from a linked worktree gets GIT_DIR and GIT_INDEX_FILE, both absolute, and every git command of a fixture that inherits them runs in the repository being
// committed to, whatever its own folder is (2026-12-17: such a run set core.bare, moved main and made ten tags in the real repository, and the suite still passed 2,748 tests).
test('sandboxEnv hands on no GIT_ name of its base: a fixture whose base names another repository (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE) leaves that repository untouched -- RED before 2026-12-17', (t) => {
  if (!hasTool('git', ['--version'])) { t.skip('no git on PATH'); return; }
  const planted = fs.mkdtempSync(path.join(os.tmpdir(), 'planted-')); MADE.push(planted);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-')); MADE.push(fixture);
  const id = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const unsigned = ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false'];
  const { PATH, Path, SystemRoot } = process.env;
  const clean = Object.fromEntries(Object.entries({ PATH, Path, SystemRoot }).filter(([, v]) => v !== undefined));
  const work = (dir, git) => {
    for (const args of [['init', '-q', '-b', 'main'], ['config', 'planted.key', dir], ['add', '-A'], ['commit', '-q', '--allow-empty', '-m', 'one'], ['tag', 'v1.0.0'], ['branch', 'side']]) {
      const r = git(args); assert.equal(r.status, 0, args.join(' ') + ': ' + r.stderr);
    }
  };
  fs.writeFileSync(path.join(planted, 'mine.txt'), 'the planted repository\n');
  work(planted, (args) => spawnSync('git', [...unsigned, ...args], { cwd: planted, encoding: 'utf8', timeout: 30000, env: sandboxEnv(planted, id, clean) }));
  const gitDir = path.join(planted, '.git');
  const reading = () => Object.fromEntries(fs.readdirSync(gitDir, { recursive: true }).map(String).sort().filter((f) => fs.statSync(path.join(gitDir, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(gitDir, f)).toString('base64')]));
  const before = reading();
  assert.ok(Object.keys(before).length > 5, 'the planted repository is read');
  fs.writeFileSync(path.join(fixture, 'other.txt'), 'the fixture\n');
  const aimed = { ...clean, GIT_DIR: gitDir, GIT_WORK_TREE: planted, GIT_INDEX_FILE: path.join(gitDir, 'index'), git_prefix: 'x/' };
  let failed = null;
  try { work(fixture, (args) => spawnSync('git', [...unsigned, ...args], { cwd: fixture, encoding: 'utf8', timeout: 30000, env: sandboxEnv(fixture, id, aimed) })); } catch (e) { failed = e; }
  assert.deepStrictEqual(reading(), before, 'not one byte of the planted repository\'s git folder changed');
  assert.equal(failed, null, String(failed));
  assert.ok(fs.existsSync(path.join(fixture, '.git', 'refs', 'tags', 'v1.0.0')), 'the fixture\'s work is in its own repository');
  const env = sandboxEnv(fixture, id, aimed);
  assert.deepStrictEqual(Object.keys(env).filter((k) => /^GIT_/i.test(k)).sort(), Object.keys(id).sort(), 'only the GIT_ names the caller hands over itself');
});

test('sandboxEnv hands a child the base environment with its home, config and temp folders, and on Windows its profile variables, in the scratch folder -- RED before 03g', () => {
  assert.deepStrictEqual(BOX_KEYS, ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-env-'));
  MADE.push(dir);
  try {
    const code = "const os = require('node:os'); const e = process.env; process.stdout.write(JSON.stringify({ home: os.homedir(), tmp: os.tmpdir(), keys: ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR'].map((k) => e[k]), win: [e.APPDATA, e.LOCALAPPDATA, String(e.HOMEDRIVE) + String(e.HOMEPATH)], probe: e.SANDBOX_PROBE, path: Boolean(e.PATH || e.Path) }))";
    const r = spawnSync(process.execPath, ['--max-old-space-size=256', '-e', code], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(dir, { SANDBOX_PROBE: 'extra' }) });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.deepStrictEqual(got.keys, BOX_KEYS.map(() => dir), 'all six');
    assert.equal(path.resolve(got.home), path.resolve(dir), 'the child\'s home');
    assert.equal(path.resolve(got.tmp), path.resolve(dir), 'the child\'s temp folder');
    if (process.platform === 'win32') assert.deepStrictEqual(got.win, [dir, dir, dir], 'a Windows child reads its profile variables inside the folder too');
    assert.equal(got.probe, 'extra', 'the caller\'s own variable');
    assert.equal(got.path, true, 'the rest of the environment is the base\'s');
    // the platform is a parameter, so both answers are read on every runner
    const folder = 'C:' + path.win32.sep + 'scratch' + path.win32.sep + 'x';
    const win = sandboxEnv(folder, {}, { ONLY: '1' }, 'win32');
    assert.deepStrictEqual(Object.keys(win).sort(), [...BOX_KEYS, 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'ONLY'].sort());
    assert.deepStrictEqual([win.APPDATA, win.LOCALAPPDATA, win.HOMEDRIVE, win.HOMEDRIVE + win.HOMEPATH], [folder, folder, 'C:', folder]);
    assert.deepStrictEqual(Object.keys(sandboxEnv(dir, {}, { ONLY: '1' }, 'linux')).sort(), [...BOX_KEYS, 'ONLY'].sort(), 'elsewhere, the six and the base');
    // the helper's keys come after everything it is handed: neither the extra nor the base can name one of them (RED before 03h)
    const keys = [...BOX_KEYS, 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH'];
    const loud = Object.fromEntries(keys.map((k) => [k, 'mine']));
    const { ONLY, ...mine } = win;
    assert.equal(ONLY, '1');
    assert.deepStrictEqual(sandboxEnv(folder, loud, loud, 'win32'), mine, 'every key is the scratch folder\'s');
    const run = spawnSync(process.execPath, ['--max-old-space-size=256', '-e', code], { encoding: 'utf8', timeout: 30000, env: sandboxEnv(dir, { HOME: ROOT, USERPROFILE: ROOT, TEMP: ROOT, TMP: ROOT, TMPDIR: ROOT, SANDBOX_PROBE: 'extra' }) });
    assert.equal(run.status, 0, run.stderr);
    const seen = JSON.parse(run.stdout);
    assert.deepStrictEqual([path.resolve(seen.home), path.resolve(seen.tmp), seen.probe], [path.resolve(dir), path.resolve(dir), 'extra'], 'a child handed an extra naming its home still has the scratch folder');
    assert.throws(() => sandboxEnv(''), /scratch folder/);
    assert.throws(() => sandboxEnv(undefined), /scratch folder/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a child-env pin holds only while the file is the pinned blob, and one added byte spends it: proved on a built fixture now that no pin is left (21i) -- RED before UMB3-193 round 5', () => {
  // the fixture hands a child the real environment; pinned by its own blob it is exempted, and one more byte reads it again
  const text = "import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['-v'], { timeout: 1000, env: process.env });\n";
  const pin = { rel: 'scripts/fixture.test.mjs', blob: gitBlobId(text), why: 'a built fixture' };
  assert.ok(scanChildEnv([{ rel: pin.rel, text }], []).findings.length >= 1, 'the fixture is a real finding without its pin');
  assert.equal(scanChildEnv([{ rel: pin.rel, text }], [pin]).exempted, 1, 'pinned by its blob, it is exempted');
  assert.ok(scanChildEnv([{ rel: pin.rel, text: text + '\n' }], [pin]).findings.length >= 1, 'one added byte spends the pin');
  const files = childEnvFiles();
  for (const p of CHILD_ENV_PINS) {
    const f = files.find((x) => x.rel === p.rel);
    assert.ok(f, p.rel + ' is walked');
    assert.equal(gitBlobId(f.text), p.blob, `${p.rel} changed: re-read the pin's reason, then update CHILD_ENV_PINS (or fix the file)`);
    assert.ok(scanChildEnv([{ rel: p.rel, text: f.text }], []).findings.length >= 1, p.rel + ' is read as a real finding without its pin');
    assert.ok(scanChildEnv([{ rel: p.rel, text: f.text + '\n' }], [p]).findings.length >= 1, 'one added byte spends the pin');
  }
});

test('SKILL-REPO-PATTERN.md Layer 4 carries the child-env-census row: the made folder, the module side and the two spawners of one name -- RED before 04l (UMB4-185, UMB4-192, UMB4-193)', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/child-env-census.mjs`'));
  assert.ok(row, 'the row exists');
  for (const re of [/each holding one non-empty string or one name bound by its one visible declaration to a folder the file made/, /`mkdtempSync` of the `fs` module, or an awaited `mkdtemp` of the `fs\/promises` module/, /the module handle read only while every mention of its name is a call down a member chain of members the Node module itself ships/, /a parameter, a destructured name or a name a helper of the file returns reads `unread`/, /every mention of `child_process`[^|]*not judged as a call[^|]*counted `unread`/, /a name bound to two spawners is read as each, and the worst word is the call's/, /a string is taken as a folder the file chose, and a made folder as one that is not the operator's/]) assert.match(row, re);
  assert.equal(row.trim().split(/(?<!\\)\|/).length - 2, 3, 'the row keeps its three cells');
});

test('SKILL-REPO-PATTERN.md Layer 4 carries the child-env-census row: the rule, the two findings, the spread, the sandbox keys, the ratchet and the ceiling -- RED before UMB3-193 round 5', () => {
  const row = PATTERN.split('\n').find((l) => l.startsWith('| `scripts/lib/child-env-census.mjs`'));
  assert.ok(row, 'the row exists');
  for (const re of [/is bound once in the file/, /a relative path that ends in that file name, with no query, no fragment and no scheme/, /is never turned into `unread`/, /whether it is written at the call or held in a name/, /writes its path as `\.\.\/lib\/sandbox-env\.mjs`/, /child-env-census\.test\.mjs/, /`HOME`, `USERPROFILE`, `TEMP`, `TMP` and `TMPDIR`/, /`process\.env` whole/, /spreadList/, /RATCHET/, /ships NO pin|NO pin/, /git-env-census\.mjs/, /unread/, /MUST for the rule/,
    /names no `env`/, /`nohome`/, /`inherit`/, /`operator`/, /reach: 'finding'/, /`sandboxEnv` imported by that name in braces from a `lib\/sandbox-env\.mjs`/, /second for `exec` and `execSync`, told by the imported name/, /`runWaves` imported by that name from a `lib\/wave-run\.mjs`, the one helper that can read sandboxed/, /a key written with an escape is not one/, /An `unread` count is the number of calls not yet written in a shape the census can prove, never a number of exposures/, /what the child gets/, /AFTER everything it is handed/, /never `ok`/, /`APPDATA`, `LOCALAPPDATA`, `HOMEDRIVE` and `HOMEPATH`[^|]*not judged/, /`partial`[^|]*`\{ HOME: process\.env\.HOME \}`/, /closed set/, /after every spread, computed key or method/, /keeps a `whole` or `partial` finding/]) assert.match(row, re);
  // an unescaped pipe splits a table cell, inside a code span too (the markdownlint run is CI's, not the commit gate's)
  assert.equal(row.trim().split(/(?<!\\)\|/).length - 2, 3, 'the row keeps its three cells: write a pipe inside it with a backslash before it');
  for (const f of ['child-env-census.mjs', 'child-env-census.test.mjs']) assert.ok(fs.existsSync(path.join(TEMPLATES, 'overlay-coal-skill', 'scripts', 'lib', f)), f + ' is in the overlay lib folder');
});

// 2026-11-12a (CoalLedger t330 #4, its CW-054 row): the launch form of a BARE tag counted every other Release, a package Release (`py-v1.0.0`) included. In a repository that holds both forms the bare
// launch form was then refused ("the launch form is the repository's ONE pre-release Release; found 2") or re-pointed the wrong Release. The package-prefixed Releases belong to their own lines, so the
// bare form skips them as the prefixed form already skips the bare ones.
test('gate behaviour (2026-11-12a): the BARE launch form skips package-prefixed Releases: a first launch posts beside them, a re-point takes the bare one, a bare stable closes it, a package stable does not -- RED before the fix', { skip: !HAS_BASH && 'no bash on this machine' }, () => {
  const tags = 'v0.1.0-beta.1 v0.1.0-beta.2 py-v1.0.0 py-v1.0.1 npm-v2.0.0 v1.0.0';
  let r = runGate({ INPUT_TAG: 'v0.1.0-beta.1', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'py-v1.0.0 npm-v2.0.0' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v0\.1\.0-beta\.1\nlaunch=true\nrepoint=\npkg=\n/, 'a first bare launch posts beside two package Releases');
  r = runGate({ INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'py-v1.0.0 v0.1.0-beta.1 py-v1.0.1', FAKE_COMPARE: 'ahead' });
  assert.equal(r.code, 0, r.err); assert.match(r.out, /post=true\ntag=v0\.1\.0-beta\.2\nlaunch=true\nrepoint=v0\.1\.0-beta\.1\npkg=\n/, 'the re-point takes the bare Release, never a package one');
  r = runGate({ INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'py-v1.0.0 v1.0.0' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /stable Release exists/); assert.ok(!r.out.includes('post=true'), 'a bare stable Release closes the bare launch form');
  r = runGate({ INPUT_TAG: 'v0.1.0-beta.2', INPUT_LAUNCH: 'true', FAKE_TAGS: tags, FAKE_RELEASES: 'py-v1.0.0 v0.1.0-beta.1 v0.1.0-beta.2x' });
  assert.equal(r.code, 1, r.err); assert.match(r.err, /ONE pre-release Release/, 'two bare Releases are still not the launch form');
});

test('the gate step of both canon workflows skips a package-tagged Release in the bare launch form by one named pattern, the same grammar as the tag gate', () => {
  for (const name of BOTH) {
    const body = runBody(stepBySubstr(wfLines(name), GATE_NAME));
    assert.ok(body.includes("pkg_tag_re='^[a-z][a-z0-9]*-v'"), `${name}: the pattern is named once`);
    assert.ok(/elif \[\[ "\$\{rel\}" =~ \$\{pkg_tag_re\} \]\]; then continue; fi/.test(body), `${name}: a package Release is skipped when the tag is bare`);
  }
});

// 2026-11-12h item 3 (the mutants of the 12c pin test). The 12c test policed three actions at what this repo runs: measured with one lagging-pin mutant for each of the 56 pinned
// lines, it killed 9 and let 47 through (checkout, setup-node, upload-artifact, fetch-metadata and the rest were not policed). The rule is now general: an action REPOSITORY is pinned
// to ONE commit across the canon templates and this repo's own workflows, so a pin that lags, or a copy that splits a repository, differs from the others and fails. A repository
// pinned in only one place has nothing to disagree with: its mutants stay equivalent, and the tag comment below is the only check that reaches it.
// 12k: the unit of the rule is the repository (owner/repo), NOT the dependency name Dependabot uses. github/codeql-action/init, /analyze and /upload-sarif are three dependencies to the
// bot (dependabot-core, github_actions/lib/dependabot/github_actions/file_parser.rb names a path action as repo plus path; this repository's own PRs #99 and #22 are titled "Bump
// github/codeql-action/upload-sarif") but ONE repository: a bump that moves only one of them reds CodeQL, so the rule keeps them on one commit.
const PIN_LINE = /uses:\s*([^@\s]+)@([0-9a-f]{40})\s*(?:#\s*(\S.*?))?\s*$/;
const workflowRels = () => [...workflowFiles(TEMPLATES), ...fs.readdirSync(OWN_WF).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join(OWN_WF, f))].map((f) => path.relative(ROOT, f).split(path.sep).join('/')).sort();
const repoOf = (name) => name.split('/').slice(0, 2).join('/');
// `bump` = { names, sha, dirs }: the pins of those dependency names are read as the SHA a Dependabot job over `dirs` would write, in the files those directories reach (isScanned below)
function pinsFrom(rels, bump) {
  const pins = [];
  for (const rel of rels) {
    fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8').split(/\r?\n/).forEach((l, i) => {
      const m = PIN_LINE.exec(l);
      if (!m) return;
      const moved = bump && bump.names.includes(m[1]) && isScanned(rel, bump.dirs);
      pins.push({ file: rel, line: i + 1, name: m[1], action: repoOf(m[1]), sha: moved ? bump.sha : m[2], tag: m[3] ?? '' });
    });
  }
  return pins;
}
const allPins = () => pinsFrom(workflowRels());
// the repositories pinned to more than one commit, as readable lines
function splitActions(pins) {
  const byAction = new Map();
  for (const p of pins) {
    const shas = byAction.get(p.action) ?? new Map();
    shas.set(p.sha, [...(shas.get(p.sha) ?? []), `${p.file}:${p.line}`]);
    byAction.set(p.action, shas);
  }
  return { byAction, split: [...byAction].filter(([, shas]) => shas.size > 1).map(([action, shas]) => `${action}: ${[...shas].map(([sha, where]) => `${sha.slice(0, 8)} at ${where.join(', ')}`).join(' vs ')}`) };
}
test('every action is pinned to ONE commit across the canon templates and this repo\'s own workflows: a lagging pin, or a copy that splits a repository, fails (the mutants of the 12c test, 2026-11-12h)', () => {
  const pins = allPins();
  const { byAction, split } = splitActions(pins);
  assert.deepEqual(split, [], 'an action pinned to more than one commit');
  assert.ok(pins.length >= 40 && byAction.size >= 8, `the check reached the pins it is meant to police (${pins.length} pins, ${byAction.size} actions)`);
});

// ---- 2026-11-12i/k: the rule above is true only while the bot that moves the pins moves them everywhere at once. Dependabot's github-actions fetcher (dependabot-core, github_actions/lib/dependabot/github_actions/file_fetcher.rb,
// read 2026-11-12): directory "/" scans /.github/workflows (and the root action.yml); ANY OTHER directory scans the YAML files directly in it, so a template's workflows need the directory
// /templates/<kind>/.github/workflows. What a group yields (dependabot-core main, read 2026-11-12, 12k): updater/lib/dependabot/updater/operations/create_group_update_pull_request.rb lines 109-112 pick
// compile_all_dependency_changes_for_directories(group) when job.source.directories is set; updater/lib/dependabot/updater/group_update_creation.rb lines 214-247 loop every directory and
// merge_changes! all of them into the first change, so a plain group is ONE pull request across all its directories; common/lib/dependabot/dependency_group.rb lines 73-74
// (group_by_dependency_name? is @group_by == "dependency-name") is the only switch that splits it, one pull request per dependency name.
const stripComments = (text) => text.replace(/\r\n/g, '\n').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
function dependabotDirs(text = readText('.github/dependabot.yml')) {
  const dirs = [];
  let inList = false;
  for (const l of stripComments(text).split('\n')) {
    const one = /^\s+directory:\s*["']?([^"'\s#]+)/.exec(l);
    if (one) { dirs.push(one[1]); inList = false; continue; }
    if (/^\s+directories:\s*$/.test(l)) { inList = true; continue; }
    if (!inList) continue;
    const item = /^\s+-\s*["']?([^"'\s#]+)/.exec(l);
    if (item) dirs.push(item[1]); else if (!/^\s*(#.*)?$/.test(l)) inList = false;
  }
  return dirs;
}
function isScanned(rel, dirs) {
  const folder = '/' + path.posix.dirname(rel);
  return dirs.some((d) => (d === '/' ? folder === '/.github/workflows' : folder === d.replace(/\/+$/, '')));
}
// What the bot produces from a config, per the lines quoted above: a plain group is ONE pull request moving every dependency name in every listed directory; with
// `group-by: dependency-name` it is one pull request per dependency name.
const hasGroupBy = (text) => /^\s+group-by:\s*dependency-name\s*$/m.test(stripComments(text));
function botPullRequests(text, names) {
  return hasGroupBy(text) ? names.map((n) => [n]) : [names];
}
const NEW_SHA = 'f'.repeat(40);
const dependencyNames = (rels) => [...new Set(pinsFrom(rels).map((p) => p.name))].sort();
// the splits left in the tree by each pull request the config would open, on its own (the PR is merged alone: the next one opens against the new main)
function splitsAfterEachPullRequest(text) {
  const rels = workflowRels();
  const dirs = dependabotDirs(text);
  return botPullRequests(text, dependencyNames(rels)).flatMap((names) => splitActions(pinsFrom(rels, { names, sha: NEW_SHA, dirs })).split.map((s) => `${names.join('+')}: ${s}`));
}
test('dependabot.yml names every folder that holds workflows, so the bot reaches every pin the rule above compares: the templates as well as this repository', () => {
  const dirs = dependabotDirs();
  assert.ok(dirs.includes('/'), 'the repository\'s own workflows');
  const missed = workflowRels().filter((rel) => !isScanned(rel, dirs));
  assert.deepEqual(missed, [], 'a workflow file no Dependabot directory reaches');
});

test('the tree each pull request of this config would produce keeps the pin rule green: one PR moves every action in every listed folder (12k)', () => {
  const text = readText('.github/dependabot.yml');
  const names = dependencyNames(workflowRels());
  assert.ok(names.length >= 10 && names.filter((n) => n.startsWith('github/codeql-action/')).length === 3, `the three codeql-action paths are three dependency names: ${names.join(', ')}`);
  assert.equal(botPullRequests(text, names).length, 1, 'one pull request for the group');
  assert.deepEqual(splitsAfterEachPullRequest(text), []);
});

test('the witnesses: the codeql-action paths moved one at a time, group-by present, a folder missing, or the root only -- each leaves the pin rule RED (12k, red-first)', () => {
  const text = readText('.github/dependabot.yml').replace(/\r\n/g, '\n');
  const rels = workflowRels();
  const codeql = dependencyNames(rels).filter((n) => n.startsWith('github/codeql-action/'));
  const dirs = dependabotDirs(text);
  for (const one of codeql) assert.ok(splitActions(pinsFrom(rels, { names: [one], sha: NEW_SHA, dirs })).split.length > 0, `a PR for ${one} alone splits the repository`);
  const withGroupBy = text.replace(/^( {8})patterns:/m, '$1group-by: dependency-name\n$1patterns:');
  assert.ok(hasGroupBy(withGroupBy) && !hasGroupBy(text), 'the mutant carries group-by and the config does not');
  assert.ok(splitsAfterEachPullRequest(withGroupBy).length > 0, 'group-by: dependency-name splits the codeql paths into separate PRs');
  const noTemplate = text.replace(/^ {6}- \/templates\/published-code\/\.github\/workflows\n/m, '');
  assert.notEqual(noTemplate, text, 'the mutant removed a folder');
  assert.ok(splitsAfterEachPullRequest(noTemplate).length > 0, 'a folder left out of the config is a pin the bot never moves');
  const rootOnly = text.replace(/^ {6}- \/templates\/.*\n/gm, '');
  assert.ok(splitsAfterEachPullRequest(rootOnly).length > 0, 'the root alone (the 12h config) leaves every template behind');
});

test('dependabot.yml keeps ONE plain group for the github-actions ecosystem -- no group-by, no pull-request limit -- and its comment says who merges what and why this copy differs from the organization\'s (12k)', () => {
  const text = readText('.github/dependabot.yml').replace(/\r\n/g, '\n');
  const code = stripComments(text);
  assert.deepEqual((code.slice(code.indexOf('    groups:\n')).match(/^ {6}[A-Za-z0-9_-]+:\s*$/gm) || []).map((l) => l.trim()), ['github-actions:'], 'one group, and no second one');
  assert.match(code, /^ {8}patterns:\n {10}- "\*"$/m, 'the group takes every dependency');
  assert.doesNotMatch(code, /group-by/, 'no group-by: it would split the group into one PR per dependency name');
  assert.doesNotMatch(code, /open-pull-requests-limit/, 'the vendor default stands: with one weekly PR there is no second one to race');
  assert.match(text, /holds the canon's templates/, 'the one line on why this copy differs');
  assert.doesNotMatch(text, /groups by dependency name|Human still merges|first live run|one at a time|are one dependency/, 'the sentences 12j wrote and the auditor found false');
  assert.match(text, /only patch and minor bumps merges itself/, 'who merges what: patch and minor');
  assert.match(text, /3541faf/, 'the race sentence names the commit it came from');
});

// ---- 2026-11-12l: the first live Dependabot job on the unit above failed with dependency_file_not_parseable on
// templates/overlay-llm-deploy/.github/workflows/publish-pypi.yml, and that one file failed the whole job (no pull request, no version update).
//// The file held two unquoted values that open with a double curly brace (the template variable for the package folder): the second one, a flow mapping followed by more text,
// is not YAML in any parser (PyYAML 6.0.3 on libyaml: line 142, column 35). The checks above read workflow files as lines and never parsed one.
// This repository has no YAML parser and Node has none, so the class is policed two ways. (1) flowValueFindings, a narrow pure-Node lint for the class that broke:
// a plain value that opens a flow collection and is not one well-formed collection on its line, or opens with two braces. It runs on every machine.
// (2) A real parser, when the machine has one; a machine with neither skips that leg visibly. The Ruby leg calls the line Dependabot itself calls (dependabot-core workflow_file.rb line 28:
// YAML.safe_load(content, aliases: true, permitted_classes: [Date, Time, Symbol]); file_parser.rb turns Psych::SyntaxError, DisallowedClass and BadAlias into dependency_file_not_parseable),
// so a tag that loads a class (!ruby/object:) or an undefined alias fails here as it fails the job (Psych drops an UNKNOWN local tag such as !custom and returns the value: read at ruby/psych
// to_ruby.rb, 2026-11-16, so that one is not a job failure). The Python leg is libyaml's CSafeLoader plus a walk that accepts only the tags the consumer's safe loader builds (the YAML core tags
// and !ruby/symbol, !ruby/sym) and refuses every other, which is stricter than Ruby for an unknown local tag and a deliberate cheap superset: no workflow file carries a tag.
const OPEN_FLOW = /^[[{]/;
const BLOCK_HEAD = /^[|>][+-]?\d*\s*(?:#.*)?$/;
const VALUE_OF = /^\s*(?:-\s+)*(?:[^\s#'"{[][^:]*?:\s+)?(.*)$/;
// where a flow collection that starts at value[0] closes, or -1 when the line ends first
function flowCloseAt(value) {
  let depth = 0;
  let quote = '';
  for (let k = 0; k < value.length; k++) {
    const c = value[k];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) return k;
  }
  return -1;
}
function flowValueFindings(text) {
  const found = [];
  let blockIndent = -1;
  text.replace(/\r\n/g, '\n').split('\n').forEach((line, i) => {
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === '' || indent > blockIndent) return;
      blockIndent = -1;
    }
    if (line.trim() === '' || /^\s*#/.test(line)) return;
    const value = VALUE_OF.exec(line)[1];
    if (BLOCK_HEAD.test(value)) { blockIndent = indent; return; }
    if (!OPEN_FLOW.test(value)) return;
    const close = flowCloseAt(value);
    const rest = close < 0 ? null : value.slice(close + 1).trim();
    if (value.startsWith('{{')) found.push(`line ${i + 1}: a plain value opens with two braces: ${value.trim()}`);
    else if (rest === null || !(rest === '' || rest.startsWith('#'))) found.push(`line ${i + 1}: a plain value opens a flow collection that is not one well-formed collection on its line: ${value.trim()}`);
  });
  return found;
}
// every workflow file in every folder the config lists: the folders Dependabot is pointed at
function listedWorkflowFiles(configText = readText('.github/dependabot.yml')) {
  const files = [];
  for (const d of dependabotDirs(configText)) {
    const folder = d === '/' ? '.github/workflows' : d.replace(/^\/+|\/+$/g, '');
    const abs = path.join(ROOT, ...folder.split('/'));
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs).sort()) if (/\.ya?ml$/.test(f)) files.push(`${folder}/${f}`);
  }
  return files;
}
test('the lint finds the shape that failed the first live job and leaves quoted values, closed flow values, block scalars and comments alone (12l, red-first)', () => {
  assert.equal(flowValueFindings('    working-directory: {{PY_DIR}}\n').length, 1, 'two braces open a flow mapping used as a key');
  assert.equal(flowValueFindings('          packages-dir: {{PY_DIR}}/dist\n').length, 1, 'a flow mapping followed by text');
  assert.equal(flowValueFindings('  - {{PY_DIR}}\n').length, 1, 'the same inside a list item');
  assert.deepEqual(flowValueFindings('    working-directory: "{{PY_DIR}}"\n    packages-dir: "{{PY_DIR}}/dist"\n    on: { push: null }\n    tags: ["v*"]\n    x: [a, b] # note\n'), []);
  assert.deepEqual(flowValueFindings('        run: |\n          echo {{not_yaml}}\n          x: {{y}}\n        name: ok\n'), [], 'a block scalar is text');
  assert.deepEqual(flowValueFindings('      # working-directory: {{PY_DIR}}\n'), [], 'a comment is not read');
});

test('every workflow file in every folder dependabot.yml lists passes the lint: a config that lists a folder Dependabot cannot parse is red here first (12l, red-first)', () => {
  const files = listedWorkflowFiles();
  assert.ok(files.length >= 24 && files.some((f) => f.startsWith('templates/overlay-llm-deploy/')), `the check reached the files it is meant to police (${files.length})`);
  const bad = files.flatMap((f) => flowValueFindings(readText(f)).map((m) => `${f}: ${m}`));
  assert.deepEqual(bad, [], 'a file Dependabot would fail on');
});
// the real-parser leg: the consumer's own load call (Ruby), or libyaml's safe loader composing the node graph and refusing a tag the safe loader would not build (Python)
const PY_SAFE_WALK = [
  'import sys, yaml',
  'ALLOWED = {"tag:yaml.org,2002:" + x for x in ("str", "int", "float", "bool", "null", "seq", "map", "timestamp", "binary", "merge", "value")} | {"!ruby/symbol", "!ruby/sym"}',
  'def walk(n, seen):',
  '    if id(n) in seen: return',
  '    seen.add(id(n))',
  '    if n.tag not in ALLOWED: raise yaml.YAMLError("tag " + n.tag)',
  '    for c in (n.value if isinstance(n.value, list) else []):',
  '        for k in (c if isinstance(c, tuple) else (c,)): walk(k, seen)',
  'for f in sys.argv[1:]:',
  '    root = yaml.compose(open(f, encoding="utf-8"), Loader=yaml.CSafeLoader)',
  '    if root is not None: walk(root, set())',
].join('\n');
const YAML_PARSERS = [
  { name: 'ruby Psych safe_load', cmd: 'ruby', probe: ['-rdate', '-ryaml', '-e', 'exit'], run: ['-rdate', '-ryaml', '-e', 'ARGV.each { |f| YAML.safe_load(File.read(f), aliases: true, permitted_classes: [Date, Time, Symbol]) }'] },
  { name: 'python PyYAML CSafeLoader', cmd: 'python3', probe: ['-c', 'import yaml; yaml.CSafeLoader'], run: ['-c', PY_SAFE_WALK] },
];
const spawnQuiet = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 60000, cwd: ROOT });
const yamlParser = () => YAML_PARSERS.find((p) => { const r = spawnQuiet(p.cmd, p.probe); return !r.error && r.status === 0; });
test('a real YAML parser reads every workflow file in every folder dependabot.yml lists (12l)', (t) => {
  const parser = yamlParser();
  if (!parser) { t.skip('no ruby with Psych and no python3 with PyYAML on this machine (CI has ruby)'); return; }
  const r = spawnQuiet(parser.cmd, [...parser.run, ...listedWorkflowFiles()]);
  assert.equal(r.status, 0, `${parser.name} could not read a listed file: ${(r.stderr || '').split('\n').slice(0, 3).join(' | ')}`);
});
// 2026-11-16l, corrected 2026-11-16m: the leg refuses a tag that loads a class and an undefined alias, and accepts an alias, a timestamp, a binary and a quoted placeholder. Red-first against the old
// lines (Psych.parse, yaml.compose): the class-loading tag passes the old Ruby leg and the old Python one; the undefined alias passes the old RUBY leg only (PyYAML's compose already refused it).
// The 16l fixture used `!custom x` for every parser, and Psych does not refuse that: the Python-only fixtures below are where the stricter fallback is pinned.
test('the real-parser leg refuses a class-loading tag and an undefined alias, and accepts an alias, a timestamp, a binary and a quoted placeholder (16l, 16m)', (t) => {
  const parser = yamlParser();
  if (!parser) { t.skip('no ruby with Psych and no python3 with PyYAML CSafeLoader on this machine (CI has ruby)'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yaml-leg-'));
  MADE.push(dir);
  try {
    const put = (name, body) => { const p = path.join(dir, name); fs.writeFileSync(p, body); return p; };
    const run = (p) => spawnQuiet(parser.cmd, [...parser.run, p]).status;
    assert.notEqual(run(put('tag.yml', 'a: !ruby/object:Object {}\n')), 0, 'a tag that loads a class');
    assert.notEqual(run(put('alias.yml', 'a: *nowhere\n')), 0, 'an undefined alias');
    assert.notEqual(run(put('quote.yml', 'a: "x\n')), 0, 'an unclosed quote');
    assert.equal(run(put('ok.yml', 'a: &x 1\nb: *x\nc: 2026-11-16\nd: "{{PY_DIR}}/dist"\ne: !!binary aGk=\nf: !!str x\n')), 0, 'an alias, a date, a binary, a quoted placeholder');
    if (parser.cmd === 'python3') {
      assert.notEqual(run(put('python.yml', 'a: !!python/object/apply:os.system [x]\n')), 0, 'a python tag (the 16l walk accepted any tag:yaml.org,2002: tag)');
      assert.notEqual(run(put('set.yml', 'a: !!set {x, y}\n')), 0, 'a set');
      assert.notEqual(run(put('custom.yml', 'a: !custom x\n')), 0, 'an unknown local tag: stricter than Psych, on purpose');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 2026-11-12h item 2: a comment beside a pinned SHA says what the SHA IS. A major tag (\`# v4\`) moves on to newer releases, so the comment stops describing the pin the day it moves.
test('no pinned action\'s comment names only a moving major tag: it names the exact version the SHA is (RED before 2026-11-12h item 2, five lines)', () => {
  const moving = allPins().filter((p) => /^v\d+$/.test(p.tag)).map((p) => `${p.file}:${p.line} ${p.action} # ${p.tag}`);
  assert.deepEqual(moving, []);
});

// ---- order 2026-11-15c: four canon questions the CoalWorks heads carried up (row CW-054, c143) -------------------------------------------------------------
test('the template dependabot.yml is the one the flock runs: one weekly group for every action version update, the fixed Thursday slot, and a true sentence on who merges (15c B1)', () => {
  const t = readText('templates/published-code/.github/dependabot.yml').replace(/\r\n/g, '\n');
  assert.match(t, /groups:\n {6}github-actions:\n {8}patterns:\n {10}- "\*"/);
  assert.match(t, /day: thursday\n {6}time: "11:30"\n {6}timezone: Asia\/Bangkok/);
  assert.doesNotMatch(t, /Human still merges/, 'a PR of patch and minor bumps merges itself once the checks pass');
  assert.doesNotMatch(t, /group-by|open-pull-requests-limit/);
});

test('the template LICENSE is Apache-2.0 as apache.org publishes it: the appendix keeps its bracketed boilerplate, and the holder and year live in NOTICE (15c B2)', () => {
  for (const k of ['published-code', 'private-working']) {
    const t = readText(`templates/${k}/LICENSE`);
    assert.match(t, /^ {3}Copyright \[yyyy\] \[name of copyright owner\]\r?$/m, k);
    assert.doesNotMatch(t, /\{\{[A-Z_]+\}\}/, k + ': no token left to fill');
  }
  assert.match(readText('templates/published-code/NOTICE'), /^Copyright \{\{YEAR\}\} \{\{COPYRIGHT_HOLDER\}\}\r?$/m);
});

// A job-level permissions block REPLACES the workflow's top-level one, so a scope it does not name is none: a job that checks the repository out names contents.
test('every canon workflow job that checks out the repository and declares its own permissions grants contents in that block (15c B3)', () => {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const p = `${dir}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) files.push(p); } };
  walk('.github/workflows'); walk('templates');
  assert.ok(files.length >= 20, 'the walk finds the workflows: ' + files.length);
  const missing = [];
  for (const rel of files) {
    const lines = readText(rel).replace(/\r\n/g, '\n').split('\n');
    const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
    if (start < 0) continue;
    const jobs = [];
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i])) break;
      const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[i]);
      if (m) jobs.push({ name: m[1], from: i, to: lines.length }); else if (jobs.length && /^ {2}\S/.test(lines[i])) jobs[jobs.length - 1].to = i;
    }
    jobs.forEach((j, k) => { if (k + 1 < jobs.length) j.to = Math.min(j.to, jobs[k + 1].from); });
    for (const j of jobs) {
      const body = lines.slice(j.from + 1, j.to);
      if (!body.some((l) => /uses: actions\/checkout@/.test(l))) continue;
      const p = body.findIndex((l) => /^ {4}permissions:/.test(l));
      if (p < 0) continue;
      if (/^ {4}permissions:\s*(read-all|write-all)\s*$/.test(body[p])) continue;
      const block = [];
      for (let i = p + 1; i < body.length && (/^ {6}/.test(body[i]) || !body[i].trim()); i++) block.push(body[i]);
      if (!block.some((l) => /^ {6}contents: (read|write)\b/.test(l))) missing.push(`${rel} job ${j.name}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('release-notes.mjs and its test describe the previous stable tag the way the workflow finds it, by its git log walk, never git describe (15c B4)', () => {
  for (const rel of ['templates/overlay-coal-skill/scripts/release-notes.mjs', 'templates/overlay-coal-skill/scripts/release-notes.test.mjs', 'templates/article/scripts/release-notes.mjs']) {
    assert.doesNotMatch(readText(rel), /git describe/, rel);
  }
});

// 21f (the LLM chief's pointer from a public room's surface check): the 21a round put a private repository's name back into comments of the scanner, gate and test that every
// public carrier copies, against the 18f ruling that nothing held. This test holds it. WHICH FILES: everything a public repository is born with or copies, i.e. every file under
// the public kinds' templates (published-code, article and the two overlays) and their repo-settings files, plus every canon script under scripts/ that one of those templates
// carries a copy of (found by path, so a new carried pair is covered without a list). WHERE THE NAMES COME FROM: the org's private repositories, a hand-kept list (no canon
// file holds them as data; the wizard and the private-working kind name them in prose), matched without case, so Bankfire also covers Bankfire-gate.
// 21i: also the community files GitHub serves as the org's defaults on every public repository (this repository's .github/, less its own workflows/ and dependabot.yml)
// and the org profile (profile/). A canon file outside scripts/ that has a byte-equal template twin is covered through that twin, which is the copy carried (F2).
// 21i P13: the names are data with one owner, private-repos.json at the root (read here, outside every carried set, which the wall test asserts).
const PRIVATE_REPOS_FILE = path.join(ROOT, 'private-repos.json');
const PRIVATE_REPOS = (() => { const raw = fs.readFileSync(PRIVATE_REPOS_FILE, 'utf8'); return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).repos; })();
const PUBLIC_KINDS = ['published-code', 'article', 'overlay-coal-skill', 'overlay-llm-deploy'];
function publicCarriedFiles(root) {
  const out = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else out.add(p);
    }
  };
  for (const kind of PUBLIC_KINDS) {
    const base = path.join(root, 'templates', kind);
    if (!fs.existsSync(base)) continue; // the fixture tree holds one kind; the real tree's kinds are asserted present by the test below
    walk(base);
    const scripts = path.join(base, 'scripts');
    if (!fs.existsSync(scripts)) continue;
    const carried = [];
    const collect = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) collect(p); else carried.push(path.relative(scripts, p)); } };
    collect(scripts);
    for (const rel of carried) { const canon = path.join(root, 'scripts', rel); if (fs.existsSync(canon)) out.add(canon); }
  }
  for (const kind of ['published-code', 'article']) { const p = path.join(root, 'templates', `repo-settings.${kind}.json`); if (fs.existsSync(p)) out.add(p); }
  const served = path.join(root, '.github');
  if (fs.existsSync(served)) for (const e of fs.readdirSync(served, { withFileTypes: true })) if (e.name !== 'workflows' && e.name !== 'dependabot.yml') { const p = path.join(served, e.name); if (e.isDirectory()) walk(p); else out.add(p); }
  if (fs.existsSync(path.join(root, 'profile'))) walk(path.join(root, 'profile'));
  // 21j (the 21i INSPECT's LOW): GitHub also serves the org's default community files from this repository's root and docs/ (its list of names: CODE_OF_CONDUCT,
  // CONTRIBUTING, FUNDING.yml, GOVERNANCE, SECURITY, SUPPORT, the issue, pull request and discussion templates), so those places are read too, by that list of names
  const COMMUNITY = /^(CODE_OF_CONDUCT|CONTRIBUTING|GOVERNANCE|SECURITY|SUPPORT|PULL_REQUEST_TEMPLATE)(\.(md|txt|rst))?$|^FUNDING\.yml$|^(ISSUE_TEMPLATE|DISCUSSION_TEMPLATE|PULL_REQUEST_TEMPLATE)$/i;
  for (const base of [root, path.join(root, 'docs')]) {
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { withFileTypes: true })) if (COMMUNITY.test(e.name)) { const p = path.join(base, e.name); if (e.isDirectory()) walk(p); else out.add(p); }
  }
  return [...out].sort();
}
// The hits of the names in the files: in each file's path, and in its text, read as UTF-16 when it opens with a UTF-16 byte-order mark (21i, the 21f INSPECT's F3).
function privateNameHits(root, files, names = PRIVATE_REPOS) {
  const hits = [];
  for (const f of files) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    for (const name of names) if (rel.toLowerCase().includes(name.toLowerCase())) hits.push(`${rel} (path) ${name}`);
    const bytes = fs.readFileSync(f);
    const bom = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) ? bytes[0] : 0;
    const text = bom === 0xff ? bytes.toString('utf16le') : bom === 0xfe ? Buffer.from(bytes).swap16().toString('utf16le') : bytes.toString('utf8');
    text.split(/\r?\n/).forEach((l, i) => { for (const name of names) if (l.toLowerCase().includes(name.toLowerCase())) hits.push(`${rel}:${i + 1} ${name}`); });
  }
  return hits;
}
test('no file a public repository is born with or copies names a private repository of the org -- RED before 21f', () => {
  const files = publicCarriedFiles(ROOT);
  assert.ok(files.includes(path.join(ROOT, 'scripts', 'lib', 'secret-scan.mjs')) && files.includes(path.join(ROOT, 'scripts', 'secret-gate.mjs')), 'the carried canon scanner and gate are in the set (not vacuous)');
  assert.ok(files.includes(path.join(ROOT, '.github', 'SECURITY.md')) && files.includes(path.join(ROOT, 'profile', 'README.md')), 'the org-default community files and the org profile are in the set (21i)');
  assert.ok(files.includes(path.join(ROOT, 'FUNDING.yml')), 'the root FUNDING.yml, an org default GitHub serves, is in the set (21j)');
  for (const kind of PUBLIC_KINDS) assert.ok(fs.existsSync(path.join(ROOT, 'templates', kind)), `the public kind ${kind} exists, so the walk never skips it here`);
  assert.ok(Array.isArray(PRIVATE_REPOS) && PRIVATE_REPOS.length >= 5 && PRIVATE_REPOS.every((n) => typeof n === 'string' && n.length >= 3), 'private-repos.json lists the names (not vacuous)');
  assert.ok(!files.includes(PRIVATE_REPOS_FILE), 'the list itself is in no carried set');
  assert.deepStrictEqual(privateNameHits(ROOT, files), [], 'a private repository is named in a file a public repository receives: tell the provenance in words');
});
// 21i (the 21f INSPECT's four MEDIUM gaps): the set missed the org-default community files GitHub shows on every public repository and the org profile (F1); the match
// read only text as UTF-8, so a name in a file's PATH or a UTF-16 file passed (F3); the list lacked template-private-working (F4). Proved on a built tree; F2 is a comment.
test('the private-name wall reads the org-default community files and the profile, a file\'s path and UTF-16 text, and lists template-private-working -- RED before 21i', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-wall-'));
  MADE.push(root);
  try {
    const put = (rel, data) => { const p = path.join(root, ...rel.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
    const secret = 'Pit' + 'head'; // built from parts, as every fake value here
    put('templates/article/README.md', 'clean\n');
    put(`templates/article/${secret.toLowerCase()}-notes.md`, 'clean\n'); // F3: the name in the path only
    put('templates/article/wide.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`from ${secret}\n`, 'utf16le')])); // F3: UTF-16 text
    put('.github/SECURITY.md', `see ${secret}\n`); // F1
    put('.github/workflows/ci.yml', `${secret}\n`); // this repository's own CI, served to no other repository: not in the set
    put('profile/README.md', `${secret}\n`); // F1
    put('FUNDING.yml', `github: ${secret}\n`); // 21j: a default community file at the root, which GitHub serves as well as the ones in .github/
    put('templates/article/x.md', 'built from the template-private-working kind\n'); // F4
    const files = publicCarriedFiles(root);
    assert.ok(!files.includes(path.join(root, '.github', 'workflows', 'ci.yml')), 'the repository\'s own workflows are not served to other repositories');
    const hits = privateNameHits(root, files);
    for (const want of [`templates/article/${secret.toLowerCase()}-notes.md (path) ${secret}`, `templates/article/wide.txt:1 ${secret}`, `.github/SECURITY.md:1 ${secret}`, `profile/README.md:1 ${secret}`, `FUNDING.yml:1 ${secret}`, 'templates/article/x.md:1 template-private-working']) {
      assert.ok(hits.includes(want), `${want} is found: ${JSON.stringify(hits)}`);
    }
    assert.ok(PRIVATE_REPOS.includes('template-private-working'), 'the list names the private template repository');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
// A pull request waits on one macOS leg, main asks for all three, and the daily run asks for the two again: read from the matrix and its exclude, worked out here for each event.
test('the two gate workflows run one macOS leg on a pull request, every leg on main, and the other two macOS legs once a day', () => {
  for (const file of [path.join(ROOT, '.github', 'workflows', 'verify-landing.yml'), path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'ci.yml')]) {
    const wf = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const list = (key) => new RegExp(`^ {8}${key}: \\[([^\\]]+)\\]`, 'm').exec(wf)[1].split(', ');
    const [, pull, daily, rest] = /^ {8}exclude: \$\{\{ fromJSON\((?:needs\.macos\.outputs\.wait == 'no' && '\[\{"os":"macos-latest"\}\]' \|\| )?github\.event_name == 'pull_request' && '([^']+)' \|\| github\.event_name == 'schedule' && '([^']+)' \|\| '([^']+)'\) \}\}$/m.exec(wf) ?? assert.fail(file + ': the exclude line');
    const legs = (json) => list('os').flatMap((os) => list('node').map((node) => ({ os, node: Number(node) }))).filter((l) => !JSON.parse(json).some((x) => Object.entries(x).every(([k, v]) => l[k] === v))).map((l) => `${l.os.split('-')[0]} ${l.node}`).sort();
    const all = ['macos 22', 'macos 24', 'macos 26', 'ubuntu 22', 'ubuntu 24', 'ubuntu 26', 'windows 22', 'windows 24', 'windows 26'];
    assert.deepEqual(legs(rest), all, file);
    assert.deepEqual(legs(pull), all.filter((l) => l !== 'macos 22' && l !== 'macos 26'), file);
    assert.deepEqual(legs(daily), ['macos 22', 'macos 26'], file);
    assert.match(wf, /^ {2}schedule:\n {4}- cron: '[1-9][0-9]? [0-9]+ \* \* \*'/m, file + ': once a day, off the hour');
    assert.match(wf, /^ {2}group: [a-z-]+-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name \}\}$/m, file + ': the daily run and a push to main do not cancel each other');
  }
  assert.match(PATTERN, /one macOS leg on a pull request/, 'the canon row says it');
});
// The switch: one repository variable. What a runner does with this text is not measured here; what the text says is.
test('ci.yml waits for the macOS leg unless MACOS_LEGS is "release only" and no version moves, and what the required job needs never holds a leg nobody waits for', () => {
  const wf = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const jobs = Object.fromEntries(wf.slice(wf.indexOf('\njobs:\n') + 7).split(/^(?= {2}[a-z-]+:\n)/m).slice(1).map((j) => [/^ {2}([a-z-]+):/.exec(j)[1], j]));
  assert.deepEqual(Object.keys(jobs), ['macos', 'gate', 'gate-macos', 'all-green']);
  const key = (job, k) => new RegExp(`^ {4}${k}: (.*?)(?: #.*)?$`, 'm').exec(jobs[job])?.[1];
  assert.equal(key('macos', 'if'), "github.event_name == 'pull_request' && github.event.pull_request.user.type == 'User' && !startsWith(github.head_ref, 'skill-evaluator-pin/') && vars.MACOS_LEGS == 'release only'", 'absent, or any other value, or a pull request a bot opened, or one from a branch of the pin mover: the job is skipped, its output is empty and every leg stays in gate');
  assert.ok(!wf.includes('github.actor'), 'the key is who opened the pull request: a push by somebody else leaves its merge armed');
  assert.equal(wf.split('vars.').length, 2, 'the variable is read in one place');
  assert.deepEqual([key('gate', 'needs'), key('gate', 'if')], ['macos', '${{ !cancelled() }}'], 'a skipped or failed question does not stop the gate');
  assert.deepEqual([key('gate-macos', 'needs'), key('gate-macos', 'if')], ['macos', "${{ !cancelled() && needs.macos.outputs.wait == 'no' }}"]);
  assert.deepEqual([key('all-green', 'needs'), key('all-green', 'if')], ['[macos, gate]', 'always()'], 'a job cannot report before all it needs has ended');
  assert.deepEqual(jobs['all-green'].match(/^ {12}\S+\) echo .*$/gm), ['            success) echo "gate ${{ needs.gate.result }}"; exit 0 ;;', '            *) echo "gate ${{ needs.gate.result }}"; exit 1 ;;'], 'only success passes: a run cancelled before gate began leaves it skipped');
  assert.equal(jobs['gate-macos'].match(/^ {8}(?:os|node): .*/gm).join(), '        os: [macos-latest],        node: [24]', 'the leg a pull request runs in gate');
  assert.match(jobs.gate, /^ {4}steps: &gate-steps/m);
  assert.equal(key('gate-macos', 'steps'), '*gate-steps', 'the same steps');
  // GitHub lists a job by the name its expressions make (the gate legs of CoalFace, CoalMine and CoalWash, read 2026-12-24). Whether it adds the values of a matrix the name does not state is not measured, so the name states them all.
  const name = key('gate-macos', 'name').replace(/\$\{\{ matrix\.([a-z]+) \}\}/g, (_, axis) => new RegExp(`^ {8}${axis}: \\[([^\\],]+)\\]$`, 'm').exec(jobs['gate-macos'])[1]);
  assert.equal(key('gate-macos', 'name').replace('gate, not waited for (', 'gate ('), key('gate', 'name'), 'the same expressions as gate, over both axes');
  assert.equal(name, 'gate, not waited for (macos-latest · node 24)');
  assert.ok(jobs['all-green'].includes(`run: node scripts/macos-legs.mjs --read "${name}"\n`), 'the leg is read by the name its own values make');
  assert.equal(jobs['all-green'].match(/^ {8}if: needs\.macos\.outputs\.wait == 'no'$/gm).length, 2, 'with the switch off, the required job does what it did');
  const minutes = (job) => Number(key(job, 'timeout-minutes'));
  assert.equal(minutes('gate-macos'), minutes('gate'));
  const longest = Number(/LONGEST_MS = ([0-9]+) \* 60_000/.exec(fs.readFileSync(path.join(TEMPLATES, 'published-code', 'scripts', 'macos-legs.mjs'), 'utf8'))[1]);
  assert.ok(minutes('gate-macos') < longest && longest < minutes('all-green'), 'a leg ends before the wait for it, and the wait before its job');
  assert.match(jobs.macos, /^ {8}run: node scripts\/macos-legs\.mjs --moved HEAD\^1 HEAD >> "\$GITHUB_OUTPUT"$/m);
  assert.match(jobs.macos, /^ {10}fetch-depth: 2 /m, 'the question reads the merge commit and its first parent');
  assert.ok(PATTERN.includes('`MACOS_LEGS`') && PATTERN.includes('`release only`') && PATTERN.includes('`every pull request`'), 'the canon names the variable and its two values');
  assert.ok(PATTERN.includes('any value that is not the other one in upper or lower case') && PATTERN.includes('`skill-evaluator-pin/`') && PATTERN.includes("stands until that pull request's next run"), 'and says how the value is compared, the branch that waits, and what going back does not undo');
});
// 29d items 4 and 8 (node/runtime.md section 6, the umbrella rule of 4e721170): the published-code template's CI Node matrix is every LTS line, so Node 26 (Active LTS since 2026-10-28, the Release WG
// schedule.json read 2026-11-29) joins [22, 24]; NEW-REPO-WIZARD.md names the same matrix, so the two move together and neither is left on the old pair.
test('the published-code ci.yml runs Node [22, 24, 26] and NEW-REPO-WIZARD.md names the same matrix -- RED before 29d', () => {
  const ci = fs.readFileSync(path.join(TEMPLATES, 'published-code', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(ci, /^ {8}node: \[22, 24, 26\]/m, "the template gate job runs every LTS line");
  assert.doesNotMatch(ci, /^ {8}node: \[22, 24\]/m, "the old pair is gone");
  const wizard = fs.readFileSync(path.join(ROOT, 'NEW-REPO-WIZARD.md'), 'utf8');
  const row = wizard.split(/\r?\n/).find((l) => /^12\. Node matrix floor/.test(l));
  assert.ok(row, 'the wizard row exists');
  assert.match(row, /\[22, 24, 26\]/);
});
// 29f (the Articles head's P2, 2026-11-29): three gaps in the ARTICLE TEMPLATE itself, each copied into every new article room. (1) its .gitignore did not ignore the house's machine-local governance names, so a new public
// article room could commit them; (2) it carried no SECURITY.md, and an article room under the HetCreep account gets no org default (the org's .github reaches only TheColliery's repositories); (3) its check.yml ran no test of the
// room's own scripts/. The one exception to (1) is a room that SHIPS an AGENTS.md written for its readers' agents: it un-ignores that file in its own .gitignore and names the divergence there.
test('the article template ignores CLAUDE.md, AGENTS.md and MEMORY.md and states the one exception, carries its own SECURITY.md (also in the article skeleton row), and its check.yml runs the room\'s own tests -- RED before 29f', async () => {
  const art = path.join(TEMPLATES, 'article');
  const gi = fs.readFileSync(path.join(art, '.gitignore'), 'utf8').replace(/\r\n/g, '\n').split('\n');
  for (const name of ['CLAUDE.md', 'AGENTS.md', 'MEMORY.md']) assert.ok(gi.includes(name), `.gitignore ignores ${name}`);
  assert.ok(gi.some((l) => l.startsWith('#') && /un-ignore/i.test(l) && /AGENTS\.md/.test(l) && /divergence/i.test(l)), 'the one exception is stated in the file');
  const sec = path.join(art, 'SECURITY.md');
  assert.ok(fs.existsSync(sec), 'templates/article/SECURITY.md exists');
  const s = fs.readFileSync(sec, 'utf8');
  assert.match(s, /^# /m); assert.match(s, /\{\{REPO_NAME\}\}/); assert.match(s, /security\/advisories\/new/, 'private vulnerability reporting');
  assert.match(s, /wrong figure|error in the standard|incorrect/i, 'worded for an article: where to report a wrong figure');
  const { SKELETON_FILES } = await import(pathToFileURL(path.join(here, 'lib', 'skeleton-check-lib.mjs')).href);
  assert.ok(SKELETON_FILES.article.includes('SECURITY.md'), 'the article skeleton row lists SECURITY.md');
  const y = fs.readFileSync(path.join(art, '.github', 'workflows', 'check.yml'), 'utf8').replace(/\r\n/g, '\n');
  const m = /- name: Run the room's own tests\n {8}shell: bash\n {8}run: \|\n((?: {10}[^\n]*\n)+)/.exec(y);
  assert.ok(m, 'check.yml has the room-tests step with a bash run block');
  assert.match(y, /^ {4}timeout-minutes: 15 /m, 'the job clock stays');
  const bash = spawnSync('bash', ['-c', 'exit 0'], { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 20000 });
  if (bash.status !== 0) return; // the shell half needs bash; probed, never assumed from the platform
  const script = m[1].split('\n').map((l) => l.slice(10)).join('\n');
  assert.doesNotMatch(script, /\b(mapfile|readarray)\b/, 'these steps are tested on macOS too, whose /bin/bash is 3.2 and has neither (CI at 23ce470 failed three macOS legs on mapfile)');
  const run = (setup) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-tests-'));
    MADE.push(dir);
    try {
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'ok.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
      fs.writeFileSync(path.join(dir, 'bad.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => { assert.fail('x'); });\n");
      setup(dir);
      const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, SYSTEMROOT: process.env.SYSTEMROOT, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir } });
      return { status: r.status, out: String(r.stdout) + String(r.stderr) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const list = (d, text) => fs.writeFileSync(path.join(d, 'scripts', 'tests.txt'), text);
  const none = run(() => {});
  assert.equal(none.status, 0, none.out); assert.match(none.out, /no scripts\/tests\.txt/, 'a room with no list: a one-line notice, no failure');
  const gone = run((d) => list(d, 'ok.test.mjs\nnosuch.test.mjs\n'));
  assert.equal(gone.status, 1); assert.match(gone.out, /'nosuch\.test\.mjs' is listed in scripts\/tests\.txt and does not exist/);
  // the umbrella auditor's 01l 1.c: a line is taken WHOLE, so a stray blank turns the step red, and the message quotes the name so the blank is visible in the log
  const lead = run((d) => list(d, ' ok.test.mjs\n'));
  assert.equal(lead.status, 1); assert.match(lead.out, /' ok\.test\.mjs' is listed in scripts\/tests\.txt and does not exist/, 'a leading blank is shown inside the quotes');
  const trail = run((d) => list(d, 'ok.test.mjs \n'));
  assert.equal(trail.status, 1); assert.match(trail.out, /'ok\.test\.mjs ' is listed in scripts\/tests\.txt and does not exist/, 'a trailing blank is shown inside the quotes');
  const bad = run((d) => list(d, '# the room\'s tests\nbad.test.mjs\n'));
  assert.notEqual(bad.status, 0, 'a failing test fails the step');
  const good = run((d) => list(d, '# the room\'s tests\nok.test.mjs\n'));
  assert.equal(good.status, 0, good.out);
  // a Bankfire finding on the canon (2026-12-01): the list was split on spaces and read as globs, so a file whose name holds a space was two missing files. One path per LINE, whole.
  const spaced = run((d) => { fs.writeFileSync(path.join(d, 'my room test.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n"); list(d, 'my room test.test.mjs\nok.test.mjs\n'); });
  assert.equal(spaced.status, 0, 'a listed file with spaces in its name is one file: ' + spaced.out);
});

// 29d item 7 (card BB-644 signed (1), the owner 2026-11-29): a private repository whose suite does not fit the one `gate` job (20 minutes) may run its long files (its "walks") as an OPTIONAL second job: weekly on a
// schedule, and on the out-of-round button (workflow_dispatch), never on a push or a pull request (a walk spends the private Actions allowance, which is money). It is a file of its own, not a skeleton file, so a room
// without walks changes nothing; it stays OFF until the room sets the repository variable WALKS_ENABLED and lists its own walk files in scripts/walks.txt. The clock is the room's own, never the canon's number.
test('private-working walks.yml is the OPTIONAL weekly walks job: schedule and workflow_dispatch only, off until WALKS_ENABLED, a clock of its own, and SERIES-CANON.md describes it -- RED before 29d', async () => {
  const file = path.join(TEMPLATES, 'private-working', '.github', 'workflows', 'walks.yml');
  assert.ok(fs.existsSync(file), 'templates/private-working/.github/workflows/walks.yml exists');
  const y = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const lines = y.split('\n');
  const at = lines.findIndex((l) => /^on:\s*$/.test(l));
  assert.ok(at >= 0, 'a block under on:');
  const keys = [];
  for (let i = at + 1; i < lines.length && !/^\S/.test(lines[i]); i++) { const m = /^ {2}([a-z_]+):/.exec(lines[i]); if (m) keys.push(m[1]); }
  assert.deepEqual(keys, ['schedule', 'workflow_dispatch'], 'never push, never pull_request');
  assert.equal(y.split('cron:').length - 1, 1, 'one weekly cron');
  assert.match(y, /cron: '\d+ \d+ \* \* [0-6]'/, 'weekly: a weekday in the last field');
  assert.match(y, /^ {4}if: vars\.WALKS_ENABLED == 'true'$/m, 'off until the room turns it on');
  assert.match(y, /^ {4}timeout-minutes: \d+ /m, 'its own clock, the room resizes it');
  assert.match(y, /--test-timeout=/, 'a per-file clock');
  assert.match(y, /scripts\/walks\.txt/, 'the room lists its own walk files');
  assert.match(y, /persist-credentials: false/);
  const { SKELETON_FILES } = await import(pathToFileURL(path.join(here, 'lib', 'skeleton-check-lib.mjs')).href);
  assert.ok(!SKELETON_FILES['private-working'].includes('.github/workflows/walks.yml'), 'optional: a room without walks.yml is not drift');
  const row = fs.readFileSync(path.join(ROOT, 'SERIES-CANON.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('| Workflows'));
  for (const want of ['walks.yml', 'WALKS_ENABLED', 'scripts/walks.txt', 'workflow_dispatch', '2026-11-29', 'never on a push']) assert.ok(row.includes(want), `the canon's Workflows row names ${want}`);
});
// The step's own shell, run for real (bash is probed, never assumed from the platform): no list, an empty list, a listed file that is missing and a failing walk all FAIL loud; a list of one passing file passes.
test('private-working walks.yml runs the files scripts/walks.txt lists, and fails loud on a missing list, an empty one, a missing file and a failing walk -- RED before 29d', (t) => {
  const bash = spawnSync('bash', ['-c', 'exit 0'], { encoding: 'utf8', env: sandboxEnv(PROBE_BOX), timeout: 20000 });
  if (bash.status !== 0) { t.skip('bash is not available here'); return; }
  const y = fs.readFileSync(path.join(TEMPLATES, 'private-working', '.github', 'workflows', 'walks.yml'), 'utf8').replace(/\r\n/g, '\n');
  const m = /- name: walks\n {8}shell: bash\n {8}run: \|\n((?: {10}[^\n]*\n)+)/.exec(y);
  assert.ok(m, 'the walks step has a bash run block');
  const script = m[1].split('\n').map((l) => l.slice(10)).join('\n');
  assert.doesNotMatch(script, /\b(mapfile|readarray)\b/, 'these steps are tested on macOS too, whose /bin/bash is 3.2 and has neither (CI at 23ce470 failed three macOS legs on mapfile)');
  const run = (setup) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walks-'));
    MADE.push(dir);
    try {
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'ok.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
      fs.writeFileSync(path.join(dir, 'bad.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => { assert.fail('walk failed'); });\n");
      setup(dir);
      const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', timeout: 120000, env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, SYSTEMROOT: process.env.SYSTEMROOT, HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir, WALK_TEST_TIMEOUT_MS: '60000' } });
      return { status: r.status, out: String(r.stdout) + String(r.stderr) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const list = (dir, text) => fs.writeFileSync(path.join(dir, 'scripts', 'walks.txt'), text);
  const none = run(() => {});
  assert.equal(none.status, 1); assert.match(none.out, /scripts\/walks\.txt is missing/);
  const empty = run((d) => list(d, '# only a comment\n\n'));
  assert.equal(empty.status, 1); assert.match(empty.out, /lists no file/);
  const gone = run((d) => list(d, 'ok.test.mjs\nnosuch.test.mjs\n'));
  assert.equal(gone.status, 1); assert.match(gone.out, /'nosuch\.test\.mjs' is listed in scripts\/walks\.txt and does not exist/);
  const lead = run((d) => list(d, ' ok.test.mjs\n'));
  assert.equal(lead.status, 1); assert.match(lead.out, /' ok\.test\.mjs' is listed in scripts\/walks\.txt and does not exist/, 'a leading blank is shown inside the quotes');
  const trail = run((d) => list(d, 'ok.test.mjs \n'));
  assert.equal(trail.status, 1); assert.match(trail.out, /'ok\.test\.mjs ' is listed in scripts\/walks\.txt and does not exist/, 'a trailing blank is shown inside the quotes');
  const bad = run((d) => list(d, '# the room\'s walks\nbad.test.mjs\n'));
  assert.notEqual(bad.status, 0, 'a failing walk fails the step');
  const good = run((d) => list(d, '# the room\'s walks\nok.test.mjs\n'));
  assert.equal(good.status, 0, good.out);
  // the same finding (Bankfire's and Pithead's, 2026-12-01): one path per LINE, whole, never split on spaces or read as a glob.
  const spaced = run((d) => { fs.writeFileSync(path.join(d, 'my walk file.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n"); list(d, 'my walk file.test.mjs\nok.test.mjs\n'); });
  assert.equal(spaced.status, 0, 'a listed file with spaces in its name is one file: ' + spaced.out);
});
// Every text file a template tree carries, as { rel, text } (rel with forward slashes, from templates/): the extensionless ones too (.gitattributes, LICENSE, NOTICE), a file holding a NUL byte is binary and is left out. The two rules
// below that read the tree (the ticket-id rule and the review-round ratchet) take their files from here, so neither can miss a file by its name; each names its own held files.
function carriedTextFiles() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((en) => (en.name === 'node_modules' ? [] : en.isDirectory() ? walk(path.join(d, en.name)) : [path.join(d, en.name)]));
  const out = [];
  for (const f of walk(TEMPLATES)) {
    const buf = fs.readFileSync(f);
    if (buf.includes(0)) continue;
    out.push({ rel: path.relative(TEMPLATES, f).split(path.sep).join('/'), text: buf.toString('utf8') });
  }
  return out;
}
// 30c and 30d (the Articles head's P2 of 2026-11-30; main's ruling of option A): a file a public repository copies from the canon carries no house-internal ticket id, in ANY repo kind, and a template wording is for a stranger's repository ("The house's" is ours). Scope, stated: every text file under templates/, except the two copies of scripts/lib/secret-scan.mjs (held to Bankfire's source blob, so their five ids move there first; secret-scan-copies.test.mjs holds the two copies equal) and scripts/lib/machine-reading.mjs (CoalFace's file byte for byte, so its one id moves in CoalFace first). The id pattern is the house's queue prefixes, derived from the sheets under .claude/queues and the zone QUEUE.md files (UMB, UMB2 to UMB4; BB; the owner-sheet pairs A<letter> such as AR, AW, AT; CWK, CWK2, CWK3; CW, the CoalWorks chief's zone rows; LWK, LWK2 to LWK4; ARK; TG; SV; BA; LD, the LLM division rows; QT, the quota tickets; CLOUD, the cloud cards) and the review label F-R<n>-<n>; the files are read as text, so a test name or a message string counts like a comment.
test('no template carries a house-internal ticket id, the article .gitignore says nothing is "the house\'s", and SECURITY.md names tools/ and .githooks/ -- RED before 30c', () => {
  // UMB4-137 (first run 2026-12-01): the class, not the families. Any token shaped like an id (two or more capitals, an optional run of digits, a hyphen, digits) fails, except a standard or a placeholder the allow-list names.
  const ALLOWED = /^(?:UTF|SHA|CWE|CVE|RFC|ISO|ECMA|LICENSE|ISSUE)-/;
  // The class of CoalFace's own scan of its shipped text (its skill-houseid.test.mjs, read at its main on 2026-12-01h): an id by shape, AND the house's own vocabulary of numbering, which has no letters to match: a board or campaign
  // number ("board #40") and "owner sheet". Its shapes that are also ordinary identifiers (a lowercase r and digits, a capital and one digit such as M1) are NOT here: they are the count ratchet's declared gap below, with its count.
  const idsOf = (text) => [...(text.match(/\b(?:[A-Z]{2,}[0-9]*-[0-9]+[a-z]?|F-R[0-9]+-[0-9]+)\b/g) ?? []), ...(text.match(/\b(?:board|campaign) #[0-9]+|\bowner sheet\b/gi) ?? [])].filter((x) => !ALLOWED.test(x));
  assert.deepEqual(idsOf('see MOV-12, PD-3 and CG-7b; UTF-8, SHA-256, CWE-117, CVE-2024-1, RFC-9110, ISO-8601, ECMA-262, LICENSE-2, ISSUE-123 stay'), ['MOV-12', 'PD-3', 'CG-7b'], 'a family nobody listed is still an id; a standard is not');
  assert.deepEqual(idsOf('the exemplar (board #40) and Campaign #7 and the owner sheet; a board of 40, the campaign number, a sheet'), ['board #40', 'Campaign #7', 'owner sheet'], "the house's numbering words are read; the same words with no number are not");
  const art = path.join(TEMPLATES, 'article');
  const files = carriedTextFiles().filter((f) => !/(^|\/)lib\/(secret-scan|machine-reading|git-env-census\.vectors)\.mjs$/.test(f.rel));
  assert.ok(files.length > 100, 'the walk reads the whole templates tree');
  const hits = [];
  for (const { rel, text } of files) {
    text.split(/\r?\n/).forEach((l, i) => { if (idsOf(l).length) hits.push(`${rel}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], 'ticket ids left in a file a public repository copies');
  const gi = fs.readFileSync(path.join(art, '.gitignore'), 'utf8');
  assert.ok(!/The house's/.test(gi), 'the article .gitignore names no house');
  assert.ok(!/\bpublic\b/i.test(gi), 'the article .gitignore says nothing is public: a private article carries it too');
  assert.ok(!/Coal\*/.test(fs.readFileSync(path.join(art, '.github', 'workflows', 'create-release.yml'), 'utf8').split('\n').slice(0, 12).join('\n')), 'the article create-release.yml header names no Coal* room');
  for (const kind of ['article', 'published-code']) for (const h of ['pre-commit', 'pre-push']) assert.match(fs.readFileSync(path.join(TEMPLATES, kind, '.githooks', h), 'utf8'), /wide text \(UTF-16 or UTF-32\)/, `${kind} ${h} comment names the wide-text re-read the gate makes`);
  const sec = fs.readFileSync(path.join(art, 'SECURITY.md'), 'utf8');
  assert.match(sec, /`tools\/`/); assert.match(sec, /`\.githooks\/`/);
  for (const rel of ['scripts/lib/release-shape.mjs', 'scripts/release-notes.mjs', 'scripts/verify-release-shape.mjs', '.github/workflows/create-release.yml']) {
    assert.equal(fs.readFileSync(path.join(art, rel), 'utf8').replace(/\r\n/g, '\n'), fs.readFileSync(path.join(TEMPLATES, 'overlay-coal-skill', rel), 'utf8').replace(/\r\n/g, '\n'), `${rel} stays byte-equal to the overlay copy`);
  }
});
// 12-01d and 12-01e (main's ruling 1 and the umbrella auditor's findings 1.1, 1.2 and 1.3 on #282): a carried file says nothing only this house can read, and the batch that took the review-round labels out of the carried
// files ("21i", "t345 #4", "2026-11-02a") left each file at zero. This test holds that: a file's count of lines that carry such a label is its RECORD (absent = 0), and the count must EQUAL the record, so a rise fails and a fall fails until
// the record is lowered: a record only falls.
// THE SHAPE is keyed on the question "what labels does this house write", not on the ones seen: two digits and a letter (any letter), a thread or a chief's round ("t" or "c" and two or three digits; "t1" and "c0" are git tag names and stay unread), a dated letter, and an id of ONE capital
// ("T-43", "C-2"). It leaves out, on purpose: a label of one digit and a letter ("9a" is also what a hex range `[0-9a-f]` spells, 50 lines of noise), an uppercase finding letter and a number alone ("F39", "R1", "D8"), and a round with no
// letter and no thread number. The two gaps were MEASURED on 2026-12-01 at main 93ab95f, over the files this test reads (the held and the recorded ones left out): a capital and one to three digits ("F18", "A6") is on 100 lines in 17
// files, 69 of them comments or test titles, 80 lines once the real terms "T2", "C0" and "C1" (a test's own name, two control-character classes) are set aside; one digit and a letter ("0n", "7z", "1b"), with the hex range "9a" left out,
// is on 13 lines in 11 files, none in a comment. The first count is of the lines that match \b[A-Z][0-9]{1,3}\b; a narrower pattern that skips a token touching a quote, a backtick, a dot or a hyphen reads 73 lines in 15 files over the same 110 files, so the number moves with the pattern and the gap is real either way. Whether the reviewers' labels may stay in a carried file is main's scope ruling, still open. A duration, a size or a colour code that spells the shape ("24h", "90d", "64k", "32m", "10x") is a FALSE ALARM the shape cannot tell from a label (the ANSI code "31m" is the one the test names and skips).
// The remedy depends on where it sits. In a comment, write it out ("24 hours"). In CODE, where a token must keep the shape ('90d' in a script), the file is recorded below with the REASON beside the count: `{ lines, why }`, and `why` must say it.
// The walk reads EVERY text file under templates/ (a file with a NUL byte is binary and is not read), the extensionless ones too (.gitattributes, LICENSE, NOTICE), except the three held by name: the two scanner copies (Bankfire's
// blob) and the vector file (its ids and "src" strings are provenance). The canon's own copies of the carried files are asserted at zero at the end.
test('no carried file holds a review-round label beyond its record, and a record only falls -- RED on a planted label', () => {
  const ROUND = /\b(?:(?!31m\b)[0-9]{2}[a-z]|[tc][0-9]{2,3}|[A-Z]-[0-9]+[a-z]?|2026-[0-9]{2}-[0-9]{2}[a-z])\b/;
  const roundLines = (text) => text.split(/\r?\n/).filter((l) => ROUND.test(l)).length;
  // the record: a file whose copies the canon does not own, or whose code must keep the shape, with the count and the reason
  const RECORD = {}; // empty today: the two scanner test copies were the last entries, and Bankfire's source rewrote them without a label (the canon took its blobs on 2026-12-01)
  assert.equal(roundLines('// 21i (21h D20): a held blob\ntest(\'x -- RED before 2026-11-02a\', () => {})\nvalue // t345 #4\nno label here\nthe ANSI code \x1b[31m and 24 hours and 10 ms and UTF-16'), 3, 'a planted label counts, an ANSI code and a spelled duration do not');
  assert.equal(roundLines(['CoalLedger T-43', 'CoalGob t147', 'the c176 round', 'round 12p', 'thread t412', 'patrol t24 #5'].join('\n')), 6, "the auditor's run R6: a one-capital id, a thread under three hundred, a chief's round, a letter past n and a thread past 399 are all seen");
  assert.equal(roundLines(['# runs every 24h', "export const WINDOW = '90d';"].join('\n')), 2, 'the false alarms are counted, and the remedy for each is in the comment above');
  const HELD = /(^|\/)lib\/(secret-scan|machine-reading|git-env-census\.vectors)\.mjs$/;
  const files = carriedTextFiles().filter((f) => !HELD.test(f.rel));
  assert.ok(files.length > 100, 'the walk reads the whole templates tree');
  for (const name of ['.gitattributes', 'LICENSE', 'NOTICE']) assert.ok(files.some((f) => f.rel.split('/').pop() === name), 'the walk reads the extensionless ' + name + ' files (the auditor found nine of them unread)');
  const off = [];
  for (const { rel, text } of files) {
    const n = roundLines(text);
    const rec = RECORD[rel];
    if (n !== (rec?.lines ?? 0)) off.push(`${rel}: ${n} lines, record ${rec?.lines ?? 0}`);
  }
  assert.deepEqual(off, [], 'a review-round label in a carried file (or a record that is now too high): reword the line, or lower the record');
  for (const [rel, rec] of Object.entries(RECORD)) assert.ok(typeof rec.why === 'string' && rec.why.length >= 40, `${rel} is recorded with a reason beside its count`);
  for (const rel of ['scripts/secret-gate.mjs', 'scripts/secret-gate.test.mjs', 'scripts/front-door-links.mjs', 'scripts/front-door-links.test.mjs', 'scripts/lib/front-door-links.mjs', 'scripts/lib/link-hosts.mjs']) {
    assert.equal(roundLines(fs.readFileSync(path.join(ROOT, rel), 'utf8')), 0, `${rel} (the canon's own copy of a carried file) holds no label either`);
  }
});

// A canon row from the CoalWorks zone, read at the file (templates/overlay-coal-skill/scripts/lib/config-keys.mjs): the undeclared-key findings were sorted with localeCompare, whose order depends on the machine's locale
// (Czech reads "ch" as a letter after "h"; other locales fold case differently), so the same tree could list its findings in a different order on two machines, and a room's recorded output would differ by locale. The sort
// is by code unit now (the `<` of JavaScript compares UTF-16 code units; for a config key, which is ASCII, that is also code point order). The witness replaces localeCompare with one that orders the other way, which is what a
// locale can do, and hands the keys in out of order, so a sort that is gone fails it too: the findings must come out in code unit order.
test('config-keys.mjs: the undeclared keys are listed in code unit order, whatever the locale compare says and however the input is ordered -- RED while it sorts with localeCompare or does not sort', () => {
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = function reversed(other) { return this < other ? 1 : this > other ? -1 : 0; };
  try {
    const findings = checkConfigKeys({ schemaKeys: ['someKey'], mdFiles: ['a.md'], read: () => '`gammaKey` `alphaKey` `betaKey`' });
    const order = findings.filter((f) => /^config key /.test(f.msg)).map((f) => f.msg.split(' ')[2]);
    assert.deepEqual(order, ['alphaKey', 'betaKey', 'gammaKey']);
  } finally { String.prototype.localeCompare = original; }
});
// UMB4-232: a red run must not leave a test file's scratch folders in the temp folder. A test that removes its folder on its own last line leaves it
// when an assertion above that line fails, a helper that dies first leaves it, and a root `after` hook registered after a top-level write is skipped
// when that write throws while the file loads. scratchSites reads every `mkdtempSync(path.join(os.tmpdir(), ...))` call in a test file (each call on a line is
// a site; `fs.promises.mkdtemp` and `mkdtemp` from `node:fs/promises` are outside its scope) and says whether the folder is guarded. It is, when the next code
// line (comments skipped) puts it in a list that a hook iterates and removes from (an `after` hook or an exit handler whose own body loops over THAT list
// and calls a removal of the loop variable itself; a list a function declares for itself or takes as a parameter is not the module's list; a hook is read only where
// it is code, never a match inside a string or on a comment line), or is its own exit handler or `after` hook whose body removes it, or a `try` below it has a
// `finally` that removes it with no assertion before the removal and ends with that try. A push or a removal names the folder by its bare name as the argument: a push
// of `path.join(dir, 'sub')` or a removal of `rmSync(path.join(dir, 'sub'))` leaves the folder. Between the folder and its
// guard only a declaration that cannot throw may sit: a `path.join` or `path.resolve` of string literals and the folder's own name (an unqualified `join` or `resolve`
// only where the file imports that name from `node:path` and no function around the site binds the name as a local or a parameter), or a plain read of a member of `fs`, `path` or `os`. A module-level `after` hook counts only where no direct `fs` write (writeFileSync, mkdirSync and the like) follows it at the top level
// before the first test; shortcut: a helper that writes (`seed(BOX);`) is not seen, upgrade by reading the helper's body when a test file's top level calls one.
// Everything is read from a masked copy of the text (the same length and line breaks; every comment, the contents of every string and regex literal and the
// literal text of every template blanked; a template's `${...}` kept as code), so a hook, a removal, an import or a site written in a comment, a string or a template (a fixture the
// file writes for a child) is text, never code, and a `)` inside a string no longer cuts a hook's body.
// What the ratchet guards: a failed assertion, or a throw while the file loads, between a folder and its removal. It does not guard an allocation that itself fails: where one push registers two
// `mkdtempSync` calls, or one declaration holds two, the first folder leaks if the second call throws, and both sites read guarded (W3 and the several-arguments push below read as guarded against a failed
// assertion or a throw at load, nothing more). The reader is a line reader, and the cases it errs on are stated here, the safe-side ones and the false-pass ones apart.
// Safe side, a false finding: a destructured pair of folders reads unguarded; a list a sibling function of the same test declares for itself (an indented `const made = []` earlier in the same
// unindented block) makes the site read as a local list; a push of a spread array (`made.push(...[dir])`) is not the bare name.
// False passes, a leak read as guarded (each has 0 live instances in the tree today; a cure is red first on its planted witness and is queue row UMB4-236): a helper that writes after a module-level
// hook (above); a drain whose loop skips the removal on a condition (`if (keep) continue;`), upgrade by reading the loop's control flow; a member receiver (`cache.made.push(dir)`) credited to the module's
// `made`; a hook that declares its own `const made = []` and loops over it, credited as a drain of the module's list; a module-level folder pushed into a list that a `test.after` drains, which a top-level
// write that throws while the file loads still skips (the named-hook form is refused for it); a `let` folder reassigned after its exit handler; a `finally` whose first statement can throw before the
// removal (only an `assert` before it is refused); an imported `join` or `resolve` shadowed by a destructured name or a `function` declaration inside the helper (a local `const` and a parameter are read).
// Unseen, no site at all: a `mkdtempSync(` call whose arguments start on the next line; a test file under `templates/` outside the `scripts/` folder of the six roots `childEnvFiles()` reads, which CI runs
// and this ratchet does not; the code after a `/` that the mask reads as division where it starts a regex holding a backtick (right after `)`, as in `if (ok) /`/.test(s);`), which it takes for a template and blanks.
// The ratchet is zero: a new unguarded site is a finding, never a count to raise.
function scratchSites(text) {
  // the text with every comment, the contents of every string, the literal text of every template and the contents of every regex literal blanked: the same length and the same line breaks, the quotes kept, and a template's
  // ${...} left as code (a call there can throw); every instrument below reads this copy, so a word that sits in a comment or a string is never read as code
  const mask = (src) => {
    const o = src.split('');
    const blankAt = (k) => { if (o[k] !== '\n' && o[k] !== '\r') o[k] = ' '; };
    const KEYWORD = /^(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await)$/;
    // a slash starts a regex literal after an operator, an opening bracket, a statement start or one of those keywords; after a name, a number or a closing bracket it divides
    const regexAllowed = (k) => {
      let j = k - 1;
      while (j >= 0 && /\s/.test(o[j])) j--;
      if (j < 0) return true;
      if (/[(,=:[!&|?{};+\-*%<>~^]/.test(o[j])) return true;
      if (/[\w$]/.test(o[j])) { let w = ''; while (j >= 0 && /[\w$]/.test(o[j])) w = o[j--] + w; return KEYWORD.test(w); }
      return o[j] === '}';
    };
    const braces = [];
    let tpl = false;
    for (let i = 0; i < o.length; i++) {
      const c = o[i];
      if (tpl) {
        if (c === '\\') { blankAt(i); if (i + 1 < o.length) blankAt(++i); } else if (c === '`') tpl = false; else if (c === '$' && o[i + 1] === '{') { braces.push(0); tpl = false; i++; } else blankAt(i);
        continue;
      }
      if (c === '/' && o[i + 1] === '/') { while (i < o.length && o[i] !== '\n' && o[i] !== '\r') blankAt(i++); i--; continue; }
      if (c === '/' && o[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const stop = end < 0 ? o.length : end + 2; for (let k = i; k < stop; k++) blankAt(k); i = stop - 1; continue; }
      if (c === '\'' || c === '"') {
        let k = i + 1;
        for (; k < o.length && o[k] !== c && o[k] !== '\n' && o[k] !== '\r'; k++) { if (o[k] === '\\') blankAt(k++); blankAt(k); }
        i = k; continue;
      }
      if (c === '`') { tpl = true; continue; }
      if (c === '/' && regexAllowed(i)) {
        let k = i + 1, cls = false;
        for (; k < o.length && o[k] !== '\n' && o[k] !== '\r' && (cls || o[k] !== '/'); k++) { if (o[k] === '\\') blankAt(k++); else if (o[k] === '[') cls = true; else if (o[k] === ']') cls = false; if (o[k] !== '\n' && o[k] !== '\r') blankAt(k); }
        i = k; continue;
      }
      if (braces.length && c === '{') braces[braces.length - 1]++;
      else if (braces.length && c === '}') { if (braces[braces.length - 1] === 0) { braces.pop(); tpl = true; } else braces[braces.length - 1]--; }
    }
    return o.join('');
  };
  const masked = mask(text);
  const rawLines = text.split(/\r?\n/);
  const lines = masked.split(/\r?\n/);
  const sites = [];
  const SITE_G = /(^|[^\w.$])((?:fs\.)?mkdtempSync\(\s*(?:path\.)?join\(\s*(?:os\.)?tmpdir\(\))/g;
  const WRITE = /\b(?:writeFileSync|mkdirSync|appendFileSync|copyFileSync|cpSync|symlinkSync|renameSync)\(/;
  const REMOVAL_G = /(?:rmSync|removeTree|rimraf)\(/g;
  // the arguments of the call or list whose opening bracket is at `open` in `s`, split at top-level commas (null when it does not close in `s`)
  const argsOf = (s, open) => {
    let depth = 0, cur = '', q = null;
    const out = [];
    for (let k = open; k < s.length; k++) {
      const ch = s[k];
      if (q) { cur += ch; if (ch === q && s[k - 1] !== '\\') q = null; continue; }
      if (ch === '"' || ch === '\'' || ch === '`') { q = ch; cur += ch; continue; }
      if (ch === '(' || ch === '[' || ch === '{') { if (depth++ > 0) cur += ch; continue; }
      if (ch === ')' || ch === ']' || ch === '}') { if (--depth === 0) { out.push(cur.trim()); return out; } cur += ch; continue; }
      if (ch === ',' && depth === 1) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    return null;
  };
  // where a removal call whose FIRST argument is exactly `v` starts in `s` (-1 when none): a removal of a subfolder, `rmSync(path.join(v, 'x'))`, leaves `v`
  const removalAt = (s, v) => {
    REMOVAL_G.lastIndex = 0;
    let rm;
    while ((rm = REMOVAL_G.exec(s))) { const a = argsOf(s, rm.index + rm[0].length - 1); if (a && a[0] === v) return rm.index; }
    return -1;
  };
  // `list.push(..., name, ...)` with the bare name as one argument, or a list declaration that holds the bare name (`const MADE = [name];`): the match gives the list's name in [1]
  const joinsList = (s, name) => {
    const PUSH = /\b(\w+)\.push\(/g;
    let pm;
    while ((pm = PUSH.exec(s))) { const a = argsOf(s, pm.index + pm[0].length - 1); if (a && a.includes(name)) return pm; }
    const decl = /^\s*(?:const|let)\s+(\w+)\s*=\s*\[/.exec(s);
    if (decl) { const a = argsOf(s, decl[0].length - 1); if (a && a.includes(name)) return decl; }
    return null;
  };
  const codeAfter = (i) => { for (let j = i + 1; j < lines.length; j++) { const t = lines[j].trim(); if (t && !t.startsWith('//')) return j; } return -1; };
  const indentOf = (l) => /^\s*/.exec(l)[0].length;
  // the text of every after hook and exit handler: from its opening parenthesis to the matching one
  const HOOK_G = /(^|[^\w.$])((?:test\.)?after\(|process\.(?:on|once)\(\s*['"])/g;
  // the real hooks on line x: found in the masked line, so a match inside a string, a template or a comment is blank and never a hook; the exit handler's event name is blank there too, so it is read from the raw line at the same place
  const hooksOn = (x) => {
    const out = [];
    HOOK_G.lastIndex = 0;
    let hm;
    while ((hm = HOOK_G.exec(lines[x]))) {
      const at = hm.index + hm[1].length;
      if (hm[2].startsWith('process') && !/^process\.(?:on|once)\(\s*['"]exit['"]/.test(rawLines[x].slice(at))) continue;
      out.push({ at, kw: hm[2] });
    }
    return out;
  };
  const bodyAt = (x, from) => {
    let depth = 0, started = false, body = '';
    for (let y = x; y < Math.min(lines.length, x + 120); y++) {
      const src = y === x ? lines[y].slice(from) : lines[y];
      for (const ch of src) { if (ch === '(') { depth++; started = true; } else if (ch === ')') depth--; body += ch; if (started && depth === 0) return body; }
      body += '\n';
    }
    return body;
  };
  const hooks = [];
  lines.forEach((l, x) => { for (const h of hooksOn(x)) hooks.push({ line: x, body: bodyAt(x, h.at) }); });
  // a hook drains list L when its body loops over L and calls a removal whose first argument is the loop variable itself
  const drains = (L) => hooks.some(({ body }) => {
    const v = new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+(\\w+)\\s+of\\s+[^)]*\\b${L}\\b`).exec(body) || new RegExp(`\\b${L}\\b\\s*\\.\\s*(?:forEach|map)\\(\\s*\\(?\\s*(\\w+)`).exec(body);
    return Boolean(v) && removalAt(body, v[1]) >= 0;
  });
  // a list the enclosing function declares for itself (an indented declaration, or a parameter of the function or arrow, since the last unindented line) is not the module's list
  const localList = (i, L) => {
    // a parameter of a function, an arrow, or a method written as `name(params) {`
    const PARAM = new RegExp(`\\bfunction\\b[^(]*\\([^)]*\\b${L}\\b|\\([^)]*\\b${L}\\b[^)]*\\)\\s*=>|\\b${L}\\s*=>|^\\s*(?:(?:async|static)\\s+)*(?!(?:if|for|while|switch|catch|function|return)\\b)[\\w$]+\\s*\\([^)]*\\b${L}\\b[^)]*\\)\\s*\\{`);
    for (let j = i; j >= 0; j--) {
      if (new RegExp(`^\\s+(?:const|let|var)\\s+${L}\\s*=`).test(lines[j]) || PARAM.test(lines[j])) return true;
      if (lines[j].trim() && indentOf(lines[j]) === 0) return false;
    }
    return false;
  };
  const viaList = (i, L, how) => (localList(i, L) ? { guarded: false, why: `the list ${L} is declared by the function itself, not the module's` }
    : drains(L) ? { guarded: true, why: how } : { guarded: false, why: `the list ${L} is drained by no after hook or exit handler` });
  const STR = '(?:\'[^\'\\\\]*\'|"[^"\\\\]*"|`[^`$\\\\]*`)';
  // the calls a hop may cross: path.join and path.resolve, and an unqualified join or resolve only where this file imports that name from node:path as code (an import written in a string or a comment is blank in the
  // masked text, so the module name is read from the raw text at the same place) and only where no function around the site binds that name itself, as a local or a parameter, as a list is checked
  const pathFns = ['path\\.join', 'path\\.resolve'];
  for (const im of masked.matchAll(/import\s+(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]\s*['"]/g)) {
    if (!/from\s*['"](?:node:)?path['"]$/.test(text.slice(im.index, im.index + im[0].length))) continue;
    for (const spec of im[1].split(',')) { const [a, b] = spec.trim().split(/\s+as\s+/); if (a === 'join' || a === 'resolve') pathFns.push(b || a); }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    SITE_G.lastIndex = 0;
    let m;
    while ((m = SITE_G.exec(line))) {
      const start = m.index + m[1].length;
      const nm = /(?:(?:const|let)\s+|,\s*)(\w+)\s*=\s*$/.exec(line.slice(0, start));
      const site = { line: i + 1, name: nm ? nm[1] : null, guarded: false, why: '' };
      sites.push(site);
      const set = (r) => { site.guarded = r.guarded; site.why = r.why; };
      if (!nm) {
        // nameless: only a call made inside a push (made.push(fs.mkdtempSync(...), ...)) joins a list; the paren balance since the push says the site is still inside it
        const pi = line.slice(0, start).lastIndexOf('.push(');
        const pre = pi >= 0 ? line.slice(pi, start) : '';
        const hp = pi >= 0 && (pre.match(/\(/g) || []).length > (pre.match(/\)/g) || []).length ? /(\w+)$/.exec(line.slice(0, pi)) : null;
        if (hp) set(viaList(i, hp[1], 'a call made inside a push'));
        else site.why = 'the folder has no name a removal can name';
        continue;
      }
      const name = nm[1];
      const named = new RegExp(`\\b${name}\\b`);
      // a list the folder joins: `list.push(..., name)` or a declaration that starts the list with it (`const MADE = [name];`), the bare name as one argument or item
      const joins = (s) => joinsList(s, name);
      const own = new RegExp(`\\b(\\w+)\\.push\\(\\s*${name}\\s*\\)`).exec(line.slice(m.index));
      if (own) { set(viaList(i, own[1], 'pushed on its own line')); continue; }
      const ARGS = `(?:${STR}|${name})(?:\\s*,\\s*(?:${STR}|${name}))*`;
      const fns = pathFns.filter((f) => f.includes('.') || !localList(i, f));
      const SAFE_INIT = new RegExp(`^\\s*(?:const|let)\\s+\\w+\\s*=\\s*(?:(?:${fns.join('|')})\\(${ARGS}\\)|(?:fs|path|os)\\.\\w+)\\s*;?\\s*(?:\\/\\/.*)?$`);
      let n = codeAfter(i);
      for (let hop = 0; hop < 4 && n >= 0 && SAFE_INIT.test(lines[n]) && !joins(lines[n]); hop++) n = codeAfter(n);
      if (n < 0) { site.why = 'end of file'; continue; }
      const next = lines[n];
      const jn = joins(next);
      if (jn) { set(viaList(i, jn[1], 'the next line lists it')); continue; }
      const hm = hooksOn(n)[0];
      if (hm && named.test(next)) {
        const body = bodyAt(n, hm.at);
        if (removalAt(body, name) < 0) { site.why = 'its hook does not remove it'; continue; }
        // a loop variable or parameter of the hook with the folder's name is another binding (`for (const d of made) rmSync(d)` on the line after `const d = ...`), not this folder
        if (new RegExp(`for\\s*\\(\\s*(?:const|let)\\s+${name}\\s+of\\b|\\b${name}\\s*=>|\\(\\s*${name}\\s*(?:,[^)]*)?\\)\\s*=>|\\bfunction\\b[^(]*\\([^)]*\\b${name}\\b`).test(body)) { site.why = 'its hook names the folder only as a binding of its own'; continue; }
        if (/process\.(?:on|once)/.test(hm.kw)) { site.guarded = true; site.why = 'the next line is an exit handler'; continue; }
        let write = 0;
        if (indentOf(line) === 0) {
          for (let j = n + 1; j < lines.length && !/^(?:test|describe|it)\(/.test(lines[j]); j++) {
            if (/^[^\s/]/.test(lines[j]) && WRITE.test(lines[j]) && !/^(?:function|const \w+ = \()/.test(lines[j])) { write = j + 1; break; }
          }
        }
        if (write) { site.why = `its after hook is skipped when the top-level write at line ${write} throws while the file loads`; continue; }
        site.guarded = true; site.why = 'the next line is an after hook'; continue;
      }
      if (/^\s*try\s*\{/.test(next)) {
        const ti = indentOf(next);
        // the finally must belong to THIS try statement: the search ends at the first line that leaves it (the function's own end, or a statement after it)
        let k = n + 1;
        for (; k < lines.length; k++) {
          if (!lines[k].trim()) continue;
          const ind = indentOf(lines[k]);
          if (ind < ti || (ind === ti && !/^\s*\}/.test(lines[k]))) { k = lines.length; break; }
          if (ind === ti && /^\s*\}\s*finally\b/.test(lines[k])) break;
          if (ind === ti && !/^\s*\}\s*catch\b/.test(lines[k])) { k = lines.length; break; }
        }
        if (k < lines.length) {
          const fin = [lines[k]];
          if (!/\}\s*finally\s*\{.*\}\s*;?\s*$/.test(lines[k])) for (let q = k + 1; q < lines.length && !(/^\s*\}/.test(lines[q]) && indentOf(lines[q]) === ti); q++) fin.push(lines[q]);
          const block = fin.join('\n');
          const rm = removalAt(block, name);
          if (rm >= 0) {
            if (/\bassert\b/.test(block.slice(0, rm))) { site.why = 'its finally asserts before it removes, so a failed assertion skips the removal'; continue; }
            site.guarded = true; site.why = 'a finally removes it'; continue;
          }
        }
        site.why = 'a try with no finally that removes it'; continue;
      }
      site.why = 'removed, if at all, by a line a failed assertion can skip';
    }
  }
  return sites;
}

test('scratchSites: each way a test leaves its scratch folder after a red run is a finding, and each closed form is not -- RED before UMB4-232 (the rule had no reader)', () => {
  const W = (...l) => scratchSites(l.join('\n'));
  const MK = (v) => `const ${v} = fs.mkdtempSync(path.join(os.tmpdir(), "x-"));`;
  const DRAIN = 'test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });';
  const DRAIN_M = DRAIN.replace('made', 'MADE');
  assert.deepEqual(W('test("a", () => {', '  ' + MK('dir'), '  fs.writeFileSync(path.join(dir, "f"), "x");', '  assert.ok(true);', '  fs.rmSync(dir, { recursive: true, force: true });', '});').map((s) => s.guarded), [false], 'a removal on the last line is skipped by a failed assertion');
  assert.deepEqual(W('function scratch() {', '  return fs.mkdtempSync(path.join(os.tmpdir(), "x-"));', '}').map((s) => s.guarded), [false], 'a folder returned unnamed is never removed by anything');
  assert.deepEqual(W(DRAIN_M, '  ' + MK('dir'), '  MADE.push(dir);').map((s) => s.guarded), [true], 'the next line lists it');
  assert.deepEqual(W(DRAIN, 'const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "x-")); made.push(d); return d; };').map((s) => s.guarded), [true], 'a helper that pushes on its own line');
  assert.deepEqual(W(MK('BOX'), 'test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));', 'const HOME = path.join(BOX, "h");', 'test("a", () => {});').map((s) => s.guarded), [true], 'a module-level hook with nothing written before the first test');
  assert.deepEqual(W(MK('BOX'), 'test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));', 'fs.mkdirSync(path.join(BOX, "h"));', 'test("a", () => {});').map((s) => s.guarded), [false], 'a module-level hook is skipped when a top-level write after it throws');
  assert.deepEqual(W(MK('BOX'), 'fs.writeFileSync(path.join(BOX, "g"), "");', 'process.once("exit", () => fs.rmSync(BOX, { recursive: true, force: true }));').map((s) => s.guarded), [false], 'a write between the folder and its handler');
  assert.deepEqual(W(MK('BOX'), 'process.once("exit", () => fs.rmSync(BOX, { recursive: true, force: true }));', 'fs.writeFileSync(path.join(BOX, "g"), "");').map((s) => s.guarded), [true], 'the exit handler is registered on the next line');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } finally { fs.rmSync(dir, { recursive: true, force: true }); }').map((s) => s.guarded), [true], 'a finally that removes it');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } finally {', '    assert.ok(ok(dir));', '    fs.rmSync(dir, { recursive: true, force: true });', '  }').map((s) => s.guarded), [false], 'a finally that asserts before it removes');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } catch (e) { throw e; }').map((s) => s.guarded), [false], 'a try with no finally');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } finally { cleanup(); }').map((s) => s.guarded), [false], 'a finally that does not remove this folder');
  // the patrol's three comments on the first push (UMB4-232): each planted case failed the reader before it was fixed
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const setup = (() => { throw new Error("setup"); })();', '  made.push(dir);').map((s) => s.guarded), [false], 'a declaration that can throw between the folder and its list (an immediately-invoked function)');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const probe = compute(dir);', '  made.push(dir);').map((s) => s.guarded), [false], 'a declaration that calls something between the folder and its list');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const link = path.join(dir, "link");', '  const orig = fs.fstatSync;', '  made.push(dir);').map((s) => s.guarded), [true], 'a pure path.join and a plain property read cannot throw, so the hop over them stays');
  assert.deepEqual(W('const made = [];', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'a list nothing drains is no removal');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [true], 'a list a test.after hook drains');
  assert.deepEqual(W('const MADE = [];', 'process.once("exit", () => { for (const d of MADE) fs.rmSync(d, { recursive: true, force: true }); });', '  const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "x-")); MADE.push(d); return d; };').map((s) => s.guarded), [true], 'a helper that pushes into a list an exit handler drains');
  assert.deepEqual(W('const made = [];', '  const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "x-")); made.push(d); return d; };').map((s) => s.guarded), [false], 'a helper that pushes into a list nothing drains');
  const HELPER = ['function fixture(build) {', '  ' + MK('root'), '  try { build(root); return root; } catch (e) { fs.rmSync(root, { recursive: true, force: true }); throw e; }', '}'];
  const CALLER = ['test("a", () => {', '  const root = fixture(() => {});', '  try {', '    run(root);', '  } finally { fs.rmSync(root, { recursive: true, force: true }); }', '});'];
  assert.deepEqual(W(...HELPER, ...CALLER).map((s) => s.guarded), [false], 'a helper that returns the folder: a finally in a later function is the caller\'s own removal, not the helper\'s');
  assert.deepEqual(W('function f() {', '  ' + MK('dir'), '  try {', '    run(dir);', '  } catch (e) { throw e; }', '}', 'function g() {', '  try {', '    run();', '  } finally { fs.rmSync(dir, { recursive: true, force: true }); }', '}').map((s) => s.guarded), [false], 'a finally past the end of the function holding the try');
  assert.deepEqual(W('const made = [];', 'test.after(() => { console.log(made); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'a hook that names the list but removes nothing drains nothing');
  assert.deepEqual(W('const made = [];', '  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-")); made.push(dir);').map((s) => s.guarded), [false], 'a push on the folder own line is no removal either, with no hook that drains');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } catch (e) {', '    log(e);', '  } finally {', '    fs.rmSync(dir, { recursive: true, force: true });', '  }').map((s) => s.guarded), [true], 'a catch before the finally is still one try statement');
  // the umbrella auditor's 06aa.1 (UMB4-232, third push): each planted case false-passed the reader of the second push; each is caught now
  const MKN = (v, p) => `const ${v} = fs.mkdtempSync(path.join(os.tmpdir(), "${p}"));`;
  const MADE_DECL = ['const made = [];', 'const MADE = [];'];
  // (a) a made list guards only where a hook's body loops over THAT list and removes the loop variable
  assert.deepEqual(W('const made = [];', 'test.after(() => { console.log(made); });', 'function cleanupOther(other) { fs.rmSync(other, { recursive: true, force: true }); }', 'function scratch() {', '  ' + MKN('dir', 'test-'), '  made.push(dir);', '  return dir;', '}').map((s) => s.guarded), [false], 'R3: a hook that only logs the list, with an unrelated removal beside it, drains nothing');
  assert.deepEqual(W(...MADE_DECL, DRAIN, 'test("a", () => {', '  ' + MK('dir'), '  MADE.push(dir);', '});').map((s) => s.guarded), [false], 'N4: two lists, one drained; the folder joins the other');
  assert.deepEqual(W('const made = [];', DRAIN, 'test("a", () => {', '  const made = [];', '  ' + MK('dir'), '  made.push(dir);', '  assert.ok(false);', '});').map((s) => s.guarded), [false], 'N3: a list the test declares for itself is not the module\'s drained list');
  assert.deepEqual(W('const made = [];', DRAIN, 'test("a", () => {', '  function mk() {', '    ' + MK('d'), '    made.push(d);', '    return d;', '  }', '  mk();', '});').map((s) => s.guarded), [true], 'a nested helper pushing into the module\'s drained list is guarded');
  assert.deepEqual(W('const made = [];', 'test.after(() => { for (const d of made) { log(d); } });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'a hook that loops over the list but removes nothing the loop yields');
  assert.deepEqual(W('const made = [];', 'test.after(() => { made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [true], 'forEach over the list with a removal of its element drains it');
  assert.deepEqual(W('const MADE = [];', 'process.once("exit", () => { console.log(MADE); });', '  ' + MK('dir'), '  MADE.push(dir);').map((s) => s.guarded), [false], 'an exit handler that names the list and removes nothing drains nothing');
  assert.deepEqual(W(MK('BOX'), 'process.once("exit", () => { console.log(BOX); });', 'test("a", () => {});').map((s) => s.guarded), [false], 'a folder\'s own exit handler that does not remove it');
  assert.deepEqual(W('const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "x-"));', 'const MADE = [SANDBOX];', DRAIN_M).map((s) => s.guarded), [true], 'a list that starts with the folder, drained by an exit hook');
  // the real file: verify-landing with the removal inside its hook renamed to a no-op names its folder (the patrol\'s scenario, on a file in the tree)
  const vl = fs.readFileSync(path.join(ROOT, 'scripts', 'verify-landing.test.mjs'), 'utf8');
  const hookLine = vl.split(/\r?\n/).find((l) => /test\.after\(/.test(l));
  assert.ok(hookLine && /\brmSync\(/.test(hookLine), 'the file keeps its drain in one test.after line');
  assert.deepEqual(scratchSites(vl).filter((s) => !s.guarded), [], 'verify-landing as shipped has no unguarded folder');
  assert.ok(scratchSites(vl.replace(hookLine, hookLine.replace(/\brmSync\(/g, 'noop('))).some((s) => !s.guarded), 'verify-landing with its drain emptied is a finding');
  // (b) only a declaration that cannot throw may sit between the folder and its guard
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const setup = path.join(dir, 1);', '  made.push(dir);').map((s) => s.guarded), [false], 'R1: path.join with a number argument throws before the push');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const home = cfg.paths.home;', '  made.push(dir);').map((s) => s.guarded), [false], 'R2: a property read through a base that may be undefined throws before the push');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const link = path.join(dir, "link");', '  const orig = fs.fstatSync;', '  made.push(dir);').map((s) => s.guarded), [true], 'the pure hops stay: string literals and the folder\'s own name, a member of fs');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  const sep = path.sep;', '  const home = os.tmpdir;', '  made.push(dir);').map((s) => s.guarded), [true], 'a plain read of a member of path or os cannot throw either');
  // (d) every folder a line makes is a site
  assert.deepEqual(W('const made = [];', DRAIN, '  const a = fs.mkdtempSync(path.join(os.tmpdir(), "a-")), b = fs.mkdtempSync(path.join(os.tmpdir(), "b-"));', '  made.push(a);').map((s) => s.guarded), [true, false], 'W1: two folders in one declaration, only the first pushed');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MKN('a', 'a-') + ' ' + MKN('b', 'b-'), '  made.push(a);').map((s) => s.guarded), [true, false], 'W2: two declarations on one line, only the first pushed');
  assert.deepEqual(W('const made = [];', DRAIN, '  made.push(fs.mkdtempSync(path.join(os.tmpdir(), "a-")), fs.mkdtempSync(path.join(os.tmpdir(), "b-")));').map((s) => s.guarded), [true, true], 'W3: two folders made inside one push call are both guarded (against a failed assertion or a throw at load; an allocation that itself fails is not guarded, as the comment above scratchSites says)');
  assert.deepEqual(W('const made = [];', DRAIN, '  const [a, b] = [fs.mkdtempSync(path.join(os.tmpdir(), "a-")), fs.mkdtempSync(path.join(os.tmpdir(), "b-"))];', '  made.push(a, b);').map((s) => s.guarded), [false, false], 'a destructured pair has no name a removal can name: the safe side, a finding to restate');
  assert.deepEqual(W('const made = [];', DRAIN, 'async function mk() {', '  const d = await fs.promises.mkdtemp(path.join(os.tmpdir(), "x-"));', '  return d;', '}'), [], 'fs.promises.mkdtemp is outside the reader\'s scope: no site at all (the comment says so)');
  // the umbrella auditor's 06ag (UMB4-232, fourth push): each planted case false-passed the reader of the third push; each is caught now
  // 06ag.1: a hook match inside a string (a fixture) or on a comment line is text, so it drains nothing; this file with its own drain emptied names its folders
  assert.deepEqual(W('const made = [];', `const FIXTURE = 'process.once("exit", () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });';`, '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'a drain written inside a string drains nothing');
  assert.deepEqual(W('const made = [];', '// test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'a drain on a comment line drains nothing');
  const self = fs.readFileSync(path.join(ROOT, 'scripts', 'template-workflows.test.mjs'), 'utf8');
  const drainAt = self.indexOf('for (const dir of MADE)');
  const rmAt = self.indexOf('rmSync(', drainAt);
  assert.ok(drainAt > 0 && drainAt < 4000 && rmAt > drainAt && rmAt < drainAt + 400, 'this file keeps its own drain near its top');
  assert.deepEqual(scratchSites(self).filter((s) => !s.guarded), [], 'this file as shipped has no unguarded folder');
  assert.ok(scratchSites(self.slice(0, rmAt) + 'noop(' + self.slice(rmAt + 'rmSync('.length)).some((s) => !s.guarded), 'this file with the removal in its own drain renamed to a no-op names its folders');
  // 06ag.2: the argument of a push or a removal is the bare name; a parameter named like the list is a list of its own
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  made.push(path.join(dir, "sub"));').map((s) => s.guarded), [false], 'J1: the list gets a subfolder, the hook removes that, the folder leaks');
  assert.deepEqual(W(MK('BOX'), 'process.once("exit", () => fs.rmSync(path.join(BOX, "sub"), { recursive: true, force: true }));', 'test("a", () => {});').map((s) => s.guarded), [false], 'J2: the folder\'s own exit handler removes only a subfolder');
  assert.deepEqual(W('  ' + MK('dir'), '  try {', '    run(dir);', '  } finally { fs.rmSync(path.join(dir, "sub"), { recursive: true, force: true }); }').map((s) => s.guarded), [false], 'J3: a finally that removes only a subfolder');
  assert.deepEqual(W('const made = [];', 'test.after(() => { for (const d of made) fs.rmSync(path.join(d, "x"), { recursive: true, force: true }); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'J4: a drain that removes a subfolder of each listed folder');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MKN('a', 'a-') + ' ' + MKN('b', 'b-'), '  made.push(a, b);').map((s) => s.guarded), [true, true], 'the bare names among several arguments of one push stay guarded (against a failed assertion or a throw at load)');
  assert.deepEqual(W('const made = [];', DRAIN, 'function mk(made) {', '  ' + MK('d'), '  made.push(d);', '  return d;', '}', 'test("a", () => { mk([]); });').map((s) => s.guarded), [false], 'P1: a function parameter named like the list is a list the caller passes, not the module\'s');
  assert.deepEqual(W('const made = [];', DRAIN, 'const mk = (made) => {', '  ' + MK('d'), '  made.push(d);', '  return d;', '};').map((s) => s.guarded), [false], 'P1: the same for an arrow function\'s parameter');
  assert.deepEqual(W('const made = [];', 'process.on("exit", () => { for (const d of made) { fs.rmSync(d, { recursive: true, force: true }); } });', '  const d = fs.mkdtempSync(path.join(os.tmpdir(), "x-"));', 'process.on("exit", () => { for (const d of made) { fs.rmSync(d, { recursive: true, force: true }); } });').map((s) => s.guarded), [false], 'a hook whose loop variable shares the folder\'s name is another binding, not a removal of this folder (a mutant of the tree\'s own configure.test.mjs, found by the guard-line mutants)');
  // 06ag.3: an unqualified join or resolve is hopped only where the file imports that name from node:path
  assert.deepEqual(W('const made = [];', DRAIN, 'const join = () => { throw new Error("x"); };', '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [false], 'G1: the patrol\'s case, a local join that throws');
  assert.deepEqual(W('const made = [];', DRAIN, 'const resolve = () => { throw new Error("x"); };', '  ' + MK('dir'), '  const p = resolve(dir);', '  made.push(dir);').map((s) => s.guarded), [false], 'G2: the same for resolve');
  assert.deepEqual(W('import path, { join } from "node:path";', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [true], 'G3: join imported from node:path is the path function');
  assert.deepEqual(W('import { resolve as res } from "path";', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = res(dir);', '  made.push(dir);').map((s) => s.guarded), [true], 'G4: resolve imported under another local name from path');
  assert.deepEqual(W('import { join } from "./my-join.mjs";', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [false], 'G5: join imported from somewhere else');
  // the umbrella auditor's 06ak (UMB4-232, fifth push): each planted case false-passed the reader of the fourth push; each is caught now
  // 06ak.1: hooks, hook bodies, removals and imports are read from a masked copy of the text (comments and the contents of strings, templates and regex literals blanked), so no word in a comment or a string is read as code
  const BT = String.fromCharCode(96);
  const DRAIN_TXT = 'test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });';
  assert.deepEqual(W('const made = [];', 'const FIX = ' + BT, DRAIN_TXT, BT + ';', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K1: a drain written on a line inside a multi-line template (a fixture) drains nothing');
  assert.deepEqual(W('const made = [];', '/* ' + DRAIN_TXT + ' */', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K2: a drain inside a block comment drains nothing');
  assert.deepEqual(W('const made = [];', 'let x = 1; // ' + DRAIN_TXT, '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K3: a drain after a trailing line comment drains nothing');
  assert.deepEqual(W('const made = [];', '/*', DRAIN_TXT, '*/', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K4: a drain on a line inside a multi-line block comment drains nothing');
  assert.deepEqual(W('const made = [];', 'const t = ' + BT + 'x' + BT + '; ' + DRAIN, '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [true], 'K5: a real drain after a template on its own line is a drain (the string test used to hide it)');
  assert.deepEqual(W('const made = [];', 'test.after(() => {', '  for (const d of made) {', '    // fs.rmSync(d, { recursive: true, force: true });', '  }', '});', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K6: the removal inside a multi-line drain is commented out');
  assert.deepEqual(W('const made = [];', 'test.after(() => {', '  for (const d of made) {', '    fs.rmSync(d, { recursive: true, force: true });', '  }', '});', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [true], 'K6 control: the same drain with the removal live');
  assert.deepEqual(W('const made = [];', 'test.after(() => { for (const d of made) log("fs.rmSync(d, { force: true })"); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [false], 'K7: the removal inside a one-line drain sits in a string');
  assert.deepEqual(W('const made = [];', 'test.after(() => { log("done :)"); for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });', '  ' + MK('dir'), '  made.push(dir);').map((s) => s.guarded), [true], 'H1: a ")" inside a string of a drain no longer cuts its body');
  // 06ak.1 on the real files: the removal commented out in this file's own drain, and inside a block comment in a template file\'s drain, each names its folders
  const lfOf = (t) => t.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));
  const selfText = lfOf(fs.readFileSync(path.join(ROOT, 'scripts', 'template-workflows.test.mjs'), 'utf8'));
  const selfRm = selfText.indexOf('rmSync(', selfText.indexOf('for (const dir of MADE)'));
  const selfLine = selfText.lastIndexOf('\n', selfRm) + 1;
  assert.ok(scratchSites(selfText.slice(0, selfLine) + '// ' + selfText.slice(selfLine)).some((s) => !s.guarded), 'this file with the removal line of its own drain commented out names its folders');
  const duText = lfOf(fs.readFileSync(path.join(ROOT, 'templates', 'overlay-coal-skill', 'scripts', 'decide-upload.test.mjs'), 'utf8'));
  const duRm = duText.indexOf('fs.rmSync(d');
  assert.ok(duRm > 0, 'decide-upload keeps its drain removal as fs.rmSync(d');
  const duEnd = duText.indexOf('\n', duRm);
  assert.deepEqual(scratchSites(duText).filter((s) => !s.guarded), [], 'decide-upload as shipped has no unguarded folder');
  assert.ok(scratchSites(duText.slice(0, duRm) + '/* ' + duText.slice(duRm, duEnd) + ' */' + duText.slice(duEnd)).some((s) => !s.guarded), 'decide-upload with its removal inside a block comment names its folders');
  // 06ak.2: a join or resolve imported from node:path is the path function only where no function around the site binds the name itself; the import is read as code
  assert.deepEqual(W('import { join } from "node:path";', 'const made = [];', DRAIN, 'function mk() {', '  const join = () => { throw new Error("x"); };', '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);', '}').map((s) => s.guarded), [false], 'G6: an imported join shadowed by a local const of the helper');
  assert.deepEqual(W('import path, { join } from "node:path";', 'const made = [];', DRAIN, 'function fixture(join) {', '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);', '}').map((s) => s.guarded), [false], 'G10: an imported join shadowed by a parameter of the helper');
  assert.deepEqual(W('import { join } from "node:path";', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [true], 'G9 control: an imported join nothing shadows is the path function');
  assert.deepEqual(W(`const FIX = 'import { join } from "node:path";';`, 'const join = () => { throw new Error("x"); };', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [false], 'G7: an import written only inside a string is no import');
  assert.deepEqual(W('// import { join } from "node:path";', 'const join = () => { throw new Error("x"); };', 'const made = [];', DRAIN, '  ' + MK('dir'), '  const p = join(dir, "x");', '  made.push(dir);').map((s) => s.guarded), [false], 'G8: an import written only in a comment is no import');
  assert.deepEqual(W('const made = [];', DRAIN, 'const o = {', '  mk(made) {', '    ' + MK('d'), '    made.push(d);', '  },', '};').map((s) => s.guarded), [false], 'P4: a method shorthand whose parameter is named like the list is a list the caller passes');
  // two limits, stated in the comment above scratchSites and pinned here as they read, a false finding (the safe side); the day one is read, this assertion changes in the same unit
  assert.deepEqual(W('const made = [];', DRAIN, 'test("a", () => {', '  function other() {', '    const made = [];', '    return made;', '  }', '  ' + MK('dir'), '  made.push(dir);', '});').map((s) => s.guarded), [false], 'P6: a sibling function of the same test declares its own list of that name: the site reads as that local list (safe side)');
  assert.deepEqual(W('const made = [];', DRAIN, '  ' + MK('dir'), '  made.push(...[dir]);').map((s) => s.guarded), [false], 'J6: a push of a spread array holding the folder is not the bare name (safe side)');
});

test('every folder a test file makes under the temp folder is removed by something a failed assertion or a throw at load cannot skip: the ratchet is zero, over every test file CI runs, in scripts/ and templates/ -- RED before UMB4-232 for each leaking site', () => {
  const findings = [];
  let sites = 0;
  // the files CI runs (test-roster.test.mjs: scripts/ and templates/); benchmarks/ holds tool tests CI does not run, and its one site (CoalWash's copyStore) is carried to its own row
  for (const f of childEnvFiles().filter((x) => /^(?:scripts|templates)\//.test(x.rel))) {
    for (const s of scratchSites(f.text)) { sites++; if (!s.guarded) findings.push(`${f.rel}:${s.line}${s.name ? ' ' + s.name : ''}: ${s.why}`); }
  }
  assert.ok(sites >= 100, `the reader found ${sites} sites: it reads the tree`);
  assert.deepEqual(findings, [], 'a scratch folder a red run leaves behind: put it in the file\'s made list on the next line, or give it an exit handler there, or remove it in a finally that asserts nothing first');
});

// UMB4-232 (the umbrella auditor's 06aa.3): two template comments said the run "ends without an 'exit' event at all" while the cure beside them is an exit handler, and it works (forced on Node 26: exit 1, no folder left).
// A maintainer who believed the comment could remove the handler. Both files now say what secret-gate's own comment says: 'exit' still runs.
test('the two template files that guard their sandbox with an exit handler say that exit still runs when test.after is skipped -- RED before 06aa.3', () => {
  for (const rel of ['templates/overlay-coal-skill/scripts/build-claude-ai-zips.test.mjs', 'templates/overlay-coal-skill/scripts/lib/wave-run.test.mjs']) {
    const t = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r?\n\s*\/\/\s*/g, ' ').replace(/\s+/g, ' ');
    assert.doesNotMatch(t, /ends without an 'exit' event at all/, `${rel}: the old claim is gone`);
    assert.match(t, /test\.after is skipped when the run ends early \(an uncaught error, a call to process\.exit\) or the file throws while it loads; 'exit' still runs, so the sandbox goes then too/, `${rel}: says what secret-gate's comment says`);
  }
  const gate = fs.readFileSync(path.join(ROOT, 'scripts', 'secret-gate.test.mjs'), 'utf8').replace(/\r?\n\s*\/\/\s*/g, ' ').replace(/\s+/g, ' ');
  assert.match(gate, /test\.after is skipped when the run ends early \(an uncaught error, a call to process\.exit\) or the file throws while it loads; 'exit' still runs, so the sandbox goes then too/, 'the sentence is secret-gate\'s own');
});

// On Windows a program started by its bare name is looked for in the working folder first, unless the process that starts it says not to. Every script here says so before it starts one.
// Read as text: a script that reaches child_process by another way than an import, a require or an import() of its name is not seen, nor is a benchmark's own script.
const STARTS_A_PROGRAM = /^\s*import\b[^'"]*\bfrom\s*['"](?:node:)?child_process['"]|^[^'"`/]*\b(?:require|import)\(\s*['"](?:node:)?child_process['"]\s*\)/m;
const PATH_ONLY_LINE = /^if \(process\.platform === 'win32'\) process\.env\.NoDefaultCurrentDirectoryInExePath = '1';/m;
const lacksPathOnly = (text) => STARTS_A_PROGRAM.test(text) && !PATH_ONLY_LINE.test(text);

test('every script of the canon and of its templates that can start a program looks for it on PATH, never beside the files', () => {
  const line = "if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1';\n";
  for (const reach of ["import { spawn } from 'node:child_process';\n", 'import cp from "child_process";\n', "const cp = require('child_process');\n", "const { spawn } = await import('node:child_process');\n"]) {
    assert.ok(lacksPathOnly(reach), reach); assert.ok(!lacksPathOnly(reach + line), reach); assert.ok(lacksPathOnly(reach + '// ' + line), 'a comment is no line of code'); assert.ok(lacksPathOnly(reach + '  ' + line), 'a line inside a function may never run');
  }
  assert.ok(!lacksPathOnly("// it reads require('child_process')\nconst s = \"import { x } from 'child_process'\";\n"), 'a comment and a string start nothing');
  const under = (d) => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map((f) => d + '/' + f.split(path.sep).join('/'));
  const scripts = ['install.mjs', ...under('scripts'), ...under('templates')].filter((f) => /\.[cm]?js$/.test(f) && !/\.test\.[cm]?js$/.test(f));
  const starts = scripts.filter((f) => STARTS_A_PROGRAM.test(readText(f)));
  assert.ok(starts.length >= 12, `only ${starts.length} scripts were read as starting a program`);
  assert.deepEqual(starts.filter((f) => lacksPathOnly(readText(f))), []);
});
