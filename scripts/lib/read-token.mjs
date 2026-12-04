// read-token.mjs -- which GitHub token a READ of one owner's repositories uses, chosen by the OWNER and printed by NAME, never by value.
// The canon's twin of the umbrella's scripts/lib/gh-token.mjs (READ_NAMES): the umbrella is local only and this repository cannot import it, so it carries the three rows
// itself, and a change to a row moves both files (ONE FLOCK ONE COLOR). The rows, from the owner's rulings of 2026-11-25 and 2026-10-23:
//   TheColliery  GITHUB_READ_TOKEN_THECOLLIERY   a fine-grained token reads one resource owner only, so each organization has its own read token
//   Kolwen-AI    GITHUB_READ_TOKEN_KOLWEN_AI
//   HetCreep     GITHUB_TOKEN                    the personal account: no read token is granted its permissioned surfaces (a 403 on its vulnerability-alerts, measured 2026-12-04)
//   any other    GITHUB_TOKEN                    an owner with no row of its own
// The owner name is compared case-folded. A caller is a read-only tool (GET only); the caller prints `name`, so which token answered is never silent.
// When the row's own name is not set in the environment the tool falls to GITHUB_TOKEN, once and by name, so a machine or a runner that holds only GITHUB_TOKEN reads as it always did.
// That is a fall on an ABSENT name; no status code asks a read again with another token. The retired bare name GITHUB_READ_TOKEN is no row and is never read.
export const WRITE_NAME = 'GITHUB_TOKEN';
export const READ_ROWS = Object.freeze({
  thecolliery: 'GITHUB_READ_TOKEN_THECOLLIERY',
  'kolwen-ai': 'GITHUB_READ_TOKEN_KOLWEN_AI',
});

/** { row, name, value, names }: `row` is the owner's own name, `name` the one whose value is used ('' when none is set), `names` the ones looked for, in order. */
export function readTokenFor(owner, env = process.env) {
  const key = String(owner ?? '').toLowerCase();
  const row = Object.hasOwn(READ_ROWS, key) ? READ_ROWS[key] : WRITE_NAME; // an owner named `constructor` is no row
  const names = row === WRITE_NAME ? [WRITE_NAME] : [row, WRITE_NAME];
  const name = names.find((n) => env[n]) ?? '';
  return { row, name, value: name ? env[name] : '', names };
}
