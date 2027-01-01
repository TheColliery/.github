// The GitHub event inbox (UMB-445 (2)): receives the org webhook's deliveries, keeps ONLY the events named in EVENTS (the org changes GitHub's own notifications do
// not cover, and the security and access events the owner added), and sends one digest email per batch. Zero dependency beyond the Workers runtime (fetch/Request/Response, crypto.subtle, TextEncoder); nothing is imported.
//
// Per delivery (worker.mjs `fetch`): POST only, body capped, the X-Hub-Signature-256 MAC checked with the webhook secret in constant time BEFORE anything is
// parsed, a bad MAC refused with 401. A kept event is stored as ONE KV key (ev:<delivery id>) whose METADATA is the whole compact record, so
// the digest run reads the records by list calls alone, at most 5 of them (MAX_LIST_PAGES). Per cron tick (`scheduled`): the waiting records are listed, one digest goes for the 50 oldest, then their keys are deleted. A digest that
// is refused is sent again in parts (sendInParts). An event leaves the queue only after the mail service took a mail that tells it, or by itself 30 days after it arrived; one whose delete fails is told again. Free-plan budget (Cloudflare docs read 2026-10-04): 10 ms CPU per request, 1,000 KV writes a day.

export const MAX_BODY = 1048576; // GitHub org events are a few KB; a megabyte is far past any real delivery
export const MAX_LIST_PAGES = 5; // KV list pages (1,000 keys each) one tick reads: past this the rest waits for the next tick, so a runaway backlog cannot spend a tick on list calls
export const MAX_PARTS = 30; // mails one tick sends for the parts of a refused digest: one refused event in a batch takes at most twelve
export const KEPT_TTL = 30 * 24 * 3600; // no record is kept longer than this after it arrived: not in the queue (ev:), not refused alone (rf:<delivery id>), not in the last digest (digest:last)
export const SINCE = 'since'; // the hour at which one kept event arrived, and nothing else: it outlives that event's record, so the next mail that goes can say that older ones may have ended unread. A help, no guarantee
const LATE_AGE = KEPT_TTL * 1000 - 24 * 3600 * 1000;
// the end of what arrived then: a point in time, so no wait before the write moves it (a time that cannot be read, or one ahead of ours, counts as now)
const endOf = (arrived, now) => Math.floor(Math.min(Date.parse(arrived) || now, now) / 1000) + KEPT_TTL;
const tooLate = (end, now) => end - now / 1000 < 60; // KV takes no end nearer than 60 seconds: then no copy is written
const isLate = (arrived, now) => now - Date.parse(arrived) >= LATE_AGE;
export const BATCH = 50; // records per digest, and ignored names per tick: one tick's KV calls (at most 10 lists, 100 deletes, 1 read and 2 puts, and 30 puts more after a refused digest) stay well under the Free plan's internal-call budget
// What the owner's org webhook subscribes to: eighteen subscriptions, ten org-level changes and (the owner 2026-12-20) eight security and access events,
// held as nineteen names, because GitHub spells one of them two ways. The secret scanning bypass event is SUBSCRIBED as
// `exemption_request_secret_scanning` (the name GitHub's API returns in the org hook's event list) and DELIVERED with the header
// `bypass_request_secret_scanning` (the event's heading on the Enterprise Cloud version of GitHub's webhook events page, and its X-GitHub-Event in
// GitHub's REST description, both read 2026-12-21); both names are kept, with one detail reader, so a delivery under either spelling is read.
// inbox.test.mjs pins every name to GitHub's own lists. App installations (installation, installation_repositories) are App-only: an org webhook is never
// sent them, so they are not here; the README names that gap.
export const EVENTS = [
  'repository', 'repository_ruleset', 'branch_protection_rule', 'branch_protection_configuration', 'deploy_key', 'member', 'membership', 'organization', 'team', 'security_and_analysis',
  'repository_advisory', 'secret_scanning_alert', 'exemption_request_push_ruleset', 'exemption_request_secret_scanning', 'bypass_request_secret_scanning',
  'dependabot_alert', 'org_block', 'personal_access_token_request', 'meta',
];
const REPO_ACTIONS = new Set(['created', 'deleted', 'renamed', 'transferred', 'publicized', 'privatized', 'archived', 'unarchived']);
const DELIVERY_ID = /^[0-9a-fA-F-]{8,64}$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;
const CONTROL = new RegExp('[\x00-\x1f\x7f-\x9f' + String.fromCharCode(0x2028, 0x2029) + ']', 'g'); // C0/C1 controls and the Unicode line/paragraph separators

