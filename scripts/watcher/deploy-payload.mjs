#!/usr/bin/env node
// Prints the body of the Cloudflare MCP `execute` call that deploys a change-watcher instance. The MCP sandbox cannot fetch from GitHub (its egress is an
// allowlist), so the three modules travel INSIDE the payload, exactly: worker.mjs, watcher.mjs and sources/<instance>.mjs (uploaded as sources.mjs). The
// payload recomputes each module's git blob id in the sandbox and refuses to write anything when one differs from the id this generator embedded, so a
// payload damaged in transit uploads nothing. It reads no credential: the MCP session holds the grant, and the destination address is read INSIDE the
// sandbox (from the running Worker's own send_email binding, unless --to names it) and never returned.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ADDRESS_SHAPE, PICK_DESTINATION } from '../lib/email-destination.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const INSTANCES = fs.readdirSync(path.join(HERE, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
const MODULES = ['worker.mjs', 'watcher.mjs'];

export const gitBlobId = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
};

const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
// `dir` is the watcher folder; the default is this one. A test points it at a fixture folder.
export function loadInstance(instance, dir = HERE) {
  const shipped = fs.readdirSync(path.join(dir, 'sources')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  if (!shipped.includes(instance)) throw new Error(`unknown instance "${instance}"; the shipped lists are: ${shipped.join(', ')}`);
  return { 'worker.mjs': lf(path.join(dir, 'worker.mjs')), 'watcher.mjs': lf(path.join(dir, 'watcher.mjs')), 'sources.mjs': lf(path.join(dir, 'sources', instance + '.mjs')) };
}

// server: the Cloudflare MCP server that runs the payload, by name (20a). 'claude-ai', the claude.ai Cloudflare connector, refuses a string-built multipart body and takes a FormData
// (main's deploys, 2026-12-21 and 2026-12-24); 'cloudflare-api', the Cloudflare API MCP server, took the string-built body with its Content-Type in headers too (the LLM chief's Kolwen redeploy). createKv: a missing KV
// namespace is created only when asked; by default it answers "nothing written", so a run on the wrong account or under a drifted name mints no second, empty state store.
export const SERVERS = ['claude-ai', 'cloudflare-api'];
export function buildPayload({ files, name, from, to = null, cron = '17 * * * *', kvId = null, server = 'claude-ai', createKv = false }) {
  if (!SERVERS.includes(server)) throw new Error('server must be claude-ai or cloudflare-api');
  if (typeof createKv !== 'boolean') throw new Error('createKv must be true or false');
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  if (!/^(\S+\s+){4}\S+$/.test(cron ?? '') || /[^0-9*/,\-\sA-Za-z]/.test(cron)) throw new Error('cron must be five fields, for example "17 * * * *"');
  if (!ADDRESS_SHAPE.test(from ?? '')) throw new Error('from must be a sender address such as antenna-coal@your-domain');
  if (to !== null && !ADDRESS_SHAPE.test(to)) throw new Error('to must be a destination address such as security@your-domain');
  if (kvId !== null && !/^[0-9a-f]{32}$/.test(kvId)) throw new Error('kvId must be a 32-hex namespace id');
  const expected = Object.fromEntries(Object.entries(files).map(([k, t]) => [k, gitBlobId(t)]));
  return `async () => {
  const texts = ${JSON.stringify(files)};
  const expected = ${JSON.stringify(expected)};
  const NAME = ${JSON.stringify(name)};
  const TO = ${JSON.stringify(to)};
  const SERVER = ${JSON.stringify(server)};
  const CREATE_KV = ${JSON.stringify(createKv)};
  const blobs = {};
  for (const [part, t] of Object.entries(texts)) {
    const bytes = new TextEncoder().encode(t);
    const head = new TextEncoder().encode('blob ' + bytes.length + '\\0');
    const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
    blobs[part] = [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const mismatch = Object.keys(expected).filter(k => blobs[k] !== expected[k]);
  if (mismatch.length) return { stage: 'blob mismatch, nothing written', mismatch, blobs };
  const acct = '/accounts/' + accountId;
  // no --to: a redeploy keeps the destination of the Worker it replaces, read from that Worker's own EMAIL binding; a first deploy has none
  let bound = null;
  if (TO === null) {
    let codes = null; // of a failed read
    try {
      const cur = await cloudflare.request({ method: 'GET', path: acct + '/workers/scripts/' + NAME + '/settings' });
      const list = ((cur || {}).result || {}).bindings;
      if (Array.isArray(list) && cur.success !== false) bound = (list.find(x => x.name === 'EMAIL' && x.type === 'send_email' && x.destination_address) || {}).destination_address || null;
      else codes = ((cur || {}).errors || []).map(e => e && e.code);
      // a client that throws names the code in a field, or at the head of its text (the form the tests stand in for; no real one is on record). Any other form writes nothing, and --to is the way on
    } catch (e) { codes = [(e && e.code) ?? (/^Cloudflare API error: (\\d+)\\b/.exec(String(e && e.message || e)) || [])[1]]; }
    // only the API's own code for "no such Worker" means a first deploy; the provider's text may quote the binding, so none of it is returned
    if (codes && !(codes.length && codes.every(c => String(c) === '10007'))) return { stage: "the running Worker's settings could not be read, nothing written", codes: codes.map(String).filter(c => /^\\d+$/.test(c)), blobs };
  }
  // every page of the account's destination addresses is read before the address is matched or the verified ones counted; the chosen one is never returned
  ${PICK_DESTINATION}
  const picked = await pickDestination(acct, TO ?? bound);
  // the picker's refusal names the address it looked for, which only the caller's own --to may be
  if (bound !== null && picked.stage && picked.stage.includes(bound)) picked.stage = 'the destination of the running Worker is not a verified Email Routing address, name one with --to, nothing written';
  if (picked.stage) return { ...picked, blobs };
  const dest = picked.dest;
  let kvId = ${JSON.stringify(kvId)}; let reused = true;
  if (!kvId) {
    const list = await cloudflare.request({ method: 'GET', path: acct + '/storage/kv/namespaces', query: { per_page: 100 } });
    const found = (list.result || []).find(n => n.title === NAME + '-state');
    if (found) kvId = found.id;
    else if (!CREATE_KV) return { stage: 'no KV namespace "' + NAME + '-state" on this account, and createKv was not given: nothing written', blobs };
    else {
      const made = await cloudflare.request({ method: 'POST', path: acct + '/storage/kv/namespaces', body: { title: NAME + '-state' } });
      if (!made.success) return { stage: 'kv namespace not created', errors: made.errors, blobs };
      kvId = made.result.id; reused = false;
    }
  }
  const metadata = {
    main_module: 'worker.mjs',
    compatibility_date: '2026-10-04',
    bindings: [
      { type: 'kv_namespace', name: 'STATE', namespace_id: kvId },
      { type: 'send_email', name: 'EMAIL', destination_address: dest.email },
      { type: 'secret_text', name: 'DIGEST_TO', text: dest.email },
      { type: 'plain_text', name: 'DIGEST_FROM', text: ${JSON.stringify(from)} },
    ],
    // invocation_logs false drops the platform's per-run record and keeps the Worker's one console line; the API requires logs.enabled beside it (schema workers_observability-2)
    observability: { enabled: true, head_sampling_rate: 1, logs: { enabled: true, invocation_logs: false } },
  };
  const upload = { method: 'PUT', path: acct + '/workers/scripts/' + NAME };
  if (SERVER === 'claude-ai') {
    upload.body = new FormData(); // it carries its own boundary, so the call names no Content-Type
    upload.body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
    for (const [part, t] of Object.entries(texts)) upload.body.append(part, new Blob([t], { type: 'application/javascript+module' }), part);
  } else {
    const b = '----watcher' + Date.now();
    const parts = ['--' + b, 'Content-Disposition: form-data; name="metadata"', 'Content-Type: application/json', '', JSON.stringify(metadata)];
    for (const [part, t] of Object.entries(texts)) parts.push('--' + b, 'Content-Disposition: form-data; name="' + part + '"; filename="' + part + '"', 'Content-Type: application/javascript+module', '', t);
    parts.push('--' + b + '--', '');
    const ctype = 'multipart/form-data; boundary=' + b;
    Object.assign(upload, { contentType: ctype, headers: { 'Content-Type': ctype }, body: parts.join('\\r\\n'), rawBody: true });
  }
  let up;
  try { up = await cloudflare.request(upload); } catch (e) { up = { success: false, errors: [{ message: String(e && e.message || e) }] }; }
  // a refusal may quote the binding it refuses, so the destination is taken out of its text, in upper or lower case
  const errors = JSON.parse(JSON.stringify(up.errors || []).replace(new RegExp(dest.email.replace(/[^\\w@]/g, '\\\\$&'), 'gi'), '<destination>'));
  const out = { blobs, kv: { reused }, upload: { ok: up.success, status: up.status, errors } };
  if (!up.success) return out;
  const sch = await cloudflare.request({ method: 'PUT', path: acct + '/workers/scripts/' + NAME + '/schedules', body: [{ cron: ${JSON.stringify(cron)} }] });
  out.scheduleSet = sch.success;
  const sub = await cloudflare.request({ method: 'POST', path: acct + '/workers/scripts/' + NAME + '/subdomain', body: { enabled: false, previews_enabled: false } });
  out.subdomain = sub.result;
  const set = await cloudflare.request({ method: 'GET', path: acct + '/workers/scripts/' + NAME + '/settings' });
  out.bindings = ((set.result || {}).bindings || []).map(x => x.name + ':' + x.type);
  const back = await cloudflare.request({ method: 'GET', path: acct + '/workers/scripts/' + NAME + '/schedules' });
  out.crons = ((back.result || {}).schedules || []).map(s => s.cron);
  return out;
}`;
}

const USAGE = `usage: node scripts/watcher/deploy-payload.mjs <instance> --from <sender> [--to <destination>] [--name <worker>] [--cron "<5 fields>"] [--kv-id <32 hex>] [--server claude-ai|cloudflare-api] [--create-kv] [--out <file>]
  Prints the body of the Cloudflare MCP execute call that deploys a change-watcher instance (the modules embedded, a git blob guard, the KV namespace
  found (created only with --create-kv), the schedule set, workers.dev switched off, bindings and schedule read back). Instances: ${INSTANCES.join(', ')}.
  --to names the verified Email Routing destination address; without it the running Worker's own destination is kept. Where no Worker runs yet, or it has no destination of its own,
  an account's one verified address is taken, and an account with more than one writes nothing.
  --name defaults to <instance>-change-watcher; --cron to "17 * * * *" (hourly). With --out the payload goes to that file and stdout carries one summary line.
  --server names the MCP server that runs it: claude-ai (default, the claude.ai Cloudflare connector, which takes the upload as a FormData) or cloudflare-api (the
  Cloudflare API MCP server, which takes it as a string-built body with its Content-Type in headers). --create-kv lets it create a missing <name>-state KV namespace; without it a missing one answers "nothing written".
  example: node scripts/watcher/deploy-payload.mjs kolwen --from antenna-llm@kolwen.com --out payload.js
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