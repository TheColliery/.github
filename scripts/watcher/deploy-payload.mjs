#!/usr/bin/env node
// Prints the body of the Cloudflare MCP `execute` call that deploys a change-watcher instance: worker.mjs, watcher.mjs and sources/<instance>.mjs (uploaded as
// sources.mjs). The MCP sandbox cannot fetch from GitHub (its egress is an allowlist) and a seat types the whole call, so the call carries what changed and not the
// modules: with --running the payload reads the running Worker's own modules, puts the difference on them and writes only when each has the git blob id of the
// file here. --read prints the small payload that names the blob ids that run. A payload over MAX_CALL characters is not printed, and each one compares its own
// text with a digest before it does anything. It reads no credential: the MCP session holds the grant, and the destination address is read INSIDE the
// sandbox (from the running Worker's own send_email binding, unless --to names it) and never returned.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADDRESS_SHAPE, gitBlobId, payloadHead } from '../lib/worker-payload.mjs';

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // git is looked for on PATH, never beside the files

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const INSTANCES = fs.readdirSync(path.join(HERE, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
const MODULES = ['worker.mjs', 'watcher.mjs'];

// What one call may hold, in characters. Measured 2026-12-31 over the `execute` calls that seats of this house had sent: the longest one that arrived whole and deployed had 75,075 (one
// call; the next four had 37,517 to 45,708), and a seat that was handed 90,799 sent nothing. This is four fifths of the longest. A payload over it is a payload to make smaller.
export const MAX_CALL = 60000;

const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
// `dir` is the watcher folder; the default is this one. A test points it at a fixture folder.
export function loadInstance(instance, dir = HERE) {
  const shipped = fs.readdirSync(path.join(dir, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  if (!shipped.includes(instance)) throw new Error(`unknown instance "${instance}"; the shipped lists are: ${shipped.join(', ')}`);
  return { 'worker.mjs': lf(path.join(dir, 'worker.mjs')), 'watcher.mjs': lf(path.join(dir, 'watcher.mjs')), 'sources.mjs': lf(path.join(dir, 'sources', instance + '.mjs')) };
}

/** What turns `base` into `text`: a list of [from, length] (a piece of the base) and strings (new text), in order. Joined, it is `text` exactly. */
export function difference(base, text) {
  const SEED = 24; // a shorter piece costs about as much to name as to carry
  const at = new Map(); // at most 64 places for one piece: a run of blanks or dashes has thousands
  for (let i = 0; i + SEED <= base.length; i++) { const k = base.slice(i, i + SEED); const l = at.get(k); if (!l) at.set(k, [i]); else if (l.length < 64) l.push(i); }
  const out = []; let done = 0; let i = 0;
  while (i < text.length) {
    let from = 0; let size = 0;
    for (const p of at.get(text.slice(i, i + SEED)) ?? []) { let n = SEED; while (i + n < text.length && base[p + n] === text[i + n]) n++; if (n > size) { from = p; size = n; } }
    if (size === 0) { i++; continue; }
    if (i > done) out.push(text.slice(done, i));
    out.push([from, size]); i += size; done = i;
  }
  if (done < text.length) out.push(text.slice(done));
  return out;
}

/** The modules that run, as text by name, or { stage } with the codes of the refusal. Its SOURCE TEXT is embedded, so it uses its arguments and the sandbox's own globals alone. A Worker's
 * content comes as one multipart text (read on two servers, 2026-11-23 to 2026-12-24); what is cut out of it is trusted only by its blob ids. */
async function runningModules({ cloudflare, path }) {
  let raw; let status;
  try { raw = await cloudflare.request({ method: 'GET', path: path + '/content/v2' }); status = raw && raw.status; } catch (e) { status = e && e.apiStatus; }
  if (typeof raw !== 'string' || !raw.startsWith('--')) return { stage: "the running Worker's modules could not be read, nothing written", ...(Number.isInteger(status) ? { status } : {}) };
  const mark = '\r\n' + raw.slice(0, raw.indexOf('\r\n'));
  const texts = {};
  for (const part of ('\r\n' + raw).split(mark).slice(1)) {
    const cut = part.indexOf('\r\n\r\n');
    const name = cut < 0 ? null : /[ ;]name="([^"]+)"/.exec(part.slice(0, cut));
    if (name) texts[name[1]] = part.slice(cut + 4);
  }
  return { texts };
}
async function blobOf(text) {
  const bytes = new TextEncoder().encode(text);
  const head = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const source = (f) => f.toString().replaceAll('\r\n', '\n');

/** A payload as it is printed: `code` (an async arrow function) without its comment lines, behind a check of its own text. The first thing that runs compares the digest of everything the
 * payload would do with the one made here, and a payload that was changed on its way asks and writes nothing. Refuses one that is longer than one call carries. */
export function sealed(code, wayOn) {
  const body = code.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const out = `async () => {
  const body = ${body};
  const blobOf = ${source(blobOf)};
  const found = await blobOf(body.toString());
  if (found !== ${JSON.stringify(gitBlobId(body))}) return { stage: 'the payload is not the one that was made: nothing read, nothing written', found, characters: [body.toString().length, ${body.length}] };
  return body(blobOf);
}`;
  if (out.length > MAX_CALL) throw new Error(`the payload has ${out.length} characters and one call carries at most ${MAX_CALL}, so it is not printed. ${wayOn}`);
  return out;
}

const NAME_SHAPE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The small payload: it reads the running Worker's modules and answers with their blob ids, as a line for --running, and with nothing of their text. It writes nothing. */
export function readPayload({ name }) {
  if (!NAME_SHAPE.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  return `async (blobOf) => {
  const got = await (${source(runningModules)})({ cloudflare, path: '/accounts/' + accountId + '/workers/scripts/${name}' });
  if (got.stage) return got;
  const ids = [];
  for (const [part, text] of Object.entries(got.texts)) ids.push(part + '=' + await blobOf(text));
  return { worker: ${JSON.stringify(name)}, running: ids.join(',') };
}`;
}

/** The blob ids of --running, by module: every module of a deploy, once, and no other. */
export function runningIds(line, parts) {
  const pairs = line.split(',').map((p) => p.split('='));
  const ids = Object.fromEntries(pairs);
  if (pairs.length !== parts.length || pairs.some((p) => p.length !== 2 || !/^[0-9a-f]{40}$/.test(p[1])) || !parts.every((p) => Object.hasOwn(ids, p))) throw new Error(`--running takes the line that the --read payload answered: ${parts.map((p) => p + '=<40 hex>').join(',')}`);
  return ids;
}

// The text of a blob id, from the git objects of the repository this file is in.
function blobText(id, part) {
  let text = null;
  try { text = execFileSync('git', ['-c', 'core.useReplaceRefs=false', 'cat-file', 'blob', id], { cwd: HERE, encoding: 'utf8', timeout: 60000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* no such object, or no git: the same refusal */ }
  if (text === null || gitBlobId(text) !== id) throw new Error(`${part} runs as blob ${id}, which is not in this repository's history (a shallow clone lacks it too), so no difference can be made and nothing is printed`);
  return text;
}

/** The deploy that carries the difference: `running` = the blob ids that run, by module. It asks for the running modules, stops when one is not the blob the difference was made for, and rebuilds;
 * the deploy of buildPayload is inside it, whole, with the rebuilt texts and its own guard. */
export function differencePayload({ running, textOf = blobText, ...deploy }) {
  const change = Object.fromEntries(Object.entries(deploy.files).map(([part, text]) => [part, difference(textOf(running[part], part), text)]));
  const inner = buildPayload({ ...deploy, texts: 'rebuilt' });
  return `async (blobOf) => {
  const base = ${JSON.stringify(running)};
  const change = ${JSON.stringify(change)};
  const got = await (${source(runningModules)})({ cloudflare, path: '/accounts/' + accountId + '/workers/scripts/${deploy.name}' });
  if (got.stage) return got;
  const rebuilt = {};
  for (const [part, id] of Object.entries(base)) {
    const text = got.texts[part] ?? '';
    const found = await blobOf(text);
    if (found !== id) return { stage: 'the Worker that runs is not the one this payload was made for, nothing written', part, found, expected: id };
    rebuilt[part] = change[part].map((c) => (typeof c === 'string' ? c : text.slice(c[0], c[0] + c[1]))).join('');
  }
  return (${inner})();
}`;
}

// server: SERVERS in ../lib/worker-payload.mjs. createKv: a missing KV namespace is created only when asked; by default it answers "nothing written", so a run on the wrong account or under a
// drifted name mints no second, empty state store.
export function buildPayload({ files, name, from, to = null, cron = '17 * * * *', kvId = null, server = 'claude-ai', createKv = false, texts }) {
  if (typeof createKv !== 'boolean') throw new Error('createKv must be true or false');
  if (!NAME_SHAPE.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  if (!/^(\S+\s+){4}\S+$/.test(cron ?? '') || /[^0-9*/,\-\sA-Za-z]/.test(cron)) throw new Error('cron must be five fields, for example "17 * * * *"');
  if (!ADDRESS_SHAPE.test(from ?? '')) throw new Error('from must be a sender address such as antenna-coal@your-domain');
  if (to !== null && !ADDRESS_SHAPE.test(to)) throw new Error('to must be a destination address such as security@your-domain');
  if (kvId !== null && !/^[0-9a-f]{32}$/.test(kvId)) throw new Error('kvId must be a 32-hex namespace id');
  return `${payloadHead({ files, name, to, server, texts })}
  const CREATE_KV = ${JSON.stringify(createKv)};
  // no --to: a redeploy keeps the destination of the Worker it replaces, read from that Worker's own EMAIL binding; a first deploy has none
  const now = TO === null ? await kit.running() : { bindings: null };
  if (now.stage) return { ...now, blobs };
  const picked = await kit.destination(now.bindings);
  if (picked.stage) return { ...picked, blobs };
  const kv = ${kvId === null ? 'await kit.stateNamespace(CREATE_KV)' : JSON.stringify({ id: kvId, reused: true })};
  if (kv.stage) return { ...kv, blobs };
  const out = { blobs, kv: { reused: kv.reused } };
  out.upload = await kit.upload({
    main_module: 'worker.mjs',
    compatibility_date: '2026-10-04',
    bindings: [
      { type: 'kv_namespace', name: 'STATE', namespace_id: kv.id },
      { type: 'send_email', name: 'EMAIL', destination_address: picked.dest.email },
      { type: 'secret_text', name: 'DIGEST_TO', text: picked.dest.email },
      { type: 'plain_text', name: 'DIGEST_FROM', text: ${JSON.stringify(from)} },
    ],
    // An upload sets the bindings anew, so a secret the owner set by hand, which this payload cannot name a value for, would be lost with each deploy. "List of binding types to preserve from the most
    // recently uploaded Worker version without re-supplying their values" (cloudflare/cloudflare-docs, workers/configuration/multipart-upload-metadata.mdx, read 2026-12-25). It keeps every secret of the
    // running Worker, one that is no longer used too: such a one is deleted by hand.
    keep_bindings: ['secret_text'],
    // invocation_logs false drops the platform's per-run record and keeps the Worker's one console line; the API requires logs.enabled beside it (schema workers_observability-2)
    observability: { enabled: true, head_sampling_rate: 1, logs: { enabled: true, invocation_logs: false } },
  }, texts);
  if (!out.upload.ok) return out;
  await kit.schedule(out, ${JSON.stringify(cron)});
  await kit.workersDev(out, false);
  await kit.readBack(out);
  return out;
}`;
}

const USAGE = `usage: ${SELF} <instance> --read [--name <worker>] [--out <file>]
       ${SELF} <instance> --from <sender> --running <the line that --read answered> [--to <destination>] [--name <worker>] [--cron "<5 fields>"] [--kv-id <32 hex>] [--server claude-ai|cloudflare-api] [--create-kv] [--out <file>]
  --read prints a small payload that writes nothing and answers with the blob ids of the modules that run.
  With --running the payload is the deploy: it reads the running modules again, puts the difference on them, and writes only when each has the blob id of the
  file here (the KV namespace found (created only with --create-kv), the schedule set, workers.dev switched off, bindings and schedule read back).
  A payload of more than ${MAX_CALL} characters is refused, not printed: a seat types the whole call. Without --running the modules travel whole, which is over that for both lists today.
  Instances: ${INSTANCES.join(', ')}.
  --to names the verified Email Routing destination address; without it the running Worker's own destination is kept. Where no Worker runs yet, or it has no destination of its own,
  an account's one verified address is taken, and an account with more than one writes nothing.
  --name defaults to <instance>-change-watcher; --cron to "17 * * * *" (hourly). With --out the payload goes to that file and stdout carries one summary line.
  --server names the MCP server that runs it: claude-ai (default, the claude.ai Cloudflare connector, which takes the upload as a FormData) or cloudflare-api (the
  Cloudflare API MCP server, which takes it as a string-built body with its Content-Type in headers). --create-kv lets it create a missing <name>-state KV namespace; without it a missing one answers "nothing written".
  example: ${SELF} kolwen --from antenna-llm@kolwen.com --running "worker.mjs=<id>,watcher.mjs=<id>,sources.mjs=<id>" --out payload.js
  exit 0 done · 1 refused · 64 usage error`;

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return; }
  const opts = {}; let instance = null;
  const flags = { '--from': 'from', '--to': 'to', '--name': 'name', '--cron': 'cron', '--kv-id': 'kvId', '--out': 'out', '--server': 'server', '--running': 'running' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--create-kv') { opts.createKv = true; continue; }
    if (a === '--read') { opts.read = true; continue; }
    if (flags[a]) { opts[flags[a]] = args[++i]; if (opts[flags[a]] === undefined) { console.error(`deploy-payload: ${a} needs a value\n${USAGE}`); process.exitCode = 1; return; } }
    else if (a.startsWith('-')) { console.error(`deploy-payload: unknown flag ${a}\n${USAGE}`); process.exitCode = 1; return; }
    else if (instance === null) instance = a;
    else { console.error(`deploy-payload: unexpected argument ${a}\n${USAGE}`); process.exitCode = 1; return; }
  }
  if (!instance) { console.error(`deploy-payload: name an instance (${INSTANCES.join(', ')})\n${USAGE}`); process.exitCode = 1; return; }
  const extra = opts.read ? [...Object.keys(flags).filter((f) => !['--name', '--out'].includes(f) && flags[f] in opts), ...(opts.createKv ? ['--create-kv'] : [])] : [];
  if (extra.length) { console.error(`deploy-payload: --read writes nothing, so it takes --name and --out and not ${extra.join(' ')}\n${USAGE}`); process.exitCode = 1; return; }
  if (!opts.from && !opts.read) { console.error(`deploy-payload: --from <sender address> is required\n${USAGE}`); process.exitCode = 1; return; }
  try {
    const files = loadInstance(instance);
    const name = opts.name ?? `${instance}-change-watcher`;
    const deploy = { files, name, from: opts.from, to: opts.to ?? null, cron: opts.cron, kvId: opts.kvId ?? null, server: opts.server ?? 'claude-ai', createKv: opts.createKv === true };
    const code = opts.read ? sealed(readPayload({ name }), '')
      : opts.running === undefined ? sealed(buildPayload(deploy), 'Where a Worker runs, send the --read payload first and give its answer with --running. A first deploy has no difference to carry and no way in this tool: ask whoever ordered it.')
        : sealed(differencePayload({ ...deploy, running: runningIds(opts.running, Object.keys(files)) }), 'The difference to the Worker that runs is too large for one call. Deploy a commit between the two first, one that has this tool, and then this one; where there is none, ask whoever ordered it.');
    if (opts.out) {
      fs.writeFileSync(opts.out, code, 'utf8');
      console.log(`deploy-payload: ${instance}, ${code.length} characters of at most ${MAX_CALL} written to ${opts.out}; ${opts.read ? 'it writes nothing; the files here have the ' : ''}blob ids ${Object.entries(files).map(([k, t]) => `${k}=${gitBlobId(t)}`).join(' ')}`);
    } else process.stdout.write(code);
  } catch (e) {
    console.error(`deploy-payload: ${e.message}`);
    process.exitCode = 1;
  }
}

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
if (process.argv[1] && isEntry()) main();