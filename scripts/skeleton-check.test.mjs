import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { sandboxEnv } from './lib/sandbox-env.mjs';
import { readTokenFor } from './lib/read-token.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  classify, hasAnyKindMarker, findRepos, SKELETON_FILES,
  detailsKind, detailsVerdict, formatDetailsTable,
  ARTICLE_PRIVATE_MARKER, ARTICLE_CHANGEREQUEST_MARKER, PRIVATE_WORKING_MARKER,
  TEMPLATE_DIR_FOR_KIND, parseGithubOrigin, matchesWithPlaceholders,
  ORG_DEFAULT_FILES, liveFileVerdict, gitRemoteState, noRemoteVerdict,
  hasTopLevelConcurrency, workflowsMissingConcurrency, placeholderVerdict, dependabotGap, npmDirsLabel,
} from './lib/skeleton-check-lib.mjs';

// Every folder a test makes in the system temp folder is pushed on MADE the line after it is made, and removed once this file's tests have run, whether each one passed or failed:
// a test removes its own after its assertions, and a failed assertion skips that line. (The folder is made by a plain mkdtempSync at each site: the census of the child
// environments proves a call's folder only in that shape.)
const MADE = [];
after(() => { for (const dir of MADE) fs.rmSync(dir, { recursive: true, force: true }); });

// A scratch zones-root, one fixture per test to keep each hermetic. Every fixture is
// removed after its own test — nothing here touches the real umbrella tree.
function makeScratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skeleton-check-test-'));
  MADE.push(root);
  return root;
}

function write(p, content = '') {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

// --- classify ---

test('classify: .gitbook.yaml alone means article', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, '.gitbook.yaml'), 'x');
  assert.equal(classify(dir), 'article');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: gate.yml without ci.yml means private-working', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, '.github/workflows/gate.yml'), 'x');
  assert.equal(classify(dir), 'private-working');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: the .private-working marker alone (no .github/workflows at all) classifies "private-working" -- the real Chotmeter shape, RED against the pre-fix classify() (UMB-062)', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, PRIVATE_WORKING_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  assert.equal(classify(dir), 'private-working');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: the private-working marker takes precedence even if gate.yml is also present', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, PRIVATE_WORKING_MARKER), '');
  write(path.join(dir, '.github/workflows/gate.yml'), 'x');
  assert.equal(classify(dir), 'private-working');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: a repo WITHOUT the marker classifies exactly as before -- gate.yml alone is still enough, the marker is additive not a replacement', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, '.github/workflows/gate.yml'), 'x');
  assert.equal(classify(dir), 'private-working');
  fs.rmSync(root, { recursive: true, force: true });
});

test('hasAnyKindMarker: the private-working marker alone (no skeleton file) is a marker', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, PRIVATE_WORKING_MARKER), '');
  assert.equal(hasAnyKindMarker(dir), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRepos: the real Chotmeter shape (marker + .git + LICENSE, no .github/workflows) is enumerated and classified "private-working" (UMB-062)', () => {
  const root = makeScratch();
  const zone = 'LLMWorks';
  const dir = path.join(root, zone, 'ChotmeterLike');
  write(path.join(dir, '.git', 'config'), '');
  write(path.join(dir, PRIVATE_WORKING_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].kind, 'private-working');
  assert.equal(repos[0].hasSignal, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: ci.yml + codeql.yml means published-code', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, '.github/workflows/ci.yml'), 'x');
  write(path.join(dir, '.github/workflows/codeql.yml'), 'x');
  assert.equal(classify(dir), 'published-code');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: a folder with none of the three signatures is UNCLASSIFIED (null)', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  assert.equal(classify(dir), null);
  fs.rmSync(root, { recursive: true, force: true });
});

// --- classify: article (private) (UMB-055 item 1, main's Option-A-amended ruling) ---

test('classify: the .article-private marker alone (no .gitbook.yaml) classifies "article (private)" -- the Chot-shaped fixture, RED against the pre-fix classify()', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_PRIVATE_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  assert.equal(classify(dir), 'article (private)');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: the marker takes precedence even if .gitbook.yaml is also present', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_PRIVATE_MARKER), '');
  write(path.join(dir, '.gitbook.yaml'), 'x');
  assert.equal(classify(dir), 'article (private)');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: a folder WITHOUT the marker classifies exactly as before -- .gitbook.yaml alone is still plain "article"', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, '.gitbook.yaml'), 'x');
  assert.equal(classify(dir), 'article');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: a folder without the marker and without any signature stays UNCLASSIFIED (null), exactly as before', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  assert.equal(classify(dir), null);
  fs.rmSync(root, { recursive: true, force: true });
});

// --- UMB-060 item 1: article (change-request) ---

test('classify: the .article-changerequest marker alone (no .git, no .gitbook.yaml) classifies "article (change-request)" -- the real GachaRateDesignDatum shape, RED against the pre-fix classify()', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_CHANGEREQUEST_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  assert.equal(classify(dir), 'article (change-request)');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: the change-request marker takes precedence even if .gitbook.yaml is also present', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_CHANGEREQUEST_MARKER), '');
  write(path.join(dir, '.gitbook.yaml'), 'x');
  assert.equal(classify(dir), 'article (change-request)');
  fs.rmSync(root, { recursive: true, force: true });
});

test('classify: the private marker and the change-request marker are checked independently -- private wins if (implausibly) both are present, since it is checked first', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_PRIVATE_MARKER), '');
  write(path.join(dir, ARTICLE_CHANGEREQUEST_MARKER), '');
  assert.equal(classify(dir), 'article (private)');
  fs.rmSync(root, { recursive: true, force: true });
});

test('SKELETON_FILES["article (change-request)"] keeps CONTRIBUTING.md + workflows (unlike article (private), which drops CONTRIBUTING) -- only .gitbook.yaml is dropped', () => {
  const files = SKELETON_FILES['article (change-request)'];
  assert.ok(files.includes('LICENSE'));
  assert.ok(files.includes('CONTRIBUTING.md'));
  assert.ok(files.includes('CHANGELOG.md'));
  assert.ok(files.includes('.github/workflows/check.yml'));
  assert.ok(files.includes('.github/workflows/watch-sources.yml'));
  assert.ok(!files.includes('.gitbook.yaml'));
});

test('TEMPLATE_DIR_FOR_KIND: "article (change-request)" reads the same template directory as public "article"', () => {
  assert.equal(TEMPLATE_DIR_FOR_KIND['article (change-request)'], 'article');
});

