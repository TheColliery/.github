#!/usr/bin/env node
// Prints the body of the Cloudflare MCP `execute` call that deploys the Release mirror. Same shape as scripts/watcher/deploy-payload.mjs: the modules travel
// INSIDE the payload (the MCP sandbox cannot fetch from GitHub) behind a git blob guard that refuses to write when any module differs from the id embedded
// here. It finds or creates the R2 bucket, uploads the Worker with the bucket binding (no R2 token exists: the binding is the grant), sets the schedule,
// switches workers.dev on (the address GitHub's webhook posts to), attaches the bucket's custom domain on the zone you name, and reads it all back.
// The two secrets a person sets by hand, GITHUB_PUBLIC_READ_TOKEN and GITHUB_WEBHOOK_SECRET, are kept by an upload and never named with a value here; the answer says which of them are not set.
// Only the custom domain's own DNS record is created by the attach; no other record of the zone is read for writing or touched.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDRESS_SHAPE, MAX_CALL, gitBlobId, payloadHead, sealed } from '../lib/worker-payload.mjs';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const lf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
export const loadFiles = (dir = HERE) => Object.fromEntries(['worker.mjs', 'mirror.mjs', 'hook.mjs', 'config.mjs'].map((f) => [f, lf(path.join(dir, f))]));

export function buildPayload({ files, name, bucket, domain, zone, from, to = null, cron = '23 3 * * *', server = 'claude-ai' }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? '')) throw new Error('name must be a lowercase worker name (letters, digits, hyphens)');
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '')) throw new Error('bucket must be a lowercase R2 bucket name (3-63 letters, digits, hyphens)');
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain ?? '') || !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(zone ?? '') || !(domain === zone || domain.endsWith('.' + zone))) throw new Error('domain must be a hostname inside the zone, for example dl.thecolliery.org in thecolliery.org');
  if (!ADDRESS_SHAPE.test(from ?? '')) throw new Error('from must be a sender address such as antenna-coal@your-domain');
  if (to !== null && !ADDRESS_SHAPE.test(to)) throw new Error('to must be a destination address such as security@your-domain');
  if (!/^(\S+\s+){4}\S+$/.test(cron ?? '') || /[^0-9*/,\-\sA-Za-z]/.test(cron)) throw new Error('cron must be five fields, for example "23 3 * * *"');
  return `${payloadHead({ files, name, to, server })}
  const BUCKET = ${JSON.stringify(bucket)};
  const DOMAIN = ${JSON.stringify(domain)};
  const zones = await kit.ask({ method: 'GET', path: '/zones', query: { name: ${JSON.stringify(zone)}, status: 'active' } });
  if (!zones.ok) return { stage: 'the zones could not be read, nothing written', errors: zones.errors, blobs };
  const zoneRow = (zones.result || [])[0];
  if (!zoneRow) return { stage: 'no active zone named ${zone}, nothing written', blobs };
  // no --to: a redeploy keeps the destination of the Worker it replaces, read from that Worker's own EMAIL binding; a first deploy has none
  const now = TO === null ? await kit.running() : { bindings: null };
  if (now.stage) return { ...now, blobs };
  const picked = await kit.destination(now.bindings);
  if (picked.stage) return { ...picked, blobs };
  const have = await kit.ask({ method: 'GET', path: acct + '/r2/buckets', query: { name_contains: BUCKET, per_page: 1000 } }); // a page holds 20 by default (cloudflare/api-schemas openapi.json, read 2026-12-24)
  const list = (have.result || {}).buckets || have.result;
  if (!Array.isArray(list)) return { stage: 'the R2 buckets could not be read, nothing written', errors: have.errors || [], blobs };
  const names = list.map(b => b.name);
  const out = { blobs, bucket: { name: BUCKET, reused: names.includes(BUCKET) } };
  if (!out.bucket.reused) {
    const made = await kit.ask({ method: 'POST', path: acct + '/r2/buckets', body: { name: BUCKET } });
    if (!made.ok) return { stage: 'bucket not created', errors: made.errors, blobs };
  }
  out.upload = await kit.upload({ main_module: 'worker.mjs', compatibility_date: new Date(Date.now() - 864e5).toISOString().slice(0, 10), bindings: [
    { type: 'r2_bucket', name: 'BUCKET', bucket_name: BUCKET },
    { type: 'send_email', name: 'EMAIL', destination_address: picked.dest.email },
    { type: 'secret_text', name: 'DIGEST_TO', text: picked.dest.email },
    { type: 'plain_text', name: 'DIGEST_FROM', text: ${JSON.stringify(from)} },
    { type: 'plain_text', name: 'DOMAIN', text: DOMAIN },
  ],
  // An upload sets the bindings anew. This keeps every secret of the running Worker, one that is no longer used too (cloudflare/cloudflare-docs, workers/configuration/multipart-upload-metadata.mdx, read 2026-12-25).
  keep_bindings: ['secret_text'],
  // invocation_logs false: the platform's own record of a request holds its headers, and the redaction it does (header names with auth, key, secret, token, jwt) leaves the signature in it
  observability: { enabled: true, logs: { enabled: true, invocation_logs: false } } }, texts);
  if (!out.upload.ok) return out;
  await kit.schedule(out, ${JSON.stringify(cron)});
  await kit.workersDev(out, true);
  await kit.step(out, 'url', { method: 'GET', path: acct + '/workers/subdomain' }, r => r.subdomain ? 'https://' + NAME + '.' + r.subdomain + '.workers.dev/' : undefined);
  const custom = acct + '/r2/buckets/' + BUCKET + '/domains/custom';
  const domain = await kit.step(out, 'domain', { method: 'GET', path: custom }, r => ({ name: DOMAIN, alreadyAttached: r.domains.some(d => d.domain === DOMAIN) }));
  if (domain && !domain.alreadyAttached) await kit.step(out, 'domainAttach', { method: 'POST', path: custom, body: { domain: DOMAIN, zoneId: zoneRow.id, enabled: true, minTLS: '1.2' } }, () => true);
  await kit.readBack(out);
  out.secretsNotSet = Array.isArray(out.bindings) ? ['GITHUB_PUBLIC_READ_TOKEN', 'GITHUB_WEBHOOK_SECRET'].filter(s => !out.bindings.includes(s + ':secret_text')) : 'unknown, the bindings were not read';
  return out;
}`;
}

