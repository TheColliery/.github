#!/usr/bin/env node
// gate-check-source.mjs — UMB-216 (c), AR-75 (3) (the owner's "ทำ", 2026-09-25): every required status
// check on a `dependabot-auto-merge-gate` ruleset names its SOURCE, the GitHub Actions app
// (`integration_id` 15368), never "any source". As read on 2026-09-25 all nine gates then existing carried
// `integration_id: null`, so any of the five apps installed on the org could post a passing
// `all-green` and satisfy the gate. Read at the API on 2026-12-03, after the owner's signatures of that day,
// all ten gates (the org repo, the eight Coal* rooms, Kolwen) name 15368 on every required check; this script is
// what prepares the body when a gate drifts back.
//
// DRY RUN by default: reads every public repo's rulesets, judges each gate, builds the exact PUT
// body (the ruleset as read, with only the integration_id added on each required check -- never a
// partial PUT), prints one line per repo and writes every body to --out (default
// gate-check-source-bodies.json). Nothing is written to GitHub.
//
// --apply --repo <name>: ONE repo per run, on the owner's word for that repo. Needs GITHUB_TOKEN
// (the write token, read by name, never printed). PUTs the prepared body, reads the ruleset back and
// judges it again; a read-back that still differs is a FAIL, never "sent".
//
// Usage: node scripts/gate-check-source.mjs [--org TheColliery] [--out <file>] [--apply --repo <name>]
// Zero-dependency (Phoenix #2); fail-loud CLI (scripts-quality.md §1).
import fs from 'node:fs';
import { GATE_CHECK_SOURCE, gateCheckSourceVerdicts, gateCheckSourceBody, rulesetCoversRules } from './lib/ruleset-match.mjs';
import { getAllPages, pageNote } from './lib/paginate.mjs';
import { readRulesetDetails } from './lib/ruleset-read.mjs';
import { readTokenFor } from './lib/read-token.mjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const API = 'https://api.github.com';

function parseArgs(argv) {
  const a = { org: 'TheColliery', out: 'gate-check-source-bodies.json', apply: false, repo: '' };
  // a value flag takes the next argument as its value, and refuses a missing one or one that is itself a flag (UMB3-032)
  const value = (k, i) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('-')) throw new Error(`${k} needs a value: ${k} <${k.slice(2)}>`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--apply') a.apply = true;
    else if (k === '--org') a.org = value(k, i++);
    else if (k === '--out') a.out = value(k, i++);
    else if (k === '--repo') a.repo = value(k, i++);
    else if (k === '-h' || k === '--help') { a.help = true; }
    else throw new Error(`unknown flag ${k}`);
  }
  return a;
}

function usage() {
  return 'usage: ' + SELF + ' [--org TheColliery] [--out gate-check-source-bodies.json] [--apply --repo <name>]\n' +
    'Dry run by default: judges every gate ruleset and writes the PUT bodies. --apply writes ONE repo, needs GITHUB_TOKEN.\n' +
    'Report a problem: https://github.com/TheColliery/.github/issues';
}

async function req(token, method, p, body) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  let json = null;
  try { json = await r.json(); } catch {}
  return { status: r.status, ok: r.ok, json };
}

async function gatesOf(token, org, repo) {
  const info = await req(token, 'GET', `/repos/${org}/${repo}`);
  if (!info.ok) throw new Error(`GET /repos/${org}/${repo} -> HTTP ${info.status}`);
  const defaultBranch = info.json.default_branch;
  // the repository's OWN rulesets, every page, every detail or a named error: an inherited organization ruleset cannot be written through this endpoint, and a detail that failed to read
  // used to be dropped, so a gate could vanish and the repo read as "no gate" (UMB3-006)
  const details = await readRulesetDetails((p) => req(token, 'GET', p), `/repos/${org}/${repo}`, { includeParents: false });
  return { defaultBranch, details, gates: details.filter((rs) => rulesetCoversRules(rs, ['required_status_checks'], defaultBranch)) };
}