test('findRepos: the real GachaRateDesignDatum shape (marker + LICENSE + CHANGELOG.md, no .git) is enumerated and classified "article (change-request)"', () => {
  const root = makeScratch();
  const zone = 'Articles';
  const dir = path.join(root, zone, 'GachaLike');
  write(path.join(dir, ARTICLE_CHANGEREQUEST_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].kind, 'article (change-request)');
  assert.equal(repos[0].hasSignal, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('hasAnyKindMarker: the change-request marker alone (no skeleton file) is a marker', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, ARTICLE_CHANGEREQUEST_MARKER), '');
  assert.equal(hasAnyKindMarker(dir), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('SKELETON_FILES["article (private)"] drops CONTRIBUTING.md and .gitbook.yaml, keeps LICENSE/CHANGELOG/workflows', () => {
  const files = SKELETON_FILES['article (private)'];
  assert.equal(files.includes('CONTRIBUTING.md'), false);
  assert.equal(files.includes('.gitbook.yaml'), false);
  assert.equal(files.includes('LICENSE'), true);
  assert.equal(files.includes('CHANGELOG.md'), true);
  assert.equal(files.includes('.github/workflows/check.yml'), true);
  assert.equal(files.includes('.github/workflows/watch-sources.yml'), true);
});

test('TEMPLATE_DIR_FOR_KIND: "article (private)" reads the same template directory as public "article"', () => {
  assert.equal(TEMPLATE_DIR_FOR_KIND['article (private)'], 'article');
  assert.equal(TEMPLATE_DIR_FOR_KIND.article, 'article');
});

test('findRepos: a private-article-shaped repo (marker + .git) is enumerated and classified "article (private)"', () => {
  const root = makeScratch();
  const zone = 'Articles';
  const dir = path.join(root, zone, 'ChotLike');
  write(path.join(dir, '.git', 'config'), '');
  write(path.join(dir, ARTICLE_PRIVATE_MARKER), '');
  write(path.join(dir, 'LICENSE'), 'x');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].kind, 'article (private)');
  fs.rmSync(root, { recursive: true, force: true });
});

// --- hasAnyKindMarker ---

test('hasAnyKindMarker: a lone CHANGELOG.md (article\'s own file) is a marker', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  assert.equal(hasAnyKindMarker(dir), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('hasAnyKindMarker: a folder with none of any kind\'s skeleton files is false', () => {
  const root = makeScratch();
  const dir = path.join(root, 'r');
  write(path.join(dir, 'README.md'), 'x'); // not in any SKELETON_FILES list
  write(path.join(dir, 'PUBLISHING.md'), 'x');
  assert.equal(hasAnyKindMarker(dir), false);
  fs.rmSync(root, { recursive: true, force: true });
});

// --- findRepos (UMB-054 item 1's red-first proof) ---

test('findRepos: a real git repo with no kind marker is still enumerated (UNCLASSIFIED)', () => {
  const root = makeScratch();
  const zone = 'Zone';
  write(path.join(root, zone, 'GitOnly', '.git', 'config'), '');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].name, 'GitOnly');
  assert.equal(repos[0].kind, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRepos: a .git-less folder carrying a kind marker file IS enumerated -- the UMB-054 item 1 fix', () => {
  // Mirrors GachaRateDesignDatum exactly: no .git, no article classify() signature
  // (.gitbook.yaml absent), but a root CHANGELOG.md -- one of article's own skeleton
  // files. Under the OLD `.git`-only gate this folder was silently skipped; this test
  // is RED against that old logic and GREEN against findRepos() above.
  const root = makeScratch();
  const zone = 'Articles';
  const dir = path.join(root, zone, 'GachaLike');
  write(path.join(dir, 'CHANGELOG.md'), 'x');
  write(path.join(dir, 'PUBLISHING.md'), 'x'); // present on the real repo, not a marker itself
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1, 'the .git-less folder must appear in the enumeration');
  assert.equal(repos[0].name, 'GachaLike');
  assert.equal(repos[0].kind, null, 'no classify() signature fires -- UNCLASSIFIED is honest, not a silent drop');
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRepos: a folder with neither .git nor any kind marker is STILL RETURNED, with hasSignal=false -- UMB-060 item 2, the silent-skip fix (RED against the pre-fix findRepos, which dropped it entirely)', () => {
  const root = makeScratch();
  const zone = 'Zone';
  write(path.join(root, zone, 'NotARepo', 'README.md'), 'x');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].name, 'NotARepo');
  assert.equal(repos[0].hasSignal, false);
  assert.equal(repos[0].kind, null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRepos: a proper article repo (.git + .gitbook.yaml) is enumerated and classified', () => {
  const root = makeScratch();
  const zone = 'Articles';
  const dir = path.join(root, zone, 'RealArticle');
  write(path.join(dir, '.git', 'config'), '');
  write(path.join(dir, '.gitbook.yaml'), 'x');
  const repos = findRepos(root, [zone]);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].kind, 'article');
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRepos: a missing zone directory is skipped without error', () => {
  const root = makeScratch();
  const repos = findRepos(root, ['DoesNotExist']);
  assert.equal(repos.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('SKELETON_FILES: CHANGELOG.md is absent from published-code/private-working (the property the Gacha fixture relies on -- a .git-less folder with only a CHANGELOG.md must not be confusable with either of those two kinds)', () => {
  assert.equal(SKELETON_FILES['published-code'].includes('CHANGELOG.md'), false);
  assert.equal(SKELETON_FILES['private-working'].includes('CHANGELOG.md'), false);
  // Both article variants legitimately carry it -- that is fine and expected; the
  // Gacha exhibit only needs CHANGELOG.md to be OUTSIDE the two non-article kinds.
  assert.equal(SKELETON_FILES.article.includes('CHANGELOG.md'), true);
  assert.equal(SKELETON_FILES['article (private)'].includes('CHANGELOG.md'), true);
});

// --- UMB-177: the org-default community files ---

test('SKELETON_FILES: the PR template is skeleton-owned by published-code and the public article kinds, never by the private kinds', () => {
  const pr = '.github/PULL_REQUEST_TEMPLATE.md';
  for (const kind of ['published-code', 'article', 'article (change-request)']) assert.ok(SKELETON_FILES[kind].includes(pr), kind);
  for (const kind of ['private-working', 'article (private)']) assert.ok(!SKELETON_FILES[kind].includes(pr), kind);
});

test('liveFileVerdict: a live room WITHOUT an org-default file inherits it (not a gap); one WITH a different file is a NAMED divergence; every other file keeps its plain verdict', () => {
  assert.deepEqual([...ORG_DEFAULT_FILES].sort(), ['.github/PULL_REQUEST_TEMPLATE.md', 'ACCESSIBILITY.md', 'CODE_OF_CONDUCT.md', 'GOVERNANCE.md']);
  assert.match(liveFileVerdict('CODE_OF_CONDUCT.md', 'ABSENT'), /inherits the org default/);
  assert.match(liveFileVerdict('GOVERNANCE.md', 'ABSENT'), /inherits the org default/); // UMB-216: the sixth org default
  assert.match(liveFileVerdict('.github/PULL_REQUEST_TEMPLATE.md', 'ABSENT'), /inherits the org default/);
  assert.match(liveFileVerdict('CODE_OF_CONDUCT.md', 'DIFFERS (template 5L vs live 9L)'), /NAMED DIVERGENCE/);
  assert.equal(liveFileVerdict('CODE_OF_CONDUCT.md', 'identical'), 'identical');
  assert.equal(liveFileVerdict('SECURITY.md', 'ABSENT'), 'ABSENT'); // a room ships its own SECURITY.md: absent stays a finding
  assert.equal(liveFileVerdict('CONTRIBUTING.md', 'ABSENT'), 'ABSENT');
  assert.match(liveFileVerdict('SECURITY.md', 'DIFFERS (template 3L vs live 4L)'), /^DIFFERS/);
});

// --- parseGithubOrigin (code-scanning #6: .git/config data must not steer the API path) ---

test('parseGithubOrigin: the https, .git-suffixed, ssh and credentialed forms all parse', () => {
  assert.deepEqual(parseGithubOrigin('https://github.com/TheColliery/CoalMine'), { owner: 'TheColliery', repo: 'CoalMine' });
  assert.deepEqual(parseGithubOrigin('https://github.com/TheColliery/CoalMine.git'), { owner: 'TheColliery', repo: 'CoalMine' });
  assert.deepEqual(parseGithubOrigin('git@github.com:HetCreep/CoalMine.git'), { owner: 'HetCreep', repo: 'CoalMine' });
  assert.deepEqual(parseGithubOrigin('https://user:tok@github.com/Some-Org/a_b-c.git'), { owner: 'Some-Org', repo: 'a_b-c' });
});

test('parseGithubOrigin: an owner or repo that is a dot-segment (literal or percent-encoded) is REFUSED -- RED against the permissive [^/]+ regex', () => {
  for (const evil of [
    'https://github.com/%2e%2e/user',
    'https://github.com/%2E%2E/user',
    'https://github.com/../user',
    'https://github.com/TheColliery/%2e%2e',
    'https://github.com/TheColliery/..',
  ]) {
    assert.equal(parseGithubOrigin(evil), null, evil);
  }
});

test('parseGithubOrigin: query/fragment/space/percent smuggling in owner or repo is REFUSED', () => {
  for (const evil of [
    'https://github.com/own?x=1/repo',
    'https://github.com/owner/repo?x=1',
    'https://github.com/owner/repo#frag',
    'https://github.com/own%2Fer/repo',
    'https://github.com/owner/re po',
  ]) {
    assert.equal(parseGithubOrigin(evil), null, evil);
  }
});

test('parseGithubOrigin: a dotted repo name stays a SKIP (null), unchanged from the old [^/.] rule', () => {
  assert.equal(parseGithubOrigin('https://github.com/TheColliery/.github'), null);
  assert.equal(parseGithubOrigin('https://github.com/owner/foo.bar.git'), null);
});

// --- matchesWithPlaceholders (UMB-123): a TEMPLATE repo's file is the source with its
// {{TOKENS}} filled or left; only a placeholder slot may differ, never the text around it ---

const NOTICE_SOURCE = '{{REPO_NAME}}\nCopyright {{YEAR}} {{COPYRIGHT_HOLDER}}\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under {{LICENSE_BADGE}}.\n';

test('matchesWithPlaceholders: the real NOTICE shape -- one token slot filled with prose, the rest untouched -- matches', () => {
  const live = '{{REPO_NAME}}\nCopyright {{YEAR}} {{COPYRIGHT_HOLDER}}\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under the Apache License, Version 2.0.\n';
  assert.equal(matchesWithPlaceholders(NOTICE_SOURCE, live), true);
});

test('matchesWithPlaceholders: every slot filled (a scaffolded file) matches too', () => {
  const live = 'CoalX\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under Apache-2.0.\n';
  assert.equal(matchesWithPlaceholders(NOTICE_SOURCE, live), true);
});

test('matchesWithPlaceholders: a change in the text AROUND a slot is real drift -- RED against a compare that ignored the whole line', () => {
  const live = 'CoalX\nCopyright 2026 HetCreep\n\nThis product belongs to somebody else (https://example.com)\nand is licensed under Apache-2.0.\n';
  assert.equal(matchesWithPlaceholders(NOTICE_SOURCE, live), false);
});

test('matchesWithPlaceholders: a slot cannot swallow extra lines, and cannot be empty', () => {
  const extra = 'CoalX\nCopyright 2026 HetCreep\nINJECTED LINE\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under Apache-2.0.\n';
  assert.equal(matchesWithPlaceholders(NOTICE_SOURCE, extra), false);
  const empty = '\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under Apache-2.0.\n';
  assert.equal(matchesWithPlaceholders(NOTICE_SOURCE, empty), false);
});

test('matchesWithPlaceholders: a template with no tokens is an exact compare (CRLF-normalized), never a wildcard', () => {
  assert.equal(matchesWithPlaceholders('a\nb\n', 'a\r\nb\r\n'), true);
  assert.equal(matchesWithPlaceholders('a\nb\n', 'a\nc\n'), false);
});

test('matchesWithPlaceholders: regex metacharacters in the template text are literal, not patterns', () => {
  assert.equal(matchesWithPlaceholders('cost (a+b)* {{X}}.\n', 'cost (a+b)* 5.\n'), true);
  assert.equal(matchesWithPlaceholders('cost (a+b)* {{X}}.\n', 'cost aab 5.\n'), false);
});

// ---------------------------------------------------------------------------------
// UMB-128: `--details` -- the REPO DETAILS surface (About description · website · topics)
// measured for every org repo against DOC-PATTERN.md §"Repo details". Pure logic in the lib;
// the CLI is spawned below with a fetch stub and must never send a write.

const BASE = ['claude-code', 'claude', 'ai-agents', 'agent-skills', 'ai-coding', 'developer-tools'];
const LANDING = 'https://github.com/TheColliery';

// A repo object as `GET /orgs/{org}/repos` returns it -- only the fields the instrument reads.
function repoObj(name, over = {}) {
  return { name, private: false, archived: false, is_template: false, description: 'A real description.', homepage: LANDING, topics: [...BASE, 'extra'], ...over };
}

test('detailsKind: a public Coal* repo is a room; any other public repo is public-other', () => {
  assert.equal(detailsKind(repoObj('CoalMine')), 'room');
  assert.equal(detailsKind(repoObj('.github')), 'public-other');
  assert.equal(detailsKind(repoObj('Kolwen')), 'public-other');
});

test('detailsKind: archived, template (either visibility) and private come out BEFORE room/public-other', () => {
  assert.equal(detailsKind(repoObj('CoalOld', { archived: true })), 'archived');
  assert.equal(detailsKind(repoObj('template-published-code', { is_template: true })), 'template');
  assert.equal(detailsKind(repoObj('template-private-working', { is_template: true, private: true })), 'template');
  assert.equal(detailsKind(repoObj('CoalGob', { private: true })), 'private', 'a private Coal* repo is not a public room');
  assert.equal(detailsKind(repoObj('Bankfire', { private: true })), 'private');
});

test('detailsVerdict (room): the full floor -- description, website, all six base topics -- is OK', () => {
  const v = detailsVerdict(repoObj('CoalMine'));
  assert.equal(v.status, 'OK');
  assert.deepEqual(v.reasons, []);
});

test('detailsVerdict (room): each missing base topic is named -- and only the missing ones', () => {
  const v = detailsVerdict(repoObj('CoalWash', { topics: ['claude-code', 'ai-agents', 'agent-skills', 'developer-tools', 'memory-management'] }));
  assert.equal(v.status, 'FAIL');
  assert.equal(v.reasons.length, 1);
  assert.match(v.reasons[0], /topics missing the base floor: claude, ai-coding$/);
});

test('detailsVerdict (room): the OLD base token `skills` does not satisfy `agent-skills` (DOC-PATTERN amended 2026-07-25)', () => {
  const v = detailsVerdict(repoObj('CoalMine', { topics: ['claude-code', 'claude', 'ai-agents', 'skills', 'ai-coding', 'developer-tools'] }));
  assert.equal(v.status, 'FAIL');
  assert.match(v.reasons[0], /missing the base floor: agent-skills$/);
});

test('detailsVerdict: an empty or whitespace-only description FAILS, for a room and for public-other', () => {
  for (const name of ['CoalMine', 'Kolwen']) {
    for (const description of [null, '', '   ']) {
      const v = detailsVerdict(repoObj(name, { description }));
      assert.equal(v.status, 'FAIL', `${name} ${JSON.stringify(description)}`);
      assert.ok(v.reasons.some((r) => /description is empty/.test(r)), name);
    }
  }
});

test('detailsVerdict: an empty website FAILS; a website that is NOT the org landing is fine (a better front door is allowed)', () => {
  const none = detailsVerdict(repoObj('CoalMine', { homepage: '' }));
  assert.equal(none.status, 'FAIL');
  assert.ok(none.reasons.some((r) => /website is empty/.test(r)));
  assert.equal(detailsVerdict(repoObj('.github', { homepage: 'https://thecolliery.org/docs' })).status, 'OK');
  assert.equal(detailsVerdict(repoObj('CoalMine', { homepage: null })).status, 'FAIL');
});

test('detailsVerdict: a website that names a GitBook docs host FAILS (the stable link is https://thecolliery.org/docs); the stable link and the org landing are fine (UMB-178 step 4, RED before the rule)', () => {
  for (const homepage of ['https://thecolliery.gitbook.io/thecolliery-docs/', 'https://docs.thecolliery.org/', 'http://DOCS.thecolliery.org/anything']) {
    const v = detailsVerdict(repoObj('.github', { homepage }));
    assert.equal(v.status, 'FAIL', homepage);
    assert.ok(v.reasons.some((r) => /GitBook host/.test(r) && /thecolliery\.org\/docs/.test(r)), homepage + ': ' + v.reasons.join(' | '));
  }
  for (const homepage of ['https://thecolliery.org/docs', 'https://github.com/TheColliery', 'https://kolwen.com/', 'https://docs.thecolliery.org.example.com/']) {
    assert.equal(detailsVerdict(repoObj('.github', { homepage })).status, 'OK', homepage);
  }
});

test('detailsVerdict (public-other, the Kolwen shape 2026-09-20: no topics, no website): FAILS on both, and NEVER demands the Coal* skill-suite base set', () => {
  const v = detailsVerdict(repoObj('Kolwen', { topics: [], homepage: '' }));
  assert.equal(v.status, 'FAIL');
  assert.equal(v.reasons.length, 2);
  assert.ok(v.reasons.some((r) => /no topics/.test(r)));
  assert.ok(v.reasons.some((r) => /website is empty/.test(r)));
  assert.ok(!v.reasons.some((r) => /base floor/.test(r)), 'the base set is the skill-suite floor -- demanding agent-skills of a model repo would be an off-target topic');
  assert.equal(detailsVerdict(repoObj('Kolwen', { topics: ['llm'], homepage: 'https://kolwen.com' })).status, 'OK');
});

test('detailsVerdict: template, private and archived repos are N/A even when EMPTY -- no floor is invented for a kind DOC-PATTERN does not define', () => {
  const empty = { description: null, homepage: null, topics: [] };
  for (const [kind, over] of [['template', { is_template: true }], ['private', { private: true }], ['archived', { archived: true }]]) {
    const v = detailsVerdict(repoObj('X', { ...over, ...empty }));
    assert.equal(v.status, 'N/A', kind);
    assert.equal(v.kind, kind);
    assert.equal(v.reasons.length, 1, kind);
  }
});

// The org as read at the API 2026-09-20 (`GET /orgs/TheColliery/repos`, 16 repos), reduced to
// the fields the instrument reads. Rooms carry the base set; Kolwen has no topics / website.
function liveOrg() {
  const room = (name) => repoObj(name, { topics: [...BASE, 'code-quality'] });
  return [
    repoObj('.github', { homepage: 'https://thecolliery.org/docs' }),
    repoObj('Bankfire', { private: true, homepage: '', topics: [] }),
    repoObj('Bankfire-gate', { private: true, homepage: '', topics: [] }),
    repoObj('Chotmeter', { private: true, homepage: '', topics: [] }),
    repoObj('ChotUnitDatum', { private: true, homepage: '', topics: [] }),
    room('CoalBoard'), room('CoalFace'), room('CoalHearth'), room('CoalLedger'), room('CoalMine'), room('CoalTipple'), room('CoalWash'),
    repoObj('Kolwen', { homepage: '', topics: [] }),
    repoObj('template-article', { is_template: true, homepage: '', topics: [] }),
    repoObj('template-private-working', { is_template: true, private: true, homepage: '', topics: [] }),
    repoObj('template-published-code', { is_template: true, homepage: '', topics: [] }),
  ];
}

test('formatDetailsTable: the live 16-repo org -> one row per repo, exactly the two Kolwen FAIL lines, and reconciled counts', () => {
  const org = liveOrg();
  const { table, fails, counts } = formatDetailsTable(org);
  assert.equal(org.length, 16);
  for (const r of org) assert.ok(table.some((l) => l.startsWith(r.name.padEnd(24))), `a row for ${r.name}`);
  assert.deepEqual(fails, [
    'FAIL Kolwen (public-other): no topics -- DOC-PATTERN §Repo details: every specific a searcher would type',
    'FAIL Kolwen (public-other): website is empty -- DOC-PATTERN §Repo details: the org landing unless the tool has a better front door',
  ]);
  assert.deepEqual(counts, { ok: 8, fail: 1, na: 7 }, 'OK = 7 rooms + .github; FAIL = Kolwen; N/A = 4 private + 3 templates');
  assert.equal(counts.ok + counts.fail + counts.na, org.length);
});

test('formatDetailsTable: a long description is truncated in the table (never the verdict) and the input is not mutated', () => {
  const long = 'x'.repeat(300);
  const org = [repoObj('CoalMine', { description: long })];
  const before = JSON.stringify(org);
  const { table } = formatDetailsTable(org);
  const row = table.find((l) => l.startsWith('CoalMine'));
  assert.ok(row.length < 200, row.length);
  assert.ok(row.includes('...'));
  assert.equal(JSON.stringify(org), before);
});

// ---- the CLI, spawned with a fetch stub preloaded (NODE_OPTIONS=--import) ---------------

const SKELETON_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'skeleton-check.mjs');
const DETAILS_STUB = `
import fs from 'node:fs';
const S = JSON.parse(process.env.STUB_STATE);
globalThis.fetch = async (url, init = {}) => {
  const p = String(url).replace('https://api.github.com', '');
  fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ method: init.method || 'GET', path: p }) + '\\n');
  if (p.startsWith('/orgs/TheColliery/repos')) {
    const page = Number(new URL(String(url)).searchParams.get('page') || '1');
    const headers = page < S.pages.length ? { link: '<https://api.github.com/orgs/TheColliery/repos?per_page=100&type=all&page=' + (page + 1) + '>; rel="next"' } : {};
    return new Response(JSON.stringify(S.pages[page - 1]), { status: S.status || 200, headers });
  }
  return new Response('{}', { status: 404 });
};
`;

function runDetails(pages, { token = 'stub-token', status } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'details-test-'));
  MADE.push(dir);
  const stubFile = path.join(dir, 'stub.mjs');
  const logFile = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(stubFile, DETAILS_STUB);
  fs.writeFileSync(logFile, '');
  const env = sandboxEnv(dir, { NODE_OPTIONS: `--import=${pathToFileURL(stubFile).href}`, STUB_LOG: logFile, STUB_STATE: JSON.stringify({ pages, status }) });
  if (token === null) delete env.GITHUB_TOKEN; else env.GITHUB_TOKEN = token;
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', SKELETON_SCRIPT, '--details'], { encoding: 'utf8', timeout: 60000, env });
  const calls = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  fs.rmSync(dir, { recursive: true, force: true });
  return { res, calls };
}

test('skeleton-check.mjs --details (the live org shape): prints a row per repo, the Kolwen FAIL lines, exits 1 -- and sends ONLY reads (READ-ONLY rail)', () => {
  const { res, calls } = runDetails([liveOrg()]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /FAIL Kolwen \(public-other\): no topics/);
  assert.match(res.stdout, /FAIL Kolwen \(public-other\): website is empty/);
  assert.match(res.stdout, /16 repos: 8 OK · 1 FAIL · 7 N\/A/);
  assert.ok(calls.length >= 1);
  assert.deepEqual(calls.filter((c) => c.method !== 'GET'), [], '--details must never write: no description, website, topic or visibility');
});

test('skeleton-check.mjs --details follows the Link: rel="next" header -- a repo on page 2 is judged, not silently dropped', () => {
  const org = liveOrg();
  const { res, calls } = runDetails([org.slice(0, 8), org.slice(8)]);
  assert.match(res.stdout, /16 repos:/, res.stdout + res.stderr);
  assert.match(res.stdout, /Kolwen/);
  assert.equal(calls.filter((c) => c.path.startsWith('/orgs/TheColliery/repos')).length, 2);
});

test('skeleton-check.mjs --details with every repo at the floor: exit 0', () => {
  const { res } = runDetails([[repoObj('CoalMine'), repoObj('template-x', { is_template: true, topics: [] })]]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /2 repos: 1 OK · 0 FAIL · 1 N\/A/);
});

test('skeleton-check.mjs --details without GITHUB_TOKEN: FAILS loudly (the private repos would silently vanish from the table) and makes no call', () => {
  const { res, calls } = runDetails([liveOrg()], { token: null });
  assert.equal(res.status, 1);
  assert.match(res.stderr + res.stdout, /GITHUB_TOKEN/);
  assert.deepEqual(calls, []);
});

test('skeleton-check.mjs --details when the list call fails: exit 1 naming the HTTP status, never an empty "clean" table', () => {
  const { res } = runDetails([[]], { status: 500 });
  assert.equal(res.status, 1);
  assert.match(res.stderr + res.stdout, /HTTP 500/);
  assert.doesNotMatch(res.stdout, /0 repos: 0 OK/);
});

// UMB-112 row 22: diffSettings never looked at the repository GET's status, so a 403/404/5xx made every
// repoPatch/secretScanning line read as ordinary DRIFT (exit 0) instead of a failed read.
const ARGS_LIB = path.join('templates', 'published-code', 'scripts', 'lib', 'cli-args.mjs'); // the script reads its command line with the template's own copy
function copyArgsLib(gh) { for (const f of [ARGS_LIB, ...['git-env-census.mjs', 'read-text.cjs'].map((n) => 'templates/overlay-coal-skill/scripts/lib/' + n)]) { fs.mkdirSync(path.dirname(path.join(gh, f)), { recursive: true }); fs.copyFileSync(path.join(path.dirname(SKELETON_SCRIPT), '..', f), path.join(gh, f)); } }
function scratchUmbrellaWithRoom(origin = 'TheColliery/Demo') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skel-settings-'));
  MADE.push(root);
  const SRC = path.dirname(SKELETON_SCRIPT);
  const gh = path.join(root, '.github');
  fs.mkdirSync(path.join(gh, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(SKELETON_SCRIPT, path.join(gh, 'scripts', 'skeleton-check.mjs'));
  for (const f of fs.readdirSync(path.join(SRC, 'lib'))) fs.copyFileSync(path.join(SRC, 'lib', f), path.join(gh, 'scripts', 'lib', f));
  copyArgsLib(gh);
  for (const dir of ['published-code', 'private-working']) fs.cpSync(path.join(SRC, '..', 'templates', dir), path.join(gh, 'templates', dir), { recursive: true });
  fs.copyFileSync(path.join(SRC, '..', 'templates', 'repo-settings.published-code.json'), path.join(gh, 'templates', 'repo-settings.published-code.json'));
  const room = path.join(root, 'CoalWorks', 'Demo');
  write(path.join(room, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/' + origin + '.git\n');
  // the room conforms: both workflows carry a concurrency group, so a run over it exits 1 only for what the test makes fail, and the exit of a row is that row's own (a one-character workflow fails every run for "no concurrency group")
  for (const wf of ['ci.yml', 'codeql.yml']) write(path.join(room, '.github', 'workflows', wf), 'concurrency:\n  group: g\n');
  return root;
}
function runSettingsWithStubStatus(status) {
  const root = scratchUmbrellaWithRoom();
  const stub = path.join(root, 'stub.mjs');
  // a ruleset list is a list: an empty one, so the control below reaches the per-field verdicts (a bare {} is an answer that is not a list, a FAIL since UMB3-006)
  fs.writeFileSync(stub, "globalThis.fetch = async (url) => new Response(String(url).includes('/rulesets') ? '[]' : '{}', { status: " + status + " });\n");
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), '--settings'], {
    encoding: 'utf8',
    timeout: 60000,
    env: sandboxEnv(root, { GITHUB_READ_TOKEN_THECOLLIERY: '', GITHUB_READ_TOKEN_KOLWEN_AI: '', GITHUB_READ_TOKEN: '', GITHUB_TOKEN: 'stub-token', NODE_OPTIONS: '--import=' + pathToFileURL(stub).href }),
  });
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}