/** The payload as it is printed: without its comment lines, behind a check of its own text, and refused where it is longer than one call carries. */
export const printed = (deploy) => sealed(buildPayload(deploy), 'This payload carries its modules whole. It has to carry the difference to the running Worker, as scripts/watcher/deploy-payload.mjs does.');

const USAGE = `usage: ${SELF} --bucket <name> --domain <host> --zone <zone> --from <sender> [--to <destination>] [--name <worker>] [--cron "<5 fields>"] [--server claude-ai|cloudflare-api] [--out <file>]
  Prints the body of the Cloudflare MCP execute call that deploys the Release mirror (modules embedded behind a git blob guard, R2 bucket found or created,
  Worker with the BUCKET binding, schedule, workers.dev on, the bucket's custom domain attached, everything read back).
  --from is the sender of the failure mail (the beat's antenna address, for example antenna-coal@thecolliery.org); the destination is the verified Email Routing address named with --to; without it the running Worker's own destination is kept, and where there is none the account's only verified one is taken (more than one writes nothing). It is read in the sandbox and never returned.
  --name defaults to thecolliery-release-mirror; --cron to "23 3 * * *" (the daily catch-up; a release itself is copied when GitHub's webhook tells it).
  Two secrets are set by hand on the Worker and kept by every deploy: GITHUB_PUBLIC_READ_TOKEN and GITHUB_WEBHOOK_SECRET. The answer lists the ones that are not set.
  --server names the MCP server that runs it: claude-ai (default, the claude.ai Cloudflare connector, which takes the upload as a FormData) or cloudflare-api (the
  Cloudflare API MCP server, which takes it as a string-built body with its Content-Type in headers).
  example: ${SELF} --bucket thecolliery-releases --domain dl.thecolliery.org --zone thecolliery.org --from antenna-coal@thecolliery.org --out payload.js
  A payload of more than ${MAX_CALL} characters is refused, not printed: a seat types the whole call.
  exit 0 done · 1 refused`;

function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) { console.log(USAGE); return; }
  const opts = {};
  const flags = { '--bucket': 'bucket', '--domain': 'domain', '--zone': 'zone', '--from': 'from', '--to': 'to', '--name': 'name', '--cron': 'cron', '--out': 'out', '--server': 'server' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flags[a]) { opts[flags[a]] = args[++i]; if (opts[flags[a]] === undefined) { console.error(`deploy-payload: ${a} needs a value\n${USAGE}`); process.exitCode = 1; return; } }
    else { console.error(`deploy-payload: unexpected argument ${a}\n${USAGE}`); process.exitCode = 1; return; }
  }
  if (!opts.bucket || !opts.domain || !opts.zone || !opts.from) { console.error(`deploy-payload: --bucket, --domain, --zone and --from are required\n${USAGE}`); process.exitCode = 1; return; }
  try {
    const files = loadFiles();
    const code = printed({ files, name: opts.name ?? 'thecolliery-release-mirror', bucket: opts.bucket, domain: opts.domain, zone: opts.zone, from: opts.from, to: opts.to ?? null, cron: opts.cron, server: opts.server });
    if (opts.out) {
      fs.writeFileSync(opts.out, code, 'utf8');
      console.log(`deploy-payload: mirror, ${code.length} characters of at most ${MAX_CALL} written to ${opts.out}; blob ids ${Object.entries(files).map(([k, t]) => `${k}=${gitBlobId(t)}`).join(' ')}`);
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
