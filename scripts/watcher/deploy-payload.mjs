#!/usr/bin/env node
// Prints the body of the Cloudflare MCP `execute` call that deploys a change-watcher instance. The MCP sandbox cannot fetch from GitHub (its egress is an
// allowlist), so the three modules travel INSIDE the payload, exactly: worker.mjs, watcher.mjs and sources/<instance>.mjs (uploaded as sources.mjs). The
// payload recomputes each module's git blob id in the sandbox and refuses to write anything when one differs from the id this generator embedded, so a
// payload damaged in transit uploads nothing. It reads no credential: the MCP session holds the grant, and the destination address is read INSIDE the
// sandbox (from the running Worker's own send_email binding, unless --to names it) and never returned.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDRESS_SHAPE, gitBlobId, payloadHead } from '../lib/worker-payload.mjs';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const INSTANCES = fs.readdirSync(path.join(HERE, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
const MODULES = ['worker.mjs', 'watcher.mjs'];

const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
// `dir` is the watcher folder; the default is this one. A test points it at a fixture folder.
export function loadInstance(instance, dir = HERE) {
  const shipped = fs.readdirSync(path.join(dir, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  if (!shipped.includes(instance)) throw new Error(`unknown instance "${instance}"; the shipped lists are: ${shipped.join(', ')}`);
  return { 'worker.mjs': lf(path.join(dir, 'worker.mjs')), 'watcher.mjs': lf(path.join(dir, 'watcher.mjs')), 'sources.mjs': lf(path.join(dir, 'sources', instance + '.mjs')) };
}

// server: SERVERS in ../lib/worker-payload.mjs. createKv: a missing KV namespace is created only when asked; by default it answers "nothing written", so a run on the wrong account or under a
// drifted name mints no second, empty state store.
export function buildPayload({ files, name, from, to = null, cron = '17 * * * *', kvId = null, server = 'claude-ai', createKv = false }) {
  if (typeof createKv !== 'boolean') throw new Error('createKv must be true or false');
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  if (!/^(\S+\s+){4}\S+$/.test(cron ?? '') || /[^0-9*/,\-\sA-Za-z]/.test(cron)) throw new Error('cron must be five fields, for example "17 * * * *"');
  if (!ADDRESS_SHAPE.test(from ?? '')) throw new Error('from must be a sender address such as antenna-coal@your-domain');
  if (to !== null && !ADDRESS_SHAPE.test(to)) throw new Error('to must be a destination address such as security@your-domain');
  if (kvId !== null && !/^[0-9a-f]{32}$/.test(kvId)) throw new Error('kvId must be a 32-hex namespace id');
  return `${payloadHead({ files, name, to, server })}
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

const USAGE = `usage: ${SELF} <instance> --from <sender> [--to <destination>] [--name <worker>] [--cron "<5 fields>"] [--kv-id <32 hex>] [--server claude-ai|cloudflare-api] [--create-kv] [--out <file>]
  Prints the body of the Cloudflare MCP execute call that deploys a change-watcher instance (the modules embedded, a git blob guard, the KV namespace
  found (created only with --create-kv), the schedule set, workers.dev switched off, bindings and schedule read back). Instances: ${INSTANCES.join(', ')}.
  --to names the verified Email Routing destination address; without it the running Worker's own destination is kept. Where no Worker runs yet, or it has no destination of its own,
  an account's one verified address is taken, and an account with more than one writes nothing.
  --name defaults to <instance>-change-watcher; --cron to "17 * * * *" (hourly). With --out the payload goes to that file and stdout carries one summary line.
  --server names the MCP server that runs it: claude-ai (default, the claude.ai Cloudflare connector, which takes the upload as a FormData) or cloudflare-api (the
  Cloudflare API MCP server, which takes it as a string-built body with its Content-Type in headers). --create-kv lets it create a missing <name>-state KV namespace; without it a missing one answers "nothing written".
  example: ${SELF} kolwen --from antenna-llm@kolwen.com --out payload.js
  exit 0 done · 1 refused · 64 usage error`;

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return; }
  const opts = {}; let instance = null;
  const flags = { '--from': 'from', '--to': 'to', '--name': 'name', '--cron': 'cron', '--kv-id': 'kvId', '--out': 'out', '--server': 'server' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--create-kv') { opts.createKv = true; continue; }
    if (flags[a]) { opts[flags[a]] = args[++i]; if (opts[flags[a]] === undefined) { console.error(`deploy-payload: ${a} needs a value\n${USAGE}`); process.exitCode = 1; return; } }
    else if (a.startsWith('-')) { console.error(`deploy-payload: unknown flag ${a}\n${USAGE}`); process.exitCode = 1; return; }
    else if (instance === null) instance = a;
    else { console.error(`deploy-payload: unexpected argument ${a}\n${USAGE}`); process.exitCode = 1; return; }
  }
  if (!instance) { console.error(`deploy-payload: name an instance (${INSTANCES.join(', ')})\n${USAGE}`); process.exitCode = 1; return; }
  if (!opts.from) { console.error(`deploy-payload: --from <sender address> is required\n${USAGE}`); process.exitCode = 1; return; }
  try {
    const files = loadInstance(instance);
    const code = buildPayload({ files, name: opts.name ?? `${instance}-change-watcher`, from: opts.from, to: opts.to ?? null, cron: opts.cron, kvId: opts.kvId ?? null, server: opts.server ?? 'claude-ai', createKv: opts.createKv === true });
    if (opts.out) {
      fs.writeFileSync(opts.out, code, 'utf8');
      console.log(`deploy-payload: ${instance}, ${code.length} characters written to ${opts.out}; blob ids ${Object.entries(files).map(([k, t]) => `${k}=${gitBlobId(t)}`).join(' ')}`);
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