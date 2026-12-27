// {{TOOL}} configurator — edit .{{TOOL}}.json from the command line.
// Flags, parsing, validation, and help all come from one table
// (scripts/lib/config-schema.mjs, shared with verify.mjs): a key added there
// is automatically settable, validated, and documented here.
//
// Simplified from CoalMine's exemplar (scripts/configure.mjs, live
// 2026-09-03) — CoalMine additionally walks THREE agent-config-dir shapes
// (.claude/.agents/.gemini) plus a legacy root dotfile, per its own
// namespace-campaign migration (TheColliery MEMORY.md's 2026-08-08 entry).
// That extra cascade is CoalMine-specific migration history, not a shape
// every new tool needs on day one — this skeleton keeps the TWO-TIER
// cascade (global ~/.claude/.{{TOOL}}.json, project <gitroot>/.{{TOOL}}.json,
// project wins per key) that every Coal*-shaped tool ships per the umbrella's
// 5 Standard Systems #1 (config). Port CoalMine's own config-paths.mjs
// walk later if this tool ever needs multi-agent-dir config discovery.
//
// Known limit, left on purpose: when the backup cannot be written whole, the short file is taken away again after a look that it is still ours; another program that puts its
// own file at that very path between the look and the removal would lose it. Closing that instant needs a lock or a folder of our own, and both cost a user more than it saves.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CONFIG_SCHEMA, validateValue } from './lib/config-schema.mjs';
import { writeFileAtomic, writeFileNew, RepoWriteRefused, readConfigBounded } from './lib/repo-fs.mjs';
import { decodeText } from './lib/read-text.cjs';
import projectRoots from './lib/project-root.cjs';
import { fileURLToPath } from 'node:url';

const startOf = (url) => { const f = fileURLToPath(url), p = process.platform === 'win32' ? f.replaceAll('\\', '/') : f; return /^[\p{L}\p{M}\p{N} _.:/()+@~-]+$/u.test(p) ? `node "${p}"` : `"the full path of ${p.slice(p.lastIndexOf('/') + 1)}, started with node"`; }; // starts that file from any folder; the same line in every script that prints a start
const SELF = startOf(import.meta.url);

// Why a config was not read as text, as a person reads it (the names are lib/read-text.cjs DECODE_REFUSALS; its cap is the bounded read's own, so too-large never comes here)
const NOT_TEXT = { 'utf-16': 'it looks like UTF-16, or it holds NUL bytes', 'nul-byte': 'it holds NUL bytes', 'not-utf-8': 'it holds bytes that are not UTF-8' };

// The account's home folder when it is an absolute path, else null: an empty or relative home is no home
function homeDir() {
  try { const h = os.homedir(); return path.isAbsolute(h) ? h : null; } catch { return null; }
}

// Where the project starts is the flock's one walk (lib/project-root.cjs), so the CLI and a room's hooks cannot disagree; with no home the top of the disk stands in, which it reads as none
const findGitRoot = (start, home) => projectRoots.findMarkedRoot(start, home ?? path.parse(path.resolve(start)).root, (dir) => fs.existsSync(path.join(dir, '.git'))) || start;

// usage goes to stdout when asked for (--help), to stderr when it answers an error (an unknown flag; coding-style, User-Invoked CLI Surface)
function printHelp(out = console.log) {
  const lines = [
    '{{TOOL}} Configurator Utility',
    'Usage: ' + SELF + ' [options]',
    '',
    'Options:',
  ];
  for (const spec of CONFIG_SCHEMA) {
    const flags = [`--${spec.key}`, ...(spec.flags || [])].join(', ');
    lines.push(`  ${flags.padEnd(48)} ${spec.help}`);
  }
  lines.push(`  ${'--global'.padEnd(48)} Write ~/.claude/.{{TOOL}}.json (the global layer) instead of the project config`);
  lines.push(`  ${'--help, -h'.padEnd(48)} Show this help message`);
  out(lines.join('\n'));
}

