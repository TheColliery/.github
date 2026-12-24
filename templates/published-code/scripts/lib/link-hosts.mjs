// link-hosts.mjs -- the hosts the front-door link check may ask, each with the day a person or a seat read it and what was decided.
//
// THE RULE: before a machine of ours asks a host we do not operate, somebody has read that host's robots file and its terms. This file is the record
// of that reading, and the engine (scripts/lib/front-door-links.mjs) asks no host that is not on it: such a link is printed as "not checked", never as a failure.
// A verdict is one of four:
//   open    its pages may be asked by this check
//   own     a host whose pages we decide ourselves
//   api     its pages are never asked: a link into it is answered by the host's documented REST API (github.com alone today)
//   closed  this check does not ask it
// A key is the host exactly as a URL parser writes it: lower case, and a port only where it is not the scheme's own. A subdomain is another host with a line of its own.
// The check reads no robots file and changes no line here. A line is added or changed by whoever read the host, with the day of that reading.
// WHAT A LINE DOES NOT SAY: a host is read for the paths linked on the day of its reading, and the check cannot tell a path nobody read. So a new link into a listed host, on a path that was not
// read, goes to whoever keeps these readings first (in the house, its legal seat), before the link ships. The same reader reads each open line again when the host's robots file or terms are
// known to have changed, and at the latest 90 days after its day; nothing here reminds anyone.
// On a pull request the check uses the list of the branch the pull request goes into (the workflow), so a line added there opens its host only once it is merged.
export const VERDICTS = ['open', 'own', 'api', 'closed'];
export const LINK_HOSTS = new Map([
  ['agentskills.io', { verdict: 'open', read: '2026-12-24' }],
  ['curl.se', { verdict: 'open', read: '2026-12-24' }],
  ['registry.npmjs.org', { verdict: 'open', read: '2026-12-24' }], // the registry's public API: its root answers a plain GET
  ['www.contributor-covenant.org', { verdict: 'open', read: '2026-12-24' }],
  ['www.cve.org', { verdict: 'open', read: '2026-12-24' }],
  ['docs.thecolliery.org', { verdict: 'own', read: '2026-12-24' }],
  ['thecolliery.org', { verdict: 'own', read: '2026-12-24' }],
  ['github.com', { verdict: 'api', read: '2026-12-24' }],
  ['developers.cloudflare.com', { verdict: 'closed', read: '2026-12-24' }],
  ['docs.github.com', { verdict: 'closed', read: '2026-12-24' }],
  ['img.shields.io', { verdict: 'closed', read: '2026-12-24' }],
  ['www.bestpractices.dev', { verdict: 'closed', read: '2026-12-24' }],
]);
