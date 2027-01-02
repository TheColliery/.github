#!/usr/bin/env node
// verify-landing.mjs — the mechanical gate for the .github landing repo.
//
// It enforces the .github-LOCAL marks a human kept catching by eye (the recurring
// "you shipped X without sweeping Y" class), so a machine catches them first:
//   1. No Thai (U+0E00–U+0E7F) in the VISITOR front doors (profile/, benchmarks/, root README.md)
//      unless the file declares "<!-- lang-exempt: reason -->" — the landing is language-universal.
//   2. Every benchmarks/<Tool>/ has a row in the profile/README.md Benchmarks table (the CH miss).
//   3. Every benchmarks/<Tool>/ carries a dated record (a benchmark without its date rots).
//   4. No landing / install surface names the retired HetCreep/CoalMine address (an org repo since 2026-09-17).
//
// Fail-loud: any issue → non-zero exit + a listed reason (scripts-quality.md discipline).
//
// Thai SCOPE — only the visitor front doors above. The design/reference docs (hooks-safety.md,
// scripts-quality.md, DOC-PATTERN.md, …) are bilingual BY DESIGN (Phoenix-13 canonical names,
// quoted rules) and are out of scope. Inside scope, a file that legitimately needs Thai — a
// translation-benchmark record quoting scored Thai model-output as DATA — names it with a
// "<!-- lang-exempt: reason -->" marker (the "name the intentional divergence" rule); anything
// unmarked is a leak.
//
// HONEST SCOPE — this gate sees only THIS repo, so it covers the .github-local mechanical marks.
// Cross-repo README front doors (each tool's own repo) and prose judgment ("reads right to a
// visitor") are NOT gated — a green run is NOT "all SWEEP-MARKS swept". Those stay with
// SWEEP-MARKS.md + the human.

import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.argv[2] ?? join(fileURLToPath(new URL('.', import.meta.url)), '..');

const THAI = /[฀-๿]/;
// A YYYY-MM-DD shape, bounds-checked (month 01-12, day 01-31) so a fabricated date
// like "2026-99-99" can't satisfy "carries a dated record". Plain range check, not
// a real calendar (no month-length awareness, e.g. Feb 30 passes) — this is a
// landing gate, not a date parser (CoalBoard nasa audit finding M12).
function hasValidDate(text) {
  for (const m of text.matchAll(/20\d\d-(\d\d)-(\d\d)/g)) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return true;
  }
  return false;
}
// 'fixtures' = benchmark test PAYLOADS (e.g. CoalWash's Thai-mixed memory store,
// CoalLedger's planted-defect docs) — deliberately messy/multilingual DATA a
// scorer runs against, not front-door prose a visitor reads. English-only
// gating applies to what we SAY, never to what we TEST.
const SKIP_DIRS = new Set(['.git', '.claude', '.agents', 'node_modules', 'fixtures']);

/** Recursively collect *.md paths under `dir`, skipping VCS/dep/private dirs. */
function mdFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) mdFiles(p, acc);
    else if (name.endsWith('.md')) acc.push(p);
  }
  return acc;
}

