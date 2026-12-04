import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { sandboxEnv } from './lib/sandbox-env.mjs';

// the folder a child of these tests takes for its home and temp folder when a test has none of its own
const BOX = fs.mkdtempSync(path.join(os.tmpdir(), 'license-box-'));
test.after(() => fs.rmSync(BOX, { recursive: true, force: true }));
import { createHash } from 'node:crypto';
import { isLicenseStub, STUB_MAX_LINES, identifyLicense, normalizeLicenseId, licenseIdentityMismatches } from './lib/license-check-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const MIT_TEXT = `MIT License

Copyright (c) 2026 Example Holder

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

test('MIT_TEXT fixture is genuinely short -- the fixture must sit inside the collision band it exists to test', () => {
  const lines = MIT_TEXT.split(/\r?\n/).filter((l) => l.trim() !== '').length;
  assert.ok(lines <= STUB_MAX_LINES, `fixture is ${lines} non-blank lines, expected <= ${STUB_MAX_LINES}`);
});

test('isLicenseStub: a real MIT LICENSE (short but substantive) is NOT a stub -- the collision case this check exists to survive', () => {
  assert.equal(isLicenseStub(MIT_TEXT), false);
});

// UMB-112 row 13: the measured UMB-054 defect (a 19-line pointer to the CC BY-NC-ND 4.0
// legalcode) is CLOSED -- the template now carries the legalcode itself. The verbatim
// property is pinned by content, no network: the LAST 19,127 bytes of the file are
// creativecommons.org's legalcode.txt (fetched twice, byte-equal, sha256 below, and equal to
// the pinned copy Articles/GachaRateDesignDatum/LICENSE already carries).
test('templates/article/LICENSE carries the FULL CC BY-NC-ND 4.0 legalcode: not a stub, identified, and its legalcode block is byte-identical to the pinned upstream text', () => {
  const buf = fs.readFileSync(path.join(HERE, '..', 'templates', 'article', 'LICENSE'));
  const content = buf.toString('utf8');
  assert.equal(isLicenseStub(content), false, 'the article template LICENSE must not be a pointer stub');
  assert.equal(identifyLicense(content), 'CC-BY-NC-ND-4.0');
  assert.ok(buf.length > 19127, 'header + legalcode must be longer than the legalcode alone');
  assert.equal(createHash('sha256').update(buf.subarray(buf.length - 19127)).digest('hex'), '38762e3777f4ec00a6f769062a7c3f704fb78ce08303ecff88558da4c49cf9ea');
});

test('isLicenseStub: the actual templates/published-code/LICENSE (full Apache-2.0) is NOT a stub', () => {
  const content = fs.readFileSync(path.join(HERE, '..', 'templates', 'published-code', 'LICENSE'), 'utf8');
  assert.equal(isLicenseStub(content), false);
});

test('isLicenseStub: the actual templates/private-working/LICENSE (full Apache-2.0) is NOT a stub', () => {
  const content = fs.readFileSync(path.join(HERE, '..', 'templates', 'private-working', 'LICENSE'), 'utf8');
  assert.equal(isLicenseStub(content), false);
});

test('isLicenseStub: empty content is a stub', () => {
  assert.equal(isLicenseStub(''), true);
  assert.equal(isLicenseStub('   \n  \n'), true);
});

test('isLicenseStub: a bare name+URL pointer with no legal language is a stub', () => {
  assert.equal(isLicenseStub('Licensed under Foo License.\nSee https://example.com/foo for the full text.\n'), true);
});

test('isLicenseStub: a long file with no substantive marker is still NOT flagged (length escape) -- a defensible false-negative bound, never a false-positive on a real long text', () => {
  const longButMarkerless = Array.from({ length: STUB_MAX_LINES + 5 }, (_, i) => `line ${i}`).join('\n');
  assert.equal(isLicenseStub(longButMarkerless), false);
});

