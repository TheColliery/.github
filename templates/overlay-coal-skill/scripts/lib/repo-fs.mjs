// The config's file routes for scripts/configure.mjs, ported from the rooms' exemplar: CoalFace's scripts/lib/repo-fs.mjs, itself from CoalLedger's.
// Only what the template's configure.mjs needs. A room that walks agent folders or migrates an old config keeps its own, larger copy.
import fs from 'node:fs';

// A refusal written for a person: the path, what is wrong, what to do. configure.mjs prints it as one FAIL line, never a raw errno.
export class RepoWriteRefused extends Error {
  constructor(target, why, fix) {
    super(`${target}: ${why} -- ${fix} and re-run`);
    this.name = 'RepoWriteRefused';
    this.target = target;
  }
}

const TEMP_FIX = 'remove the leftover temp file or fix the folder';

// The largest config the tool reads. A config over this size is refused before anything parses it (the exemplar's number, CoalFace's MAX_CONFIG_BYTES).
export const MAX_CONFIG_BYTES = 1024 * 1024;

const isLink = (p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;

// Reads a config through ONE descriptor: the file type and the size are judged on that descriptor (fstat), then the same descriptor is read, so nothing is read that was not
// judged. A directory keeps EISDIR, a non-file gets ENOTFILE, an oversize file is refused with ECONFIGTOOLARGE and a message that names it.
// `refuseLink` answers a link at the path with ECONFIGLINK and reads nothing: the open does not follow one where the system has that flag, and the entry is asked after the open too (Windows has no flag).
export function readConfigBounded(file, { refuseLink = false } = {}) {
  const linked = () => Object.assign(new Error(`${file}: it is a link`), { code: 'ECONFIGLINK' });
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | (refuseLink ? fs.constants.O_NOFOLLOW || 0 : 0) | (fs.constants.O_NONBLOCK || 0)); // never waits on a pipe for a writer (Windows has no such flag, and no pipe at a file's path)
  } catch (e) { throw refuseLink && isLink(file) ? linked() : e; }
  try {
    if (refuseLink && isLink(file)) throw linked();
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      const e = new Error(`${file}: not a regular file`);
      e.code = st.isDirectory() ? 'EISDIR' : 'ENOTFILE';
      throw e;
    }
    if (st.size > MAX_CONFIG_BYTES) {
      const e = new Error(`${file}: config is larger than 1 MiB (${MAX_CONFIG_BYTES} bytes), so it is not read`);
      e.code = 'ECONFIGTOOLARGE';
      throw e;
    }
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = fs.readSync(fd, buf, got, st.size - got, got);
      if (n === 0) break;
      got += n;
    }
    // fewer bytes than the size just read: something cut the file short meanwhile, so these are not a whole file
    if (got !== st.size) throw Object.assign(new Error(`${file}: it changed while it was read`), { code: 'ECONFIGCHANGED' });
    return buf.subarray(0, got); // the BYTES: the caller decodes them, and a backup is written from these same bytes, never from a second read by name
  } finally {
    fs.closeSync(fd);
  }
}

// node/runtime.md section 5: a state file the tool reads back later is NEVER rewritten in place. A plain writeFileSync follows a link (or a hard link) at the target and is torn
// by a kill mid-write. This writes a per-pid temp in the SAME directory, opened O_EXCL (a brand-new name, so a link planted at the temp name is never followed), then renames it
// over the target: a rename REPLACES the directory entry, it does not write through whatever the entry names, and a reader sees the old file or the new one. The failure branch
// keeps the old file, deletes the temp in finally, and never falls back to an in-place write. A REPLACED regular file keeps its own permission bits; a new file keeps the default creation mode. The whole buffer goes through the
// descriptor (writeFileSync on an fd loops until every byte is out). Leaves open, named: the folder above the target swapped for a junction between the check and the temp's creation.
function modeOf(p) {
  try { const st = fs.lstatSync(p); return st.isFile() ? st.mode & 0o7777 : undefined; } catch { return undefined; }
}
export function writeFileAtomic(target, content) {
  const temp = `${target}.tmp-${process.pid}`;
  const mode = modeOf(target);
  let fd;
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);
  } catch (e) {
    if (e.code === 'EEXIST') throw new RepoWriteRefused(target, `a leftover temp file blocks the write (${temp})`, TEMP_FIX);
    throw new RepoWriteRefused(target, `its temp file could not be made (${e.code})`, TEMP_FIX);
  }
  let renamed = false;
  try {
    try {
      if (mode !== undefined) { try { fs.fchmodSync(fd, mode); } catch { /* a volume with no POSIX bits keeps its own */ } }
      fs.writeFileSync(fd, content);
    } finally { fs.closeSync(fd); }
    try { fs.renameSync(temp, target); renamed = true; } catch (e) {
      throw new RepoWriteRefused(target, `it could not be replaced (${e.code}); an older copy is kept`, 'make it writable if it is read-only, or close whatever holds it open, or make it a regular file');
    }
  } catch (e) {
    if (e instanceof RepoWriteRefused) throw e;
    throw new RepoWriteRefused(target, `it could not be written (${e.code || e.message})`, TEMP_FIX);
  } finally {
    if (!renamed) { try { fs.unlinkSync(temp); } catch {} }
  }
}

// Makes a file that is not there yet, with the permission bits of `modeFrom`: whatever stands at the path, a link included, answers EEXIST and is left as it is.
// One that cannot be written whole is taken away again, unless another file stands at the path by then. A run killed inside the write leaves a short file; for a .bak the config it copies is still in place then.
export function writeFileNew(target, content, modeFrom) {
  const mode = modeOf(modeFrom);
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL);
  let whole = false, ours = false;
  try {
    try {
      if (mode !== undefined) { try { fs.fchmodSync(fd, mode); } catch { /* a volume with no POSIX bits keeps its own */ } }
      fs.writeFileSync(fd, content);
    } finally {
      try { const a = fs.fstatSync(fd, { bigint: true }), b = fs.lstatSync(target, { bigint: true }); ours = a.dev === b.dev && a.ino === b.ino; } catch {} // cannot be told: not ours to delete
      fs.closeSync(fd);
    }
    whole = true;
  } finally {
    if (!whole && ours) { try { fs.unlinkSync(target); } catch {} }
  }
}