test('skeleton-check.mjs --settings: a non-2xx repository GET is a FAIL naming the path and status, exit 1 -- never ordinary drift (UMB-112 row 22)', () => {
  const res = runSettingsWithStubStatus(403);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo -> HTTP 403/);
  assert.doesNotMatch(res.stdout, /repoPatch\.[A-Za-z_]+: DIFFERS/, 'no per-field verdict may be printed off a failed read');
});

test('skeleton-check.mjs --settings: a 200 repository GET still prints the per-field verdicts and no settings FAIL (UMB-112 row 22 control)', () => {
  const res = runSettingsWithRoutes({ '/repos/TheColliery/Demo': { status: 200, json: { default_branch: 'main', has_wiki: true } }, '/repos/TheColliery/Demo/rulesets': { status: 200, json: [] } });
  assert.doesNotMatch(res.stdout, /\[settings\]: FAIL/, res.stdout);
  assert.match(res.stdout, /repoPatch\.has_wiki: DIFFERS \(want false, live true\)/);
  assert.match(res.stdout, /repoPatch\.has_issues: UNREAD \(the answer omits the field; want true\)/);
});

// ---- 14h, UMB3-006 (CodeRabbit on skeleton-check.mjs: the workflow-token read, the ruleset list and its details) ----
// A stub that answers each path (query string dropped) from a table: { status, json } or { pages: [...] } for a list read page by page.
function runSettingsWithRoutes(routes, origin, prepare = () => {}) {
  const root = scratchUmbrellaWithRoom(origin);
  prepare(root);
  const stub = path.join(root, 'stub.mjs');
  fs.writeFileSync(stub, [
    "import fs from 'node:fs';",
    "const R = JSON.parse(process.env.STUB_ROUTES);",
    "globalThis.fetch = async (url) => {",
    "  const u = new URL(String(url));",
    "  fs.appendFileSync(process.env.STUB_LOG, u.pathname + u.search + '\\n');",
    "  const hit = R[u.pathname];",
    "  if (!hit) return new Response('{}', { status: 200 });",
    "  if (hit.pages) return new Response(JSON.stringify(hit.pages[Number(u.searchParams.get('page') || 1) - 1] ?? []), { status: 200 });",
    "  if (hit.status === 204) return new Response(null, { status: 204 });",
    "  return new Response(hit.json === undefined ? '{}' : JSON.stringify(hit.json), { status: hit.status });",
    "};",
    "",
  ].join('\n'));
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), '--settings'], {
    encoding: 'utf8', timeout: 60000,
    env: sandboxEnv(root, { GITHUB_READ_TOKEN_THECOLLIERY: '', GITHUB_READ_TOKEN_KOLWEN_AI: '', GITHUB_READ_TOKEN: '', GITHUB_TOKEN: 'stub-token', NODE_OPTIONS: '--import=' + pathToFileURL(stub).href, STUB_LOG: path.join(root, 'calls.txt'), STUB_ROUTES: JSON.stringify({ '/repos/TheColliery/Demo': { status: 200, json: { default_branch: 'main' } }, ...routes }) }),
  });
  res.calls = fs.existsSync(path.join(root, 'calls.txt')) ? fs.readFileSync(path.join(root, 'calls.txt'), 'utf8').split('\n').filter(Boolean) : [];
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}
// the run's last stderr line for a conforming room (0 read or compare errors, 0 LICENSE findings, 0 workflows with no group): the counted total is what the exit carries, so a failed read left out of the sum changes this line
const failTotal = (differs, read) => new RegExp(`^FAIL: ${differs + read} counted -- 0 read or compare error\\(s\\), 0 LICENSE finding\\(s\\), 0 workflow\\(s\\) with no concurrency group, ${differs} --settings DIFFERS, ${read} failed --settings read\\(s\\)\\. `, 'm');
const SETTINGS_RULESET = JSON.parse(fs.readFileSync(path.join(path.dirname(SKELETON_SCRIPT), '..', 'templates', 'repo-settings.published-code.json'), 'utf8')).ruleset;

test('skeleton-check.mjs --settings: a workflow-token read that is not 2xx is a FAIL naming the path and status, never per-field drift off an empty body (UMB3-006)', () => {
  const bad = runSettingsWithRoutes({ '/repos/TheColliery/Demo/actions/permissions/workflow': { status: 403 }, '/repos/TheColliery/Demo/rulesets': { status: 200, json: [] } });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, failTotal(5, 1), 'the failed read is in the total the exit carries: ' + bad.stderr);
  assert.match(bad.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo\/actions\/permissions\/workflow -> HTTP 403/);
  assert.doesNotMatch(bad.stdout, /actionsWorkflowToken\.[A-Za-z_]+: DIFFERS/);
  const ok = runSettingsWithRoutes({ '/repos/TheColliery/Demo/actions/permissions/workflow': { status: 200, json: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false } }, '/repos/TheColliery/Demo/rulesets': { status: 200, json: [] } });
  assert.doesNotMatch(ok.stdout, /\[settings\]: FAIL/, ok.stdout);
  assert.match(ok.stdout, /actionsWorkflowToken\.default_workflow_permissions: identical/);
});

test('skeleton-check.mjs --settings: a ruleset list that fails or is not a list, and a ruleset detail that fails, are each a FAIL naming the path and status, never an empty or shorter set (UMB3-006)', () => {
  const list500 = runSettingsWithRoutes({ '/repos/TheColliery/Demo/rulesets': { status: 500 } });
  assert.equal(list500.status, 1, list500.stdout + list500.stderr);
  assert.match(list500.stderr, failTotal(1, 1), 'the failed read is in the total the exit carries: ' + list500.stderr);
  assert.match(list500.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo\/rulesets -> HTTP 500/);
  const notList = runSettingsWithRoutes({ '/repos/TheColliery/Demo/rulesets': { status: 200, json: { message: 'x' } } });
  assert.equal(notList.status, 1);
  assert.match(notList.stderr, failTotal(1, 1), 'the failed read is in the total the exit carries: ' + notList.stderr);
  assert.match(notList.stdout, /rulesets -> an answer that is not a list/);
  const detail = runSettingsWithRoutes({ '/repos/TheColliery/Demo/rulesets': { status: 200, json: [{ id: 7 }] }, '/repos/TheColliery/Demo/rulesets/7': { status: 502 } });
  assert.equal(detail.status, 1);
  assert.match(detail.stderr, failTotal(1, 1), 'the failed read is in the total the exit carries: ' + detail.stderr);
  assert.match(detail.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo\/rulesets\/7 -> HTTP 502/);
  assert.doesNotMatch(detail.stdout, /ruleset \(rules:/, 'no ruleset verdict is printed off a partial read');
});

test('skeleton-check.mjs --settings: the ruleset list follows its pages -- the canon main-guard on page 2 is found, not reported missing (UMB3-006)', () => {
  const filler = Array.from({ length: 100 }, () => ({ id: 7 }));
  const r = runSettingsWithRoutes({
    '/repos/TheColliery/Demo/rulesets': { pages: [filler, [{ id: 8 }]] },
    '/repos/TheColliery/Demo/rulesets/7': { status: 200, json: { id: 7, name: 'other', target: 'branch', enforcement: 'disabled', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [], bypass_actors: [] } },
    '/repos/TheColliery/Demo/rulesets/8': { status: 200, json: { id: 8, ...SETTINGS_RULESET } },
  });
  assert.doesNotMatch(r.stdout, /\[settings\]: FAIL/, r.stdout);
  assert.match(r.stdout, /ruleset \(rules: [^)]*\): identical/, r.stdout);
  assert.ok(r.calls.includes('/repos/TheColliery/Demo/rulesets?per_page=100&page=1'), 'page 1 is read with the parents (a ruleset inherited from the organization protects the repository too): ' + r.calls.join(' | '));
  assert.ok(r.calls.includes('/repos/TheColliery/Demo/rulesets?per_page=100&page=2'), 'page 2 was requested');
});

// --- UMB-226: a no-remote change-request article cannot run a workflow ---
// Gacha (Articles/GachaRateDesignDatum) is a folder inside the umbrella repo, which has zero remotes by rule:
// a check.yml placed there would never execute, so ABSENT was a demand the room could only meet with a
// workflow that never runs. N/A, with the reason, is the honest cell; a real remote keeps the demand.

test('gitRemoteState: no .git of its own is "none" (a workflow in a subfolder never runs, remote or not)', () => {
  const dir = makeScratch();
  assert.equal(gitRemoteState(dir).state, 'none');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('gitRemoteState: a .git/config with no [remote] section is "none"; with one it is "present"', () => {
  const dir = makeScratch();
  write(path.join(dir, '.git', 'config'), '[core]\n\tbare = false\n');
  assert.equal(gitRemoteState(dir).state, 'none');
  write(path.join(dir, '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/TheColliery/X.git\n');
  assert.equal(gitRemoteState(dir).state, 'present');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('gitRemoteState: a .git FILE (worktree or submodule) is "unknown" -- never claimed remote-less', () => {
  const dir = makeScratch();
  write(path.join(dir, '.git'), 'gitdir: ../elsewhere/.git/worktrees/x\n');
  assert.equal(gitRemoteState(dir).state, 'unknown');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('noRemoteVerdict: only the change-request kind, only its two workflows, only when the remote is proven absent', () => {
  const none = { state: 'none', reason: 'no .git of its own' };
  assert.match(noRemoteVerdict('article (change-request)', '.github/workflows/check.yml', none), /^N\/A \(no git remote: no \.git of its own/);
  assert.match(noRemoteVerdict('article (change-request)', '.github/workflows/watch-sources.yml', none), /^N\/A/);
  assert.equal(noRemoteVerdict('article (change-request)', 'CONTRIBUTING.md', none), null);
  assert.equal(noRemoteVerdict('article', '.github/workflows/check.yml', none), null);
  assert.equal(noRemoteVerdict('article (change-request)', '.github/workflows/check.yml', { state: 'present' }), null);
  assert.equal(noRemoteVerdict('article (change-request)', '.github/workflows/check.yml', { state: 'unknown' }), null);
});

function runWalkOnChangeRequestRoom(gitConfig) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skel-cr-'));
  MADE.push(root);
  const SRC = path.dirname(SKELETON_SCRIPT);
  const gh = path.join(root, '.github');
  fs.mkdirSync(path.join(gh, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(SKELETON_SCRIPT, path.join(gh, 'scripts', 'skeleton-check.mjs'));
  for (const f of fs.readdirSync(path.join(SRC, 'lib'))) fs.copyFileSync(path.join(SRC, 'lib', f), path.join(gh, 'scripts', 'lib', f));
  copyArgsLib(gh);
  fs.cpSync(path.join(SRC, '..', 'templates', 'article'), path.join(gh, 'templates', 'article'), { recursive: true });
  const room = path.join(root, 'Articles', 'Demo');
  write(path.join(room, ARTICLE_CHANGEREQUEST_MARKER), '');
  if (gitConfig !== null) write(path.join(room, '.git', 'config'), gitConfig);
  const res = spawnSync(process.execPath, ['--max-old-space-size=2048', path.join(gh, 'scripts', 'skeleton-check.mjs')], { encoding: 'utf8', env: sandboxEnv(root), timeout: 60000 });
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}

test('skeleton-check.mjs: a no-remote change-request room reads check.yml + watch-sources.yml N/A with the reason -- RED before UMB-226 (both read ABSENT)', () => {
  const res = runWalkOnChangeRequestRoom(null);
  assert.match(res.stdout, /\.github\/workflows\/check\.yml: N\/A \(no git remote/, res.stdout);
  assert.match(res.stdout, /\.github\/workflows\/watch-sources\.yml: N\/A \(no git remote/, res.stdout);
  assert.match(res.stdout, /CONTRIBUTING\.md: ABSENT/, 'every other cell keeps its plain verdict');
});

test('skeleton-check.mjs: the same room WITH a remote still reads both workflows ABSENT (control)', () => {
  const res = runWalkOnChangeRequestRoom('[remote "origin"]\n\turl = https://github.com/TheColliery/Demo.git\n');
  assert.match(res.stdout, /\.github\/workflows\/check\.yml: ABSENT/, res.stdout);
  assert.match(res.stdout, /\.github\/workflows\/watch-sources\.yml: ABSENT/, res.stdout);
});

// --- UMB-216: .coalboard/ is ignored in this repo and in every template ---
// A board's output (.coalboard/proposed/, .coalboard/reports/) lands inside the scanned repo by rule;
// `git check-ignore .coalboard/x` answered exit 1 on this public repo on 2026-09-25.
test('.coalboard/ is an ignore line in this repo\'s .gitignore and in every template\'s (RED before UMB-216)', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = ['.gitignore', 'templates/published-code/.gitignore', 'templates/private-working/.gitignore', 'templates/article/.gitignore'];
  const missing = files.filter((f) => !fs.existsSync(path.join(root, f)) || !fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/).includes('.coalboard/'));
  assert.deepEqual(missing, []);
});

// Measured 2026-09-25 on the live tree: seven Coal* rooms read `kind: article` because each gained a
// `.gitbook.yaml` (the GitBook contract, UMB-169) and classify() tested that file before the
// published-code signature. A code repo that is ALSO GitBook-synced is still a code repo
// (SERIES-CANON: the published-code row's publishing dialect is "N/A unless the repo also publishes
// to GitBook"); the signature order decides, and it was wrong.
test('classify: ci.yml + codeql.yml + .gitbook.yaml is published-code, not article -- a synced code repo (RED against the .gitbook.yaml-first order)', () => {
  const dir = makeScratch();
  write(path.join(dir, '.github', 'workflows', 'ci.yml'), 'x');
  write(path.join(dir, '.github', 'workflows', 'codeql.yml'), 'x');
  write(path.join(dir, '.gitbook.yaml'), 'root: ./docs');
  assert.equal(classify(dir), 'published-code');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('SKELETON_FILES: every kind, the three article variants included, owns a .gitignore (RED before UMB-216)', () => {
  for (const kind of Object.keys(SKELETON_FILES)) assert.ok(SKELETON_FILES[kind].includes('.gitignore'), `${kind} lists .gitignore`);
});

// UMB-380: a room whose .gitignore lacks scratchpad/ shows its agent scratch as untracked, and one broad `git add` publishes it
// (measured 2026-10-03: two public rooms held 341 and 272 untracked scratch files). The article template already carried the line;
// the published-code and private-working templates did not.
test('scratchpad/ is an ignore line in every kind of template .gitignore (RED before UMB-380)', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = ['templates/published-code/.gitignore', 'templates/private-working/.gitignore', 'templates/article/.gitignore'];
  const missing = files.filter((f) => !fs.readFileSync(path.join(root, f), 'utf8').split(/\r?\n/).includes('scratchpad/'));
  assert.deepEqual(missing, []);
});

// --- concurrency (UMB4-023): a workflow with no top-level `concurrency:` block is a finding ---

const WF_WITH = 'name: X\non:\n  pull_request:\nconcurrency:\n  group: x-${{ github.ref }}\n  cancel-in-progress: true\njobs:\n  a:\n    runs-on: ubuntu-latest\n';
const WF_WITHOUT = 'name: X\non:\n  pull_request:\njobs:\n  a:\n    runs-on: ubuntu-latest\n';

test('hasTopLevelConcurrency: true for a top-level block, a string group, and CRLF', () => {
  assert.equal(hasTopLevelConcurrency(WF_WITH), true);
  assert.equal(hasTopLevelConcurrency('on: push\nconcurrency: ci-${{ github.ref }}\njobs: {}\n'), true);
  assert.equal(hasTopLevelConcurrency(WF_WITH.replace(/\n/g, '\r\n')), true);
});

test('hasTopLevelConcurrency: false when absent, job-level only, or only in a comment', () => {
  assert.equal(hasTopLevelConcurrency(WF_WITHOUT), false);
  assert.equal(hasTopLevelConcurrency('jobs:\n  a:\n    concurrency: a\n    runs-on: x\n'), false);
  assert.equal(hasTopLevelConcurrency('# concurrency: x\non: push\njobs: {}\n'), false);
  assert.equal(hasTopLevelConcurrency('on: push\nconcurrency_note: x\njobs: {}\n'), false);
});

test('workflowsMissingConcurrency: names only the workflow without the group, sorted, .yml and .yaml alike', () => {
  const root = makeScratch();
  const wf = path.join(root, 'r', '.github', 'workflows');
  write(path.join(wf, 'ci.yml'), WF_WITH);
  write(path.join(wf, 'skill-checks.yml'), WF_WITHOUT);
  write(path.join(wf, 'a.yaml'), WF_WITHOUT);
  write(path.join(wf, 'README.md'), 'not a workflow');
  write(path.join(wf, 'sub', 'nested.yml'), WF_WITHOUT);
  write(path.join(wf, 'dir.yml', 'x'), ''); // a folder named like a workflow is no workflow
  assert.deepEqual(workflowsMissingConcurrency(path.join(root, 'r')), ['a.yaml', 'skill-checks.yml']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('workflowsMissingConcurrency: a repo with no workflows folder has nothing to report', () => {
  const root = makeScratch();
  fs.mkdirSync(path.join(root, 'r'));
  assert.deepEqual(workflowsMissingConcurrency(path.join(root, 'r')), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('every canon workflow template carries a top-level concurrency group (SERIES-CANON item 1)', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dirs = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (!e.isDirectory()) continue;
      if (p.endsWith(path.join('.github', 'workflows'))) dirs.push(p); else walk(p);
    }
  };
  walk(path.join(root, 'templates'));
  assert.ok(dirs.length >= 3, `expected the template workflow folders, found ${dirs.length}`);
  const missing = dirs.flatMap((d) => workflowsMissingConcurrency(path.dirname(path.dirname(d))).map((f) => path.relative(root, path.join(d, f))));
  assert.deepEqual(missing, []);
});

// 15i (the reviewer's LOW on 15c/15d): a licence-family file a template SHIPS is a file skeleton-check must flag when a live room of that kind lacks it.
// templates/private-working gained a NOTICE (the holder and year) while its SKELETON_FILES row did not, so a private room without one went unflagged.
test('SKELETON_FILES: every LICENSE and NOTICE a template ships is skeleton-owned for that kind', () => {
  const templates = path.join(path.dirname(SKELETON_SCRIPT), '..', 'templates');
  for (const kind of ['published-code', 'private-working', 'article']) {
    for (const name of ['LICENSE', 'NOTICE']) {
      if (fs.existsSync(path.join(templates, kind, name))) assert.ok(SKELETON_FILES[kind].includes(name), `${kind} ships ${name} but does not own it`);
    }
  }
});

// 16a (15i LOW-1, CodeRabbit t339): a live room fills a template's {{TOKEN}} slots, so a byte compare read every room's NOTICE as DIFFERS forever.
// Filled slots are the template; a slot line kept word for word is not filled (the slot match alone would pass it); a line that only mentions a
// token is not a slot; a different shape stays drift.
test('placeholderVerdict: a filled NOTICE is the template, a slot left unfilled is a finding, a mention of a token is not, another shape is drift', () => {
  const filled = 'CoalMine\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under Apache-2.0.\n';
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled), 'filled');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled.replace(/\n/g, '\r\n')), 'filled', 'CRLF is the same text');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, NOTICE_SOURCE), 'unfilled');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled.replace('CoalMine', '{{REPO_NAME}}')), 'unfilled');
  assert.equal(placeholderVerdict('# {{REPO_NAME}} fence.\nrun\n', '# Bankfire fence (the template\'s {{REPO_NAME}} filled).\nrun\n'), null, 'a mention is not a slot, and the shape differs');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, 'Bankfire\nCopyright (c) 2026 HetCreep\n\nPortions generated with AI assistance.\n'), null);
  assert.equal(placeholderVerdict('no slot here\n', 'no slot here\n'), null);
});

// 16b (the review of 4be36a3, A-M1 and A-L1): a slot line with one slot filled and another left as {{TOKEN}} is not filled (the slot match alone
// lets a slot's fill be the token itself), and a raw copy with CRLF line ends is a slot left unfilled, as its LF copy is.
test('placeholderVerdict: a line with one slot filled and one left, or a slot filled with a token, is unfilled; a raw CRLF copy is unfilled', () => {
  const filled = 'CoalMine\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under Apache-2.0.\n';
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled.replace('HetCreep', '{{COPYRIGHT_HOLDER}}')), 'unfilled', 'holder left');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled.replace('Apache-2.0.', 'the {{LICENSE_BADGE}} licence.')), 'unfilled', 'a fill that holds a token');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, NOTICE_SOURCE.replace(/\n/g, '\r\n')), 'unfilled', 'a raw CRLF copy');
  assert.equal(placeholderVerdict(NOTICE_SOURCE, filled), 'filled', 'every slot filled stays filled');
});