// ---------------------------------------------------------------------------------
// identifyLicense (UMB-058) -- the flock's own real LICENSE files as fixtures, per
// the dispatch. `templates/published-code/LICENSE` is read live (same repo, safe in
// CI, where a sibling room's file is not checked out at all). The other four
// signatures are verbatim EXCERPTS of the real distinctive header each room's own
// LICENSE actually carries -- read live 2026-09-04 and kept inline, never read
// cross-repo, so this test stays hermetic (`.github`'s own CI checkout has no
// CoalWorks/LLMWorks/Articles siblings on disk at all).

const REAL_APACHE_TEXT = fs.readFileSync(path.join(HERE, '..', 'templates', 'published-code', 'LICENSE'), 'utf8');

// sourced: Articles/ChotUnitDatum/LICENSE lines 1, 57, 59 (real file, read 2026-09-04)
const CC_BY_4_EXCERPT = [
  'Attribution 4.0 International',
  '',
  '=======================================================================',
  '',
  'Using Creative Commons Public Licenses',
  '',
  'Creative Commons Attribution 4.0 International Public License',
  '',
  'By exercising the Licensed Rights (defined below), You accept and agree',
].join('\n');

// sourced: Articles/GachaRateDesignDatum/LICENSE lines 1, 57-58 (real file, read 2026-09-04)
const CC_BY_NC_ND_4_EXCERPT = [
  'Attribution-NonCommercial-NoDerivatives 4.0 International',
  '',
  '=======================================================================',
  '',
  'Creative Commons Attribution-NonCommercial-NoDerivatives 4.0',
  'International Public License',
].join('\n');

// sourced: LLMWorks/Chotmeter/LICENSE lines 1-2 (real file, read 2026-09-04)
const FSL_EXCERPT = [
  '# Functional Source License, Version 1.1, ALv2 Future License',
  '',
  '## Abbreviation',
  'FSL-1.1-ALv2',
].join('\n');

// The real defect class this ordering exists to prevent: Chotmeter's own live LICENSE
// embeds the FULL Apache-2.0 legalcode verbatim inside its own "Change License" clause
// (effective on the FSL's own two-year anniversary) -- so a genuine FSL file ALSO
// contains "Apache License" + "Version 2.0" and must still identify as FSL, not
// Apache. Built from two real local files, not reproduced by hand.
const FSL_WITH_EMBEDDED_APACHE = `${FSL_EXCERPT}\n\n${REAL_APACHE_TEXT}`;

test('identifyLicense: the actual templates/published-code/LICENSE (real Apache-2.0 text) -> Apache-2.0', () => {
  assert.equal(identifyLicense(REAL_APACHE_TEXT), 'Apache-2.0');
});

test('identifyLicense: a real MIT LICENSE -> MIT', () => {
  assert.equal(identifyLicense(MIT_TEXT), 'MIT');
});

test('identifyLicense: Creative Commons Attribution 4.0 International (excerpt of the real ChotUnitDatum LICENSE) -> CC-BY-4.0', () => {
  assert.equal(identifyLicense(CC_BY_4_EXCERPT), 'CC-BY-4.0');
});

test('identifyLicense: Attribution-NonCommercial-NoDerivatives 4.0 (excerpt of the real GachaRateDesignDatum LICENSE) -> CC-BY-NC-ND-4.0', () => {
  assert.equal(identifyLicense(CC_BY_NC_ND_4_EXCERPT), 'CC-BY-NC-ND-4.0');
});

test('identifyLicense: Functional Source License 1.1 header (excerpt of the real Chotmeter LICENSE) -> FSL-1.1-Apache-2.0', () => {
  assert.equal(identifyLicense(FSL_EXCERPT), 'FSL-1.1-Apache-2.0');
});

test('identifyLicense: ORDER IS LOAD-BEARING -- an FSL body with the full Apache-2.0 text embedded (the real Chotmeter shape) still identifies as FSL, never Apache', () => {
  assert.equal(identifyLicense(FSL_WITH_EMBEDDED_APACHE), 'FSL-1.1-Apache-2.0');
});