const enc = new TextEncoder();
const exemption = (p) => list(num(p.exemption_request?.number ?? p.exemption_request?.id), txt(p.exemption_request?.status, 20));
// An event name as the digest prints it: GitHub's event names are letters, digits and `_`, so any other character (the digest line's own `,` and `×`,
// a control character) is written `?`, and one name can never read as two entries.
// NO_EVENT marks a delivery with no event header: it is set once, at the write, and passed through at the read, never cleaned into `?none?`.
const NO_EVENT = '(none)';
const eventName = (s) => (s === NO_EVENT ? s : String(s ?? '').replace(/[^A-Za-z0-9_]/g, '?').slice(0, 60) || NO_EVENT);
// An ignored name's key expires on its own after seven days, so a tick that cannot mail, or a hook ticked wider than EVENTS, cannot fill KV.
export const IGNORED_TTL = 7 * 24 * 3600;
// a cut at n UTF-16 units can leave the first half of a sign that takes two (a face); then that half goes too
const whole = (s, n) => { const end = Math.min(n, s.length), c = s.charCodeAt(end - 1); return s.slice(0, c >= 0xd800 && c <= 0xdbff ? end - 1 : end); };
const txt = (s, n = 100) => (typeof s === 'string' || typeof s === 'number' ? whole(String(s).replace(CONTROL, ' ').replace(/\s+/g, ' ').trim(), n) : '');
const hexToBytes = (h) => Uint8Array.from(h.match(/../g).map((b) => parseInt(b, 16)));

// true only for a well-formed header whose MAC matches; crypto.subtle.verify compares in constant time.
// `body` is the raw bytes of the delivery (a string is encoded as UTF-8): the MAC covers the bytes GitHub sent, never a decoded-and-re-encoded copy (B-1).
export async function verifySignature(secret, body, header) {
  const m = SIGNATURE.exec(header ?? '');
  if (!secret || !m) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, hexToBytes(m[1]), typeof body === 'string' ? enc.encode(body) : body);
}

const DETAIL = {
  repository: (p) => (p.action === 'renamed' ? from(p.changes?.repository?.name?.from) : p.action === 'transferred' ? from(p.changes?.owner?.from?.user?.login ?? p.changes?.owner?.from?.organization?.login) : ''),
  repository_ruleset: (p) => txt(p.repository_ruleset?.name),
  branch_protection_rule: (p) => txt(p.rule?.name),
  deploy_key: (p) => [txt(p.key?.title), typeof p.key?.read_only === 'boolean' ? (p.key.read_only ? 'read-only' : 'read-write') : ''].filter(Boolean).join(', '),
  member: (p) => txt(p.member?.login),
  membership: (p) => [txt(p.member?.login), txt(p.team?.slug)].filter(Boolean).join(', '),
  organization: (p) => (p.action === 'renamed' ? from(p.changes?.login?.from) : txt(p.invitation?.login ?? p.membership?.user?.login)),
  team: (p) => txt(p.team?.slug),
  // The eight security and access events read identifiers, severities and states only: never an alert's secret, an advisory's summary or description, a
  // free-text comment, a token's name or permissions, or a hook's config (which carries the hook's secret).
  repository_advisory: (p) => list(txt(p.repository_advisory?.ghsa_id, 40), txt(p.repository_advisory?.severity, 20), txt(p.repository_advisory?.state, 20)),
  secret_scanning_alert: (p) => list(num(p.alert?.number), txt(p.alert?.secret_type, 60)),
  // the three exemption-request names share one reader: `exemption_request.number`, `.id` and `.status` are in each one's schema in GitHub's
  // Enterprise Cloud REST description (read 2026-12-21)
  exemption_request_push_ruleset: (p) => exemption(p),
  exemption_request_secret_scanning: (p) => exemption(p),
  bypass_request_secret_scanning: (p) => exemption(p),
  dependabot_alert: (p) => list(num(p.alert?.number), txt(p.alert?.security_advisory?.severity ?? p.alert?.security_vulnerability?.severity, 20), txt(p.alert?.security_advisory?.ghsa_id, 40)),
  org_block: (p) => txt(p.blocked_user?.login, 40),
  personal_access_token_request: (p) => list(num(p.personal_access_token_request?.id), txt(p.personal_access_token_request?.owner?.login, 40)),
  meta: (p) => (num(p.hook_id) ? 'hook ' + txt(p.hook_id, 20) : ''),
};
const from = (s) => (txt(s) ? 'from ' + txt(s) : '');
const num = (n) => (typeof n === 'number' && Number.isSafeInteger(n) ? '#' + n : '');
const list = (...parts) => parts.filter(Boolean).join(', ');