// UMB-257 F (CodeQL js/http-to-file-access, alert #20; the shape that closed alert #2, commit 4d9e434): the PUT body is ruleset
// JSON from the API, written to a file for the owner to read. Every leaf is checked once, at the boundary: a string from a
// closed alphabet, a safe integer, a boolean or null. A body with anything else is REFUSED for that repository, never trimmed
// (a PUT replaces the whole ruleset, so a dropped field is a lost rule), and the offending text is never echoed: only its path.
const SAFE_TEXT = /^[A-Za-z0-9._:/() #+*~@-]{0,200}$/;
export function unsafeLeaf(value, at = 'body') {
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? null : at;
  if (typeof value === 'string') return SAFE_TEXT.test(value) ? null : at;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) { const bad = unsafeLeaf(value[i], `${at}[${i}]`); if (bad) return bad; }
    return null;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (!SAFE_TEXT.test(k)) return `${at}.(a key outside the safe alphabet)`;
      const bad = unsafeLeaf(v, `${at}.${k}`);
      if (bad) return bad;
    }
    return null;
  }
  return at;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); return; }
  // the owner's token by the table the settings check uses (lib/read-token.mjs); the retired bare name GITHUB_READ_TOKEN is never read
  const readToken = readTokenFor(args.org).value;
  if (args.apply) {
    if (!args.repo) throw new Error('--apply needs --repo <name>: one repo per run, on the owner\'s word for that repo');
    if (!process.env.GITHUB_TOKEN) throw new Error('--apply needs GITHUB_TOKEN (the write token) in the environment; nothing was written');
  }
  let repos = [args.repo];
  if (!args.repo) {
    const orgRepos = await getAllPages((p) => req(readToken, 'GET', p), `/orgs/${args.org}/repos?type=public`, (j) => j);
    if (orgRepos.partial) throw new Error(`could not list ${args.org}'s public repos (${pageNote(orgRepos)})`);
    repos = orgRepos.items.map((r) => r.name).sort();
  }
  if (repos.length === 0) throw new Error(`could not list ${args.org}'s public repos`);
  const bodies = {};
  let fails = 0;
  for (const repo of repos) {
    let g;
    try { g = await gatesOf(readToken, args.org, repo); } catch (e) { console.log(`${repo}: FAIL ${e.message}`); fails++; continue; }
    if (g.gates.length === 0) { console.log(`${repo}: no gate ruleset on ${g.defaultBranch} (nothing to source)`); continue; }
    for (const gate of g.gates) {
      const [verdict] = gateCheckSourceVerdicts([gate], g.defaultBranch);
      if (verdict.ok) { console.log(`${repo}: "${gate.name}" (id ${gate.id}) IN-SYNC -- every required check names ${GATE_CHECK_SOURCE.app}`); continue; }
      const body = gateCheckSourceBody(gate);
      const unsafe = unsafeLeaf(body);
      if (unsafe) { console.log(`${repo}: FAIL ruleset ${Number.isSafeInteger(gate.id) ? gate.id : '(id outside the safe alphabet)'} has text outside the safe alphabet at ${unsafe}; no body was prepared for it`); fails++; continue; }
      bodies[`${repo}/${gate.id}`] = { repo, rulesetId: gate.id, url: `PUT /repos/${args.org}/${repo}/rulesets/${gate.id}`, body };
      if (!args.apply) { console.log(`${repo}: "${gate.name}" (id ${gate.id}) DRY-RUN -- would PUT /repos/${args.org}/${repo}/rulesets/${gate.id}: ${verdict.text}`); continue; }
      const w = await req(process.env.GITHUB_TOKEN, 'PUT', `/repos/${args.org}/${repo}/rulesets/${gate.id}`, body);
      if (!w.ok) { console.log(`${repo}: FAIL PUT /repos/${args.org}/${repo}/rulesets/${gate.id} -> HTTP ${w.status} ${w.json?.message || ''}`); fails++; continue; }
      const rb = await req(process.env.GITHUB_TOKEN, 'GET', `/repos/${args.org}/${repo}/rulesets/${gate.id}`);
      const [after] = rb.ok ? gateCheckSourceVerdicts([rb.json], g.defaultBranch) : [{ ok: false, text: `read-back HTTP ${rb.status}` }];
      if (!after.ok) { console.log(`${repo}: FAIL "${gate.name}" PUT answered ${w.status} but the read-back still differs: ${after.text}`); fails++; continue; }
      console.log(`${repo}: "${gate.name}" (id ${gate.id}) APPLIED, read back: ${after.text}`);
    }
  }
  fs.writeFileSync(args.out, JSON.stringify({ canon: GATE_CHECK_SOURCE, preparedAt: new Date().toISOString(), bodies }, null, 2));
  console.log(`${Object.keys(bodies).length} PUT bod${Object.keys(bodies).length === 1 ? 'y' : 'ies'} written to ${args.out}${args.apply ? '' : ' (dry run: nothing was sent)'}`);
  if (fails) { console.error(`FAIL: ${fails} repo(s) above`); process.exitCode = 1; }
}

main().catch((e) => { console.error(`gate-check-source: ${e.message}`); console.error(usage()); process.exitCode = 1; });