// 2026-12-03: --settings judges a gate the canon states differently against what the row states, and every other repository's gate as before.
test('skeleton-check.mjs --settings: the named repository\'s gate (pull_request rule, empty bypass) reads as a named divergence, a removed rule reads DIFFERS, and the same shape elsewhere still DIFFERS -- RED before 03g', () => {
  const pull = { required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, required_reviewers: [], require_code_owner_review: false, dismissal_restriction: { enabled: false, allowed_actors: [] }, require_last_push_approval: false, required_review_thread_resolution: false, require_extra_approval_for_unattributed_changes: true, allowed_merge_methods: ['merge', 'squash', 'rebase'] };
  const gate = (rules) => ({ id: 9, name: 'dependabot-auto-merge-gate', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, bypass_actors: [], rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'all-green', integration_id: 15368 }] } }, ...rules] });
  const run = (origin, rules) => runSettingsWithRoutes({ ['/repos/' + origin]: { status: 200, json: { default_branch: 'main' } }, ['/repos/' + origin + '/rulesets']: { status: 200, json: [{ id: 9 }] }, ['/repos/' + origin + '/rulesets/9']: { status: 200, json: gate(rules) } }, origin).stdout;
  const named = run('Kolwen-AI/Kolwen', [{ type: 'pull_request', parameters: pull }]);
  assert.match(named, /ruleset "dependabot-auto-merge-gate" bypass_actors: identical[^\n]*NAMED DIVERGENCE/);
  assert.match(named, /ruleset "dependabot-auto-merge-gate" pull_request rule: identical[^\n]*NAMED DIVERGENCE/);
  assert.doesNotMatch(named, /bypass_actors: DIFFERS/);
  assert.match(run('Kolwen-AI/Kolwen', []), /pull_request rule: DIFFERS \(no pull_request rule on the gate/);
  const other = run('TheColliery/Demo', [{ type: 'pull_request', parameters: pull }]);
  assert.match(other, /bypass_actors: DIFFERS \(want \[\{"actor_id":5/, 'every other repository: as before');
  assert.doesNotMatch(other, /NAMED DIVERGENCE|pull_request rule:/);
});

// ---- UMB4-171: what --settings counts. A field the answer omits is UNREAD (never DIFFERS, never counted); a real DIFFERS and a failed read raise the exit.
// The fixture of record is the count of 2026-12-03 on a read token: 80 lines then printed DIFFERS, 79 of them merge-setting fields that token cannot see, and one real.
const PUBLISHED_ROOMS = ['CoalBoard', 'CoalFace', 'CoalGob', 'CoalHearth', 'CoalLedger', 'CoalMine', 'CoalTipple', 'CoalWash', 'Kolwen'];
const PRIVATE_ROOMS = ['Bankfire', 'Bankfire-gate', 'Chotmeter', 'ci-evidence', 'Pithead'];
const settingsSpec = (kind) => JSON.parse(fs.readFileSync(path.join(path.dirname(SKELETON_SCRIPT), '..', 'templates', `repo-settings.${kind}.json`), 'utf8'));
function runFleet({ realDifference, plant = '' }) {
  const root = scratchUmbrellaWithRoom();
  const SRC = path.dirname(SKELETON_SCRIPT);
  fs.rmSync(path.join(root, 'CoalWorks', 'Demo'), { recursive: true, force: true });
  fs.copyFileSync(path.join(SRC, '..', 'templates', 'repo-settings.private-working.json'), path.join(root, '.github', 'templates', 'repo-settings.private-working.json'));
  const group = 'concurrency:\n  group: g\n';
  for (const name of [...PUBLISHED_ROOMS, ...PRIVATE_ROOMS]) {
    const room = path.join(root, 'CoalWorks', name);
    write(path.join(room, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/TheColliery/' + name + '.git\n');
    if (PRIVATE_ROOMS.includes(name)) write(path.join(room, '.private-working'), '');
    else for (const wf of ['ci.yml', 'codeql.yml']) write(path.join(room, '.github', 'workflows', wf), group);
  }
  const spec = settingsSpec('published-code');
  const rulesets = [
    { id: 1, ...spec.ruleset },
    { id: 2, ...spec.tagRuleset },
    { id: 3, name: 'dependabot-auto-merge-gate', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }], rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'all-green', integration_id: 15368 }] } }] },
  ];
  const leftover = { id: 9, name: 'Code Quality Copilot review for default branch', target: 'branch', enforcement: 'disabled', rules: [{ type: 'copilot_code_review' }] };
  const stub = path.join(root, 'stub.mjs');
  fs.writeFileSync(stub, [
    'const SETS = ' + JSON.stringify(rulesets) + ';',
    'const LEFT = ' + JSON.stringify(leftover) + ';',
    'globalThis.fetch = async (url) => {',
    '  const u = new URL(String(url));',
    "  const [, , , name, ...rest] = u.pathname.split('/');",
    "  const tail = rest.join('/');",
    '  const say = (json) => new Response(JSON.stringify(json), { status: 200 });',
    // one planted violation, in one room
    "  const plant = name === 'CoalMine' ? process.env.PLANT : '';",
    "  const refused = { repo403: '', alerts403: 'vulnerability-alerts', pvr403: 'private-vulnerability-reporting', token403: 'actions/permissions/workflow', rulesets403: 'rulesets' };",
    "  if (refused[plant] === tail) return new Response('{}', { status: 403 });",
    '  let sets = SETS;',
    "  if (plant === 'guardMissing') sets = SETS.filter((s) => s.id !== 1);",
    "  if (plant === 'tagMissing') sets = SETS.filter((s) => s.id !== 2);",
    "  if (plant === 'guardBypass') sets = SETS.map((s) => (s.id === 1 ? { ...s, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] } : s));",
    "  if (plant === 'tagBypass') sets = SETS.map((s) => (s.id === 2 ? { ...s, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] } : s));",
    "  if (plant === 'gateBypass') sets = SETS.map((s) => (s.id === 3 ? { ...s, bypass_actors: [] } : s));",
    "  if (plant === 'gateSource') sets = SETS.map((s) => (s.id === 3 ? { ...s, rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'all-green' }] } }] } : s));",
    "  if (plant === 'leftover') sets = [...SETS, LEFT];",
    // the repository answer carries every non-merge field, and no merge field: that is what the read token sees
    "  if (tail === '') return say({ default_branch: 'main', security_and_analysis: { secret_scanning: { status: plant === 'secret' ? 'disabled' : 'enabled' } }, is_template: false, has_issues: !(name === 'Bankfire-gate' && process.env.REAL === '1'), has_wiki: false, has_projects: false, has_discussions: false });",
    "  if (tail === 'vulnerability-alerts') return new Response(null, { status: plant === 'alerts404' ? 404 : 204 });",
    "  if (tail === 'private-vulnerability-reporting') return say({ enabled: plant !== 'pvrOff' });",
    "  if (tail === 'actions/permissions/workflow') return say({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: false });",
    "  if (tail === 'rulesets') return say(Number(u.searchParams.get('page') || 1) === 1 ? sets.map((s) => ({ id: s.id })) : []);",
    "  return say(sets.find((s) => 'rulesets/' + s.id === tail) ?? {});",
    '};',
    '',
  ].join('\n'));
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), '--settings'], {
    encoding: 'utf8', timeout: 60000, env: sandboxEnv(root, { GITHUB_READ_TOKEN_THECOLLIERY: '', GITHUB_READ_TOKEN_KOLWEN_AI: '', GITHUB_READ_TOKEN: '', GITHUB_TOKEN: 'stub-token', REAL: realDifference ? '1' : '0', PLANT: plant, NODE_OPTIONS: '--import=' + pathToFileURL(stub).href }),
  });
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}
const lines = (text, re) => text.split('\n').filter((l) => re.test(l)).length;

test('skeleton-check.mjs --settings on the fleet of record: 79 omitted fields read UNREAD, the one real difference reads DIFFERS and is the exit, and both counts are in the summary -- RED before UMB4-171', () => {
  const r = runFleet({ realDifference: true });
  assert.equal(lines(r.stdout, /^    \S.*: UNREAD \(/), 79, r.stdout);
  assert.equal(lines(r.stdout, /^    \S.*: DIFFERS/), 1, r.stdout);
  assert.match(r.stdout, /repoPatch\.has_issues: DIFFERS \(want true, live false\)/);
  assert.match(r.stdout, /^--settings: 1 DIFFERS, 0 failed read\(s\), 79 UNREAD \(the answer omits the field: not counted\), 0 repositor\(ies\) skipped$/m);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^FAIL: 1 counted -- 0 read or compare error\(s\), 0 LICENSE finding\(s\), 0 workflow\(s\) with no concurrency group, 1 --settings DIFFERS, 0 failed --settings read\(s\)\./m);
});

