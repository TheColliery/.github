import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import path, { join } from 'node:path';
import { sandboxEnv } from './lib/sandbox-env.mjs';
import os, { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyLanding } from './verify-landing.mjs';

// hermetic fixture builder — sandboxed under os.tmpdir(); each caller removes its own folder, and the hook below removes any a failed assertion left (UMB4-232)
const made = [];
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function fixture(build) {
  const root = mkdtempSync(join(tmpdir(), 'verify-landing-'));
  made.push(root);
  try { build(root); return root; } catch (e) { rmSync(root, { recursive: true, force: true }); throw e; }
}
const write = (root, rel, content) => {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content);
};

test('clean landing → no failures', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **FakeTool** | measured 2026-07-03 |\n\nSee records.\n');
    write(r, 'benchmarks/FakeTool/RESULTS.md', '# FakeTool result\n\nMeasured 2026-07-03. All English.\n');
  });
  try {
    assert.deepEqual(verifyLanding(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catches Thai leak, missing org-row, and undated record', () => {
  const thai = 'นี่คือ';
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **HasRow** | measured 2026-07-03 |\n');
    write(r, 'benchmarks/HasRow/RESULTS.md', '# ok\nMeasured 2026-07-03.\n');            // compliant
    write(r, 'benchmarks/NoRow/RESULTS.md', '# no row\nMeasured 2026-07-03.\n');          // missing org-row
    write(r, 'benchmarks/Undated/RESULTS.md', `# undated\nNo date. ${thai} leaked.\n`);   // no date + Thai leak
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /THAI in front-door/, 'catches the Thai leak');
    assert.match(f, /'NoRow' is NOT listed in the Benchmarks section/, 'catches the missing org-row');
    assert.match(f, /'Undated' has NO dated record/, 'catches the undated record');
    assert.doesNotMatch(f, /'HasRow' has NO/, 'a compliant benchmark is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catches a benchmark missing from a SECOND enumerating surface (README.md, not just profile)', () => {
  const root = fixture((r) => {
    // profile lists BOTH tools...
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **Listed** | 2026-07-03 |\n| **DroppedFromReadme** | 2026-07-03 |\n');
    // ...but the repo README "Series Benchmarks" lists only ONE (the drift the profile-only check missed)
    write(r, 'README.md',
      '# Repo\n\n## 📊 Series Benchmarks\n\n* **Listed** -- ok. Results: [x](x).\n\n## Next\n');
    write(r, 'benchmarks/Listed/RESULTS.md', '# ok\nmeasured 2026-07-03\n');
    write(r, 'benchmarks/DroppedFromReadme/RESULTS.md', '# ok\nmeasured 2026-07-03\n');
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /'DroppedFromReadme' is NOT listed in the Benchmarks section of README\.md/, 'catches the README.md enumeration miss');
    assert.doesNotMatch(f, /'Listed' is NOT listed/, 'the tool present in both surfaces is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catches an ORPHAN benchmark row — a landing row with no backing dir (bidirectional)', () => {
  const root = fixture((r) => {
    // the Benchmarks table lists Real AND Orphan, but only Real has a benchmarks/ dir
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **Real** | 2026-07-03 |\n| **Orphan** | 2026-07-03 |\n');
    write(r, 'benchmarks/Real/RESULTS.md', '# ok\nmeasured 2026-07-03\n');
    // no benchmarks/Orphan/ dir on purpose — the reverse of the enumeration miss
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /lists 'Orphan' but there is NO benchmarks\/Orphan\/ dir/, 'catches the orphan row (reverse direction)');
    assert.doesNotMatch(f, /lists 'Real' but there is NO/, 'a row with a backing dir is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catches an ORPHAN row in a `*`-bullet README list (the reverse check sees `*` bullets, not only `|`/`-`)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **Backed** | 2026-07-03 |\n');
    // repo README "Series Benchmarks" uses `*` bullets (the real shape) and carries an ORPHAN
    write(r, 'README.md',
      '# Repo\n\n## 📊 Series Benchmarks\n\n* **Backed** -- ok. Results: [x](x).\n* **GhostBullet** -- no dir backs this. Results: [x](x).\n\n## Next\n');
    write(r, 'benchmarks/Backed/RESULTS.md', '# ok\nmeasured 2026-07-03\n');
    // no benchmarks/GhostBullet/ — a `-`/`|`-only regex would miss this orphan on a `*` list
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /lists 'GhostBullet' but there is NO benchmarks\/GhostBullet\/ dir/, 'catches the orphan in a `*`-bullet list');
    assert.doesNotMatch(f, /lists 'Backed' but there is NO/, 'a `*`-bullet row with a backing dir is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('lang-exempt marker suppresses the Thai flag (intentional translation data)', () => {
  const thai = 'เว้นแต่ในกรณีที่';
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **Trans** | measured 2026-07-03 |\n');
    write(r, 'benchmarks/Trans/RESULTS.md',
      `<!-- lang-exempt: translation-benchmark data (scored Thai output) -->\n# Trans\nMeasured 2026-07-03. Model said ${thai}.\n`);
  });
  try {
    assert.deepEqual(verifyLanding(root), [], 'marked Thai is allowed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// --- M12 remainder (CoalBoard nasa audit 2026-07-09): impossible dates + a permanent
// "pending" bypass — the row->dir bidirectional check shipped earlier that day covered
// a fabricated ORPHAN row, not a fabricated DATE or a stale pending claim.

test('an impossible date (month/day out of range) does not count as "dated"', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **BadDate** | 2026-99-99 |\n');
    write(r, 'benchmarks/BadDate/RESULTS.md', '# BadDate\nMeasured 2026-99-99 (bogus month+day).\n');
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /'BadDate' has NO dated record/, 'an out-of-range month/day never satisfies the date check');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a "first run pending" digest alongside a real dated record is a contradiction → fail', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **StalePending** | — |\n');
    write(r, 'benchmarks/StalePending/RESULTS.md', '**Measured:** — *(first run pending)*\n');
    write(r, 'benchmarks/StalePending/results/run-2026-07-09.md', '# Run\nMeasured 2026-07-09. Real numbers here.\n');
  });
  try {
    const f = verifyLanding(root).join('\n');
    assert.match(f, /'StalePending': digest says "first run pending" but a dated record exists/, 'flags the pending+dated contradiction');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A DIGEST IS NOT A RECORD (2026-07-25). CoalLedger's digest honestly says the org
// benchmark is unrun while dating a DIFFERENT, in-repo fixture gate in its own prose.
// The `dated` scan read any .md under benchmarks/<tool>/ — including the digest — so
// that date was taken as proof an org record existed, and the gate failed a correct,
// honest page. RESULTS.md's own frozen comment already names the authority: fill the
// digest "from an actual run record in results/". A record lives OUTSIDE the digest.
test('a pending digest whose ONLY date is its own prose is legal (a digest is not a record)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **PendingWithProseDate** | — |\n');
    write(r, 'benchmarks/PendingWithProseDate/RESULTS.md',
      '**Measured:** — *(first run pending)*\n\n'
      + 'Current evidence (in-repo, NOT the org benchmark): the fixture gate was re-counted\n'
      + '2026-07-25 at v0.3.0-beta.1 — 13/13 planted defects, 0 on clean decoys. The org\n'
      + 'benchmark below will measure recall on an independent corpus.\n');
    // deliberately NO results/ dir — the org record genuinely does not exist yet
  });
  try {
    assert.deepEqual(verifyLanding(root), [], 'a date in the digest describing other evidence is not an org record');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a "first run pending" digest with NO record anywhere is legal (honest launch state)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md',
      '# Org\n\n## 📊 Benchmarks\n\n| Tool | Result |\n|---|---|\n| **FreshLaunch** | — |\n');
    write(r, 'benchmarks/FreshLaunch/RESULTS.md', '**Measured:** — *(first run pending)*\n');
  });
  try {
    assert.deepEqual(verifyLanding(root), [], 'pending with no backing record anywhere is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// UMB-112 row 9: the forward check was `sec[0].includes('**Tool**')` -- a bold mention ANYWHERE in the
// section's prose satisfied it, so a benchmark with no row at all read as enumerated.
test('a bold **Tool** mention in the section PROSE is not an enumeration row -- the forward check parses row/list shapes like the reverse one (UMB-112 row 9)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md', '# Org\n\n## Benchmarks\n\nSee the **FakeTool** record for the numbers, measured 2026-07-03.\n');
    write(r, 'benchmarks/FakeTool/RESULTS.md', '# FakeTool\n\nMeasured 2026-07-03.\n');
  });
  try {
    assert.match(verifyLanding(root).join('\n'), /'FakeTool' is NOT listed in the Benchmarks section/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a real table row and a real list entry both still enumerate a benchmark (UMB-112 row 9 control)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md', '# Org\n\n## Benchmarks\n\n| Tool | Result |\n|---|---|\n| **RowTool** | 2026-07-03 |\n');
    write(r, 'README.md', '# Repo\n\n## Series Benchmarks\n\n* **RowTool** -- ok.\n');
    write(r, 'benchmarks/RowTool/RESULTS.md', '# RowTool\n\nMeasured 2026-07-03.\n');
  });
  try {
    assert.deepEqual(verifyLanding(root), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// UMB-112 row 10: `files.some(...)` let "first run pending" in ANY benchmark file (a protocol README's
// prose, say) exempt a digest that carries no date and no record at all.
test('"first run pending" in a NON-digest file does not exempt an undated digest (UMB-112 row 10)', () => {
  const root = fixture((r) => {
    write(r, 'profile/README.md', '# Org\n\n## Benchmarks\n\n| Tool | Result |\n|---|---|\n| **PendTool** | pending |\n');
    write(r, 'benchmarks/PendTool/README.md', '# Protocol\n\nThe first run pending a decision on the corpus is described below.\n');
    write(r, 'benchmarks/PendTool/RESULTS.md', '# PendTool\n\nNo run yet, and no date.\n');
  });
  try {
    assert.match(verifyLanding(root).join('\n'), /'PendTool' has NO dated record/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('catches the retired HetCreep/CoalMine address on an install / landing surface (UMB-167, RED before the sweep)', () => {
  const bench = '# Org\n\n## Benchmarks\n\n| Tool | Result |\n|---|---|\n| **FakeTool** | measured 2026-07-03 |\n';
  const root = fixture((r) => {
    write(r, 'profile/README.md', bench + '\n| **[CoalMine](https://github.com/HetCreep/CoalMine)** | old address |\n');
    write(r, 'benchmarks/FakeTool/RESULTS.md', '# FakeTool result\n\nMeasured 2026-07-03.\n');
    write(r, 'install.mjs', "run('claude', ['plugin', 'marketplace', 'add', 'HetCreep/CoalMine']);\n");
    write(r, 'scripts/update-readme.mjs', "fetchRepoClonesSafe('HetCreep/CoalMine');\n");
    write(r, 'README.md', '# Landing\n\n[CoalMine](https://github.com/TheColliery/CoalMine)\n'); // conforming
  });
  try {
    const f = verifyLanding(root);
    for (const surface of ['profile/README.md', 'install.mjs', 'scripts/update-readme.mjs']) {
      assert.ok(f.some((x) => x.startsWith(surface + ': names the retired address')), surface + ' must be flagged: ' + f.join(' | '));
    }
    assert.ok(!f.some((x) => x.startsWith('README.md:')), 'a conforming surface is not flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 2026-11-16l: an entry guard compares what the process was started with against what this file really is (node/runtime.md section 4). Started through a junction or a symlink to
// this folder, argv[1] is the link's spelling and import.meta.url is the real file, so a guard that compares them as typed is false and the script exits 0 having done nothing.
// The witness runs the script through a link and asks for output: the work either ran or failed loud, never a silent no-op.
function throughALink(t, script, run) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'entry-link-'));
  try {
    const link = path.join(dir, 'via');
    try { symlinkSync(path.dirname(fileURLToPath(import.meta.url)), link, 'junction'); } catch (e) { t.skip('no link can be made here: ' + e.code); return; }
    run(spawnSync(process.execPath, ['--max-old-space-size=512', path.join(link, script)], { cwd: dir, encoding: 'utf8', timeout: 60000, env: sandboxEnv(dir, { PAT_TOKEN: '' }) }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('verify-landing.mjs started through a link to its folder runs its check instead of exiting 0 in silence', (t) => {
  throughALink(t, 'verify-landing.mjs', (r) => {
    assert.match(r.stdout + r.stderr, /\[verify-landing\]/, 'a run through a link did nothing and said nothing: exit ' + r.status);
  });
});

// 2026-11-16m: the entry guard FAILS CLOSED. Imported where process.argv[1] is a path that does not exist, realpath throws; a guard that answers true there runs the script on import
// (verify-landing would run its gate, update-readme would rewrite the READMEs of the working folder). The compare falls back to file identity and then to the plain paths.
test('verify-landing.mjs imported with an argv path that does not exist does not run: the entry guard fails closed -- RED before 16m', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'entry-probe-'));
  try {
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', '--input-type=module', '-e', `await import(${JSON.stringify(new URL('./verify-landing.mjs', import.meta.url).href)})`, 'nosuchfile'], { encoding: 'utf8', timeout: 60000, cwd: dir, env: sandboxEnv(dir, { PAT_TOKEN: '' }) });
    assert.strictEqual(r.stdout + r.stderr, '', 'the import ran the script: ' + (r.stdout + r.stderr).slice(0, 120));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a front page that is missing, empty or without its Benchmarks section is a failure, and so is a missing benchmarks folder', () => {
  const page = '# Org\n\n## Benchmarks\n\n| Tool | Result |\n|---|---|\n| **Real** | 2026-07-03 |\n', list = '# Repo\n\n## Series Benchmarks\n\n* **Real** -- ok.\n';
  const whole = (r) => { write(r, 'profile/README.md', page); write(r, 'README.md', list); write(r, 'benchmarks/Real/RESULTS.md', '# ok\nmeasured 2026-07-03\n'); };
  assert.deepEqual(verifyLanding(fixture(whole)), []);
  assert.match(verifyLanding(fixture((r) => { whole(r); rmSync(join(r, 'profile/README.md')); })).join('\n'), /profile\/README\.md is missing/);
  assert.match(verifyLanding(fixture((r) => { whole(r); write(r, 'profile/README.md', ''); })).join('\n'), /no "## … Benchmarks" section in profile\/README\.md/);
  assert.match(verifyLanding(fixture((r) => { whole(r); rmSync(join(r, 'benchmarks'), { recursive: true }); })).join('\n'), /there is no benchmarks\/ folder/);
});