test('identifyLicense: an unrecognized bespoke proprietary notice (the real Kolwen/CoalKiln shape) -> null, never a false match', () => {
  assert.equal(identifyLicense('Kolwen — Repository License\n\nCopyright (c) 2026 HetCreep / TheColliery. All rights reserved.\n'), null);
});

test('identifyLicense: empty/missing content -> null', () => {
  assert.equal(identifyLicense(''), null);
  assert.equal(identifyLicense(null), null);
});

test('normalizeLicenseId: the shields.io-escaped live form and the SPDX-shaped form of the same licence normalize equal', () => {
  // Real live values, both seen in this session: `Apache_2.0` (shields.io's own
  // literal-space escape, shipped in every existing room's README) vs `Apache-2.0`
  // (the SPDX id new-repo.mjs's own --license flag takes).
  assert.equal(normalizeLicenseId('Apache_2.0'), normalizeLicenseId('Apache-2.0'));
  assert.equal(normalizeLicenseId('CC-BY-NC-ND-4.0'), normalizeLicenseId('CC_BY_NC_ND_4.0'));
});

test('normalizeLicenseId: two genuinely different licences do NOT normalize equal', () => {
  assert.notEqual(normalizeLicenseId('Apache-2.0'), normalizeLicenseId('MIT'));
});

// ---------------------------------------------------------------------------------
// licenseIdentityMismatches (UMB-058) -- README badge and NOTICE lines in the exact
// shape the real templates/live rooms actually ship (verified live this sitting:
// every real Coal* room's README badge reads `badge/license-Apache_2.0-blue`,
// shields.io's own underscore escaping; templates/published-code/NOTICE reads
// "...is licensed under {{LICENSE_BADGE}}.").

const REAL_README_BADGE_MATCHING = '![license](https://img.shields.io/badge/license-Apache_2.0-blue)\n';
const REAL_README_BADGE_MIT = '![license](https://img.shields.io/badge/license-MIT-blue)\n';
const REAL_NOTICE_MATCHING = 'x\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series and is licensed under Apache-2.0.\n';
const REAL_NOTICE_MIT = 'x\nCopyright 2026 HetCreep\n\nThis product is part of the TheColliery series and is licensed under MIT.\n';

test('licenseIdentityMismatches: a real Apache-2.0 body with a matching badge (shields.io underscore form) and matching NOTICE -> no mismatches', () => {
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MATCHING, REAL_NOTICE_MATCHING), []);
});

test('licenseIdentityMismatches: a real Apache-2.0 body with an MIT badge -> one mismatch naming the README badge', () => {
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MIT, REAL_NOTICE_MATCHING);
  assert.equal(result.length, 1);
  assert.match(result[0], /README badge says "MIT", body identifies as Apache-2\.0/);
});

test('licenseIdentityMismatches: a real Apache-2.0 body with an MIT NOTICE -> one mismatch naming NOTICE', () => {
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MATCHING, REAL_NOTICE_MIT);
  assert.equal(result.length, 1);
  assert.match(result[0], /NOTICE says "MIT", body identifies as Apache-2\.0/);
});

test('licenseIdentityMismatches: both surfaces wrong -> two mismatches, one per surface', () => {
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MIT, REAL_NOTICE_MIT);
  assert.equal(result.length, 2);
});

test('licenseIdentityMismatches: an unidentifiable body (the real Kolwen/CoalKiln shape) -> no mismatches, even with a badge present -- nothing to compare a claim against', () => {
  const bespoke = 'Kolwen — Repository License\n\nCopyright (c) 2026 HetCreep / TheColliery. All rights reserved.\n';
  assert.deepEqual(licenseIdentityMismatches(bespoke, REAL_README_BADGE_MIT, REAL_NOTICE_MIT), []);
});

test('licenseIdentityMismatches: absent README/NOTICE (empty strings, a repo that ships neither) -> no mismatches, an absent surface has nothing to contradict', () => {
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, '', ''), []);
});