// Every place that counts into the exit has its own planted violation: a count dropped at any one of them turns that row red.
for (const [plant, differs, failedReads, named] of [
  ['secret', 1, 0, /secretScanning: DIFFERS \(want enabled, live disabled\)/],
  ['alerts404', 1, 0, /vulnerabilityAlerts: DIFFERS \(HTTP 404/],
  ['pvrOff', 1, 0, /privateVulnerabilityReporting: DIFFERS/],
  ['guardMissing', 1, 0, /ruleset \(rules: deletion\+non_fast_forward, empty bypass\): DIFFERS \(no active branch ruleset/],
  ['tagMissing', 1, 0, /tagRuleset \([^\n]*\): DIFFERS \(no active tag ruleset/],
  ['guardBypass', 1, 0, /ruleset \(rules: deletion\+non_fast_forward, empty bypass\): DIFFERS \(an active ruleset covers deletion\+non_fast_forward but its bypass list is not empty/],
  ['tagBypass', 1, 0, /tagRuleset \([^\n]*empty bypass\): DIFFERS \(an active tag ruleset covers update\+deletion\+non_fast_forward but its bypass list is not empty -- the canon removes every bypass\)/],
  ['gateBypass', 1, 0, /"dependabot-auto-merge-gate" bypass_actors: DIFFERS/],
  ['gateSource', 1, 0, /"dependabot-auto-merge-gate" check source: DIFFERS/],
  ['leftover', 1, 0, /leftoverRuleset "Code Quality Copilot review for default branch" \(id 9\): DIFFERS/],
  ['repo403', 0, 1, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/CoalMine -> HTTP 403\)/],
  ['alerts403', 0, 1, /\[settings\]: FAIL \(GET [^ ]*\/vulnerability-alerts -> HTTP 403\)/],
  ['pvr403', 0, 1, /\[settings\]: FAIL \(GET [^ ]*\/private-vulnerability-reporting -> HTTP 403\)/],
  ['token403', 0, 1, /\[settings\]: FAIL \(GET [^ ]*\/actions\/permissions\/workflow -> HTTP 403\)/],
  ['rulesets403', 0, 1, /\[settings\]: FAIL \(GET [^ ]*\/rulesets[^ ]* -> HTTP 403\)/],
]) {
  test(`skeleton-check.mjs --settings counts the planted violation "${plant}" into the exit, alone`, () => {
    const r = runFleet({ realDifference: false, plant });
    assert.match(r.stdout, named, r.stdout.slice(-6000));
    assert.match(r.stdout, new RegExp(`^--settings: ${differs} DIFFERS, ${failedReads} failed read\\(s\\), \\d+ UNREAD `, 'm'));
    assert.match(r.stderr, /^FAIL: 1 counted -- /m);
    assert.equal(r.status, 1, r.stdout.slice(-4000) + r.stderr);
  });
}

test('skeleton-check.mjs --settings: the same fleet with nothing really different exits 0 and still names the 79 UNREAD -- RED before UMB4-171', () => {
  const r = runFleet({ realDifference: false });
  assert.equal(r.status, 0, r.stdout.slice(-4000) + r.stderr);
  assert.match(r.stdout, /^--settings: 0 DIFFERS, 0 failed read\(s\), 79 UNREAD /m);
  assert.doesNotMatch(r.stderr, /FAIL:/);
});

test('skeleton-check.mjs --settings: an alerts or private-reporting read that is refused is a failed read, never a difference; a 404 on alerts is the feature off -- RED before UMB4-171', () => {
  const base = '/repos/TheColliery/Demo';
  const rules = { [base + '/rulesets']: { status: 200, json: [] } };
  for (const tail of ['/vulnerability-alerts', '/private-vulnerability-reporting']) {
    const routes = { ...rules, [base + '/vulnerability-alerts']: { status: 204 }, [base + tail]: { status: 403 } };
    const r = runSettingsWithRoutes(routes);
    assert.match(r.stdout, new RegExp(`\\[settings\\]: FAIL \\(GET ${base}${tail} -> HTTP 403\\)`), r.stdout);
    assert.match(r.stdout, /, 1 failed read\(s\), /);
    const after = r.stdout.slice(r.stdout.indexOf('[settings]: FAIL'));
    assert.match(after, /actionsWorkflowToken\.default_workflow_permissions: /, 'a refused read costs its own lines only: the reads after it are still judged');
    assert.match(after, /ruleset \(rules: /);
    assert.equal(r.status, 1);
    assert.match(r.stderr, failTotal(4, 1), 'the failed read is in the total the exit carries: ' + r.stderr);
  }
  const off = runSettingsWithRoutes({ ...rules, [base + '/vulnerability-alerts']: { status: 404 } });
  assert.match(off.stdout, /vulnerabilityAlerts: DIFFERS \(HTTP 404, expected 204 enabled\)/);
  assert.match(off.stdout, /privateVulnerabilityReporting: UNREAD \(/, 'an answer with no enabled field says nothing');
  assert.match(off.stdout, /secretScanning: UNREAD \(/);
});

test('skeleton-check.mjs --settings: a 2xx repository or workflow-token answer that is not an object is a failed read, never a page of UNREAD -- RED before UMB4-171', () => {
  const base = '/repos/TheColliery/Demo';
  const repo = runSettingsWithRoutes({ [base]: { status: 200, json: 'x' } });
  assert.match(repo.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo -> an answer that is not an object\)/, repo.stdout);
  assert.equal(lines(repo.stdout, /^    \S.*: UNREAD \(/), 0, 'no settings line is printed off it');
  const token = runSettingsWithRoutes({ [base + '/vulnerability-alerts']: { status: 204 }, [base + '/actions/permissions/workflow']: { status: 200, json: null } });
  assert.match(token.stdout, /actions\/permissions\/workflow -> an answer that is not an object/, token.stdout);
  // an array is an object to `typeof`, and none of these two endpoints answers one
  const list = runSettingsWithRoutes({ [base]: { status: 200, json: [] } });
  assert.match(list.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo -> an answer that is not an object\)/, list.stdout);
  assert.equal(lines(list.stdout, /^    \S.*: UNREAD \(/), 0, 'no settings line is printed off an array');
  const tokenList = runSettingsWithRoutes({ [base + '/vulnerability-alerts']: { status: 204 }, [base + '/actions/permissions/workflow']: { status: 200, json: [] } });
  assert.match(tokenList.stdout, /actions\/permissions\/workflow -> an answer that is not an object/, tokenList.stdout);
});

test('skeleton-check.mjs --settings: a ruleset answer with no bypass list shows neither an empty list nor a full one: UNREAD, where it used to read identical -- RED before UMB4-171', () => {
  const base = '/repos/TheColliery/Demo';
  const spec = settingsSpec('published-code');
  const bare = (rs) => { const { bypass_actors: dropped, ...rest } = rs; return rest; };
  const r = runSettingsWithRoutes({
    [base + '/vulnerability-alerts']: { status: 204 },
    [base + '/rulesets']: { status: 200, json: [{ id: 1 }, { id: 2 }] },
    [base + '/rulesets/1']: { status: 200, json: { id: 1, ...bare(spec.ruleset) } },
    [base + '/rulesets/2']: { status: 200, json: { id: 2, ...bare(spec.tagRuleset) } },
  });
  assert.match(r.stdout, /ruleset \(rules: deletion\+non_fast_forward, empty bypass\): UNREAD \(/, r.stdout);
  assert.match(r.stdout, /tagRuleset \([^\n]*\): UNREAD \(/, r.stdout);
});

// --- dependabot (UMB4-201): a private-working repo that holds an npm manifest carries .github/dependabot.yml with an npm entry; the instrument reports the gap and counts nothing ---

const NPM_ENTRY = 'version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n';

test('dependabotGap: no package.json anywhere is no gap, whatever else the repo holds', () => {
  const root = makeScratch();
  write(path.join(root, 'r', 'README.md'), 'x');
  write(path.join(root, 'r', '.github', 'workflows', 'gate.yml'), WF_WITH);
  assert.equal(dependabotGap(path.join(root, 'r')), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('dependabotGap: a root package.json and no dependabot.yml is a gap that says the file is absent and names the folder', () => {
  const root = makeScratch();
  write(path.join(root, 'r', 'package.json'), '{}');
  const gap = dependabotGap(path.join(root, 'r'));
  assert.match(gap, /\.github\/dependabot\.yml is absent/);
  assert.match(gap, /package\.json stands at "\."/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('dependabotGap: a nested package.json counts, sorted; one under node_modules or .git does not', () => {
  const root = makeScratch();
  write(path.join(root, 'r', 'worker', 'b', 'package.json'), '{}');
  write(path.join(root, 'r', 'api', 'package.json'), '{}');
  write(path.join(root, 'r', 'node_modules', 'x', 'package.json'), '{}');
  write(path.join(root, 'r', '.git', 'x', 'package.json'), '{}');
  assert.match(dependabotGap(path.join(root, 'r')), /package\.json stands at "api", "worker\/b"/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('dependabotGap: only node_modules and .git hold a package.json is no gap', () => {
  const root = makeScratch();
  write(path.join(root, 'r', 'node_modules', 'x', 'package.json'), '{}');
  write(path.join(root, 'r', '.git', 'x', 'package.json'), '{}');
  assert.equal(dependabotGap(path.join(root, 'r')), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('dependabotGap: a dependabot.yml with an npm entry is no gap, in the plain, quoted and CRLF spellings', () => {
  for (const entry of [NPM_ENTRY, NPM_ENTRY.replace('npm', '"npm"'), NPM_ENTRY.replace('npm', "'npm'"), NPM_ENTRY.replace(/\n/g, '\r\n')]) {
    const root = makeScratch();
    write(path.join(root, 'r', 'package.json'), '{}');
    write(path.join(root, 'r', '.github', 'dependabot.yml'), entry);
    assert.equal(dependabotGap(path.join(root, 'r')), null, entry);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dependabotGap: a dependabot.yml that names only github-actions, or npm only in a comment, is a gap that says there is no npm entry', () => {
  for (const text of ['version: 2\nupdates:\n  - package-ecosystem: github-actions\n    directory: /\n', 'version: 2\n# package-ecosystem: npm\nupdates:\n  - package-ecosystem: github-actions\n    directory: /\n', 'version: 2\nupdates:\n  - package-ecosystem: npmx\n    directory: /\n']) {
    const root = makeScratch();
    write(path.join(root, 'r', 'package.json'), '{}');
    write(path.join(root, 'r', '.github', 'dependabot.yml'), text);
    assert.match(dependabotGap(path.join(root, 'r')), /dependabot\.yml names no npm entry/, text);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dependabotGap: a quoted package-ecosystem KEY is the same entry as the plain one (YAML allows quoted keys)', () => {
  for (const entry of [NPM_ENTRY.replace('package-ecosystem', '"package-ecosystem"'), NPM_ENTRY.replace('package-ecosystem', "'package-ecosystem'"), NPM_ENTRY.replace('package-ecosystem: npm', '"package-ecosystem": "npm"')]) {
    const root = makeScratch();
    write(path.join(root, 'r', 'package.json'), '{}');
    write(path.join(root, 'r', '.github', 'dependabot.yml'), entry);
    assert.equal(dependabotGap(path.join(root, 'r')), null, entry);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dependabotGap: an entry in flow style reads as no npm entry (the declared ceiling), and a quoted key of another ecosystem is still no npm entry', () => {
  for (const text of ['version: 2\nupdates: [{ package-ecosystem: npm, directory: / }]\n', 'version: 2\nupdates:\n  - "package-ecosystem": github-actions\n    directory: /\n']) {
    const root = makeScratch();
    write(path.join(root, 'r', 'package.json'), '{}');
    write(path.join(root, 'r', '.github', 'dependabot.yml'), text);
    assert.match(dependabotGap(path.join(root, 'r')), /dependabot\.yml names no npm entry/, text);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dependabotGap: the walk reads six folders down and stops there (the declared ceiling): a manifest at six reads a gap, at seven it reads none', () => {
  const six = makeScratch();
  write(path.join(six, 'r', 'a', 'b', 'c', 'd', 'e', 'f', 'package.json'), '{}');
  assert.match(dependabotGap(path.join(six, 'r')), /package\.json stands at "a\/b\/c\/d\/e\/f"/);
  fs.rmSync(six, { recursive: true, force: true });
  const seven = makeScratch();
  write(path.join(seven, 'r', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'package.json'), '{}');
  assert.equal(dependabotGap(path.join(seven, 'r')), null);
  fs.rmSync(seven, { recursive: true, force: true });
});

test('npmDirsLabel: each folder name is printed as one JSON string, so a CR or LF in a name stays on its own line (CWE-117)', () => {
  const evil = 'x\n  [settings]: identical';
  const label = npmDirsLabel(['.', 'a b', evil, 'cr\rlf']);
  assert.ok(!/[\r\n]/.test(label), JSON.stringify(label));
  assert.equal(label, '".", "a b", "x\\n  [settings]: identical", "cr\\rlf"');
  assert.equal(npmDirsLabel(['api', 'worker/b']), '"api", "worker/b"');
});

test('dependabotGap: a folder whose name holds a newline writes one report line, not two (runs where the volume allows such a name)', (ctx) => {
  const root = makeScratch();
  const name = 'x\n  [settings]: identical';
  try { fs.mkdirSync(path.join(root, 'r', name), { recursive: true }); } catch { fs.rmSync(root, { recursive: true, force: true }); return ctx.skip('this volume refuses a folder name that holds a newline'); }
  write(path.join(root, 'r', name, 'package.json'), '{}');
  const gap = dependabotGap(path.join(root, 'r'));
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(!/[\r\n]/.test(gap), JSON.stringify(gap));
});

function runPrivateWorkingRoom(files) {
  const root = scratchUmbrellaWithRoom();
  const room = path.join(root, 'CoalWorks', 'Demo');
  fs.rmSync(path.join(room, '.github'), { recursive: true, force: true });
  write(path.join(room, '.private-working'), '');
  for (const [rel, text] of Object.entries(files)) write(path.join(room, rel), text);
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs')], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(root, {}) });
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}

test('skeleton-check.mjs prints the [dependabot] line for a private-working room with a package.json and no dependabot.yml, and counts nothing for it', () => {
  const gap = runPrivateWorkingRoom({ 'package.json': '{}' });
  const none = runPrivateWorkingRoom({});
  assert.match(gap.stdout, /^  \[dependabot\] \.github\/dependabot\.yml is absent, and a package\.json stands at "\."/m, gap.stdout + gap.stderr);
  assert.doesNotMatch(none.stdout, /\[dependabot\]/);
  assert.equal(gap.status, none.status, 'a report line: the exit is the same with and without the gap');
});

test('skeleton-check.mjs prints no [dependabot] line for a published-code room that holds a package.json', () => {
  const root = scratchUmbrellaWithRoom();
  write(path.join(root, 'CoalWorks', 'Demo', 'package.json'), '{}');
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs')], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(root, {}) });
  fs.rmSync(root, { recursive: true, force: true });
  assert.doesNotMatch(res.stdout, /\[dependabot\]/, res.stdout);
});

test('skeleton-check.mjs: the conforming shared room exits 0, and one workflow without a concurrency group is the whole reason the run exits 1, counted in the total', () => {
  const root = scratchUmbrellaWithRoom();
  const run = () => spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs')], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(root, {}) });
  const conforming = run();
  assert.equal(conforming.status, 0, conforming.stdout + conforming.stderr);
  assert.equal(conforming.stderr, '');
  write(path.join(root, 'CoalWorks', 'Demo', '.github', 'workflows', 'ci.yml'), 'x');
  const bare = run();
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(bare.status, 1, bare.stdout + bare.stderr);
  assert.match(bare.stderr, /^FAIL: 1 counted -- 0 read or compare error\(s\), 0 LICENSE finding\(s\), 1 workflow\(s\) with no concurrency group, 0 --settings DIFFERS, 0 failed --settings read\(s\)\. /m, bare.stderr);
});

// --- the settings reads and their token: each repository is read with the token of its OWNER (lib/read-token.mjs), GET only, and its first settings line names the token ---
// The stub models a fine-grained token: it reads its own owner only (any other owner's repository answers 404, as a private one does), and GITHUB_TOKEN reads every owner.
function runSettingsWithTokens(origin, env, stubEnv = {}) {
  const root = scratchUmbrellaWithRoom(origin);
  const stub = path.join(root, 'stub.mjs');
  fs.writeFileSync(stub, [
    "import fs from 'node:fs';",
    "const OWNERS = { 'token stub-co': 'thecolliery', 'token stub-kolwen': 'kolwen-ai' };",
    "globalThis.fetch = async (url, init = {}) => {",
    "  const u = new URL(String(url));",
    "  const auth = (init.headers && init.headers.Authorization) || '(none)';",
    "  fs.appendFileSync(process.env.STUB_LOG, auth + '|' + (init.method || 'GET') + '|' + u.pathname + '\\n');",
    "  const owner = u.pathname.split('/')[2].toLowerCase();",
    "  if (auth !== 'token stub-write' && OWNERS[auth] !== owner) return new Response('{}', { status: 404 });",
    "  if (u.pathname.endsWith('/vulnerability-alerts')) return process.env.STUB_ALERTS ? new Response('{}', { status: Number(process.env.STUB_ALERTS) }) : new Response(null, { status: 204 });",
    "  if (u.pathname.endsWith('/rulesets')) return new Response('[]', { status: 200 });",
    "  return new Response(JSON.stringify({ default_branch: 'main' }), { status: 200 });",
    "};",
    "",
  ].join('\n'));
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), '--settings'], {
    encoding: 'utf8', timeout: 60000,
    env: sandboxEnv(root, { GITHUB_READ_TOKEN_THECOLLIERY: '', GITHUB_READ_TOKEN_KOLWEN_AI: '', GITHUB_READ_TOKEN: '', GITHUB_TOKEN: '', NODE_OPTIONS: '--import=' + pathToFileURL(stub).href, STUB_LOG: path.join(root, 'calls.txt'), ...stubEnv, ...env }), // the operator's own tokens never reach the child: each case names the ones it holds
  });
  res.calls = fs.existsSync(path.join(root, 'calls.txt')) ? fs.readFileSync(path.join(root, 'calls.txt'), 'utf8').split('\n').filter(Boolean) : [];
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}
const CO = { GITHUB_READ_TOKEN_THECOLLIERY: 'stub-co' };
const KOLWEN = { GITHUB_READ_TOKEN_KOLWEN_AI: 'stub-kolwen' };
const WRITE = { GITHUB_TOKEN: 'stub-write' };
const ALL_THREE = { ...CO, ...KOLWEN, ...WRITE };
const allWith = (res, token) => res.calls.length > 0 && res.calls.every((c) => c.startsWith(`token ${token}|`));
// every path is first asked with `token`; a path asked again is asked with GITHUB_TOKEN (the second ask of a field the owner's read token leaves out), and nothing else is sent
const firstAsks = (res, token) => {
  const seen = new Set();
  return res.calls.length > 0 && res.calls.every((c) => { const [auth, , p] = c.split('|'); const first = !seen.has(p); seen.add(p); return auth === (first ? `token ${token}` : 'token stub-write'); });
};

test('readTokenFor: the owner picks the row, the owner name is compared case-folded, and an owner with no row reads with GITHUB_TOKEN', () => {
  const env = { GITHUB_READ_TOKEN_THECOLLIERY: 'a', GITHUB_READ_TOKEN_KOLWEN_AI: 'b', GITHUB_TOKEN: 'c', GITHUB_READ_TOKEN: 'old' };
  const names = (owner, e = env) => { const t = readTokenFor(owner, e); return [t.row, t.name, t.value]; };
  assert.deepEqual(names('TheColliery'), ['GITHUB_READ_TOKEN_THECOLLIERY', 'GITHUB_READ_TOKEN_THECOLLIERY', 'a']);
  assert.deepEqual(names('thecolliery'), ['GITHUB_READ_TOKEN_THECOLLIERY', 'GITHUB_READ_TOKEN_THECOLLIERY', 'a']);
  assert.deepEqual(names('Kolwen-AI'), ['GITHUB_READ_TOKEN_KOLWEN_AI', 'GITHUB_READ_TOKEN_KOLWEN_AI', 'b']);
  assert.deepEqual(names('KOLWEN-ai'), ['GITHUB_READ_TOKEN_KOLWEN_AI', 'GITHUB_READ_TOKEN_KOLWEN_AI', 'b']);
  for (const owner of ['HetCreep', 'hetcreep', 'SomeoneElse', '', undefined, 'constructor', '__proto__']) assert.deepEqual(names(owner), ['GITHUB_TOKEN', 'GITHUB_TOKEN', 'c'], String(owner));
  // an unset row name falls to GITHUB_TOKEN by name; the retired bare name is no row and no fall
  assert.deepEqual(names('TheColliery', { GITHUB_TOKEN: 'c' }), ['GITHUB_READ_TOKEN_THECOLLIERY', 'GITHUB_TOKEN', 'c']);
  assert.deepEqual(names('Kolwen-AI', { GITHUB_READ_TOKEN_THECOLLIERY: 'a', GITHUB_TOKEN: 'c' }), ['GITHUB_READ_TOKEN_KOLWEN_AI', 'GITHUB_TOKEN', 'c']);
  assert.deepEqual(names('TheColliery', { GITHUB_READ_TOKEN: 'old' }), ['GITHUB_READ_TOKEN_THECOLLIERY', '', '']);
  assert.deepEqual(readTokenFor('Kolwen-AI', {}).names, ['GITHUB_READ_TOKEN_KOLWEN_AI', 'GITHUB_TOKEN']);
  assert.deepEqual(readTokenFor('HetCreep', {}).names, ['GITHUB_TOKEN']);
});

test('skeleton-check.mjs --settings: each owner is read with its own row\'s token when all three are set, and the line names it', () => {
  for (const [origin, token, name] of [
    ['TheColliery/Demo', 'stub-co', 'GITHUB_READ_TOKEN_THECOLLIERY'],
    ['Kolwen-AI/Demo', 'stub-kolwen', 'GITHUB_READ_TOKEN_KOLWEN_AI'],
    ['HetCreep/Demo', 'stub-write', 'GITHUB_TOKEN'],
    ['SomeoneElse/Demo', 'stub-write', 'GITHUB_TOKEN'],
  ]) {
    const res = runSettingsWithTokens(origin, ALL_THREE);
    assert.ok(firstAsks(res, token), `${origin}: ${res.calls.join('\n')}`);
    assert.match(res.stdout, new RegExp(`^    \\[settings\\] token: ${name}, GET only$`, 'm'), res.stdout + res.stderr);
    assert.doesNotMatch(res.stdout, /\[settings\]: (FAIL|SKIP)/, `${origin}: ${res.stdout}`);
    assert.ok(res.calls.every((c) => c.split('|')[1] === 'GET'), 'every call is a GET');
  }
});

test('skeleton-check.mjs --settings: the owner name is compared case-folded (a lower-case Kolwen-AI origin reads with the Kolwen-AI row)', () => {
  const res = runSettingsWithTokens('kolwen-ai/Demo', ALL_THREE);
  assert.ok(firstAsks(res, 'stub-kolwen'), res.calls.join('\n'));
  assert.match(res.stdout, /token: GITHUB_READ_TOKEN_KOLWEN_AI, GET only/, res.stdout + res.stderr);
});

test('skeleton-check.mjs --settings: another owner\'s read token never reads a repository, so a Kolwen-AI repo with only the TheColliery token SKIPs and sends nothing', () => {
  const res = runSettingsWithTokens('Kolwen-AI/Demo', CO);
  assert.match(res.stdout, /\[settings\]: SKIP \(neither GITHUB_READ_TOKEN_KOLWEN_AI nor GITHUB_TOKEN is set in the environment\)/, res.stdout + res.stderr);
  assert.deepEqual(res.calls, []);
  const co = runSettingsWithTokens('TheColliery/Demo', KOLWEN);
  assert.match(co.stdout, /\[settings\]: SKIP \(neither GITHUB_READ_TOKEN_THECOLLIERY nor GITHUB_TOKEN is set in the environment\)/, co.stdout + co.stderr);
  assert.deepEqual(co.calls, []);
});

test('skeleton-check.mjs --settings: a HetCreep repo is read with GITHUB_TOKEN from the first call, with no read token tried first and nothing sent without it', () => {
  const res = runSettingsWithTokens('HetCreep/Demo', ALL_THREE);
  assert.equal(res.calls[0].split('|')[0], 'token stub-write', 'the first call already carries GITHUB_TOKEN');
  assert.ok(!res.calls.some((c) => /stub-(co|kolwen)/.test(c)), res.calls.join('\n'));
  const readOnly = runSettingsWithTokens('HetCreep/Demo', { ...CO, ...KOLWEN });
  assert.match(readOnly.stdout, /\[settings\]: SKIP \(GITHUB_TOKEN is not set in the environment\)/, readOnly.stdout + readOnly.stderr);
  assert.deepEqual(readOnly.calls, [], 'a read token of another owner is never sent to the personal account');
});

test('skeleton-check.mjs --settings: no status code asks a read again with another token (a 403 or a 404 is one FAIL, each path requested once)', () => {
  const alerts = runSettingsWithTokens('HetCreep/Demo', ALL_THREE, { STUB_ALERTS: '403' });
  assert.match(alerts.stdout, /\[settings\]: FAIL \(GET \/repos\/HetCreep\/Demo\/vulnerability-alerts -> HTTP 403/, alerts.stdout + alerts.stderr);
  assert.ok(allWith(alerts, 'stub-write'), alerts.calls.join('\n'));
  const paths = alerts.calls.map((c) => c.split('|')[2]);
  assert.equal(new Set(paths).size, paths.length, 'no path is requested twice: ' + paths.join(' '));
  // the owner's token answers 404 (the stub gives a token of the wrong owner no repository): the owner's row is the only token tried
  const gone = runSettingsWithTokens('TheColliery/Demo', { GITHUB_READ_TOKEN_THECOLLIERY: 'stub-kolwen', ...WRITE });
  assert.match(gone.stdout, /\[settings\]: FAIL \(GET \/repos\/TheColliery\/Demo -> HTTP 404\)/, gone.stdout + gone.stderr);
  assert.deepEqual(gone.calls, ['token stub-kolwen|GET|/repos/TheColliery/Demo'], 'one call, one token, GITHUB_TOKEN never asked');
});

test('skeleton-check.mjs --settings: with only GITHUB_TOKEN every owner reads with it, and the line says the owner\'s read-token name is not set', () => {
  for (const [origin, row] of [['TheColliery/Demo', 'GITHUB_READ_TOKEN_THECOLLIERY'], ['Kolwen-AI/Demo', 'GITHUB_READ_TOKEN_KOLWEN_AI']]) {
    const res = runSettingsWithTokens(origin, WRITE);
    assert.ok(allWith(res, 'stub-write'), `${origin}: ${res.calls.join('\n')}`);
    assert.match(res.stdout, new RegExp(`token: GITHUB_TOKEN \\(${row} is not set\\), GET only`), res.stdout + res.stderr);
    assert.match(res.stdout, /vulnerabilityAlerts: identical \(enabled\)/);
    assert.doesNotMatch(res.stdout, /\[settings\]: (FAIL|SKIP)/, res.stdout);
  }
});

test('skeleton-check.mjs --settings: the retired bare name GITHUB_READ_TOKEN alone is no token, so the settings SKIP and no call is made', () => {
  const res = runSettingsWithTokens('TheColliery/Demo', { GITHUB_READ_TOKEN: 'old-name-value' });
  assert.match(res.stdout, /\[settings\]: SKIP \(neither GITHUB_READ_TOKEN_THECOLLIERY nor GITHUB_TOKEN is set in the environment\)/, res.stdout + res.stderr);
  assert.deepEqual(res.calls, []);
  const withWrite = runSettingsWithTokens('TheColliery/Demo', { GITHUB_READ_TOKEN: 'old-name-value', ...WRITE });
  assert.ok(allWith(withWrite, 'stub-write'), 'beside GITHUB_TOKEN the old name is still never a token: ' + withWrite.calls.join('\n'));
});

// --- the second ask: a field the owner's read token leaves out is asked again with GITHUB_TOKEN, GET only, and the line names the token that answered ---
// A stub keyed by token and path: STUB_MAP is { "token <value>": { "<pathname>": body | { status } } }; an unlisted path answers 404, /vulnerability-alerts 204 and a ruleset list [].
function runSettingsAsk(origin, env, map) {
  const root = scratchUmbrellaWithRoom(origin);
  const stub = path.join(root, 'stub.mjs');
  fs.writeFileSync(stub, [
    "import fs from 'node:fs';",
    "const MAP = JSON.parse(process.env.STUB_MAP);",
    "globalThis.fetch = async (url, init = {}) => {",
    "  const u = new URL(String(url));",
    "  const auth = (init.headers && init.headers.Authorization) || '(none)';",
    "  fs.appendFileSync(process.env.STUB_LOG, auth + '|' + (init.method || 'GET') + '|' + u.pathname + '\\n');",
    "  const hit = (MAP[auth] || {})[u.pathname];",
    "  if (hit && hit.status) return new Response('{}', { status: hit.status });",
    "  if (hit) return new Response(JSON.stringify(hit), { status: 200 });",
    "  if (u.pathname.endsWith('/vulnerability-alerts')) return new Response(null, { status: 204 });",
    "  if (u.pathname.endsWith('/rulesets')) return new Response('[]', { status: 200 });",
    "  return new Response('{}', { status: 404 });",
    "};",
    "",
  ].join('\n'));
  const res = spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), '--settings'], {
    encoding: 'utf8', timeout: 60000,
    env: sandboxEnv(root, { GITHUB_READ_TOKEN_THECOLLIERY: '', GITHUB_READ_TOKEN_KOLWEN_AI: '', GITHUB_READ_TOKEN: '', GITHUB_TOKEN: '', NODE_OPTIONS: '--import=' + pathToFileURL(stub).href, STUB_LOG: path.join(root, 'calls.txt'), STUB_MAP: JSON.stringify(map), ...env }),
  });
  res.calls = fs.existsSync(path.join(root, 'calls.txt')) ? fs.readFileSync(path.join(root, 'calls.txt'), 'utf8').split('\n').filter(Boolean) : [];
  fs.rmSync(root, { recursive: true, force: true });
  return res;
}
const PUBLISHED = JSON.parse(fs.readFileSync(path.join(path.dirname(SKELETON_SCRIPT), '..', 'templates', 'repo-settings.published-code.json'), 'utf8'));
const REPO = '/repos/TheColliery/Demo';
const WORKFLOW = { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false };
const SECURE = { security_and_analysis: { secret_scanning: { status: 'enabled' } } };
const OTHERS = { [`${REPO}/actions/permissions/workflow`]: WORKFLOW, [`${REPO}/private-vulnerability-reporting`]: { enabled: true } };
// the owner's read token answers without these fields (the merge methods and the update-branch switch of a repository, as an admin sees them)
const GATE_FIELDS = ['allow_merge_commit', 'allow_rebase_merge', 'allow_update_branch'];
const withoutKeys = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const NAMED = { GITHUB_READ_TOKEN_THECOLLIERY: 'stub-co', GITHUB_TOKEN: 'stub-write' };
const callsOf = (res, token, p) => res.calls.filter((c) => c.startsWith(`token ${token}|`) && c.endsWith(`|${p}`));
const SUMMARY = /^--settings: (\d+) DIFFERS, (\d+) failed read\(s\), (\d+) UNREAD/m;

test('skeleton-check.mjs --settings: a field the owner\'s read token leaves out is read again with GITHUB_TOKEN, GET only, and the line names the token that answered', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: withoutKeys(PUBLISHED.repoPatch, ['allow_squash_merge']), [`${REPO}/actions/permissions/workflow`]: WORKFLOW, [`${REPO}/private-vulnerability-reporting`]: { enabled: true } },
    'token stub-write': { [REPO]: { ...PUBLISHED.repoPatch, ...SECURE } },
  });
  assert.match(res.stdout, /^    repoPatch\.allow_squash_merge: identical \[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\]$/m, res.stdout + res.stderr);
  assert.match(res.stdout, /^    repoPatch\.has_issues: identical$/m, 'a field the first token answered carries no token name');
  assert.match(res.stdout, /^    secretScanning: identical \[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\]$/m, res.stdout);
  assert.match(res.stdout, /^    \[settings\] token: GITHUB_READ_TOKEN_THECOLLIERY, GET only$/m, 'the first line still names the owner\'s token');
  assert.equal(callsOf(res, 'stub-co', REPO).length, 1, res.calls.join('\n'));
  assert.equal(callsOf(res, 'stub-write', REPO).length, 1, 'the second ask is one more read of the same path');
  assert.ok(res.calls.every((c) => c.split('|')[1] === 'GET'), 'every call is a GET');
  assert.ok(res.calls.every((c) => c.startsWith('token stub-co|') || c.startsWith('token stub-write|')), res.calls.join('\n'));
});

test('skeleton-check.mjs --settings: nothing is asked twice when the owner\'s read token answers every wanted field', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: { ...PUBLISHED.repoPatch, ...SECURE }, [`${REPO}/actions/permissions/workflow`]: WORKFLOW, [`${REPO}/private-vulnerability-reporting`]: { enabled: true } },
  });
  assert.doesNotMatch(res.stdout, /answered by GITHUB_TOKEN|^    .*: UNREAD/m, res.stdout + res.stderr);
  assert.equal(res.calls.filter((c) => c.startsWith('token stub-write|')).length, 0, res.calls.join('\n'));
});

test('skeleton-check.mjs --settings: a field neither token returns is still UNREAD, and the line says both were asked', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: withoutKeys(PUBLISHED.repoPatch, ['allow_auto_merge']), ...OTHERS },
    'token stub-write': { [REPO]: withoutKeys(PUBLISHED.repoPatch, ['allow_auto_merge']) },
  });
  assert.match(res.stdout, /^    repoPatch\.allow_auto_merge: UNREAD \(the answer omits the field, from GITHUB_READ_TOKEN_THECOLLIERY and from GITHUB_TOKEN: it omits the field too; want true\)$/m, res.stdout + res.stderr);
  const [, , failed, unread] = SUMMARY.exec(res.stdout).map(Number);
  assert.ok(unread >= 1 && failed === 0, res.stdout);
});

test('skeleton-check.mjs --settings: the three merge-method fields of a gate repository the read token hides are counted DIFFERS, never hidden as UNREAD', () => {
  const live = { ...PUBLISHED.repoPatch, allow_merge_commit: true, allow_rebase_merge: true, allow_update_branch: false };
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: withoutKeys(PUBLISHED.repoPatch, GATE_FIELDS) },
    'token stub-write': { [REPO]: live },
  });
  for (const [key, want, got] of [['allow_merge_commit', false, true], ['allow_rebase_merge', false, true], ['allow_update_branch', true, false]]) {
    assert.match(res.stdout, new RegExp(`^    repoPatch\\.${key}: DIFFERS \\(want ${want}, live ${got}\\) \\[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\\]$`, 'm'), res.stdout + res.stderr);
  }
  assert.doesNotMatch(res.stdout, /repoPatch\.allow_(merge_commit|rebase_merge|update_branch): UNREAD/, res.stdout);
  assert.ok(Number(SUMMARY.exec(res.stdout)[1]) >= 3, res.stdout);
});

test('skeleton-check.mjs --settings: with no GITHUB_TOKEN set, or when GITHUB_TOKEN is the token itself, nothing is asked twice', () => {
  const map = { 'token stub-co': { [REPO]: withoutKeys(PUBLISHED.repoPatch, GATE_FIELDS) }, 'token stub-write': { '/repos/HetCreep/Demo': withoutKeys(PUBLISHED.repoPatch, GATE_FIELDS) } };
  const none = runSettingsAsk('TheColliery/Demo', { GITHUB_READ_TOKEN_THECOLLIERY: 'stub-co' }, map);
  assert.match(none.stdout, /^    repoPatch\.allow_merge_commit: UNREAD \(the answer omits the field; want false\)$/m, none.stdout + none.stderr);
  assert.ok(none.calls.every((c) => c.startsWith('token stub-co|')), none.calls.join('\n'));
  const own = runSettingsAsk('HetCreep/Demo', NAMED, map);
  assert.match(own.stdout, /^    repoPatch\.allow_merge_commit: UNREAD \(the answer omits the field; want false\)$/m, own.stdout + own.stderr);
  assert.equal(callsOf(own, 'stub-write', '/repos/HetCreep/Demo').length, 1, 'GITHUB_TOKEN is read once, not asked again with itself');
});

test('skeleton-check.mjs --settings: a second ask GITHUB_TOKEN is refused is a failed read; the field stays UNREAD and the line says why', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: withoutKeys(PUBLISHED.repoPatch, GATE_FIELDS), ...OTHERS },
    'token stub-write': { [REPO]: { status: 403 } },
  });
  assert.match(res.stdout, /^    repoPatch\.allow_merge_commit: UNREAD \(the answer omits the field, from GITHUB_READ_TOKEN_THECOLLIERY and from GITHUB_TOKEN: GET \/repos\/TheColliery\/Demo -> HTTP 403; want false\)$/m, res.stdout + res.stderr);
  assert.equal(Number(SUMMARY.exec(res.stdout)[2]), 1, res.stdout);
  assert.match(res.stdout, /\[settings\]: FAIL \(the second ask with GITHUB_TOKEN: GET \/repos\/TheColliery\/Demo -> HTTP 403\)/);
  assert.equal(res.status, 1, res.stdout + res.stderr);
});

