// email-destination.mjs -- the one address shape and the one destination picker for the three Cloudflare deploy payloads (scripts/inbox, scripts/watcher,
// scripts/mirror). Each payload binds a Worker's send_email to ONE verified Email Routing destination address of the account; an account with more than one
// verified address has no "first" to pick, so the destination is named (--to) or the payload writes nothing. Three callers, one copy: before this file each
// builder kept its own shape and its own lookup, and two of them still took the first verified address of the first page.

// A sender or destination address: a local part with no space, @, quote or backslash, then a domain of two or more labels, each 1 to 63 letters, digits or
// hyphens that neither starts nor ends with a hyphen. So an empty label, a dot at either end of the domain and two dots together are all refused.
export const ADDRESS_SHAPE = /^[^\s@"'\\]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

export const ADDRESS_PER_PAGE = 50; // the endpoint's maximum per_page (Cloudflare API reference, List destination addresses: default 20, max 50; read 2026-12-20)
export const ADDRESS_MAX_PAGES = 20; // a list still full at this page is refused as unread, never matched on a part

// Source text of `pickDestination(acct, TO)`, embedded in a payload and run in the MCP sandbox (where `cloudflare` is the session's API client). It reads
// EVERY page of the account's destination addresses before it matches TO or counts the verified ones, and answers { dest } or { stage } (nothing written).
// A page ends the read when it is empty, or shorter than the page size the API's result_info says it used (never the size asked for: the server clamps it;
// measured 2026-12-20, a requested per_page 2 came back as 5). A full page at the cap is refused, so a long list is never half-read.
// The chosen address is never returned by the payload, and only the address the caller named (TO) appears in a refusal.
export const PICK_DESTINATION = `async function pickDestination(acct, TO) {
    const verified = [];
    for (let page = 1; ; page++) {
      // the server sets the page size, so the rows read by the limit are not a count of the list: the refusal names the limit only
      if (page > ${ADDRESS_MAX_PAGES}) return { stage: 'the destination address list was still full at the page limit (${ADDRESS_MAX_PAGES} pages), so it could not be confirmed complete, nothing written' };
      const res = await cloudflare.request({ method: 'GET', path: acct + '/email/routing/addresses', query: { page, per_page: ${ADDRESS_PER_PAGE} } });
      if (res && res.success === false) return { stage: 'destination addresses could not be read, nothing written', errors: res.errors };
      const rows = (res && res.result) || [];
      for (const a of rows) if (a && a.verified) verified.push(a);
      // the page size the server says it USED (it clamps a requested size); with no result_info only an empty page ends the list
      const size = Number(res && res.result_info && res.result_info.per_page) || 0;
      if (rows.length === 0 || (size > 0 && rows.length < size)) break;
    }
    if (TO !== null) {
      const dest = verified.find(a => String(a.email).toLowerCase() === TO.toLowerCase());
      return dest ? { dest } : { stage: 'destination ' + TO + ' is not a verified Email Routing address, nothing written' };
    }
    if (!verified.length) return { stage: 'no verified destination address, nothing written' };
    if (verified.length > 1) return { stage: verified.length + ' verified destination addresses, name one with --to, nothing written' };
    return { dest: verified[0] };
  }`;
