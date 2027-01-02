import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function authHeaders() {
  const token = process.env.PAT_TOKEN;
  if (!token) {
    console.error('Error: No authentication token (PAT_TOKEN) detected.');
    process.exit(1);
  }
  return {
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'TheColliery-Stats-Updater',
    'Authorization': `token ${token}`
  };
}

// Network data ends up as text in a README badge URL, and encodeURIComponent leaves
// ( ) ! * ~ ' unescaped -- a string could break the markdown link. Parse ONCE at the
// boundary (only a safe non-negative integer gets through: GitHub sends both numbers, a 0 too) so
// nothing downstream ever handles response text. Never echoes the offending value.
function asCount(value, field, repo) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`${repo}: traffic ${field} is not a non-negative integer (got ${typeof value})`);
}

async function fetchRepoClones(repo) {
  const url = `https://api.github.com/repos/${repo}/traffic/clones`;
  console.log(`Fetching clones for ${repo}...`);
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`Failed to fetch clones for ${repo} (${res.status}: ${res.statusText})`);
  }
  const body = await res.json();
  return { count: asCount(body?.count, 'count', repo), uniques: asCount(body?.uniques, 'uniques', repo) };
}

// Null for a repository without a figure, so the caller can name every one that failed before it stops.
async function fetchRepoClonesSafe(repo) {
  try {
    return await fetchRepoClones(repo);
  } catch (err) {
    console.error(`FAIL fetch ${repo}: ${err.message}`);
    process.exitCode = 1;
    return null;
  }
}

