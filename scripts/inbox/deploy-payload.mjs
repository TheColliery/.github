#!/usr/bin/env node
// Prints the body of the Cloudflare MCP `execute` call that deploys the GitHub event inbox. Same shape as scripts/watcher/deploy-payload.mjs: the modules
// travel INSIDE the payload (the MCP sandbox cannot fetch from GitHub), a git blob guard refuses to write when any module differs from the id embedded here,
// and the verified destination address is read inside the sandbox and never returned.
//
// The webhook secret never passes through chat. On a first deploy the SANDBOX draws it (32 random bytes), writes it to a pending key of this run's own in the Worker's KV namespace
// (setup:webhook-secret-pending-<id>, the id drawn apart from the secret), uploads the Worker that is bound to it, and once that upload is confirmed moves it to the key the owner reads
// (setup:webhook-secret) and deletes its own pending key, never another run's. Every key lives 3 days. So of runs one after another, a new value the Worker holds can be read for those 3 days, under
// the owner's key or under the pending key of the run that uploaded it, and a rotation that stops half way leaves the owner's key as it was. Two runs at once are not held apart: the owner's key
// can then hold one run's value and the Worker the other's (README, one rotation at a time).
// A Worker's settings that could not be read stop the run: read as "no secret yet" they would replace the one GitHub holds. The owner copies it from the dashboard
// (Storage & databases > KV > the namespace) into the GitHub webhook form; the key expires on its own. The payload returns the mode and the lifetime, never
// the value. A redeploy keeps the existing secret (an `inherit` binding); --rotate draws a new one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDRESS_SHAPE, MAX_CALL, gitBlobId, payloadHead, sealed } from '../lib/worker-payload.mjs';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SECRET_KEY = 'setup:webhook-secret'; // the key the owner reads: it only ever holds a value a Worker was confirmed to hold
export const SECRET_PENDING_KEY = SECRET_KEY + '-pending'; // where a new value waits for that, with '-' and the run's own id behind it
export const SECRET_TTL = 259200; // 3 days, in seconds

const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
export const loadFiles = (dir = HERE) => ({ 'worker.mjs': lf(path.join(dir, 'worker.mjs')), 'inbox.mjs': lf(path.join(dir, 'inbox.mjs')) });

export function buildPayload({ files, name, from, org, to = null, cron = '41 * * * *', rotate = false, server = 'claude-ai' }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  if (!/^(\S+\s+){4}\S+$/.test(cron ?? '') || /[^0-9*/,\-\sA-Za-z]/.test(cron)) throw new Error('cron must be five fields, for example "41 * * * *"');
  if (!ADDRESS_SHAPE.test(from ?? '')) throw new Error('from must be a sender address such as inbox@your-domain');
  if (to !== null && !ADDRESS_SHAPE.test(to)) throw new Error('to must be a destination address such as security@your-domain');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(org ?? '')) throw new Error('org must be a GitHub organization name');
  return `${payloadHead({ files, name, to, server })}
  const ROTATE = ${rotate ? 'true' : 'false'};
  const KEY = ${JSON.stringify(SECRET_KEY)};
  const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
  const PENDING = ${JSON.stringify(SECRET_PENDING_KEY + '-')} + hex(8);
  const now = await kit.running();
  if (now.stage) return { ...now, blobs };
  const picked = await kit.destination(now.bindings);
  if (picked.stage) return { ...picked, blobs };
  const kv = await kit.stateNamespace(true);
  if (kv.stage) return { ...kv, blobs };
  const out = { blobs, kv: { reused: kv.reused } };
  let secretBinding = { type: 'inherit', name: 'WEBHOOK_SECRET' };
  const drawn = ROTATE || !(now.bindings || []).some(x => x && x.name === 'WEBHOOK_SECRET');
  const valueAt = (k) => acct + '/storage/kv/namespaces/' + kv.id + '/values/' + encodeURIComponent(k);
  let putSecret = null;
  if (drawn) {
    const secret = hex(32);
    kit.hide(secret, '<secret>');
    secretBinding = { type: 'secret_text', name: 'WEBHOOK_SECRET', text: secret };
    putSecret = (k) => ({ method: 'PUT', path: valueAt(k), query: { expiration_ttl: ${SECRET_TTL} }, contentType: 'text/plain', body: secret, rawBody: true });
    const put = await kit.ask(putSecret(PENDING));
    if (!put.ok) return { ...out, stage: 'the write of the new webhook secret to its pending key was not confirmed, so no Worker was uploaded and the key the owner reads was not touched: run the same command again', errors: put.errors };
  }
  out.upload = await kit.upload({
    main_module: 'worker.mjs',
    compatibility_date: '2026-10-04',
    bindings: [
      { type: 'kv_namespace', name: 'STATE', namespace_id: kv.id },
      { type: 'send_email', name: 'EMAIL', destination_address: picked.dest.email },
      { type: 'secret_text', name: 'DIGEST_TO', text: picked.dest.email },
      { type: 'plain_text', name: 'DIGEST_FROM', text: ${JSON.stringify(from)} },
      { type: 'plain_text', name: 'ORG', text: ${JSON.stringify(org)} },
      secretBinding,
    ],
    observability: { enabled: true, logs: { enabled: true, invocation_logs: false } }, // the Worker's own log lines stay, the platform's record of each request is off, as in the watcher and the mirror
  }, texts);
  out.secret = drawn ? { mode: 'generated', kvKey: KEY, ttlSeconds: ${SECRET_TTL}, kvWritten: false } : { mode: 'kept', kvKey: null, ttlSeconds: null };
  if (!out.upload.ok) {
    // the upload may have landed all the same, so neither the old value nor the new one can be called the Worker's
    if (drawn) out.secret.next = 'the upload is not confirmed, so the Worker may hold the value under ' + PENDING + ' or the one before it: copy neither, run again with --rotate';
    return out;
  }
  if (drawn) {
    out.secret.kvWritten = await kit.step(out, 'secretKey', putSecret(KEY), () => true) === true;
    if (out.secret.kvWritten) await kit.step(out, 'secretPendingGone', { method: 'DELETE', path: valueAt(PENDING) }, () => true);
    else out.secret.next = 'the Worker holds the new value, and the write of the key the owner reads was not confirmed: copy the value from ' + PENDING;
  }
  await kit.schedule(out, ${JSON.stringify(cron)});
  await kit.workersDev(out, true);
  await kit.step(out, 'url', { method: 'GET', path: acct + '/workers/subdomain' }, r => r.subdomain ? 'https://' + NAME + '.' + r.subdomain + '.workers.dev/' : undefined);
  await kit.readBack(out);
  out.probe = {};
  if (typeof out.url === 'string') {
    for (const [label, init] of [['getStatus', { method: 'GET' }], ['unsignedPostStatus', { method: 'POST', body: '{}' }]]) {
      try { out.probe[label] = (await fetch(out.url, { ...init, signal: AbortSignal.timeout(8000) })).status; } catch (e) { out.probe[label] = 'unreachable: ' + kit.say(String(e && e.message || e)).slice(0, 80); out.failed = [...(out.failed || []), 'probe ' + label]; }
    }
  }
  return out;
}`;
}

