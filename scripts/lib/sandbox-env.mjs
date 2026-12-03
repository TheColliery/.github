// The sandbox of a test's child process, in one place: the parent's environment (or the base a caller gives) with the child's home, config and temp folders pointed at the test's
// own scratch folder, so a child of a test does not resolve the operator's profile or temp folder. For this repository's own tests: a template test is carried to other repositories
// and writes the same keys itself. A copy of process.env in a test outside the templates is written here and nowhere else (a test in template-workflows.test.mjs holds that).
export const SANDBOX_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR'];

export function sandboxEnv(dir, extra = {}, base = process.env) {
  if (typeof dir !== 'string' || dir === '') throw new Error('sandboxEnv: a scratch folder is required');
  return { ...base, ...Object.fromEntries(SANDBOX_KEYS.map((k) => [k, dir])), ...extra };
}
