// The ways a key's text is stored, and the keys, as one list: the test beside this file asks the scanner for every key in every form, and a comparison of two scanners reads the same list.
// It is the canon's own: a room copies the scanner and its tests, not this. A form nobody listed is the one a scanner is not asked for, so a new one is added HERE, with its row, the day it is met.
// Every key is made when the list is read, from random bytes, and no marker stands whole in this file.
import { createECDH, generateKeyPairSync, randomBytes } from 'node:crypto';

const BS = String.fromCharCode(92);
const NL = '\n';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const pick = (from, n) => Array.from(randomBytes(n), (x) => from[x % from.length]).join('');
const lines = (make) => (t) => t.split(NL).map(make).join(NL);
const written = (end) => (t) => t.split(NL).join(end);
const escaped = (t) => t.replaceAll('"', BS + '"');

/** A form's name -> what it makes of a text with `\n` line ends: a string, or the bytes. */
export const FORMS = {
  'as it is': (t) => t,
  'Windows line ends': written('\r' + NL),
  'indented': lines((l) => '    ' + l),
  'a quoted mail': lines((l) => '> ' + l),
  'a table row': lines((l) => '| ' + l + ' |'),
  'blank lines between': written(NL + NL),
  // a key inside a patch file: the sign git puts before each line
  'a patch, added': lines((l) => '+' + l),
  'a patch, removed': lines((l) => '-' + l),
  'a patch, unchanged': lines((l) => ' ' + l),
  'a merge patch, added': lines((l) => '++' + l),
  'a quoted patch': lines((l) => '> +' + l),
  // a line end written as signs, in a string, an env line or an address
  'a JSON string': (t) => JSON.stringify({ k: t }),
  'JSON in JSON': (t) => JSON.stringify(JSON.stringify({ k: t })),
  ...Object.fromEntries([['n', 'n'], ['r and n', 'r' + BS + 'n'], ['u and four hex digits', 'u000a'], ['u and braces', 'u{a}'], ['U and eight hex digits', 'U0000000a'], ['x', 'x0a'], ['three octal digits', '012'], ['two octal digits', '12'], ['v', 'v'], ['f', 'f'], ['two backslashes and n', BS + 'n']]
    .map(([name, end]) => ['a line end written as a backslash and ' + name, written(BS + end)])),
  'a line end written as a percent escape': written('%0A'),
  'a line end written as two percent escapes': written('%0D%0A'),
  'a line end written as a percent escape, twice escaped': written('%250A'),
  'a line end written as quoted-printable': written('=0A'),
  'a line end written as an HTML entity': written('&#10;'),
  'lines joined in code': lines((l) => `  "${escaped(l)}${BS}n" +`),
  'a list of lines in code': lines((l) => `  "${escaped(l)}",`),
  'quotes written as HTML entities': (t) => t.replaceAll('"', '&quot;'),
  'UTF-16, little end first': (t) => Buffer.from('\u{feff}' + t, 'utf16le'),
  'UTF-16, big end first': (t) => Buffer.from('\u{feff}' + t, 'utf16le').swap16(),
  'between NUL bytes': (t) => Buffer.concat([Buffer.alloc(40), Buffer.from(t), Buffer.alloc(40)]),
};

const hex = (n) => '#' + randomBytes(n).toString('hex').toUpperCase() + '#';
const ec = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const signed = (head, size) => Buffer.concat([Buffer.from(head, 'latin1'), randomBytes(size)]).toString('base64');
const comment = 'untrusted' + ' comment: ';
const pfx = () => { // the opening of a PKCS#12 store: a SEQUENCE, the version 3, and an authSafe of PKCS #7 data
  const body = Buffer.concat([Buffer.from([2, 1, 3, 0x30, 0x82, 1, 0x40, 6, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 13, 1, 7, 1, 0xa0, 0x82, 1, 0x31, 4, 0x82, 1, 0x2d]), randomBytes(301)]);
  return Buffer.concat([Buffer.from([0x30, 0x82, body.length >> 8, body.length & 255]), body]).toString('base64');
};

/** A key's name -> a function that makes a new one, as the tool that writes it lays it out. */
export const KEYS = {
  'PEM': () => ec().export({ type: 'pkcs8', format: 'pem' }).trimEnd(),
  'PEM, encrypted': () => ec().export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' }).trimEnd(),
  'signify': () => comment + 'signify secret key' + NL + signed('EdBK', 100),
  'signify, any comment': () => comment + 'my key' + NL + signed('EdBK', 100),
  'minisign': () => comment + 'minisign encrypted secret key' + NL + signed('EdScB2', 152),
  'minisign, any comment': () => comment + 'work laptop' + NL + signed('SLScB2', 152),
  'minisign, no password': () => comment + 'minisign secret key' + NL + signed('Ed\0\0B2', 152),
  'minisign, wrapped': () => comment + 'minisign encrypted secret key' + NL + signed('EdScB2', 152).match(/.{1,76}/g).join(NL),
  'a PKCS#12 store in base64': () => 'store' + NL + pfx(),
  'GnuPG, one line': () => `(private${'-key'} (ecc (curve Ed25519)(q ${hex(33)})(d ${hex(32)})))`,
  'GnuPG, printed over lines': () => ['(private' + '-key ', ' (ecc ', '  (curve Ed25519)', `  (q ${hex(33)})`, `  (d ${hex(32)})`, '  )', ' )'].join(NL),
  'PuTTY': () => ['PuTTY' + '-User-Key-File-3: ssh-ed25519', 'Encryption: none', 'Comment: a', 'Public-Lines: 1', pick(LETTERS, 44), 'Private-Lines: 1', pick(LETTERS, 44)].join(NL),
  'SSH2': () => ['----' + ' BEGIN SSH2 ENCRYPTED PRIVATE KEY ----', 'Comment: "a"', pick(LETTERS, 70), pick(LETTERS, 70)].join(NL),
  'age': () => '# created' + NL + 'AGE-SECRET' + '-KEY-1' + pick('023456789ACDEFGHJKLMNPQRSTUVWXYZ', 58),
  // with no digit, so that no other rule tells it in this one's place
  'WireGuard': () => { for (;;) { const key = randomBytes(32).toString('base64'); if (!/[0-9]/.test(key)) return '[Interface]' + NL + 'Private' + 'Key = ' + key; } },
  'Nostr': () => 'key' + NL + 'nsec' + '1' + pick('023456789acdefghjklmnpqrstuvwxyz', 58),
  'BIP-32': () => 'key' + NL + 'x' + 'prv' + pick('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 107),
  'a JWK over lines': () => { const k = createECDH('prime256v1'); k.generateKeys(); return ['{', '  "kty": "EC",', '  "crv": "P-256",', `  "d": "${k.getPrivateKey('base64url').padEnd(43, 'A')}"`, '}'].join(NL); },
  'a JWK of the type AKP': () => ['{', '  "kty": "AKP",', '  "alg": "ML-DSA-44",', `  "priv": "${randomBytes(32).toString('base64url')}"`, '}'].join(NL),
  'a provider token': () => 'token' + NL + 'gh' + 'p_' + pick(LETTERS, 36),
  'a password by its name': () => 'a' + NL + 'pass' + 'word=' + 'aB3' + pick(LETTERS, 29),
};

/** [key, form]: the pairs no scanner of the canon tells, each a limit its own text states. A pair that is told one day leaves this list in the same change. */
export const QUIET = [
  ['a password by its name', 'between NUL bytes'],
];