// ---------------------------------------------------------------------------------
// UMB-123 -- the two false positives `skeleton-check --clone` carried against the
// template repo itself (measured 2026-09-19): (1) its README keeps the deliberate
// `{{LICENSE_BADGE}}` placeholder a scaffold fills; (2) its NOTICE spells the licence by
// its official long name, "the Apache License, Version 2.0", not by SPDX id.

const TEMPLATE_README_BADGE = '![license](https://img.shields.io/badge/license-{{LICENSE_BADGE}}-blue)\n';
const TEMPLATE_REPO_NOTICE = '{{REPO_NAME}}\nCopyright {{YEAR}} {{COPYRIGHT_HOLDER}}\n\nThis product is part of the TheColliery series (https://github.com/TheColliery)\nand is licensed under the Apache License, Version 2.0.\n';

test('normalizeLicenseId: the official long name of Apache-2.0 (with or without a leading "the") equals the SPDX id -- RED before the alias', () => {
  assert.equal(normalizeLicenseId('the Apache License, Version 2.0'), normalizeLicenseId('Apache-2.0'));
  assert.equal(normalizeLicenseId('Apache License, Version 2.0'), normalizeLicenseId('Apache-2.0'));
  assert.equal(normalizeLicenseId('Apache License 2.0'), normalizeLicenseId('Apache-2.0'));
});

test('normalizeLicenseId: the long-name alias does not widen into other licences or versions', () => {
  assert.notEqual(normalizeLicenseId('the Apache License, Version 1.1'), normalizeLicenseId('Apache-2.0'));
  assert.notEqual(normalizeLicenseId('the MIT License'), normalizeLicenseId('Apache-2.0'));
  assert.notEqual(normalizeLicenseId('the Apache License, Version 2.0 with exceptions'), normalizeLicenseId('Apache-2.0'));
});

test('licenseIdentityMismatches: a NOTICE that names Apache-2.0 by its long name is NOT a mismatch (any repo, not only a template)', () => {
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MATCHING, TEMPLATE_REPO_NOTICE), []);
});

test('licenseIdentityMismatches: a long-name NOTICE for a DIFFERENT licence is still a mismatch', () => {
  const notice = 'x\nand is licensed under the MIT License.\n';
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MATCHING, notice);
  assert.equal(result.length, 1);
  assert.match(result[0], /NOTICE says "the MIT License"/);
});

test('licenseIdentityMismatches: a REAL repo whose README badge is still the {{LICENSE_BADGE}} placeholder IS flagged -- the default mode is unchanged', () => {
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, TEMPLATE_README_BADGE, '');
  assert.equal(result.length, 1);
  assert.match(result[0], /README badge says "\{\{LICENSE_BADGE\}\}"/);
});

test('licenseIdentityMismatches: { templateRepo: true } accepts the {{...}} placeholder badge AND NOTICE token -- RED before the option', () => {
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, TEMPLATE_README_BADGE, '', { templateRepo: true }), []);
  const tokenNotice = 'x\nand is licensed under {{LICENSE_BADGE}}.\n';
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MATCHING, tokenNotice, { templateRepo: true }), []);
});

test('licenseIdentityMismatches: { templateRepo: true } skips ONLY placeholders -- a real wrong badge in a template repo is still flagged', () => {
  const result = licenseIdentityMismatches(REAL_APACHE_TEXT, REAL_README_BADGE_MIT, '', { templateRepo: true });
  assert.equal(result.length, 1);
  assert.match(result[0], /README badge says "MIT"/);
});

// UMB-112 row 8: warranty/indemnity words ALONE made a short pointer read as a full licence.
test('isLicenseStub: a short DISCLAIMER-only body (warranty and indemnity words, no GRANT) is a STUB (UMB-112 row 8)', () => {
  const disclaimerOnly = [
    'Example Article', '',
    'Provided AS IS, WITHOUT WARRANTY OF ANY KIND. The author disclaims all',
    'warranties and offers no indemnification.', '',
    'See https://example.org/licence for the terms.', '',
  ].join('\n');
  assert.equal(isLicenseStub(disclaimerOnly), true);
});