/** Run the four checks against a repo root; returns an array of failure strings. */
export function verifyLanding(root) {
  const failures = [];
  const fail = (m) => failures.push(m);
  const rel = (f) => relative(root, f).replaceAll('\\', '/');

  // --- 1. No Thai in the visitor front doors (profile/ + benchmarks/ + root README.md) ---
  const thaiTargets = [...mdFiles(join(root, 'profile')), ...mdFiles(join(root, 'benchmarks'))];
  const rootReadme = join(root, 'README.md');
  if (existsSync(rootReadme)) thaiTargets.push(rootReadme);
  for (const f of thaiTargets) {
    const text = readFileSync(f, 'utf8');
    if (text.includes('<!-- lang-exempt')) continue; // intentional Thai, named
    text.split(/\r?\n/).forEach((line, i) => {
      if (THAI.test(line)) {
        fail(`THAI in front-door ${rel(f)}:${i + 1} — landing/benchmarks are English-only (mark intentional Thai with "<!-- lang-exempt: reason -->")`);
      }
    });
  }

  // --- 4. The retired CoalMine address (UMB-167). CoalMine moved into the org on 2026-09-17 and the old
  //     HetCreep/CoalMine address only redirects; every surface a visitor installs from or reads names the
  //     org address (SWEEP-MARKS Event 4 marks 1-4: the Active list, the suite table, the install path, the traffic script).
  const RETIRED_ADDRESS = /HetCreep\/CoalMine\b/;
  for (const relPath of ['README.md', 'profile/README.md', 'install.mjs', 'scripts/update-readme.mjs', 'templates/published-code/README.md']) {
    const p = join(root, relPath);
    if (existsSync(p) && RETIRED_ADDRESS.test(readFileSync(p, 'utf8'))) {
      fail(relPath + ': names the retired address HetCreep/CoalMine (an org repo since 2026-09-17 — write TheColliery/CoalMine)');
    }
  }

  // --- 2 & 3. Every benchmark dir is listed in EVERY surface that ENUMERATES benchmarks,
  //     and carries a dated record. Enumerating surfaces = the profile table (## Benchmarks) AND
  //     the repo README's list (## Series Benchmarks). A benchmark missing from ANY of them is a
  //     SWEEP-MARKS Event-1 miss — the earlier profile-only check silently skipped README.md's
  //     "Series Benchmarks" list, which is exactly how CoalHearth/CoalFace stayed unlisted there.
  const benchDir = join(root, 'benchmarks');
  if (!existsSync(join(root, 'profile/README.md'))) fail('profile/README.md is missing (the org page every visitor reads)');
  if (!existsSync(benchDir)) fail('there is no benchmarks/ folder, so no benchmark was checked'); else {
    const tools = readdirSync(benchDir).filter((t) => {
      try { return statSync(join(benchDir, t)).isDirectory(); } catch { return false; }
    });
    const SURFACES = ['profile/README.md', 'README.md'];
    for (const relPath of SURFACES) {
      const p = join(root, relPath);
      if (!existsSync(p)) continue;
      // the "… Benchmarks" section (the "## Benchmarks" table OR "## Series Benchmarks" list) →
      // to the next "## " or EOF. Precise: require the exact heading word "Benchmarks" (plural,
      // no /i) so a future lowercase/singular "## Benchmarking notes" heading can't hijack the match.
      const sec = readFileSync(p, 'utf8').match(/##[^\n]*Benchmarks\b[\s\S]*?(?=\n##\s|$)/);
      if (!sec) { // the repo README may leave the list out; the org page may not
        if (relPath === SURFACES[0]) fail('no "## … Benchmarks" section in profile/README.md (the org-landing enumeration is gone)');
        continue;
      }
      // Parse the SAME row/list shapes the reverse check below reads: a bold **Tool** mention
      // anywhere in the section's prose is not an enumeration row (UMB-112 row 9, CodeRabbit).
      const ROW_TOOL = /^(?:\|\s*|[-*]\s+)\*\*([A-Za-z][\w-]*)\*\*/gm;
      const listed = new Set([...sec[0].matchAll(ROW_TOOL)].map((x) => x[1]));
      for (const tool of tools) {
        if (!listed.has(tool)) {
          fail(`benchmark '${tool}' is NOT listed in the Benchmarks section of ${relPath} (SWEEP-MARKS Event-1 enumeration miss — every enumerating surface must list every benchmark)`);
        }
      }
      // BIDIRECTIONAL (the reverse of the enumeration check): every first-column
      // **Tool** entry in the Benchmarks section — a table row `| **X** |` or a list
      // item `- **X**` / `* **X**` — must have a backing benchmarks/<X>/ dir. Catches an ORPHAN
      // row (a benchmark removed but its landing row left behind) or a typo'd tool name that
      // renders fine but points at no record. record→row alone let those pass. The `*` bullet
      // is load-bearing: README.md's "Series Benchmarks" list uses `* **X**`, not `- **X**` —
      // omitting it left the reverse check blind to an orphan row on the repo README.
      let rm;
      while ((rm = ROW_TOOL.exec(sec[0])) !== null) {
        if (!tools.includes(rm[1])) {
          fail(`Benchmarks section of ${relPath} lists '${rm[1]}' but there is NO benchmarks/${rm[1]}/ dir (orphan or typo'd row — the reverse enumeration miss)`);
        }
      }
    }
    for (const tool of tools) {
      const files = mdFiles(join(benchDir, tool));
      const dated = files.some((f) => hasValidDate(readFileSync(f, 'utf8')));
      // A DIGEST IS NOT A RECORD. `dated` above is deliberately loose — it accepts a date
      // anywhere, which is what the grandfathered layouts need (CoalHearth is a single-run
      // bench whose results/ is empty and whose digest carries the run; CoalMine's records
      // are machine .json; CoalTipple's raw lives outside results/). But "does a RECORD
      // exist?" is a different question, and answering it with `dated` misread a digest's
      // own prose as its own evidence: CoalLedger honestly says the org run is pending while
      // dating a SEPARATE in-repo fixture gate, and the gate failed that correct page.
      // RESULTS.md's frozen comment already names the authority — fill the digest "from an
      // actual run record in results/" — so a record is a dated file OUTSIDE the digest.
      const hasRecord = files.some(
        (f) => !/[\\/]RESULTS\.md$/.test(f) && hasValidDate(readFileSync(f, 'utf8')),
      );
      // A benchmark may launch RECORDLESS when its digest SAYS so — an honest,
      // named "first run pending" beats an invented date (CoalWash launched with
      // protocol + fixtures + scorer, run pending). The date rule bites the
      // moment a real record lands.
      // Read from the DIGEST only (RESULTS.md): the phrase in a protocol README's prose must not
      // exempt a digest that carries no date and no record (UMB-112 row 10, CodeRabbit).
      const digest = files.find((f) => /[\\/]RESULTS\.md$/.test(f));
      const namedPending = digest !== undefined && /first run pending/i.test(readFileSync(digest, 'utf8'));
      // A permanent "pending" is the OTHER half of the fabrication gap: once a real
      // dated record lands, a digest that still claims "first run pending" is either
      // stale bookkeeping or a fabricated row hiding behind the honest-placeholder
      // exemption forever. Pending is only legal while there is truly nothing dated.
      if (namedPending && hasRecord) {
        fail(`benchmark '${tool}': digest says "first run pending" but a dated record exists — fill the digest from the record`);
      } else if (!dated && !namedPending) {
        fail(`benchmark '${tool}' has NO dated record (a benchmark must carry its test date, or its digest must say "first run pending")`);
      }
    }
  }
  return failures;
}

// --- CLI entry (only when run directly, not when imported by the test) ---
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
  const failures = verifyLanding(ROOT);
  if (failures.length) {
    console.error(`[verify-landing] FAIL — ${failures.length} issue(s):`);
    for (const f of failures) console.error('  ✗ ' + f);
    console.error('\nScope: .github-LOCAL mechanical marks only (no-Thai · org-row · dated · CoalMine address).');
    console.error('Cross-repo README front doors + prose judgment are NOT gated — see SWEEP-MARKS.md + the human.');
    process.exit(1);
  }
  console.log('[verify-landing] OK — no unmarked Thai in the front doors; every benchmark has an org-row + a dated record.');
  console.log('Scope note: .github-local mechanical marks only; a green run is NOT "all SWEEP-MARKS swept".');
}