test('skeleton-check.mjs --settings: the private-vulnerability-reporting answer and the workflow-token answer are asked again too, and so are ruleset details that list no bypass', () => {
  const rs = { id: 7, name: 'main-guard', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: PUBLISHED.ruleset.rules };
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { [REPO]: { ...PUBLISHED.repoPatch, ...SECURE }, [`${REPO}/private-vulnerability-reporting`]: {}, [`${REPO}/actions/permissions/workflow`]: { default_workflow_permissions: 'read' }, [`${REPO}/rulesets`]: [{ id: 7 }], [`${REPO}/rulesets/7`]: rs },
    'token stub-write': { [`${REPO}/private-vulnerability-reporting`]: { enabled: true }, [`${REPO}/actions/permissions/workflow`]: WORKFLOW, [`${REPO}/rulesets`]: [{ id: 7 }], [`${REPO}/rulesets/7`]: { ...rs, bypass_actors: [] } },
  });
  assert.match(res.stdout, /^    privateVulnerabilityReporting: identical \(enabled\) \[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\]$/m, res.stdout + res.stderr);
  assert.match(res.stdout, /^    actionsWorkflowToken\.can_approve_pull_request_reviews: identical \[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\]$/m, res.stdout);
  assert.match(res.stdout, /^    \[settings\] rulesets: 1 of 1 ruleset\(s\) came back from GITHUB_READ_TOKEN_THECOLLIERY with no bypass list; asked again with GITHUB_TOKEN: it answered 1; 0 stay unread$/m, res.stdout);
  assert.doesNotMatch(res.stdout, /ruleset \(rules: .*UNREAD/, 'the ruleset verdict is judged on the bypass list GITHUB_TOKEN returned');
  assert.ok(res.calls.every((c) => c.split('|')[1] === 'GET'), 'every call is a GET');
});

