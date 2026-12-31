// The Release mirror's door: which request starts a run. GitHub's organization webhook posts here when a release is published or taken away; anything else is answered with a
// bare status and starts nothing. The body is read to a cap and signed over its raw bytes; no word of it but the repository and the tag, and none of the signature or the secret, is kept or logged.
// readCapped and verifySignature are the event inbox's own (scripts/inbox/inbox.mjs), copied because each Worker's modules travel alone; mirror.test.mjs holds the two texts equal.
import { safeSegment } from './mirror.mjs';

export const MAX_BODY = 1048576; // a release event carries the release's text, 125,000 characters at most; a megabyte is far past any real delivery
const enc = new TextEncoder();
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;
const hexToBytes = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));

// true only for a well-formed header whose MAC matches; crypto.subtle.verify compares in constant time.
// `body` is the raw bytes of the delivery (a string is encoded as UTF-8): the MAC covers the bytes GitHub sent, never a decoded-and-re-encoded copy (B-1).
export async function verifySignature(secret, body, header) {
  const m = SIGNATURE.exec(header ?? '');
  if (!secret || !m) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, hexToBytes(m[1]), typeof body === 'string' ? enc.encode(body) : body);
}

async function readCapped(request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = []; let got = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (got > MAX_BODY) { reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(got); let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return all;
}

// The actions the mirror acts on: is the release taken away by it? A stable release brings `published` and `released` together; the second alone comes when a pre-release becomes stable.
const GONE = new Map([['published', false], ['released', false], ['deleted', true], ['unpublished', true]]);

// The answer to one request: { status } and, only for a signed `release` event with one of those actions, of a repository on the list, that names a release, { status: 202, repo, tag, gone, listed }.
// One that was taken away is handed on for a repository off the list too: the bucket can hold files of it still, and worker.mjs looks.
// Order matters: method, secret present, size, MAC, and only then anything the body says. 204 is a signed delivery this mirror has no use for (GitHub's first `ping` too).
export async function accept(request, { secret, config }) {
  if (request.method !== 'POST') return { status: 405 };
  if (!secret) return { status: 500 };
  if (Number(request.headers.get('content-length')) > MAX_BODY) return { status: 413 };
  const body = await readCapped(request);
  if (body === null) return { status: 413 };
  if (!(await verifySignature(secret, body, request.headers.get('x-hub-signature-256')))) return { status: 401 };
  if (request.headers.get('x-github-event') !== 'release') return { status: 204 };
  let event;
  try { event = JSON.parse(new TextDecoder().decode(body)); } catch { return { status: 400 }; }
  if (!GONE.has(event?.action)) return { status: 204 };
  const gone = GONE.get(event.action); const tag = event.release?.tag_name; const full = event.repository?.full_name;
  const repo = typeof full === 'string' && full.startsWith(config.org + '/') ? full.slice(config.org.length + 1) : ''; const listed = config.repos.includes(repo);
  if (typeof tag !== 'string' || !tag || !(listed || (gone && safeSegment(repo))) || (gone && !safeSegment(tag))) return { status: 204 }; // under a name that is no plain one the mirror holds nothing
  return { status: 202, repo, tag, gone, listed };
}
