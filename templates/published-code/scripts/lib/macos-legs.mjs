// The rules of scripts/macos-legs.mjs, which says what they are for. Nothing here reads a file, git or the network.
export const MANIFEST = /(?:^|\/)(?:package|plugin|marketplace)\.json$/;
/** The files that decide how the macOS leg is read: a change to one is a change to the gate itself. */
export const GATE = ['.github/workflows/ci.yml', 'scripts/macos-legs.mjs', 'scripts/lib/macos-legs.mjs'];
const HEADING = /^ {0,3}##[ \t]+\[?((?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z][a-z0-9_.-]* )?v?(\d+\.\d+\.\d+[^\]\s]*)/gim; // the name of a package, where a repository ships more than one, is part of what is compared

/** Every version a file states, each with its place and the name beside it, as text to compare, whatever order the file states them in; null when the file is not there. Throws when a manifest is not JSON. */
export function versionsIn(name, text) {
  if (text === null) return null;
  text = text.replace(/^\uFEFF/, '');
  if (!MANIFEST.test(name)) return JSON.stringify([...text.matchAll(HEADING)].map((m) => (m[1] ?? '') + m[2]).sort());
  const seen = [];
  const walk = (v, at) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'version') seen.push(JSON.stringify([at, v.name, x])); walk(x, [...at, k]); } };
  walk(JSON.parse(text), []);
  return JSON.stringify(seen.sort());
}

/** The reasons to wait: one line for each file of the gate itself, and for each file whose versions differ, or could not be read. `files` holds { name, before, after }, a text or null. */
export function movedIn(files) {
  const why = [];
  for (const { name, before, after } of files) {
    if (GATE.includes(name)) { why.push(`${name}: a file of the gate itself changes`); continue; }
    try { if ((versionsIn(name, before) ?? '[]') !== (versionsIn(name, after) ?? '[]')) why.push(`${name}: a version moves`); }
    catch { why.push(`${name}: not readable as JSON, so it counts as a version that moves`); }
  }
  return why;
}

/** One job of GitHub's list, read: 'green', 'red', 'running' or 'none' (no verdict). */
export function legSays(job) {
  const began = (job.steps ?? []).some((s) => s.started_at || s.status !== 'queued') || Boolean(job.runner_id);
  if (job.status === 'completed') return job.conclusion === 'success' ? 'green' : job.conclusion === 'cancelled' && !began ? 'none' : 'red';
  if (job.status === 'in_progress' || began) return 'running';
  return ['queued', 'waiting', 'pending', 'requested'].includes(job.status) ? 'none' : 'red';
}

/** The leg's answer once it no longer runs. `jobs` fetches the list, `pause` waits, `left` says whether there is time; a list without the leg is red. */
export async function readLeg(name, { jobs, pause, left }) {
  for (;;) {
    const mine = (await jobs()).filter((j) => j.name === name);
    if (mine.length !== 1) return { says: 'red', line: `${name}: ${mine.length} jobs of this run have that name` };
    const says = legSays(mine[0]);
    if (says !== 'running') return { says, line: `${name}: ${mine[0].status}, ${mine[0].conclusion ?? 'no conclusion'}` };
    if (!left()) return { says: 'red', line: `${name}: still running when the time to wait for it was over` };
    await pause();
  }
}