// --- the ruleset re-ask fills the bypass lists BY RULESET ID: a list the owner's token answered is kept, a ruleset only GITHUB_TOKEN lists is kept, and the line says what happened ---
const DEF = { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } };
const ADMIN = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }];
const MG = { id: 7, name: 'main-guard', target: 'branch', enforcement: 'active', conditions: DEF, rules: PUBLISHED.ruleset.rules };
const TAGRS = { id: 8, name: 'tag-immutable', target: 'tag', enforcement: 'active', conditions: PUBLISHED.tagRuleset.conditions, rules: PUBLISHED.tagRuleset.rules };
const GATERS = { id: 9, name: 'dependabot-auto-merge-gate', target: 'branch', enforcement: 'active', conditions: DEF, rules: [{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'all-green', integration_id: 15368 }] } }] };
const LEFTOVER = { id: 10, name: 'Code Quality Copilot review for default branch', target: 'branch', enforcement: 'disabled', conditions: DEF, rules: [{ type: 'copilot_code_review' }], bypass_actors: [] };
const listed = (rs, list) => (list === undefined ? rs : { ...rs, bypass_actors: list });
// the answer of one token about the rulesets: the list, and each detail
const rulesetsOf = (sets) => ({ [`${REPO}/rulesets`]: sets.map((rs) => ({ id: rs.id })), ...Object.fromEntries(sets.map((rs) => [`${REPO}/rulesets/${rs.id}`, rs])) });
const REPO_OK = { [REPO]: { default_branch: 'main', ...PUBLISHED.repoPatch, ...SECURE }, ...OTHERS };
const askRulesets = (read, wide) => runSettingsAsk('TheColliery/Demo', NAMED, { 'token stub-co': { ...REPO_OK, ...rulesetsOf(read) }, 'token stub-write': wide });
const counts = (res) => { const m = SUMMARY.exec(res.stdout); return { differs: Number(m[1]), failed: Number(m[2]), unread: Number(m[3]) }; };
const RULESET_LINE = /^    \[settings\] rulesets: .*$/m;

test('skeleton-check.mjs --settings: each token omits a different ruleset\'s bypass list, and the list the owner\'s token answered is kept (a wrong gate list stays DIFFERS)', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, [])], rulesetsOf([listed(MG, []), listed(TAGRS), listed(GATERS)]));
  assert.match(res.stdout, /^    \[settings\] rulesets: 1 of 3 ruleset\(s\) came back from GITHUB_READ_TOKEN_THECOLLIERY with no bypass list; asked again with GITHUB_TOKEN: it answered 1; 0 stay unread$/m, res.stdout + res.stderr);
  assert.match(res.stdout, /dependabot-auto-merge-gate" bypass_actors: DIFFERS/, res.stdout);
  assert.deepEqual(counts(res), { differs: 1, failed: 0, unread: 0 }, res.stdout);
});

test('skeleton-check.mjs --settings: the mirror: a main-guard bypass the owner\'s token answered stays DIFFERS when GITHUB_TOKEN omits it and fills the tag ruleset\'s list', () => {
  const res = askRulesets([listed(MG, ADMIN), listed(TAGRS), listed(GATERS, ADMIN)], rulesetsOf([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /its bypass list is not empty/, res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 1, failed: 0, unread: 0 }, res.stdout);
  assert.match(res.stdout, /1 of 3 ruleset\(s\) came back .*it answered 1; 0 stay unread$/m, res.stdout);
});

test('skeleton-check.mjs --settings: a second answer that lists FEWER rulesets takes none away from the first', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, [])]));
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 0 }, res.stdout + res.stderr);
  assert.match(res.stdout, /asked again with GITHUB_TOKEN: it answered 1; 0 stay unread$/m, res.stdout);
});

test('skeleton-check.mjs --settings: a second answer that lists one MORE ruleset keeps it, and the line counts it', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN), LEFTOVER]));
  assert.match(res.stdout, /leftoverRuleset "Code Quality Copilot review for default branch" \(id 10\): DIFFERS/, res.stdout + res.stderr);
  assert.match(res.stdout, /^    \[settings\] rulesets: 1 of 3 ruleset\(s\) came back from GITHUB_READ_TOKEN_THECOLLIERY with no bypass list; asked again with GITHUB_TOKEN: it answered 1 and lists 1 more ruleset\(s\); 0 stay unread$/m, res.stdout);
  assert.deepEqual(counts(res), { differs: 1, failed: 0, unread: 0 }, res.stdout);
});

test('skeleton-check.mjs --settings: an EMPTY second list leaves every list unread and says so; it replaces nothing and no ruleset reads missing', () => {
  const res = askRulesets([listed(MG), listed(TAGRS), listed(GATERS)], {});
  assert.match(res.stdout, /^    \[settings\] rulesets: 3 of 3 ruleset\(s\) came back from GITHUB_READ_TOKEN_THECOLLIERY with no bypass list; asked again with GITHUB_TOKEN: it answered 0; 3 stay unread \(GITHUB_TOKEN lists no ruleset\)$/m, res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 3 }, res.stdout);
  assert.doesNotMatch(res.stdout, /no active .* ruleset/, 'no ruleset reads missing');
});

test('skeleton-check.mjs --settings: a second ruleset list that GITHUB_TOKEN is refused leaves the lists unread, names the status, and is a failed read', () => {
  const res = askRulesets([listed(MG), listed(TAGRS), listed(GATERS)], { [`${REPO}/rulesets`]: { status: 403 } });
  assert.match(res.stdout, /3 stay unread \(GET \/repos\/TheColliery\/Demo\/rulesets -> HTTP 403\)$/m, res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 0, failed: 1, unread: 3 }, res.stdout);
});

test('skeleton-check.mjs --settings: no ruleset line and no second ruleset read when the owner\'s token lists every bypass', () => {
  const res = askRulesets([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN)], {});
  assert.doesNotMatch(res.stdout, RULESET_LINE, res.stdout);
  assert.equal(res.calls.filter((c) => c.startsWith('token stub-write|') && c.includes('/rulesets')).length, 0, res.calls.join('\n'));
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 0 }, res.stdout);
});

// --- secretScanning is wanted by its nested field: a read token that answers security_and_analysis without it is asked again, and the UNREAD line is true when it is asked ---
test('skeleton-check.mjs --settings: security_and_analysis answered without secret_scanning is asked again for the nested field, with no other field missing', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { ...REPO_OK, [REPO]: { default_branch: 'main', ...PUBLISHED.repoPatch, security_and_analysis: {} } },
    'token stub-write': { [REPO]: { ...PUBLISHED.repoPatch, ...SECURE } },
  });
  assert.match(res.stdout, /^    secretScanning: identical \[answered by GITHUB_TOKEN; GITHUB_READ_TOKEN_THECOLLIERY left the field out\]$/m, res.stdout + res.stderr);
  assert.equal(callsOf(res, 'stub-write', REPO).length, 1, 'the nested field alone is a reason to ask again');
});

test('skeleton-check.mjs --settings: the nested secret-scanning field neither token returns reads UNREAD, and the line says both were asked', () => {
  const both = { [REPO]: { default_branch: 'main', ...PUBLISHED.repoPatch, security_and_analysis: {} } };
  const res = runSettingsAsk('TheColliery/Demo', NAMED, { 'token stub-co': { ...REPO_OK, ...both }, 'token stub-write': both });
  assert.match(res.stdout, /^    secretScanning: UNREAD \(the answer omits security_and_analysis\.secret_scanning, from GITHUB_READ_TOKEN_THECOLLIERY and from GITHUB_TOKEN: it omits the field too; want enabled\)$/m, res.stdout + res.stderr);
});

test('skeleton-check.mjs --settings: a nested field the owner\'s token answered, with another field missing, says nothing about the nested one being asked', () => {
  const res = runSettingsAsk('TheColliery/Demo', NAMED, {
    'token stub-co': { ...REPO_OK, [REPO]: { default_branch: 'main', ...withoutKeys(PUBLISHED.repoPatch, ['allow_squash_merge']), ...SECURE } },
    'token stub-write': { [REPO]: { ...PUBLISHED.repoPatch, security_and_analysis: { secret_scanning: { status: 'disabled' } } } },
  });
  assert.match(res.stdout, /^    secretScanning: identical$/m, 'the first token\'s answer wins and carries no tag: ' + res.stdout + res.stderr);
  assert.match(res.stdout, /^    repoPatch\.allow_squash_merge: identical \[answered by GITHUB_TOKEN/m, res.stdout);
});

test('skeleton-check.mjs --settings: a ruleset both tokens answer keeps the OWNER\'S token list, not GITHUB_TOKEN\'s', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, [])], rulesetsOf([listed(MG, []), listed(TAGRS, ADMIN), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /dependabot-auto-merge-gate" bypass_actors: DIFFERS/, 'the gate list the owner\'s token answered ([]) is kept, so it still differs from the canon: ' + res.stdout + res.stderr);
  assert.match(res.stdout, /1 of 3 ruleset\(s\) came back .*it answered 1; 0 stay unread$/m, res.stdout);
  assert.deepEqual(counts(res), { differs: 1, failed: 0, unread: 0 }, res.stdout);
});