// null when the inbox does not keep this delivery, else the compact record. Only the fields named here are ever read: no address field is, but a name or a title is free text.
export function classify(event, payload) {
  if (!EVENTS.includes(event) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (event === 'repository' && !REPO_ACTIONS.has(payload.action)) return null;
  return {
    event,
    action: txt(payload.action, 30),
    scope: txt(payload.repository?.full_name ?? payload.organization?.login),
    sender: txt(payload.sender?.login, 40),
    private: payload.repository?.private === true ? true : undefined, // B-2: a private repository's line says so
    detail: DETAIL[event]?.(payload) ?? '',
  };
}

// ignored: [[event name, count], ...], the deliveries this batch answered 202 "ignored" because their X-GitHub-Event name is not in EVENTS. One line names
// them, names and counts only, so a name GitHub renamed or one spelled wrong here shows in the next digest instead of disappearing.
export function buildDigest({ at, org, records, more, ignored = [], unread = false, late = false }) {
  const sorted = [...records].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const n = sorted.length;
  const skipped = ignored.reduce((s, [, k]) => s + k, 0);
  const lines = [`${org} GitHub inbox, ${at}`, ''];
  for (const r of sorted) lines.push(`${r.at} ${r.event}${r.action ? '.' + r.action : ''} ${r.scope}${r.private ? ' [private]' : ''}${r.detail ? ' (' + r.detail + ')' : ''}${r.sender ? ' by ' + r.sender : ''}`);
  if (more > 0) lines.push('', `${more} more event(s) are waiting and go in the next digest.`);
  lines.push(...lateLine(late), ...ignoredLines(ignored, unread));
  const subject = `[${org} inbox] ${n} org event${n === 1 ? '' : 's'}${skipped > 0 ? `, ${skipped} ignored` : ''}`;
  return { subject, text: lines.join('\n') + '\n', json: { at, org, records: sorted, more, ignored } };
}

const tally = (names) => [...names.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map())].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
const counted = (pairs) => pairs.map(([name, k]) => `${name} ×${k}`).join(', ');
const ignoredLines = (ignored, unread) => [...(ignored.length ? ['', 'ignored events: ' + counted(ignored)] : []), ...(unread ? ['', 'The names of ignored events could not be read in this run.'] : [])];
const lateLine = (late) => (late ? ['', `Older events may have ended unread: no record is kept longer than ${KEPT_TTL / 86400} days.`] : []);
const events = (n) => `${n} event${n === 1 ? '' : 's'}`;

// Of the mail service's fault only its code is kept, known by its shape: the text of a refusal can quote an address
const CODE = /^[A-Z][A-Z0-9_]{1,40}$/;
const codeOf = (e) => [e?.code, e?.message].map(String).find((s) => CODE.test(s)) ?? 'refused without a code';

// Two mails in this Worker's own words: names from EVENTS, counts, times, delivery ids, and an ignored delivery's event name cleaned to letters, digits and `_`. Nothing in them comes from a payload.
// Neither names a reason: the service says a code, and no code is known to speak of a text.
const refusalNotice = ({ at, org, code, tried, waiting, ignored, unread, late }) => ({
  subject: `[${org} inbox] a digest was refused, ${events(waiting.length)} waiting`,
  text: [`${org} GitHub inbox, ${at}`, '', `The mail service refused the digest of the oldest ${events(tried)}${CODE.test(code) ? ` (${code})` : ''}.`,
    `Waiting: ${events(waiting.length)}, the oldest since ${waiting[0].metadata.at}: ${counted(tally(waiting.map((k) => eventName(k.metadata.event))))}.`,
    `${tried === 1 ? 'The oldest one follows in a mail of its own.' : `The oldest ${tried} follow in smaller mails.`} An event that is refused alone is told by its kind and its time.`,
    ...lateLine(late), ...ignoredLines(ignored, unread)].join('\n') + '\n',
});
const refusedEvents = ({ at, org, refused }) => ({
  subject: `[${org} inbox] ${events(refused.length)} refused when sent alone`,
  text: [`${org} GitHub inbox, ${at}`, '', 'The mail service refused each of these, sent alone:', ...refused.map((k) => `${k.metadata.at} ${eventName(k.metadata.event)}, delivery ${k.name.slice(3)}`),
    '', `Each record that had a minute or more left should be in the store under rf:<delivery id>, until ${KEPT_TTL / 86400} days after it arrived.`].join('\n') + '\n',
});

