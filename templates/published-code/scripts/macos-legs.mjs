#!/usr/bin/env node
// Two questions ci.yml asks about its macOS leg, and only while the repository variable MACOS_LEGS is "release only" (in upper or lower case; absent, or any other value: ci.yml waits for every leg of a pull request).
//   node scripts/macos-legs.mjs --moved <base> <head>   does the change between the two commits move a version, or a file of the gate itself? prints wait=yes or wait=no
//   node scripts/macos-legs.mjs --read "<job name>"     what did the macOS leg nobody waits for say? asks GitHub for this run's jobs
// WHAT MOVES A VERSION: any `version` in a package.json, plugin.json or marketplace.json, in any folder, or the version headings of the root CHANGELOG.md. What cannot be read counts as moved, so the leg is waited for.
// WHAT ELSE WAITS: a change to ci.yml, to this file or to its library, whatever it says. That holds the honest change; against a file changed to lie only its reader helps.
// WHAT THE LEG SAID: green and red as anywhere; a leg a machine is running is waited for; a leg that gave no verdict (no machine took it, or it was cancelled before a step began) is named and let pass, and is not called green.
import { execFileSync } from 'node:child_process';
import { GATE, MANIFEST, movedIn, readLeg } from './lib/macos-legs.mjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // a program is looked for on PATH, never beside the files

const USAGE = 'usage: ' + SELF + ' --moved <base> <head> | --read "<job name>"\n'
  + '  example: ' + SELF + ' --moved HEAD^1 HEAD\n  exit 0 answered (--read: nothing red) · 1 red, or no answer; the reason is named · 64 usage error\n  report a problem: an issue in this repository';
const TRIES = 5, PAUSE_MS = 20_000, LONGEST_MS = 25 * 60_000; // longer than the leg's own timeout-minutes in ci.yml

const git = (...a) => execFileSync('git', a, { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, GIT_CONFIG_NOSYSTEM: '1' }, timeout: 60_000, maxBuffer: 64 << 20, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function changed(base, head) {
  const [from, to] = [base, head].map((r) => git('rev-parse', '--verify', '--end-of-options', `${r}^{commit}`).trim());
  const f = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to).split('\0'); // ":mode mode blob blob status", name, ...
  const files = [];
  for (let i = 0; i + 1 < f.length; i += 2) {
    const [, , before, after] = f[i].split(' ');
    if (MANIFEST.test(f[i + 1]) || f[i + 1] === 'CHANGELOG.md' || GATE.includes(f[i + 1])) files.push({ name: f[i + 1], ...Object.fromEntries(Object.entries({ before, after }).map(([k, id]) => [k, /^0+$/.test(id) ? null : git('cat-file', 'blob', id)])) });
  }
  return files;
}

async function jobsOfRun() {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_TOKEN: token } = process.env;
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(`${api}/repos/${repo}/actions/runs/${run}/jobs?per_page=100`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const list = await r.json();
      if (list.total_count > list.jobs.length) throw new Error(`${list.total_count} jobs, and only ${list.jobs.length} were listed`);
      return list.jobs;
    } catch (e) { if (i >= TRIES) throw new Error(`GitHub's list of this run's jobs could not be read (${e.message})`, { cause: e }); }
    await new Promise((ok) => setTimeout(ok, 1000 * 2 ** i * (1 + Math.random())));
  }
}

async function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) { console.log(USAGE); return 0; }
  if (args[0] === '--moved' && args.length === 3) {
    const why = movedIn(changed(args[1], args[2]));
    for (const w of why) console.error(`macos-legs: ${JSON.stringify(w)}`);
    console.log(`wait=${why.length ? 'yes' : 'no'}`);
    return 0;
  }
  if (args[0] === '--read' && args.length === 2) {
    const until = Date.now() + LONGEST_MS;
    const { says, line } = await readLeg(args[1], { jobs: jobsOfRun, pause: () => new Promise((ok) => setTimeout(ok, PAUSE_MS)), left: () => Date.now() < until });
    console.log(says === 'none' ? `::warning title=macOS did not run::${line}. The leg gave no verdict: name it in the final check and in the merge message, and do not call it green.` : `${says}: ${line}`);
    return says === 'red' ? 1 : 0;
  }
  console.error(USAGE);
  return 64;
}

main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`macos-legs: ${String(e?.stderr || e?.message || e).trim().split('\n')[0]}`); process.exitCode = 1; });