// --- a ruleset whose two reads describe two revisions is a FAILED READ at every consumer (the guard, the tag ruleset, the gate's bypass and its check source): the fields a verdict depends on (name, target,
// enforcement, conditions, rules) must agree between the two reads, or the run says so, counts one failed read per ruleset, judges no ruleset and exits 1 ---
const askOne = (first, second) => askRulesets([listed(first), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(second, []), listed(TAGRS, []), listed(GATERS, ADMIN)]));
const NO_VERDICT = /^    (?:ruleset \(rules:|tagRuleset|leftoverRuleset|ruleset (?:"[^"]*" )?(?:bypass|check source|gate)|.*bypass_actors:)/m;
const failedRead = (res, name, id, fields) => {
  assert.match(res.stdout, new RegExp(`^    ruleset "${name}" \\(id ${id}\\): FAIL \\(the two reads disagree on ${fields}: run again\\)$`, 'm'), res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 0, failed: 1, unread: 0 }, res.stdout);
  assert.equal(res.status, 1, 'the run exits 1: ' + res.stderr);
  assert.match(res.stderr, /, 0 workflow\(s\) with no concurrency group, 0 --settings DIFFERS, 1 failed --settings read\(s\)\. /, 'the exit is the failed read\'s own, not the room\'s: ' + res.stderr);
  assert.doesNotMatch(res.stdout, NO_VERDICT, 'no consumer prints a verdict of a ruleset read twice that disagrees with itself: ' + res.stdout);
  assert.match(res.stdout, /^    rulesets: not judged this run \(a ruleset read twice describes two revisions\)$/m, 'the line that says why no ruleset line follows: ' + res.stdout);
};

test('skeleton-check.mjs --settings: two reads that disagree on a ruleset\'s RULES are a failed read, never identical and never unread', () => {
  const res = askOne(MG, { ...MG, rules: [...MG.rules, { type: 'deletion' }] });
  assert.match(res.stdout, /^    \[settings\] rulesets: 1 of 3 ruleset\(s\) came back from GITHUB_READ_TOKEN_THECOLLIERY with no bypass list; asked again with GITHUB_TOKEN: it answered 0; 1 disagree between the two reads; 0 stay unread$/m, res.stdout + res.stderr);
  failedRead(res, 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: two reads that disagree on a ruleset\'s ENFORCEMENT are a failed read', () => {
  failedRead(askOne(MG, { ...MG, enforcement: 'disabled' }), 'main-guard', 7, 'enforcement');
});

test('skeleton-check.mjs --settings: two reads that disagree on a ruleset\'s CONDITIONS, TARGET or NAME are a failed read, naming the field', () => {
  failedRead(askOne(MG, { ...MG, conditions: { ref_name: { include: ['refs/heads/other'], exclude: [] } } }), 'main-guard', 7, 'conditions');
  failedRead(askOne(MG, { ...MG, target: 'tag' }), 'main-guard', 7, 'target');
  failedRead(askOne(MG, { ...MG, name: 'renamed-guard' }), 'main-guard', 7, 'name');
});

test('skeleton-check.mjs --settings: two reads that AGREE still merge (the second answer\'s key order and an empty list change nothing)', () => {
  const reordered = { rules: MG.rules, conditions: { ref_name: { exclude: [], include: ['~DEFAULT_BRANCH'] } }, enforcement: 'active', target: 'branch', name: 'main-guard', id: 7 };
  const res = askOne(MG, reordered);
  assert.match(res.stdout, /it answered 1; 0 stay unread$/m, res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 0 }, res.stdout);
});

// the umbrella auditor's rows, each a ruleset the two tokens describe differently where the old reading judged the kept read alone
test('skeleton-check.mjs --settings: D2, the read token shows rules [] and no list, GITHUB_TOKEN shows the spec\'s rules and an empty list: a failed read, no "no ruleset covers" line', () => {
  failedRead(askOne({ ...MG, rules: [] }, MG), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: D2a, the same with an admin in GITHUB_TOKEN\'s list: a failed read, not a DIFFERS, not exit 0', () => {
  failedRead(askRulesets([listed({ ...MG, rules: [] }), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, ADMIN), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: D2e, the read token shows the ruleset disabled and GITHUB_TOKEN active: a failed read', () => {
  failedRead(askOne({ ...MG, enforcement: 'disabled' }, MG), 'main-guard', 7, 'enforcement');
});

test('skeleton-check.mjs --settings: D2c, the read token shows another ref and GITHUB_TOKEN the default branch: a failed read', () => {
  failedRead(askOne({ ...MG, conditions: { ref_name: { include: ['refs/heads/other'], exclude: [] } } }, MG), 'main-guard', 7, 'conditions');
});

test('skeleton-check.mjs --settings: D2t, the TAG ruleset: the read token shows rules [] and no list, GITHUB_TOKEN the tag rules: a failed read, the tag line is not printed', () => {
  failedRead(askRulesets([listed(MG, []), listed({ ...TAGRS, rules: [] }), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'tag-immutable', 8, 'rules');
});

test('skeleton-check.mjs --settings: D2g, the GATE: the read token shows rules [] and no list, GITHUB_TOKEN the gate with its admin: a failed read, no gate verdict', () => {
  failedRead(askRulesets([listed(MG, []), listed(TAGRS, []), listed({ ...GATERS, rules: [] })], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'dependabot-auto-merge-gate', 9, 'rules');
});

test('skeleton-check.mjs --settings: D2g2, the read token shows the gate\'s rules and no list, GITHUB_TOKEN shows rules [] with an admin: a failed read, no positive check-source line', () => {
  const res = askRulesets([listed(MG, []), listed(TAGRS, []), listed(GATERS)], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed({ ...GATERS, rules: [] }, ADMIN)]));
  failedRead(res, 'dependabot-auto-merge-gate', 9, 'rules');
  assert.doesNotMatch(res.stdout, /check source: identical|identical:source/i, res.stdout);
});

test('skeleton-check.mjs --settings: D1b, the read token carries the spec\'s rules and no list, GITHUB_TOKEN one more rule and an admin: a failed read, not unread and not exit 0', () => {
  failedRead(askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed({ ...MG, rules: [...MG.rules, { type: 'deletion' }] }, ADMIN), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: D5, both reads omit the list and their rules differ: a failed read (the reads describe two revisions), not "omits their lists too"', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed({ ...MG, rules: [...MG.rules, { type: 'deletion' }] }), listed(TAGRS, []), listed(GATERS, ADMIN)]));
  failedRead(res, 'main-guard', 7, 'rules');
  assert.doesNotMatch(res.stdout, /omits their lists too/, res.stdout);
});

test('skeleton-check.mjs --settings: two rulesets that disagree are two failed reads, and every other ruleset is not judged either', () => {
  const res = askRulesets([listed(MG), listed(TAGRS), listed(GATERS, ADMIN)], rulesetsOf([listed({ ...MG, rules: [] }, []), listed({ ...TAGRS, enforcement: 'disabled' }, []), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /^    ruleset "main-guard" \(id 7\): FAIL \(the two reads disagree on rules: run again\)$/m, res.stdout);
  assert.match(res.stdout, /^    ruleset "tag-immutable" \(id 8\): FAIL \(the two reads disagree on enforcement: run again\)$/m, res.stdout);
  assert.deepEqual(counts(res), { differs: 0, failed: 2, unread: 0 }, res.stdout);
  assert.equal(res.status, 1, res.stderr);
  assert.doesNotMatch(res.stdout, NO_VERDICT, res.stdout);
});

// --- the bracket on the unread line says what happened to each unread ruleset ---
test('skeleton-check.mjs --settings: a ruleset GITHUB_TOKEN does not list at all is named as not listed, not as one whose list it omits', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(TAGRS, []), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /1 stay unread \(GITHUB_TOKEN does not list 1\)$/m, res.stdout + res.stderr);
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 1 }, res.stdout);
});

test('skeleton-check.mjs --settings: the same rules under ANOTHER id is a ruleset not listed, plus one more it lists', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed({ ...MG, id: 70 }, []), listed(TAGRS, []), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /it answered 0 and lists 1 more ruleset\(s\); 1 stay unread \(GITHUB_TOKEN does not list 1\)$/m, res.stdout + res.stderr);
  assert.equal(counts(res).unread, 0, 'the copy under id 70 carries the rules and an empty list, so the verdict is read from it: ' + res.stdout);
});

test('skeleton-check.mjs --settings: a ruleset GITHUB_TOKEN lists with no bypass list, one it does not list, and one it disagrees on: the first two are named in the bracket, the third is a failed read', () => {
  const res = askRulesets([listed(MG), listed(TAGRS), listed(GATERS)], rulesetsOf([listed(MG), listed({ ...TAGRS, enforcement: 'disabled' }, [])]));
  assert.match(res.stdout, /asked again with GITHUB_TOKEN: it answered 0; 1 disagree between the two reads; 2 stay unread \(GITHUB_TOKEN does not list 1; GITHUB_TOKEN omits the list of 1\)$/m, res.stdout + res.stderr);
  failedRead(res, 'tag-immutable', 8, 'enforcement');
});

// --- the compare also runs for a ruleset whose list the owner's read already HOLDS: a second read is in hand whenever any other ruleset lacks its list, it lists this one under the same id, and the two
// must agree like any other pair (a verdict printed from the owner's read alone would contradict the second read of the same run) ---
const ANYSRC = { ...GATERS, rules: [{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'all-green' }] } }] };
const TAG_OMITTED = [listed(MG, []), listed(TAGRS), listed(GATERS, ADMIN)];

test('skeleton-check.mjs --settings: P1, main-guard held with an empty list by the owner\'s read and rules [] with an admin by the second: a failed read, not identical, not exit 0', () => {
  failedRead(askRulesets(TAG_OMITTED, rulesetsOf([listed({ ...MG, rules: [] }, ADMIN), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: P1b, the same with main-guard DISABLED in the second read: a failed read on enforcement', () => {
  failedRead(askRulesets(TAG_OMITTED, rulesetsOf([listed({ ...MG, enforcement: 'disabled' }, []), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'enforcement');
});

test('skeleton-check.mjs --settings: P2, the mirror: the owner\'s read holds main-guard with rules [] and the second read the conforming one: a failed read, not "no ruleset covers"', () => {
  failedRead(askRulesets([listed({ ...MG, rules: [] }, []), listed(TAGRS), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: P3, the GATE the owner\'s read holds with its admin and the second read shows with rules []: a failed read, no gate line', () => {
  failedRead(askRulesets(TAG_OMITTED, rulesetsOf([listed(MG, []), listed(TAGRS, []), listed({ ...GATERS, rules: [] }, ADMIN)])), 'dependabot-auto-merge-gate', 9, 'rules');
});

test('skeleton-check.mjs --settings: P4, the gate\'s check source: the owner\'s read names its source, main-guard\'s list is omitted, the second read shows the check from any source: a failed read, not "check source identical"', () => {
  const res = askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, []), listed(TAGRS, []), listed(ANYSRC, ADMIN)]));
  failedRead(res, 'dependabot-auto-merge-gate', 9, 'rules');
  assert.doesNotMatch(res.stdout, /check source: identical/, res.stdout);
});

test('skeleton-check.mjs --settings: P5, the TAG ruleset the owner\'s read holds and the second read shows with other rules: a failed read, no tag line', () => {
  failedRead(askRulesets([listed(MG), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed(MG, []), listed({ ...TAGRS, rules: [] }, []), listed(GATERS, ADMIN)])), 'tag-immutable', 8, 'rules');
});

test('skeleton-check.mjs --settings: P6, two rulesets differ between the reads, one whose list the owner holds and one it omits: two failed reads', () => {
  const res = askRulesets(TAG_OMITTED, rulesetsOf([listed({ ...MG, rules: [] }, ADMIN), listed({ ...TAGRS, enforcement: 'disabled' }, []), listed(GATERS, ADMIN)]));
  assert.match(res.stdout, /^    ruleset "main-guard" \(id 7\): FAIL \(the two reads disagree on rules: run again\)$/m, res.stdout);
  assert.match(res.stdout, /^    ruleset "tag-immutable" \(id 8\): FAIL \(the two reads disagree on enforcement: run again\)$/m, res.stdout);
  assert.deepEqual(counts(res), { differs: 0, failed: 2, unread: 0 }, res.stdout);
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /, 0 workflow\(s\) with no concurrency group, 0 --settings DIFFERS, 2 failed --settings read\(s\)\. /, res.stderr);
  assert.doesNotMatch(res.stdout, NO_VERDICT, res.stdout);
});

test('skeleton-check.mjs --settings: P8, the owner\'s read HOLDS main-guard\'s list and the second read lists it WITHOUT a list and with rules []: a failed read, not identical', () => {
  failedRead(askRulesets(TAG_OMITTED, rulesetsOf([listed({ ...MG, rules: [] }), listed(TAGRS, []), listed(GATERS, ADMIN)])), 'main-guard', 7, 'rules');
});

test('skeleton-check.mjs --settings: P7, the control: the owner\'s read holds every list, nothing is asked twice, whatever GITHUB_TOKEN would show, and every line reads identical with exit 0', () => {
  const res = askRulesets([listed(MG, []), listed(TAGRS, []), listed(GATERS, ADMIN)], rulesetsOf([listed({ ...MG, rules: [] }, ADMIN), listed(TAGRS, []), listed(GATERS, ADMIN)]));
  assert.deepEqual(counts(res), { differs: 0, failed: 0, unread: 0 }, res.stdout);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.doesNotMatch(res.stderr, /FAIL:/, 'no FAIL total is printed: ' + res.stderr);
  assert.equal(res.calls.filter((c) => c.startsWith('token stub-write|') && c.includes('/rulesets')).length, 0, res.calls.join('\n'));
  assert.match(res.stdout, /^    ruleset \(rules: [^)]*\): identical/m, res.stdout);
  assert.match(res.stdout, /^    tagRuleset \(rules: .*\): identical$/m, res.stdout);
  assert.match(res.stdout, /bypass_actors: identical/, res.stdout);
  assert.match(res.stdout, /check source: identical/, res.stdout);
  assert.doesNotMatch(res.stdout, /FAIL \(the two reads disagree/, res.stdout);
});

// ---- the command line (UMB4-1210): a slip is refused before anything is walked; before this a misspelt --settings walked without the settings and exited 0 ----
const slip = (root, ...argv) => spawnSync(process.execPath, ['--max-old-space-size=512', path.join(root, '.github', 'scripts', 'skeleton-check.mjs'), ...argv], { encoding: 'utf8', timeout: 60000, env: sandboxEnv(root, {}) });
test('skeleton-check.mjs: a flag it does not know, a stray word and a --clone it cannot read each end 2, with the word named on stderr and nothing walked -- RED before UMB4-1210 (each walked and exited 0)', () => {
  const root = scratchUmbrellaWithRoom();
  try {
    assert.match(slip(root).stdout, /CoalWorks\/Demo/, 'the control: a good line walks the room');
    for (const [argv, want] of [
      [['--setings'], /^unknown flag "--setings": did you mean --settings\?\nusage: /],
      [['settings'], /^"settings" is one word too many: did you mean --settings\?\n/],
      [['--settings=yes'], /^--settings takes no value\n/],
      [['--clone'], /^--clone needs a value\n/],
      [['--clone', 'article'], /^--clone takes <kind>=<path>.*and not "article"\n/],
      [['--clone', 'artcle=x'], /and not "artcle=x"\n/],
      [['--clone', 'article='], /and not "article="\n/],
      [['--clone', 'article=a', '--clone', 'article=b'], /once for each kind .*and not "article=b"\n/],
    ]) {
      const r = slip(root, ...argv);
      assert.equal(r.status, 2, argv.join(' ') + r.stderr); assert.equal(r.stdout, '', argv.join(' ') + ': nothing was walked'); assert.match(r.stderr, want);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('skeleton-check.mjs: --details beside another flag is refused, and a --clone that is no clone is counted: before this the first dropped the flag and the second compared nothing, each with exit 0', () => {
  const root = scratchUmbrellaWithRoom();
  try {
    for (const argv of [['--settings', '--details'], ['--details', '--clone', 'article=x']]) {
      const r = slip(root, ...argv);
      assert.equal(r.status, 2, argv.join(' ') + r.stderr); assert.equal(r.stdout, ''); assert.match(r.stderr, /^--details stands alone, without --settings and --clone\nusage: /);
    }
    assert.equal(slip(root).status, 0, 'the control: nothing else in this room is counted');
    const r = slip(root, '--clone', 'article=' + path.join(root, 'no-such-clone'));
    assert.equal(r.status, 1, r.stdout); assert.match(r.stdout, /template-article: FAIL, --clone path .*no-such-clone has no \.git: nothing was compared/); assert.match(r.stderr, /1 counted -- 1 read or compare error/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
// a walk of the shared scratch umbrella, after `prepare` has changed it
function walkScratch(prepare, args = []) {
  const root = scratchUmbrellaWithRoom();
  prepare(root);
  return slip(root, ...args);
}
const STUB_LICENSE = 'SPDX-License-Identifier: Apache-2.0\n';

test('skeleton-check.mjs: a template file that is missing is a counted compare error, and the LICENSE of the room is still judged', () => {
  const res = walkScratch((root) => {
    fs.rmSync(path.join(root, '.github', 'templates', 'published-code', 'LICENSE'));
    write(path.join(root, 'CoalWorks', 'Demo', 'LICENSE'), STUB_LICENSE);
  });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /^  LICENSE: FAIL comparing \(the template file templates\/published-code\/LICENSE is missing\)$/m);
  assert.match(res.stdout, /^  LICENSE: STUB/m);
  assert.match(res.stderr, /1 read or compare error\(s\), 1 LICENSE finding/);
});

test('skeleton-check.mjs --clone: a template file that is missing is a counted compare error', () => {
  const tpl = fs.mkdtempSync(path.join(os.tmpdir(), 'skel-tpl-'));
  MADE.push(tpl);
  write(path.join(tpl, '.git', 'HEAD'), '');
  // with no room to walk, only the comparison of the clone can tell it
  const res = walkScratch((root) => { fs.rmSync(path.join(root, 'CoalWorks', 'Demo'), { recursive: true }); fs.rmSync(path.join(root, '.github', 'templates', 'published-code', 'NOTICE')); }, ['--clone', `published-code=${tpl}`]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /1 counted -- 1 read or compare error/);
  assert.match(res.stdout, /^  NOTICE: FAIL comparing \(the template file templates\/published-code\/NOTICE is missing\)$/m);
});

test('skeleton-check.mjs --settings: a missing repo-settings file of a base kind is a failed read', () => {
  const res = runSettingsWithRoutes({}, undefined, (root) => fs.rmSync(path.join(root, '.github', 'templates', 'repo-settings.published-code.json')));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /\[settings\]: FAIL \(templates\/repo-settings\.published-code\.json is missing\)/);
  assert.match(res.stdout, /1 failed read\(s\)/);
});

test('skeleton-check.mjs --settings: a repo-settings file without some of its parts is a failed read that names them, and the other parts are still judged; with none of them nothing is asked', () => {
  const run = (text) => runSettingsWithRoutes({}, undefined, (root) => fs.writeFileSync(path.join(root, '.github', 'templates', 'repo-settings.published-code.json'), text));
  const whole = settingsSpec('published-code'), all = ['repoPatch', 'actionsWorkflowToken', 'vulnerabilityAlerts', 'privateVulnerabilityReporting', 'secretScanning', 'ruleset', 'tagRuleset'];
  const none = run('{}');
  assert.equal(none.status, 1, none.stdout + none.stderr);
  assert.ok(none.stdout.includes('[settings]: FAIL (templates/repo-settings.published-code.json states nothing to judge for: ' + all.join(', ') + ')'), none.stdout);
  assert.deepEqual(none.calls, []);
  // what each part asks for, by the reads of the whole file
  const asked = run(JSON.stringify(whole)).calls.length;
  assert.ok(asked > 0);
  for (const [over, named] of [[{ ruleset: {}, tagRuleset: undefined }, 'ruleset, tagRuleset'], [{ secretScanning: {} }, 'secretScanning'], [{ repoPatch: undefined }, 'repoPatch']]) {
    const res = run(JSON.stringify({ ...whole, ...over }));
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.ok(res.stdout.includes('[settings]: FAIL (templates/repo-settings.published-code.json states nothing to judge for: ' + named + ')'), res.stdout);
    assert.ok(res.calls.length > 0 && res.calls.length <= asked, named + ': ' + res.calls.length + ' of ' + asked);
    assert.doesNotMatch(res.stdout, /undefined/, named);
  }
});

test('skeleton-check.mjs names every member with no kind and every zone with no folder on its first line, and neither changes the exit', () => {
  const res = walkScratch((root) => write(path.join(root, 'CoalWorks', 'Bare', '.git', 'HEAD'), ''));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /^Found 2 repo\(s\) .*scanned\); 1 with no kind, compared with nothing: CoalWorks\/Bare; no folder for zone\(s\): LLMWorks, Articles\.$/m);
});

test('skeleton-check.mjs --help prints its usage on stdout, ends 0 and walks nothing', () => {
  const root = scratchUmbrellaWithRoom();
  try {
    const r = slip(root, '--settings', '--help');
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^usage: \S.*skeleton-check\.mjs/); assert.match(r.stdout, /<kind> is published-code, private-working, article/); assert.doesNotMatch(r.stdout, /Found \d+ repo/); assert.equal(r.stderr, '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
