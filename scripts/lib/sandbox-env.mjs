// The environment of a test's child process: the base given (the parent's environment unless said otherwise) with HOME, USERPROFILE, XDG_CONFIG_HOME, TEMP, TMP and TMPDIR set to the
// folder given and, on Windows, APPDATA, LOCALAPPDATA, HOMEDRIVE and HOMEPATH too. A caller's `extra` is applied last. Every other variable is the base's.
// For this repository's own tests (a template test is carried to other repositories and writes its keys itself). The child-env census trusts this helper by its name and path and
// never opens it: the test of it in template-workflows.test.mjs is what holds it.
import path from 'node:path';

export const SANDBOX_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR'];

export function sandboxEnv(dir, extra = {}, base = process.env, platform = process.platform) {
  if (typeof dir !== 'string' || dir === '') throw new Error('sandboxEnv: a scratch folder is required');
  const drive = path.win32.parse(dir).root.replace(/[\\/]+$/, '');
  const windows = platform === 'win32' ? { APPDATA: dir, LOCALAPPDATA: dir, HOMEDRIVE: drive, HOMEPATH: dir.slice(drive.length) } : {};
  return { ...base, ...Object.fromEntries(SANDBOX_KEYS.map((k) => [k, dir])), ...windows, ...extra };
}
