#!/usr/bin/env node
// release-conform.mjs — the R8 machine (task-37 audit, board #9): RELEASE-PATTERN.md had
// zero enforcement anywhere in the tree until this file. Reads every repo's PUBLISHED
// GitHub Releases (unauthenticated, public, GET only) and checks the MECHANICAL half of
// the pattern only: title shape (bare-version, repo-prefix, separator), prerelease===false
// on a published Release (except the repo's ONE launch-form Release, its oldest — the 2026-09-21
// ruling), body non-empty, emoji-in-heading, and (UMB-050/053) whether the
// body carries the PS-5.1 ETS-object-leak signature — this audit CANNOT byte-compare a
// published body against "the intended text" (it never saw the intent, only the published
// result), so it detects the known defect's structural shape instead; the byte/length
// compare against intent is the PUBLISHER's own MUST (RELEASE-PATTERN.md "A Release body
// is re-read after every write"), run at publish time, not here. Lead quality, CHANGELOG
// 1:1 fidelity, and honest framing stay a human call — never scored here.
//
// Zero-dep (Phoenix #2): fetch is a Node builtin global, no import needed. AUTH IS OPTIONAL
// (amended 2026-08-31, CWK-036 blocker): a GITHUB_TOKEN in the environment is USED when
// present (Bearer header) and the script degrades to unauthenticated reads when absent —
// never required, never embedded, never written anywhere (no-external-assumption). Why the
// amendment: the anonymous cap is 60 req/hr per IP, and a whole-flock release-body sweep
// (~192 releases + per-head re-runs) is precisely the workload that exhausts it — every
// belt head hit 403 and the gate became unrunnable for the one job it exists to gate.
//
// Fail-loud CLI discipline (scripts-quality.md §1): non-zero exit on any finding, one repo's
// failure never kills the run, enumerated FAIL lines, never a raw stack trace.
//
// Report-only: this script never opens or edits a Release. Findings are printed; nothing
// is fixed by this run (task-37 R8 scope).

import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// The seven Coal rooms + CoalGob (public beta since 2026-09-21) + the org landing repo, all under
// TheColliery. CoalMine moved in from HetCreep/CoalMine on 2026-09-17 (the old address only
// redirects; a read of it is a read of a dead name) and CoalGob is the launch-form exhibit
// (checkRelease's ctx.launchTag), so a room missing here is a room whose Releases nobody checks.
const REPOS = [
  { owner: 'TheColliery', repo: 'CoalMine' },
  { owner: 'TheColliery', repo: 'CoalTipple' },
  { owner: 'TheColliery', repo: 'CoalBoard' },
  { owner: 'TheColliery', repo: 'CoalHearth' },
  { owner: 'TheColliery', repo: 'CoalFace' },
  { owner: 'TheColliery', repo: 'CoalWash' },
  { owner: 'TheColliery', repo: 'CoalLedger' },
  { owner: 'TheColliery', repo: 'CoalGob' },
  { owner: 'TheColliery', repo: '.github' },
];

async function fetchReleases(owner, repo, { getAllPages, pageNote }) {
  const headers = {
    'User-Agent': 'TheColliery-release-conform',
    Accept: 'application/vnd.github+json',
  };
  // Optional auth (2026-08-31): lifts the 60/hr anonymous cap to the authenticated one.
  // Env-only, never logged, never persisted; absent = the original unauthenticated read.
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const get = async (p) => { const res = await fetch('https://api.github.com' + p, { headers }); return { status: res.status, json: res.ok ? await res.json() : null }; };
  const read = await getAllPages(get, `/repos/${owner}/${repo}/releases`, (j) => j); // every page: the launch form is judged by the oldest Release
  if (read.partial) throw new Error(`GET /releases → ${pageNote(read)}${read.status === 403 && !process.env.GITHUB_TOKEN ? ' (anonymous rate cap? set GITHUB_TOKEN — optional, lifts it)' : ''}`);
  return read.items;
}

async function main() {
  // node/runtime.md §1: a gate entry imports node builtins only at top level; the local
  // lib import is dynamic, inside the try, so a missing/corrupt lib produces a FAIL line
  // instead of an uncaught ERR_MODULE_NOT_FOUND stack trace with zero output.
  let checkRelease;
  let launchFormTag;
  let paging;
  try {
    const lib = await import(pathToFileURL(path.join(HERE, 'lib', 'release-conform-lib.mjs')).href);
    checkRelease = lib.checkRelease;
    launchFormTag = lib.launchFormTag;
    paging = await import(pathToFileURL(path.join(HERE, 'lib', 'paginate.mjs')).href);
  } catch (e) {
    console.error(`[release-conform] FAIL: cannot load its library (lib/release-conform-lib.mjs, lib/paginate.mjs): ${e.message}`);
    process.exitCode = 1;
    return;
  }

  const authMode = process.env.GITHUB_TOKEN ? 'authenticated' : 'unauthenticated, public reads only';
  console.log(`[release-conform] checking ${REPOS.length} repos (${authMode})...\n`);

  let totalFindings = 0;
  let publishedCount = 0;
  let failedRepos = 0;

  for (const { owner, repo } of REPOS) {
    try {
      const releases = await fetchReleases(owner, repo, paging);
      const published = releases.filter((r) => !r.draft);
      // THE LAUNCH FORM: the one prerelease Release a repo may carry is its OLDEST (RELEASE-PATTERN.md).
      const launchTag = launchFormTag(published);
      console.log(`${owner}/${repo} — ${releases.length} release(s), ${published.length} published`);
      for (const release of published) {
        publishedCount++;
        const findings = checkRelease(release, repo, { launchTag });
        if (findings.length === 0) {
          console.log(`  ✓ ${release.tag_name}`);
        } else {
          for (const f of findings) {
            console.error(`  ✗ ${release.tag_name}: ${f}`);
            totalFindings++;
          }
        }
      }
    } catch (e) {
      console.error(`FAIL ${owner}/${repo}: ${e.message}`);
      failedRepos++;
      process.exitCode = 1;
    }
  }

  console.log(
    `\n[release-conform] Done: ${REPOS.length - failedRepos}/${REPOS.length} repo(s) checked, ` +
    `${publishedCount} published release(s), ${totalFindings} finding(s).`,
  );
  console.log('Report-only — nothing was fixed. Mechanical checks only; lead quality, CHANGELOG');
  console.log('1:1 fidelity, and honest framing stay a human review call.');

  if (totalFindings > 0 || failedRepos > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
});