// A refused digest: first the notice. If that is refused too, the sender takes nothing: all stays, and the next tick tries again. If it goes, a text in the batch was refused, or the
// sender stumbled: the batch is tried in halves, both halves before either is halved again (so a sender with few mails left still takes the good one), down to single events. The keys of a part that goes are deleted at once. An event refused alone (a second time at least) is told by
// its kind and time, and only then moved out of the queue: not while its record under rf: cannot be written, but where that would end within a minute it leaves without one. A refusal by a rate or a day's limit ends the parts. A fault of the service (E_INTERNAL_SERVER_ERROR) says nothing of a text either,
// but the halves are tried on it all the same: that is how the tick finds out.
const LIMITED = /^E_(RATE|DAILY)_LIMIT_EXCEEDED$/;
const halves = (part) => (part.length < 2 ? [part] : [part.slice(0, Math.ceil(part.length / 2)), part.slice(Math.ceil(part.length / 2))]);
async function sendInParts({ kv, mail, at, org, code, batch, waiting, skipped, ignored, unread, late, out, remove, clock }) {
  if (await mail(refusalNotice({ at, org, code, tried: batch.length, waiting, ignored, unread, late }))) return;
  out.noticed = true;
  await remove(skipped);
  const refused = [];
  let left = MAX_PARTS;
  const tryParts = async (parts) => {
    const again = [];
    for (const part of parts) {
      if (left-- < 1) return;
      const fault = await mail(buildDigest({ at, org, records: part.map((k) => k.metadata), more: 0 }));
      if (!fault) { await remove(part); out.sent += part.length; } else if (LIMITED.test(fault)) left = 0; else if (part.length > 1) again.push(part); else refused.push(part[0]);
    }
    for (const part of again) await tryParts(halves(part));
  };
  await tryParts(halves(batch));
  if (!refused.length || (await mail(refusedEvents({ at, org, refused })))) return;
  out.refused = refused.length;
  await remove((await Promise.all(refused.map(async (k) => {
    const end = endOf(k.metadata.at, clock());
    try { if (!tooLate(end, clock())) await kv.put('rf:' + k.name.slice(3), '1', { expiration: end, metadata: k.metadata }); return [k]; } catch (e) { fault(out, 'refusedError', e); return []; }
  }))).flat());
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

const word = (e) => String(e?.code ?? e?.message ?? e).slice(0, 120) || 'failed'; // a fault of the store; never empty: an empty word would read as no fault
const fault = (out, name, e) => { out[name] ??= word(e); out.storeFaults = (out.storeFaults ?? 0) + 1; }; // the first by its word, all by their number
const reply = (status, body = '') => new Response(body, { status });

// ctx = { kv, secret }. Order matters: method, secret present, size, MAC, only then anything the body says.
export async function handleRequest(request, { kv, secret }, now) {
  if (request.method !== 'POST') return reply(405);
  if (!secret) return reply(500);
  if (Number(request.headers.get('content-length')) > MAX_BODY) return reply(413);
  const body = await readCapped(request);
  if (body === null) return reply(413);
  if (!(await verifySignature(secret, body, request.headers.get('x-hub-signature-256')))) return reply(401);
  const event = request.headers.get('x-github-event') ?? '';
  if (event === 'ping') return reply(200, 'pong');
  const id = request.headers.get('x-github-delivery') ?? '';
  if (!DELIVERY_ID.test(id)) return reply(400);
  // A name outside EVENTS is counted, never kept: one KV key per delivery id (a redelivery is the same key), its metadata the event name alone, read by the
  // next digest and deleted with its batch. A kept event's own filter (a repository edit, a body that is not an object) is not counted: its name is known.
  if (!EVENTS.includes(event)) {
    await kv.put('ig:' + id, '1', { expirationTtl: IGNORED_TTL, metadata: { event: eventName(event), at: new Date(now).toISOString() } });
    return reply(202, 'ignored');
  }
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(body)); } catch { return reply(400); }
  const rec = classify(event, payload);
  if (!rec) return reply(202, 'ignored');
  // a redelivery of a record that still waits usually changes nothing; where the store cannot say so, it is stored again and its 30 days count from this arrival
  const at = new Date(now).toISOString();
  if ((await kv.get('ev:' + id).catch(() => null)) === null) await kv.put('ev:' + id, '1', { expiration: endOf(at, now), metadata: { ...rec, at } });
  try { if ((await kv.get(SINCE)) === null) await kv.put(SINCE, at); } catch { /* a help for one line of a later mail: the delivery is kept without it */ }
  return reply(202, 'kept');
}