// Parse one raw CLI value against a spec. Returns { value } or { error }.
function parseValue(spec, raw) {
  switch (spec.type) {
    case 'bool': {
      if (raw !== 'true' && raw !== 'false') return { error: `${spec.key} needs true or false` };
      return { value: raw === 'true' };
    }
    case 'int': {
      const n = Number(raw);
      const err = validateValue(spec, n);
      if (err) return { error: `${spec.key} ${err}` };
      return { value: n };
    }
    case 'enum': {
      const v = (raw || '').toLowerCase();
      if (!spec.values.includes(v)) return { error: `${spec.key} must be one of: ${spec.values.join(', ')}` };
      if (spec.titleCase && v !== 'auto') return { value: v.charAt(0).toUpperCase() + v.slice(1) };
      return { value: v };
    }
    case 'strArr': {
      if (raw === undefined) return { error: `${spec.key} needs a comma-separated value (pass "" to clear the list)` };
      if (raw === '' || raw === '""') return { value: [] };
      let items = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (spec.lower) items = items.map((s) => s.toLowerCase());
      return { value: items };
    }
    default:
      return { error: `internal: unknown spec type '${spec.type}'` };
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  const globalIdx = args.indexOf('--global');
  const isGlobal = globalIdx !== -1;
  if (isGlobal) args.splice(globalIdx, 1);
  const home = homeDir();

  // Every argument is judged before the config is looked at, so a mistyped one leaves no backup behind
  const flagMap = new Map();
  for (const spec of CONFIG_SCHEMA) {
    flagMap.set(`--${spec.key}`, spec);
    for (const f of spec.flags || []) flagMap.set(f, spec);
  }
  const chosen = [];
  for (let i = 0; i < args.length; i++) {
    const spec = flagMap.get(args[i]);
    if (!spec) {
      console.error(`Error: Unrecognized option '${args[i]}'`);
      printHelp(console.error);
      process.exit(1);
    }
    const parsed = parseValue(spec, args[++i]);
    if (parsed.error) {
      console.error(`Error: ${parsed.error}`);
      process.exit(1);
    }
    chosen.push([spec.key, parsed.value]);
  }
  if (isGlobal && home === null) {
    console.error('Error: your home folder is not an absolute path, so there is no global config to write -- set HOME (USERPROFILE on Windows) to a full path and re-run; nothing was written');
    process.exit(1);
  }
  const readPath = isGlobal
    ? path.join(home, '.claude', '.{{TOOL}}.json')
    : path.join(findGitRoot(process.cwd(), home), '.{{TOOL}}.json');
  // A project's config is a file of that project; the global one is the user's own, and a link there is replaced by the write
  const readConfig = () => readConfigBounded(readPath, { refuseLink: !isGlobal });

  let cfg = {};
  let rawConfig = null;
  let rawBytes = null; // the bytes the bounded read took: the backup is written from them
  const changed = (written) => {
    console.error(`FAIL ${readPath}: it changed while this ran -- re-run; ${written}`);
    process.exit(1);
  };
  // A folder at the config path is refused with a reason before anything is written (never a raw EISDIR at the write), and the read is bounded
  // (lib/repo-fs.mjs readConfigBounded: one descriptor, its type and size judged before it is read); a leading byte-order mark is read past (lib/read-text.cjs).
  // The folder is told by the read's own EISDIR, not by an lstat of the name before it, so nothing is judged
  // on a state the read did not see.
  try {
    rawBytes = readConfig();
  } catch (e) {
    if (e.code === 'ECONFIGLINK') {
      console.error(`FAIL ${readPath}: it is a link, and a project's config is a plain file in the project -- put a file there, or remove the link, and re-run; nothing was written`);
      process.exit(1);
    }
    if (e.code === 'EISDIR') {
      console.error(`FAIL ${readPath}: it is a folder, not a config file -- remove or rename that folder and re-run; nothing was written`);
      process.exit(1);
    }
    if (e.code === 'ECONFIGTOOLARGE') {
      console.error(`FAIL ${readPath}: config is larger than 1 MiB, so it is not read; nothing was written`);
      process.exit(1);
    }
    if (e.code === 'ECONFIGCHANGED') changed('nothing was written');
    // Only "the file does not exist" means an empty config. Any other read failure (no permission, a file that is not a regular file) is refused: a config
    // that cannot be read must never be replaced by one holding only the flag just set, which would lose every other key it held
    if (e.code !== 'ENOENT') {
      console.error(`FAIL ${readPath}: it exists but could not be read (${e.code || 'error'}) -- give yourself read permission on it, or move it away to start a new config, and re-run; nothing was written`);
      process.exit(1);
    }
  }
  // A config is written back only when it was read whole as text. One that was not is refused here, before anything is backed up or written: the bytes on disk may be the
  // only copy, and its owner can save it again as UTF-8
  if (rawBytes !== null) {
    const { text, why } = decodeText(rawBytes);
    if (why !== null) {
      console.error(`FAIL ${readPath}: it is not UTF-8 text (${NOT_TEXT[why] ?? why}) -- save it as UTF-8 text with no NUL byte in it, or move it away to start a new config, and re-run; nothing was written`);
      process.exit(1);
    }
    rawConfig = text;
  }
  // Ruled REFUSE: the write is a rename, which replaces the directory entry, so a config its user made read-only
  // would be replaced on POSIX where the old in-place write refused (and on Windows the rename failed with a sentence that did not name the cause). An existing config that is
  // not writable is refused here, before anything is backed up or written: the file is opened for writing (r+: nothing created, nothing truncated, closed at once),
  // which the read-only bits refuse on POSIX, and the read-only attribute and an ACL that denies write refuse on Windows (the rename needs DELETE, not WRITE).
  // The accessSync(W_OK) that stood before this open is gone; it judged the name before the open did, and the
  // open's own refusal already says everything the check did.
  if (rawBytes !== null) {
    try { fs.closeSync(fs.openSync(readPath, 'r+')); } catch {
      console.error(`FAIL ${readPath}: it is read-only -- make it writable (chmod u+w on Linux and macOS, clear the read-only attribute or a write deny in its permissions on Windows) and re-run; nothing was written`);
      process.exit(1);
    }
  }
  // Asked again right before each write: does the path still hold the bytes that were read (or still nothing)? What another program saved meanwhile was never read, so it is
  // never replaced. It narrows the window to the write itself; it is no lock.
  const sameBytes = (file, bytes) => {
    let now = null;
    try { now = file === readPath ? readConfig() : readConfigBounded(file, { refuseLink: true }); } catch (e) { if (e.code !== 'ENOENT') return false; }
    return now === null || bytes === null ? now === bytes : now.equals(bytes);
  };
  const bak = readPath + '.bak';
  // A plain file that holds these bytes is the backup. Anything else there may be the only copy of an earlier config, so it is never replaced; a link would name the
  // rebuilt config afterwards; the read refuses a link, a pipe and a folder itself too.
  const backedUp = () => fs.lstatSync(bak, { throwIfNoEntry: false })?.isFile() === true && sameBytes(bak, rawBytes);
  let rebuilding = false;
  let written = 'nothing was written';
  if (rawConfig !== null) {
    try {
      const parsed = JSON.parse(rawConfig);
      // A config is a RECORD: `[]`, `"str"`, `42`, `true` and `null` all parse but are not one, and
      // would flow on as `cfg` -- take the malformed path (backup + rebuild) instead.
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError('config is not a JSON object');
      cfg = parsed;
    } catch (e) {
      process.exitCode = 1;
      if (!sameBytes(readPath, rawBytes)) changed(written);
      try {
        // The backup is made as a new file (lib/repo-fs.mjs writeFileNew), so whatever stands there, since the look above too, is met here and kept, and a link at the
        // path is never followed; it takes the mode of the config it copies. Written from the bytes the bounded read holds, never a second read
        // by name (unbounded, through a link, and possibly other bytes than the ones that failed to parse)
        if (!backedUp()) {
          writeFileNew(bak, rawBytes, readPath);
          written = `only the backup ${bak} was written`;
        }
        rebuilding = true;
        console.warn(`Warning: existing config is malformed — backed it up to ${bak} and rebuilding.`);
      } catch (e2) {
        if (e2.code === 'EEXIST') {
          console.error(`FAIL ${bak}: something else is already there, perhaps an earlier backup -- move it away, or repair the config, and re-run; the malformed config ${readPath} was left untouched and nothing was written`);
          process.exit(1);
        }
        // a config that cannot be backed up is NOT overwritten: the malformed original may be the only copy the user can repair
        console.error(`FAIL ${bak}: the backup could not be written (${e2.code ?? e2.message}) -- free that path and re-run; the malformed config ${readPath} was left untouched and nothing was written`);
        process.exit(1);
      }
    }
  }

  for (const [key, value] of chosen) cfg[key] = value;
  if (!sameBytes(readPath, rawBytes)) changed(written);
  if (rebuilding && !backedUp()) {
    console.error(`FAIL ${bak}: the backup changed while this ran -- re-run; the malformed config ${readPath} was left untouched`);
    process.exit(1);
  }
  try {
    fs.mkdirSync(path.dirname(readPath), { recursive: true });
    // Through a temp file and a rename (lib/repo-fs.mjs), never in place: a link at the global config is replaced, not written through, and a kill mid-write leaves the old one
    try { writeFileAtomic(readPath, JSON.stringify(cfg, null, 2) + '\n'); } catch (e) {
      if (!(e instanceof RepoWriteRefused)) throw e;
      console.error(`FAIL ${e.message}`);
      process.exit(1);
    }
    console.log(`${rebuilding ? 'Rebuilt the malformed' : 'Successfully updated'} configuration in: ${readPath}`);
    console.log(JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.error(`Error: Failed to write to config file: ${e.message}`);
    process.exit(1);
  }
}

main();
