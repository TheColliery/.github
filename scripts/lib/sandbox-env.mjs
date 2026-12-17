// The environment of a test's child process: the base given (the parent's environment unless said otherwise), then the caller's `extra`, then HOME, USERPROFILE, XDG_CONFIG_HOME, TEMP,
// TMP and TMPDIR set to the folder given and, on Windows, APPDATA, LOCALAPPDATA, HOMEDRIVE and HOMEPATH too. Those keys come last: neither the base nor `extra` can name one of them.
// A test whose child needs another value for one writes it after the spread of this answer, where the census reads it.
// No GIT_ name of the base is handed on: a hook of a commit made from a linked worktree gets GIT_DIR and GIT_INDEX_FILE, and a fixture's git that inherited them worked in the real
// repository, whatever folder it was started in. A caller that wants one (an author's name) writes it in `extra`.
// For this repository's own tests (a template test is carried to other repositories and writes its keys itself). The child-env census trusts this helper by its name and path and
// never opens it: the test of it in template-workflows.test.mjs is what holds it.
import path from 'node:path';

export const SANDBOX_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR'];

export function sandboxEnv(dir, extra = {}, base = process.env, platform = process.platform) {
  if (typeof dir !== 'string' || dir === '') throw new Error('sandboxEnv: a scratch folder is required');
  const drive = path.win32.parse(dir).root.replace(/[\\/]+$/, '');
  const windows = platform === 'win32' ? { APPDATA: dir, LOCALAPPDATA: dir, HOMEDRIVE: drive, HOMEPATH: dir.slice(drive.length) } : {};
  const own = Object.fromEntries(Object.entries(base).filter(([k]) => !/^GIT_/i.test(k)));
  return { ...own, ...extra, ...Object.fromEntries(SANDBOX_KEYS.map((k) => [k, dir])), ...windows };
}
