#!/usr/bin/env node
// TheColliery — series installer. Pick your "DLC": install the whole suite, or
// just the tools you want. Each tool installs through its OWN native mechanism;
// this script only orchestrates the selection. Node built-ins only, cross-platform.
//
//   node install.mjs              show the menu
//   node install.mjs all          install every live tool
//   node install.mjs 1 2 3        by number (CoalMine + CoalTipple + CoalBoard)
//   node install.mjs coaltipple   by name
//
// The authoritative, always-current install steps for each tool live in that
// tool's own README; this runs the same commands. Needs node + git on PATH,
// and the `claude` CLI (every tool here ships as a Claude Code plugin).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // a program is looked for on PATH, never beside the files

const sh = process.platform === 'win32';
function run(cmd, args) {
  process.stdout.write(`\n$ ${cmd} ${args.join(' ')}\n`);
  return spawnSync(cmd, args, { stdio: 'inherit', shell: sh }).status === 0;
}

// install runs ONLY if the marketplace add succeeded — `&&` short-circuits, so a
// failed add never reaches install, and the function still returns false (→ exit 1).
function installCoalMine() {
  // CoalMine ships as a Claude Code plugin (marketplace git URL) — see its README.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalMine'])
    && run('claude', ['plugin', 'install', 'coalmine@coalmine']);
}
function installCoalTipple() {
  // CoalTipple ships as a Claude Code plugin (marketplace) — see its README; install.mjs
  // remains in the repo for non-Claude agents.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalTipple'])
    && run('claude', ['plugin', 'install', 'coaltipple@coaltipple']);
}
function installCoalBoard() {
  // CoalBoard ships as a Claude Code plugin (marketplace) — see its README.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalBoard'])
    && run('claude', ['plugin', 'install', 'coalboard@coalboard']);
}
function installCoalHearth() {
  // CoalHearth ships as a Claude Code plugin (hook-only; also runs on Antigravity 2.0 via a manual wire — see its README).
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalHearth'])
    && run('claude', ['plugin', 'install', 'coalhearth@coalhearth']);
}
function installCoalFace() {
  // CoalFace ships as a Claude Code plugin — see its README; other agents
  // install by copying skills/coalface into the agent's skills root.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalFace'])
    && run('claude', ['plugin', 'install', 'coalface@coalface']);
}
function installCoalWash() {
  // CoalWash ships as a Claude Code plugin (beta) — see its README; other agents
  // install by copying plugin/skills/coalwash (the shipped, self-contained copy) into the agent's skills root.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalWash'])
    && run('claude', ['plugin', 'install', 'coalwash@coalwash']);
}
function installCoalLedger() {
  // CoalLedger ships as a Claude Code plugin (beta) — see its README; other agents
  // install by copying plugin/skills/<skill> (each self-contained; doc-structure carries its engine in its own lib/) into the agent's skills root.
  return run('claude', ['plugin', 'marketplace', 'add', 'TheColliery/CoalLedger'])
    && run('claude', ['plugin', 'install', 'coalledger@coalledger']);
}

const DLC = [
  { n: 1, key: 'coalmine',   name: 'CoalMine',   blurb: '9 quality-canary skills (code-health, grounding, supply-chain, resilience, more)', live: true,  install: installCoalMine },
  { n: 2, key: 'coaltipple', name: 'CoalTipple', blurb: 'model/effort router (delegate-down to save tokens, escalate-up for quality)',      live: true,  install: installCoalTipple },
  { n: 3, key: 'coalboard',  name: 'CoalBoard',  blurb: 'consensus & debate board (multi-lens review, bounded cost, zero-breakage)',        live: true,  install: installCoalBoard },
  { n: 4, key: 'coalhearth', name: 'CoalHearth', blurb: 'session warm-resume (journals state; resumes from a recovery block after an interruption)',              live: true,  install: installCoalHearth },
  { n: 5, key: 'coalface',   name: 'CoalFace',   blurb: 'fan-out discipline (scout -> waves -> QC -> one writer; the dollar cost stays near solo only on cheaper worker tiers)',          live: true,  install: installCoalFace },
  { n: 6, key: 'coalwash',   name: 'CoalWash',   blurb: 'memory washer/defrag (stable; blocks a run when a structured token it lists goes missing, unless the plan names that drop; UNDO-backed deletes)', live: true,  install: installCoalWash },
  { n: 7, key: 'coalledger', name: 'CoalLedger', blurb: 'docs-health canaries (beta; 6+1 over a CommonMark+GFM AST engine)',                 live: true,  install: installCoalLedger },
];

function menu() {
  console.log('\nTheColliery — pick your DLC:\n');
  for (const d of DLC) console.log(`  [${d.n}] ${d.name.padEnd(11)} ${d.blurb}${d.live ? '' : '   (not yet public)'}`);
  console.log(`\nInstall:  ${SELF} all\n          ${SELF} 1 2 3\n          ${SELF} coalboard\n`);
}

const args = process.argv.slice(2).map((a) => a.toLowerCase());
if (!args.length) { menu(); process.exit(0); }
const pick = args.includes('all')
  ? DLC.filter((d) => d.live)
  : DLC.filter((d) => args.includes(String(d.n)) || args.includes(d.key));
if (!pick.length) { console.error('Nothing matched.\n'); menu(); process.exit(2); }

let failed = 0, done = 0;
for (const d of pick) {
  if (!d.live) { console.log(`\n${d.name}: not yet public — skipped.`); continue; }
  console.log(`\n=== Installing ${d.name} ===`);
  if (d.install()) { console.log(`\n${d.name}: installed.`); done++; }
  else { console.error(`\n${d.name}: install FAILED (see output; its README has the manual steps).`); failed++; }
}
console.log(`\nDone. ${done} tool(s) installed${failed ? `, ${failed} failed` : ''}.`);
process.exit(failed ? 1 : 0);
