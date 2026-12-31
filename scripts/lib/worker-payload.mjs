// worker-payload.mjs -- the half that the three Cloudflare deploy payloads share (scripts/inbox, scripts/watcher, scripts/mirror): the address shape, the git
// blob guard, the running Worker's settings, the ONE verified Email Routing destination, the upload for either MCP server, what a provider's error text may
// say, and one line in the answer for each step after the upload. Each generator keeps its own bindings and its own extra steps. Three callers, one copy.
import crypto from 'node:crypto';

// A sender or destination address: a local part with no space, @, quote or backslash, then a domain of two or more labels, each 1 to 63 letters, digits or
// hyphens that neither starts nor ends with a hyphen. So an empty label, a dot at either end of the domain and two dots together are all refused.
export const ADDRESS_SHAPE = /^[^\s@"'\\]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// The Cloudflare MCP server that runs the payload, by name (20a). 'claude-ai', the claude.ai Cloudflare connector, refuses a string-built multipart body and takes a FormData (main's
// deploys, 2026-12-21 and 2026-12-24); 'cloudflare-api', the Cloudflare API MCP server, took the string-built body with its Content-Type in headers too (the LLM chief's Kolwen redeploy).
export const SERVERS = ['claude-ai', 'cloudflare-api'];

export const gitBlobId = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
};

/** The toolbox a payload runs with in the MCP sandbox. Its SOURCE TEXT is embedded, so it may use its arguments and the sandbox's own globals and nothing else of this file. No request
 * of it throws: `ask` answers { ok, result } or { ok: false, codes, errors }, and an error's text leaves only through `say`. */