test('isLicenseStub: a short body carrying a GRANT idiom is NOT a stub, with or without a disclaimer -- ISC / BSD / Apache-style openings (UMB-112 row 8)', () => {
  const isc = 'ISC License\n\nCopyright (c) 2026 Example\n\nPermission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted.\n';
  const bsd = 'BSD 2-Clause\n\nCopyright (c) 2026 Example\n\nRedistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met.\n';
  const apache = 'Apache License 2.0\n\nSubject to the terms of this License, each Contributor hereby grants to You a perpetual, worldwide licence.\n';
  for (const body of [isc, bsd, apache]) assert.equal(isLicenseStub(body), false, body.split('\n')[0]);
});

// The grant-only reading of row 8 would have called these REAL files stubs (measured on the live
// Bankfire and Kolwen LICENSE files, 2026-09-21): a proprietary licence grants nothing and reserves
// everything, so "All rights reserved" + "prior written permission" are its terms.
test('isLicenseStub: a short PROPRIETARY licence (all rights reserved, prior written permission, no grant) is NOT a stub (UMB-112 row 8 control)', () => {
  const proprietary = [
    'Example — Repository License', '',
    'Copyright (c) 2026 Example. All rights reserved.', '',
    'The contents of this repository are proprietary and confidential. No part of it may be',
    'reproduced, distributed, or transmitted in any form without prior written permission',
    'from the copyright holder.', '',
    'THIS SOFTWARE IS PROVIDED WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.', '',
  ].join('\n');
  assert.equal(isLicenseStub(proprietary), false);
});

// UMB-112 residue (5): new-repo.mjs copies the WORKING-TREE bytes of a template LICENSE. On a Windows
// checkout core.autocrlf=true rewrites an unpinned file to CRLF, so the same template would scaffold
// different legal-text bytes per platform. Every template LICENSE must therefore have platform-
// independent bytes: either text UNSET (article, private-working: root .gitattributes) or eol pinned
// to lf (published-code: its own nested .gitattributes, which BEATS a root line for that path --
// measured with git check-attr, so a root '-text' for it would be a dead line).
test('every templates/*/LICENSE has platform-independent bytes (text unset, or eol=lf)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  const repo = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');
  const dirs = nodeFs.readdirSync(nodePath.join(repo, 'templates'), { withFileTypes: true }).filter((d) => d.isDirectory());
  const licenses = dirs.map((d) => 'templates/' + d.name + '/LICENSE').filter((p) => nodeFs.existsSync(nodePath.join(repo, p)));
  assert.ok(licenses.length >= 3, 'templates with a LICENSE found: ' + licenses.join(','));
  const bad = [];
  for (const p of licenses) {
    const r = spawnSync('git', ['check-attr', 'text', 'eol', '--', p], { cwd: repo, encoding: 'utf8', env: sandboxEnv(BOX), timeout: 30000 });
    assert.equal(r.status, 0, 'git check-attr failed for ' + p + ': ' + r.stderr);
    const text = (r.stdout.match(/: text: (\S+)/) || [])[1];
    const eol = (r.stdout.match(/: eol: (\S+)/) || [])[1];
    if (!(text === 'unset' || eol === 'lf')) bad.push(p + ' (text=' + text + ', eol=' + eol + ')');
  }
  assert.deepEqual(bad, [], 'these template LICENSE files would scaffold different bytes on a CRLF checkout');
});

// ---- 14h, UMB3-006 (CodeRabbit on license-check-lib.mjs: L61, L100, the MIT alias, L105) ----