export async function runDigest({ kv, send, now, to, from, org, clock = Date.now }) { // clock: read again at a write, because the mails before it take their time
  const listed = [];
  let cursor;
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const res = await kv.list({ prefix: 'ev:', limit: 1000, cursor });
    listed.push(...res.keys.filter((k) => k.metadata));
    if (res.list_complete || !res.cursor) break;
    cursor = res.cursor;
  }
  listed.sort((a, b) => (a.metadata.at < b.metadata.at ? -1 : a.metadata.at > b.metadata.at ? 1 : 0)); // the oldest go first
  // the ignored deliveries: at most BATCH keys per tick (the rest are counted by the next digest), read page by page within MAX_LIST_PAGES, because KV
  // may answer a page with no keys and list_complete false (recently deleted keys still to walk past), so one empty page proves nothing
  const skipped = [];
  let ignoredError; // these names are a count of what nobody asked for: a fault in reading them is told in the digest and stops no event
  try {
    for (let page = 0, next; page < MAX_LIST_PAGES && skipped.length < BATCH; page++) {
      const res = await kv.list({ prefix: 'ig:', limit: BATCH - skipped.length, cursor: next }); // a page that came back short is followed by one asking only for the rest
      skipped.push(...res.keys.filter((k) => k.metadata));
      if (res.list_complete || !res.cursor) break;
      next = res.cursor;
    }
  } catch (e) { ignoredError = word(e); }
  skipped.splice(BATCH);
  if (!listed.length && !skipped.length) return { pending: 0, sent: 0, more: 0, ignored: 0, emailed: false, ...(ignoredError && { ignoredError }) };
  const unread = Boolean(ignoredError);
  let sinceError;
  const stored = (await kv.get(SINCE).catch((e) => { sinceError = word(e); return null; })) ?? undefined, oldest = [stored, listed[0]?.metadata.at].filter(Boolean).sort()[0], late = isLate(oldest, now);
  const gone = new Set(); // the keys this run has told and deleted
  const remove = (keys) => Promise.all(keys.map(async (k) => { try { await kv.delete(k.name); gone.add(k.name); } catch (e) { fault(out, 'deleteError', e); } })); // one that fails stays, and a later run tells it again
  const ignored = tally(skipped.map((k) => eventName(k.metadata.event)));
  const batch = listed.slice(0, BATCH);
  const more = listed.length - batch.length;
  const at = new Date(now).toISOString();
  const digest = buildDigest({ at, org, records: batch.map((k) => k.metadata), more, ignored, unread, late });
  const out = { pending: listed.length, sent: 0, more, ignored: skipped.length, emailed: false, ...(unread && { ignoredError }), ...(sinceError && { sinceError }) };
  // '' when the mail service took the mail, else its code
  const mail = async ({ subject, text }) => { try { await send({ to, from, subject, text }); return ''; } catch (e) { return codeOf(e); } };
  const code = await mail(digest);
  if (code) out.emailError = code; else Object.assign(out, { emailed: true, sent: batch.length });
  // the stored copy is a convenience: a failed write is reported and never stops the deletes below, or a sent batch would be emailed again next tick
  const end = endOf([...batch, ...skipped].map((k) => k.metadata.at).filter(Boolean).sort()[0], clock()); // with the oldest thing it tells
  try {
    if (!tooLate(end, clock())) await kv.put('digest:last', JSON.stringify({ ...digest.json, subject: digest.subject, text: digest.text, emailed: out.emailed, emailError: out.emailError ?? '' }), { expiration: end });
  } catch (e) { out.recordError = word(e); }
  if (out.emailed) await remove([...batch, ...skipped]);
  else if (batch.length) await sendInParts({ kv, mail, at, org, code, batch, waiting: listed, skipped, ignored, unread, late, out, remove, clock }); // a digest of ignored names alone is in our own words already
  const since = out.emailed || out.noticed ? listed.find((k) => !gone.has(k.name))?.metadata.at : oldest; // a mail went: from what still waits; none went: as it was
  try { if (since !== stored) await (since ? kv.put(SINCE, since) : kv.delete(SINCE)); } catch (e) { out.sinceError = word(e); }
  return out;
}