export function workerKit({ cloudflare, acct, NAME, TO, SERVER }) {
  const script = acct + '/workers/scripts/' + NAME;
  const hidden = [];
  const hide = (value, label) => { hidden.push([new RegExp(String(value).replace(/[^\w@]/g, '\\$&'), 'gi'), label]); };
  // What a provider wrote, made safe to return. It is decoded first (URL, JSON and HTML escapes, one inside another too), so that an address cannot leave in another spelling (an HTML escape counts however often its own & was escaped);
  // then the values the payload knows are taken out, and then every address, whoever's it is: the word or the quoted text (RFC 5321 section 4.1.2 allows a space in one) before an @, and the word
  // after it, a space beside the @ included. Limits: a display name before an address, a comment with a space inside it, and an HTML name other than commat, plus and quot are not looked for;
  // a text is read to its first 10,000 characters. That cut can fall inside an address and leave a part of it that no longer looks like one, so the last 320 characters of what was cut (64 for the local
  // part, the @, 255 for the domain: RFC 5321 section 4.5.3.1) are not given back, nor is a word that reaches into them: a text that was cut comes back empty when no space stands before them.
  const say = (text) => {
    const whole = typeof text === 'string' ? text : JSON.stringify(text) ?? '';
    let t = whole.slice(0, 10000); let was = null;
    const char = (n) => (n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
    while (t !== was) {
      was = t;
      t = t.normalize('NFKC')
        .replace(/%([2-7][0-9a-f])|\\u([0-9a-f]{4})|\\u\{0*([0-9a-f]{1,6})\}|\\x([0-9a-f]{2})|&(?:amp;)*#x0*([0-9a-f]{1,6});|&(?:amp;)*#0*([0-9]{1,7});?|&(?:amp;)*#x0*(40|22)/gi, (_, a, b, c, d, e, dec, bare) => char(dec ? Number(dec) : parseInt(a ?? b ?? c ?? d ?? e ?? bare, 16)))
        .replace(/&(?:amp;)*commat;/gi, '@').replace(/&(?:amp;)*plus;/gi, '+').replace(/&(?:amp;)*quot;/gi, '"')
        .replace(/&(?:amp;)+/gi, '&').replace(/(\\u\{|&#x)0+/gi, '$1').replace(/\\{2,}/g, '\\'); // a form that can be written at any length is made short, so a part of an address is never longer than an address
    }
    for (const [value, label] of hidden) t = t.replace(value, label);
    t = t.replace(/\s+/g, ' ').replace(/(?:"(?:[^"]|\\")*?"|[^\s"<>,;]*) ?@ ?[^\s"<>,;]*/g, '<address>')
      .replace(/"(?:[^"]|\\")*?"<address>/g, '<address>'); // a quoted text whose @ stood behind a backslash: the first pass took the backslash with the @. A second pass, so that it only ever takes away more than the first
    if (whole.length > 10000) { t = t.slice(0, -320); t = t.slice(0, t.lastIndexOf(' ') + 1); }
    return t.slice(0, 300);
  };
  const fault = (code, message) => ({ ...(/^\d+$/.test(String(code)) ? { code: Number(code) } : {}), message: say(message) });
  // A read is good unless it says it failed, a write only when it says it worked; so a read's codes come only from an answer that says `success: false`, or from a client that throws. The
  // Cloudflare API MCP server throws a line about the request, a blank line and the API's own answer (its published source, cloudflare/mcp src/tools/execute.ts, read 2026-12-24): that answer
  // is read as if it had been returned. Any other thrown error gives a code in a field, or at the head of its text (the form the older rows stand in for; no real one is on record).
  const ask = async (o) => {
    let r;
    try { r = await cloudflare.request(o); } catch (e) {
      const text = String((e && e.message) || e);
      const [head, body] = text.split('\n\n');
      try { if (/^Cloudflare API error: [A-Z]+ \S+ returned HTTP \d+/.test(head)) r = { status: e.apiStatus, ...JSON.parse(body) }; } catch { /* cut or no JSON: the text is all there is */ }
      if (!r || r.success !== false) {
        const code = (e && e.code) ?? (/^Cloudflare API error: (\d+)\b/.exec(text) || [])[1];
        return { ok: false, codes: [String(code)], errors: [fault(code, text)] };
      }
    }
    const status = Number.isInteger(r && r.status) ? r.status : null;
    if (r && (o.method === 'GET' ? r.success !== false : r.success === true)) return { ok: true, status, result: r.result, info: r.result_info };
    const errors = Array.isArray(r && r.errors) ? r.errors : [];
    return { ok: false, status, codes: errors.map((e) => String(e && e.code)), errors: errors.map((e) => fault(e && e.code, (e && e.message) ?? e)) };
  };
  // The git blob id of every embedded text, computed here, and the parts whose id is not the one the generator embedded.
  const blobIds = async (texts, expected) => {
    const blobs = {};
    for (const [part, t] of Object.entries(texts)) {
      const bytes = new TextEncoder().encode(t);
      const head = new TextEncoder().encode('blob ' + bytes.length + '\0');
      const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
      blobs[part] = [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    return { blobs, mismatch: Object.keys(expected).filter((k) => blobs[k] !== expected[k]) };
  };
  // The bindings of the Worker that runs now: a list, or null where the API says by its own code that there is no such Worker. Any other answer is a stop: read as "none" it would
  // move the destination, or draw a secret over the one in use.
  const running = async () => {
    const a = await ask({ method: 'GET', path: script + '/settings' });
    if (a.ok && Array.isArray(a.result && a.result.bindings)) return { bindings: a.result.bindings };
    if (!a.ok && a.codes.length && a.codes.every((c) => c === '10007')) return { bindings: null };
    return { stage: "the running Worker's settings could not be read, nothing written", codes: (a.codes || []).filter((c) => /^\d+$/.test(c)) };
  };
  // Every row of a list that comes in pages, or up to the first one `until` takes: { rows }, { errors } where a page could not be read, or { full } at the page limit, so a long list
  // is never half-read. A page ends the list when it is empty, or shorter than the page size the API's result_info says it used (never the size asked for: the server clamps it;
  // measured 2026-12-20, a requested per_page 2 came back as 5). A page that is no list is not the end of it.
  const MAX_PAGES = 20;
  const listOf = async (path, perPage, until = () => false) => {
    const rows = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const a = await ask({ method: 'GET', path, query: { page, per_page: perPage } });
      if (!a.ok || !Array.isArray(a.result)) return { errors: a.errors || [] };
      rows.push(...a.result);
      const size = Number(a.info && a.info.per_page) || 0; // with no result_info only an empty page ends the list
      if (a.result.length === 0 || (size > 0 && a.result.length < size) || a.result.some(until)) return { rows };
    }
    return { full: true };
  };
  // The destination: --to, else the one the running Worker is bound to, else the account's one verified address. It reads EVERY page of the account's addresses before it matches or
  // counts, and answers { dest } or { stage } (nothing written).
  const destination = async (bindings) => {
    const bound = TO === null ? ((bindings || []).find((x) => x && x.name === 'EMAIL' && x.type === 'send_email' && x.destination_address) || {}).destination_address || null : null;
    if (bound !== null) hide(bound, '<destination>');
    const list = await listOf(acct + '/email/routing/addresses', 50); // the endpoint's maximum per_page (Cloudflare API reference, List destination addresses: default 20, max 50; read 2026-12-20)
    // the server sets the page size, so the rows read by the limit are not a count of the list: the refusal names the limit only
    if (list.full) return { stage: 'the destination address list was still full at the page limit (' + MAX_PAGES + ' pages), so it could not be confirmed complete, nothing written' };
    if (!list.rows) return { stage: 'destination addresses could not be read, nothing written', errors: list.errors };
    const verified = list.rows.filter((x) => x && x.verified);
    const want = TO ?? bound;
    const dest = want === null ? verified[0] : verified.find((x) => String(x.email).toLowerCase() === want.toLowerCase());
    // a refusal names an address only when the caller's own --to named it
    if (want !== null && !dest) return { stage: TO !== null ? 'destination ' + TO + ' is not a verified Email Routing address, nothing written' : 'the destination of the running Worker is not a verified Email Routing address, name one with --to, nothing written' };
    if (!dest) return { stage: 'no verified destination address, nothing written' };
    if (want === null && verified.length > 1) return { stage: verified.length + ' verified destination addresses, name one with --to, nothing written' };
    hide(dest.email, '<destination>');
    return { dest };
  };
  // The KV namespace <name>-state, found or, when `create` says so, made.
  const stateNamespace = async (create) => {
    const isMine = (n) => n && n.title === NAME + '-state';
    const list = await listOf(acct + '/storage/kv/namespaces', 1000, isMine); // the endpoint's maximum per_page (cloudflare/api-schemas openapi.json, read 2026-12-24)
    if (list.full) return { stage: 'the list of KV namespaces was still full at the page limit (' + MAX_PAGES + ' pages), nothing written' };
    if (!list.rows) return { stage: 'the KV namespaces could not be read, nothing written', errors: list.errors };
    const found = list.rows.find(isMine);
    if (found) return { id: found.id, reused: true };
    if (!create) return { stage: 'no KV namespace "' + NAME + '-state" on this account, and createKv was not given: nothing written' };
    const made = await ask({ method: 'POST', path: acct + '/storage/kv/namespaces', body: { title: NAME + '-state' } });
    return made.ok && made.result && made.result.id ? { id: made.result.id, reused: false } : { stage: 'kv namespace not created', errors: made.errors || [] };
  };
  const upload = async (metadata, texts) => {
    const o = { method: 'PUT', path: script };
    if (SERVER === 'claude-ai') {
      o.body = new FormData(); // it carries its own boundary, so the call names no Content-Type
      o.body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
      for (const [part, t] of Object.entries(texts)) o.body.append(part, new Blob([t], { type: 'application/javascript+module' }), part);
    } else {
      const b = '----payload' + Date.now();
      const parts = ['--' + b, 'Content-Disposition: form-data; name="metadata"', 'Content-Type: application/json', '', JSON.stringify(metadata)];
      for (const [part, t] of Object.entries(texts)) parts.push('--' + b, 'Content-Disposition: form-data; name="' + part + '"; filename="' + part + '"', 'Content-Type: application/javascript+module', '', t);
      parts.push('--' + b + '--', '');
      const contentType = 'multipart/form-data; boundary=' + b;
      Object.assign(o, { contentType, headers: { 'Content-Type': contentType }, body: parts.join('\r\n'), rawBody: true });
    }
    const a = await ask(o);
    return { ok: a.ok, status: a.status, errors: a.errors || [] };
  };
  // One step after the upload, and its line in the answer: what `read` takes from the result, or what failed. The Worker is up by then, so a step that fails is named in `failed` and
  // the next one still runs.
  const step = async (out, name, o, read) => {
    const a = await ask(o); let got;
    try { if (a.ok) got = read(a.result || {}); } catch { /* a result of another shape reads as nothing */ }
    if (got === undefined) {
      out[name] = { failed: a.ok ? 'the answer holds nothing to read' : a.errors };
      out.failed = [...(out.failed || []), name];
    } else out[name] = got;
    return got;
  };
  const schedule = (out, cron) => step(out, 'scheduleSet', { method: 'PUT', path: script + '/schedules', body: [{ cron }] }, () => true);
  const workersDev = (out, enabled) => step(out, 'subdomain', { method: 'POST', path: script + '/subdomain', body: { enabled, previews_enabled: false } }, (r) => ({ enabled: r.enabled, previews_enabled: r.previews_enabled }));
  const readBack = async (out) => {
    await step(out, 'bindings', { method: 'GET', path: script + '/settings' }, (r) => r.bindings.map((x) => x.name + ':' + x.type));
    await step(out, 'crons', { method: 'GET', path: script + '/schedules' }, (r) => r.schedules.map((s) => s.cron));
  };
  return { say, hide, ask, blobIds, running, destination, stateNamespace, upload, step, schedule, workersDev, readBack };
}

/** The first lines of a payload: the texts, the names, the toolbox, and the guard that writes nothing when a text was damaged on its way. The generator's own lines follow, and "}".
 * `texts` is the source of the expression that gives the texts: the files themselves, unless the generator lets the payload rebuild them. The guard asks for the blob ids of `files` either way. */
export function payloadHead({ files, name, to, server, texts = JSON.stringify(files) }) {
  if (!SERVERS.includes(server)) throw new Error('server must be claude-ai or cloudflare-api');
  return `async () => {
  const texts = ${texts};
  const expected = ${JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, t]) => [k, gitBlobId(t)])))};
  const NAME = ${JSON.stringify(name)};
  const TO = ${JSON.stringify(to)};
  const SERVER = ${JSON.stringify(server)};
  const acct = '/accounts/' + accountId;
  const kit = (${workerKit.toString().replaceAll('\r\n', '\n')})({ cloudflare, acct, NAME, TO, SERVER });
  const { blobs, mismatch } = await kit.blobIds(texts, expected);
  if (mismatch.length) return { stage: 'blob mismatch, nothing written', mismatch, blobs };`;
}

// What one call may hold, in characters. Measured 2026-12-31 over the `execute` calls that seats of this house had sent: the longest one that arrived whole and deployed had 75,075 (one
// call; the next four had 37,517 to 45,708), and a seat that was handed 90,799 sent nothing. This is four fifths of the longest. A payload over it is a payload to make smaller.
export const MAX_CALL = 60000;

async function blobOf(text) {
  const bytes = new TextEncoder().encode(text);
  const head = new TextEncoder().encode('blob ' + bytes.length + '\0');
  const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const source = (f) => f.toString().replaceAll('\r\n', '\n');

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