/** The payload as it is printed: without its comment lines, behind a check of its own text, and refused where it is longer than one call carries. */
export const printed = (deploy) => sealed(buildPayload(deploy), 'This payload carries its modules whole. It has to carry the difference to the running Worker, as scripts/watcher/deploy-payload.mjs does.');

const USAGE = `usage: ${SELF} --from <sender> --org <github org> [--to <address>] [--name <worker>] [--cron "<5 fields>"] [--rotate] [--server claude-ai|cloudflare-api] [--out <file>]
  Prints the body of the Cloudflare MCP execute call that deploys the GitHub event inbox (modules embedded, git blob guard, KV namespace found or created,
  webhook secret drawn in the sandbox and left for the owner in a 3-day KV key, schedule set, workers.dev on, bindings and schedule read back, two probes).
  The digest goes to a verified Email Routing destination address of the account: --to names it (matched without case; an address that is not verified
  writes nothing); without --to the running Worker's own destination is kept, and where there is none the account's one verified address is taken (more than one
  writes nothing until one is named).
  --name defaults to <org lowercased>-github-inbox; --cron to "41 * * * *" (hourly digest); --rotate draws a new webhook secret.
  --server names the MCP server that runs it: claude-ai (default, the claude.ai Cloudflare connector, which takes the upload as a FormData) or cloudflare-api (the
  Cloudflare API MCP server, which takes it as a string-built body with its Content-Type in headers).
  example: ${SELF} --from inbox@thecolliery.org --org TheColliery --out payload.js
  A payload of more than ${MAX_CALL} characters is refused, not printed: a seat types the whole call.
  exit 0 done · 1 refused`;

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return; }
  const opts = {};
  const flags = { '--from': 'from', '--org': 'org', '--to': 'to', '--name': 'name', '--cron': 'cron', '--out': 'out', '--server': 'server' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--rotate') opts.rotate = true;
    else if (flags[a]) { opts[flags[a]] = args[++i]; if (opts[flags[a]] === undefined) { console.error(`deploy-payload: ${a} needs a value\n${USAGE}`); process.exitCode = 1; return; } }
    else { console.error(`deploy-payload: unexpected argument ${a}\n${USAGE}`); process.exitCode = 1; return; }
  }
  if (!opts.from || !opts.org) { console.error(`deploy-payload: --from and --org are required\n${USAGE}`); process.exitCode = 1; return; }
  try {
    const files = loadFiles();
    const code = printed({ files, name: opts.name ?? `${opts.org.toLowerCase()}-github-inbox`, from: opts.from, org: opts.org, to: opts.to ?? null, cron: opts.cron, rotate: !!opts.rotate, server: opts.server });
    if (opts.out) {
      fs.writeFileSync(opts.out, code, 'utf8');
      console.log(`deploy-payload: inbox, ${code.length} characters of at most ${MAX_CALL} written to ${opts.out}; blob ids ${Object.entries(files).map(([k, t]) => `${k}=${gitBlobId(t)}`).join(' ')}`);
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