test('identifyLicense: FSL-1.1-Apache-2.0 is the ALv2 / Apache future-licence header only -- the MIT future-licence variant is unrecognized (null), never read as Apache (UMB3-006)', () => {
  assert.equal(identifyLicense('# Functional Source License, Version 1.1, ALv2 Future License\n'), 'FSL-1.1-Apache-2.0');
  assert.equal(identifyLicense('# Functional Source License, Version 1.1, Apache 2.0 Future License\n'), 'FSL-1.1-Apache-2.0');
  assert.equal(identifyLicense('# Functional Source License, Version 1.1, MIT Future License\n'), null);
  assert.equal(identifyLicense(FSL_WITH_EMBEDDED_APACHE), 'FSL-1.1-Apache-2.0', 'the real shape still identifies');
});

test('licenseIdentityMismatches: a README badge of ANY colour is read, and only the licence value is compared (UMB3-006)', () => {
  for (const colour of ['blue', 'green', 'brightgreen', 'lightgrey', 'yellow', 'orange', 'red', 'success', 'informational', 'important', 'critical', 'inactive', '2ea44f']) {
    for (const tail of ['', '.svg', '.svg?style=flat', '?style=flat']) {
      const wrong = `![license](https://img.shields.io/badge/license-MIT-${colour}${tail})\n`;
      const mm = licenseIdentityMismatches(REAL_APACHE_TEXT, wrong, '');
      assert.equal(mm.length, 1, `${colour}${tail}: ${JSON.stringify(mm)}`);
      assert.match(mm[0], /README badge says "MIT", body identifies as Apache-2\.0/, colour + tail);
      assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, `![license](https://img.shields.io/badge/license-Apache_2.0-${colour}${tail})\n`, ''), [], 'the right badge, any colour: ' + colour + tail);
    }
  }
  // a shields.io escaped hyphen (two hyphens) inside the value, and an HTML img tag, still parse to the whole value
  assert.deepEqual(licenseIdentityMismatches(FSL_WITH_EMBEDDED_APACHE, '![l](https://img.shields.io/badge/license-FSL--1.1--Apache--2.0-green.svg)\n', ''), []);
  assert.equal(licenseIdentityMismatches(REAL_APACHE_TEXT, '<img src="https://img.shields.io/badge/license-MIT-orange.svg">\n', '').length, 1);
  // control: a line that is not a licence badge is not read as one
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, '![build](https://img.shields.io/badge/build-passing-green)\n', ''), []);
});

test('normalizeLicenseId: "MIT License" (with or without "the") is the same licence as "MIT", and the alias does not widen (UMB3-006)', () => {
  for (const s of ['MIT', 'the MIT', 'MIT License', 'the MIT License', 'The MIT License', 'mit license', ' the  MIT   License '])assert.equal(normalizeLicenseId(s), normalizeLicenseId('MIT'), s);
  for (const s of ['MIT-0', 'MIT License 2.0', 'the MIT Licensed', 'Apache MIT', 'MITLicenses']) assert.notEqual(normalizeLicenseId(s), normalizeLicenseId('MIT'), s);
  assert.equal(normalizeLicenseId('the Apache License, Version 2.0'), normalizeLicenseId('Apache-2.0'), 'the existing alias is kept');
  assert.deepEqual(licenseIdentityMismatches(MIT_TEXT, '', 'x\nand is licensed under the MIT License.\n'), []);
  assert.equal(licenseIdentityMismatches(REAL_APACHE_TEXT, '', 'x\nand is licensed under the MIT License.\n').length, 1);
});

test('licenseIdentityMismatches: the NOTICE licence value stops at the first period that ends a sentence, and keeps the periods inside an id (UMB3-006)', () => {
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, '', 'x\nThis product is licensed under Apache-2.0. See LICENSE for the full text.\n'), []);
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, '', 'x\nThis product is licensed under Apache-2.0.\n'), []);
  assert.deepEqual(licenseIdentityMismatches(REAL_APACHE_TEXT, '', 'x\nThis product is licensed under the Apache License, Version 2.0. Other text follows.\n'), []);
  const mm = licenseIdentityMismatches(REAL_APACHE_TEXT, '', 'x\nThis product is licensed under MIT. See LICENSE for the full text.\n');
  assert.equal(mm.length, 1);
  assert.match(mm[0], /NOTICE says "MIT"/);
});