function formatStat(num) {
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}k+`;
  }
  return `${num}+`;
}

// Each badge token, its drift-detecting regex, and the replacement value builder.
// The two READMEs carry DIFFERENT badge sets (profile = global combined only;
// root = per-tool only), so a per-file "every regex must match" check is wrong.
// Instead each replacement returns its hit count; main() asserts the AGGREGATE
// across both files equals the expected total — a drifted regex (0 hits everywhere)
// then fails loud instead of silently no-op'ing.
function badgeSpecs(stats) {
  return [
    { name: 'Downloads (global)', re: /(?<![\w_])Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `Downloads-${encodeURIComponent(stats.combinedClones + ' / 14d')}-orange` },
    { name: 'Developers (global)', re: /(?<![\w_])Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `Developers-${encodeURIComponent(stats.combinedUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalMine_Downloads', re: /CoalMine_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalMine_Downloads-${encodeURIComponent(stats.mineClones + ' / 14d')}-orange` },
    { name: 'CoalMine_Developers', re: /CoalMine_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalMine_Developers-${encodeURIComponent(stats.mineUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalTipple_Downloads', re: /CoalTipple_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalTipple_Downloads-${encodeURIComponent(stats.tippleClones + ' / 14d')}-orange` },
    { name: 'CoalTipple_Developers', re: /CoalTipple_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalTipple_Developers-${encodeURIComponent(stats.tippleUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalBoard_Downloads', re: /CoalBoard_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalBoard_Downloads-${encodeURIComponent(stats.boardClones + ' / 14d')}-orange` },
    { name: 'CoalBoard_Developers', re: /CoalBoard_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalBoard_Developers-${encodeURIComponent(stats.boardUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalHearth_Downloads', re: /CoalHearth_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalHearth_Downloads-${encodeURIComponent(stats.hearthClones + ' / 14d')}-orange` },
    { name: 'CoalHearth_Developers', re: /CoalHearth_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalHearth_Developers-${encodeURIComponent(stats.hearthUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalFace_Downloads', re: /CoalFace_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalFace_Downloads-${encodeURIComponent(stats.faceClones + ' / 14d')}-orange` },
    { name: 'CoalFace_Developers', re: /CoalFace_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalFace_Developers-${encodeURIComponent(stats.faceUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalWash_Downloads', re: /CoalWash_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalWash_Downloads-${encodeURIComponent(stats.washClones + ' / 14d')}-orange` },
    { name: 'CoalWash_Developers', re: /CoalWash_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalWash_Developers-${encodeURIComponent(stats.washUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalLedger_Downloads', re: /CoalLedger_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalLedger_Downloads-${encodeURIComponent(stats.ledgerClones + ' / 14d')}-orange` },
    { name: 'CoalLedger_Developers', re: /CoalLedger_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalLedger_Developers-${encodeURIComponent(stats.ledgerUniques + ' / 14d')}-brightgreen` },
    { name: 'CoalGob_Downloads', re: /CoalGob_Downloads-[0-9a-zA-Z.%+]+-orange/g, val: `CoalGob_Downloads-${encodeURIComponent(stats.gobClones + ' / 14d')}-orange` },
    { name: 'CoalGob_Developers', re: /CoalGob_Developers-[0-9a-zA-Z.%+]+-brightgreen/g, val: `CoalGob_Developers-${encodeURIComponent(stats.gobUniques + ' / 14d')}-brightgreen` },
  ];
}

// Returns a map of badge name → hit count in this file (0 = not present here).
function updateFileStats(filePath, stats) {
  const hits = {};
  try {
    let content = readFileSync(filePath, 'utf8');
    for (const spec of badgeSpecs(stats)) {
      const matched = content.match(spec.re);
      hits[spec.name] = matched ? matched.length : 0;
      content = content.replace(spec.re, spec.val);
    }
    writeFileSync(filePath, content, 'utf8');
    console.log(`Updated stats in ${filePath} successfully.`);
  } catch (err) {
    console.error(`FAIL updating stats in ${filePath}: ${err.message}`);
    process.exitCode = 1;
  }
  return hits;
}

// Fail loud if any badge was replaced NOWHERE across all files: a regex that
// stops matching (badge markup drifted) would otherwise silently no-op.
function assertEveryBadgeMatched(perFileHits, stats) {
  const totals = {};
  for (const spec of badgeSpecs(stats)) totals[spec.name] = 0;
  for (const hits of perFileHits) {
    for (const [name, n] of Object.entries(hits)) totals[name] += n;
  }
  const missing = Object.entries(totals).filter(([, n]) => n === 0).map(([name]) => name);
  if (missing.length) {
    console.error(`FAIL: badge regex matched nothing in any file — markup drifted? Unmatched: ${missing.join(', ')}`);
    process.exitCode = 1;
  }
}

async function main() {
  const all = await Promise.all([
    fetchRepoClonesSafe('TheColliery/CoalMine'),
    fetchRepoClonesSafe('TheColliery/CoalTipple'),
    fetchRepoClonesSafe('TheColliery/CoalBoard'),
    fetchRepoClonesSafe('TheColliery/CoalHearth'),
    fetchRepoClonesSafe('TheColliery/CoalFace'),
    fetchRepoClonesSafe('TheColliery/CoalWash'),
    fetchRepoClonesSafe('TheColliery/CoalLedger'),
    fetchRepoClonesSafe('TheColliery/CoalGob'),
  ]);
  // a missing figure would read as a zero, and make both totals too small
  const none = all.filter((figure) => figure === null).length;
  if (none) { console.error(`FAIL: ${none} of ${all.length} repositories gave no figure (named above), so nothing was written`); return; }
  const [mineData, tippleData, boardData, hearthData, faceData, washData, ledgerData, gobData] = all;

  const totalClones = (mineData.count || 0) + (tippleData.count || 0) + (boardData.count || 0) + (hearthData.count || 0) + (faceData.count || 0) + (washData.count || 0) + (ledgerData.count || 0) + (gobData.count || 0);
  const totalUniques = (mineData.uniques || 0) + (tippleData.uniques || 0) + (boardData.uniques || 0) + (hearthData.uniques || 0) + (faceData.uniques || 0) + (washData.uniques || 0) + (ledgerData.uniques || 0) + (gobData.uniques || 0);

  const stats = {
    combinedClones: formatStat(totalClones),
    combinedUniques: formatStat(totalUniques),
    mineClones: formatStat(mineData.count || 0),
    mineUniques: formatStat(mineData.uniques || 0),
    tippleClones: formatStat(tippleData.count || 0),
    tippleUniques: formatStat(tippleData.uniques || 0),
    boardClones: formatStat(boardData.count || 0),
    boardUniques: formatStat(boardData.uniques || 0),
    hearthClones: formatStat(hearthData.count || 0),
    hearthUniques: formatStat(hearthData.uniques || 0),
    faceClones: formatStat(faceData.count || 0),
    faceUniques: formatStat(faceData.uniques || 0),
    washClones: formatStat(washData.count || 0),
    washUniques: formatStat(washData.uniques || 0),
    ledgerClones: formatStat(ledgerData.count || 0),
    ledgerUniques: formatStat(ledgerData.uniques || 0),
    gobClones: formatStat(gobData.count || 0),
    gobUniques: formatStat(gobData.uniques || 0)
  };

  console.log(`CoalMine - Clones: ${stats.mineClones}, Uniques: ${stats.mineUniques}`);
  console.log(`CoalTipple - Clones: ${stats.tippleClones}, Uniques: ${stats.tippleUniques}`);
  console.log(`CoalBoard - Clones: ${stats.boardClones}, Uniques: ${stats.boardUniques}`);
  console.log(`CoalHearth - Clones: ${stats.hearthClones}, Uniques: ${stats.hearthUniques}`);
  console.log(`CoalFace - Clones: ${stats.faceClones}, Uniques: ${stats.faceUniques}`);
  console.log(`CoalWash - Clones: ${stats.washClones}, Uniques: ${stats.washUniques}`);
  console.log(`CoalLedger - Clones: ${stats.ledgerClones}, Uniques: ${stats.ledgerUniques}`);
  console.log(`CoalGob - Clones: ${stats.gobClones}, Uniques: ${stats.gobUniques}`);
  console.log(`Combined - Clones: ${stats.combinedClones}, Uniques: ${stats.combinedUniques}`);

  // Update both profile/README.md and root README.md.
  const profileReadmePath = join(process.cwd(), 'profile', 'README.md');
  const rootReadmePath = join(process.cwd(), 'README.md');

  const profileHits = updateFileStats(profileReadmePath, stats);
  const rootHits = updateFileStats(rootReadmePath, stats);
  assertEveryBadgeMatched([profileHits, rootHits], stats);
}

// Run only when invoked directly (not when imported by the test).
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
  main();
}

export { badgeSpecs, updateFileStats, assertEveryBadgeMatched, fetchRepoClones };
