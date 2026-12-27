// shipped-files.mjs -- does everything that the shipped files NAME stand? A gate's list of files written by hand proves the files on it and says nothing of
// one that is not on it, and a list taken from the folder loses a deleted file with the file. So the list comes from who needs a file.
//
//   import { shippedFiles, tell } from './lib/shipped-files.mjs';
//   if (!tell(shippedFiles(repo))) failed = true;      // one line for each thing found; false when a file is missing
//
// THE SERVED ROOTS are the folders a user gets: each `./folder` that .claude-plugin/marketplace.json names as a plugin's source, and the repository itself
// when it holds a plugin.json of its own (an installer that takes the whole repository) or names no such folder, or names the repository. A room that serves less says so: `roots`. A root
// under which nothing is served is a FAIL.
// THE NEEDS are read in four places of a served root:
//   hooks      the script paths in every hook config (*hooks.json), comments skipped
//   manifests  icon, logo, source, commands, agents, skills, hooks and mcpServers of plugin.json and marketplace.json
//   texts      what skills/, commands/ and agents/ name: a relative link, a path in one of the folders a plugin is made of, and `[LIB]/x.mjs`
//   imports    every relative import, require and path.join(<the script's own folder>, ...) of every script, so a library's own libraries too, and import(lib('x.mjs'));
//              a `new URL` whose base is not written `import.meta.url` in that place is not read, since it may be an address
// and LICENSE, NOTICE and the two manifests always (`always`, for a repository that ships another set).
//
// A release tag is one that begins with v and a digit; any other tag is not looked at.
//
// THE ANSWER: { roots, read, missing, unnamed, went, tag, here }.
//   read     how many needs each of the four places gave: a place that suddenly gives none is seen in the line `tell` prints.
//   missing  a file that is named and is not there, with the file that names it: a FAIL. So is one that stands in the repository and not
//            in the built folder that names it, since a user gets that folder alone. So is a served file of the last release tag that a platform finds by
//            its place (a hook config, a SKILL.md, a command, an agent) and that went: no file names it, so no need can miss it. A room that means it says so:
//            `gone: ['commands/old.md']`. A name in `gone` that still stands, or that the last tag does not hold, is a FAIL too, so the list is empty again soon
//            after the release that brought the removal; on the commit of that tag itself the name may still stand in it.
//   unnamed  a file in a folder built to be served whose name stands in no other file there: a WARN, since a skill may be read by its folder.
//   went     any other served path of the last release tag (`tag`) that is gone: printed, never a FAIL. The needs cannot show a file that went together with
//            its last mention. With no tag to compare (a shallow clone, no git) `went` is null, a lost file with a place is not seen, and the line says so.
//   here     this commit is that release itself, so nothing older is compared: a line says so, and it fails nothing.
//
// It reads the files on the DISK, so it does not know whether one is committed. It reads names, not code: a path put together at run time is not a need, and
// two files that name only each other are both named. Not heard: a name with a blank in it, a path with backslashes, a bare `x.md`, a path behind another `<name>/` than <skill...> or <plugin...>,
// a whole folder in a text, a hook's script with no ending or another one, an import between backticks, a join from any other folder. An empty file stands.
// An import in a comment that stands behind code on its line is read as an import: a FAIL too many, never one too few. Zero dependencies; `tree` hands it another reader, { files, read(path), went(roots) }.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'; // a program is looked for on PATH, never beside the files

const P = path.posix, PARTS = 'references|scripts|lib|hooks|bin|assets|config|agents|commands|skills';
const A_FILE = /\.(?:[cm]?js|json|md|ya?ml|txt|sh|ps1|cmd|py|png|svg)$/; // a folder of such a name does not stand for the file
const MARKET = '.claude-plugin/marketplace.json', ALWAYS = ['LICENSE', 'NOTICE', '.claude-plugin/plugin.json', MARKET];
// what a platform or a reader finds by its place, so nothing has to name it
const BY_PLACE = /^(\.claude-plugin\/)?plugin\.json$|^(hooks\/)?hooks\.json$|^(commands|agents)\/[^/]+\.md$|^skills\/[^/]+\/SKILL\.md$|^(LICENSE|NOTICE|README|CHANGELOG|PRIVACY|SECURITY)(\.\w+)?$/;

/** The working copy under `root`: its files, a reader, and the served paths of the last release tag that are gone. */
export function diskTree(root) {
  const files = [], walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const at = P.join(dir, e.name);
      if (e.isDirectory()) walk(at); else files.push(at);
    }
  };
  walk('');
  const git = (...args) => { const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 30000, maxBuffer: 1 << 26, windowsHide: true, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR, GIT_CONFIG_NOSYSTEM: '1', NoDefaultCurrentDirectoryInExePath: '1' } }); return r.status === 0 ? r.stdout : null; };
  return {
    files, read: (f) => fs.readFileSync(path.join(root, f), 'utf8'),
    went: (roots) => {
      const tag = git('describe', '--tags', '--match', 'v[0-9]*', '--abbrev=0')?.trim(), then = tag && git('ls-tree', '-r', '-z', '--name-only', tag, '--', ...roots.map((r) => r || '.'));
      return then ? { tag, then: then.split('\0').filter(Boolean), here: git('describe', '--tags', '--match', 'v[0-9]*', '--exact-match') !== null } : null;
    },
  };
}

const libsOf = (root) => ['scripts/lib', 'lib', 'scripts'].map((d) => P.join(root, d));
const json = (file, text) => { try { return JSON.parse(text); } catch (e) { throw new Error(`${file} is not JSON, so what it names cannot be read: ${e.message}`); } };
const each = (text, re) => [...text.matchAll(re)].map((m) => m[1]);

/** Every need one file of a served root states, as { place, bases, name }: the name is looked for from each base in turn. */
function needsOf(root, file, text, skills) {
  const here = P.dirname(file), rel = root ? file.slice(root.length + 1) : file, from = (place, bases, names, how = 'path') => names.map((name) => ({ place, bases, name, how }));
  if (/hooks\.json$/.test(file)) {
    const bare = text.replace(/^\s*\/\/.*$/gm, ''), code = (json(file, bare), bare)
      .replace(/(?:\$\{?(?:env:)?|%)CLAUDE_PLUGIN_ROOT[}%]?(?:\\*["'])?(?:\\\\|\\?\/)+([\w.-]+(?:(?:\\\\|\\?\/)+[\w.-]+)*)/g, (_, p) => ' ./' + p.replace(/[\\/]+/g, '/')) // the root, however the shell line writes it; in JSON a slash of Windows is two backslashes, and one is a line break
      .replace(/\$\{[^}]*\}[\\/]+|__\w+__[\\/]+/g, './');
    return from('hooks', [root], each(code, /(?:^|["'\s])((?:\.\/)?(?:[\w.-]+\/)+[\w.-]+\.(?:js|mjs|cjs|sh|ps1|cmd|py))(?=["'\s\\]|$)/gm));
  }
  if (/(^|\/)(plugin|marketplace)\.json$/.test(file)) {
    const at = /(^|\/)\.claude-plugin$/.test(here) ? P.dirname(here) : here, names = [];
    const look = (v, key) => { if (Array.isArray(v)) v.forEach((x) => look(x, key)); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => look(x, k)); else if (typeof v === 'string' && /^(icon|logo|source|commands|agents|skills|hooks|mcpServers)$/.test(key) && !/:\/\/|^[\w-]+$/.test(v)) names.push(v); };
    look(json(file, text));
    return from('manifests', [at], names);
  }
  if (/^(skills|commands|agents)\/.*\.md$/.test(rel)) {
    const skill = /^skills\/[^/]+/.exec(rel), bases = [here, ...(skill ? [P.join(root, skill[0])] : []), root];
    const tail = `((?:\\./)?(?:${PARTS})/(?:[\\w.-]+/)*[\\w-][\\w.-]*\\.(?:js|mjs|cjs|json|md|ya?ml|txt|sh|ps1|py))(?![\\w/<{-])`;
    const links = each(text, /\]\(<?((?!\w+:|#|\/)[^)\s>#?]+\.\w+)[^)]*\)/g), paths = each(text, new RegExp(`(?:^|[\\s"'\`(,*|]|(?<!CLAUDE_PLUGIN_ROOT)\\}/|<(?:skill|plugin)[^>]*>/)` + tail, 'gm'));
    const rooted = each(text, new RegExp('(?<!\\w)CLAUDE_PLUGIN_ROOT\\}?["\']?/' + tail, 'g'));
    const libs = each(text, /\[[A-Z_]+\]\/([\w.-]+\.(?:js|mjs|cjs))/g);
    return [...from('texts', [here], [...new Set(links)]), ...from('texts', skill ? bases : [...bases, ...skills], [...new Set(paths)].filter((p) => !links.includes(p))), ...from('texts', [root], [...new Set(rooted)]), ...from('texts', libsOf(root), [...new Set(libs)])];
  }
  if (!/\.(js|mjs|cjs)$/.test(file)) return [];
  const code = text.replace(/^\s*(\/\/|\*).*$/gm, '');
  const own = ['__dirname', 'import\\.meta\\.dirname', ...each(code, /\b(\w+)\s*=\s*(?:import\.meta\.dirname\b|(?:\w+\.)?dirname\(\s*(?:\w+\.)?fileURLToPath\(\s*import\.meta\.url)/g)].join('|'); // the folder of the script, under the name it gives it
  const joined = [...code.matchAll(new RegExp(`(?:join|resolve)\\(\\s*(?:${own})\\s*((?:,\\s*(['"])[^'"]*\\2\\s*)+)\\)`, 'g'))].map((m) => './' + each(m[1], /['"]([^'"]*)['"]/g).join('/'));
  // import(lib('x.mjs')): the file's bare name, handed to a helper that knows the folder
  const helped = each(code, /\b(?:import|require)\s*\(\s*[\w.]+\((?:[^'"()]*,)?\s*['"]([\w.-]+\.(?:js|mjs|cjs))['"]/g);
  return [...from('imports', [here], each(code, /(?:\bfrom|\bimport|\bimport\s*\()\s*['"](\.\.?\/[^'"?#]+)(?:[?#][^'"]*)?['"]/g), 'import'), ...from('imports', [here], each(code, /(?:\brequire\s*\(|\bcreateRequire\([^)]*\)\()\s*['"](\.\.?\/[^'"]+)['"]/g), 'require'),
    ...from('imports', [here], each(code, /\bnew URL\(\s*['"](\.\.?\/[^'"]+)['"]\s*,[\s(]*import\s*\.\s*meta\s*\.\s*url/g)), ...from('imports', [here], joined, 'join'), ...from('imports', [here, ...libsOf(root)], helped)];
}

/** What the served files of `root` need, and what of it is not there. */
export function shippedFiles(root, { always = ALWAYS, roots: asked = null, gone = [], tree = diskTree(root) } = {}) {
  const has = new Set(tree.files), folders = new Set(tree.files.flatMap((f) => f.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/')))).add('.');
  const market = has.has(MARKET) ? json(MARKET, tree.read(MARKET)) : null;
  const plain = (s) => P.normalize(s).replace(/\/$/, ''), sources = [...new Set((market?.plugins ?? []).map((p) => p.source).filter((s) => typeof s === 'string').map(plain))], built = sources.filter((s) => s !== '.');
  const roots = asked?.map((s) => plain(s).replace(/^\.$/, '')) ?? (built.length && !has.has('plugin.json') && !sources.includes('.') ? built : ['', ...built]);
  const read = { hooks: 0, manifests: 0, texts: 0, imports: 0 }, missing = always.filter((f) => !has.has(f)).map((file) => ({ file, by: 'every release' })), named = new Set();
  // node adds an ending, an index or the main of a package.json for require alone; what a script joins may be handed to require
  const ends = (a) => [a, a + '.js', a + '.json', a + '/index.js'], find = (base, name, how) => {
    const at = P.normalize(P.join(base, name)).replace(/\/$/, ''), module = how === 'require' || how === 'join', pack = at + '/package.json', main = module && has.has(pack) ? json(pack, tree.read(pack)).main : null;
    return [...(module ? ends(at) : [at]), ...(typeof main === 'string' ? ends(P.join(at, main)) : [])].find((f) => has.has(f)) ?? (how !== 'import' && how !== 'require' && folders.has(at) && !A_FILE.test(at) ? at + '/' : null);
  };
  const isServed = (r, f) => (r ? f.startsWith(r + '/') : !built.some((b) => f.startsWith(b + '/')) && /^([^/]+\.json|(README|CHANGELOG|PRIVACY|SECURITY)(\.\w+)?|(\.claude-plugin|hooks|platform-configs|skills|commands|agents|bin|lib)\/.*)$/.test(f));
  const served = (r) => tree.files.filter((f) => isServed(r, f));
  const tests = /\.test\.\w+$|(^|\/)fixtures\//;
  for (const r of roots) {
    const skills = [...folders].filter((d) => P.dirname(d) === P.join(r, 'skills')), todo = new Set(served(r));
    if (market && r === roots[0]) todo.add(MARKET);
    for (const f of todo) { // it grows while it is read: what a file of the root names is read in its turn, wherever it stands
      if (tests.test(f) || !/\.(json|md|js|mjs|cjs)$/.test(f)) continue;
      for (const { place, bases, name, how } of needsOf(f === MARKET ? '' : r, f, tree.read(f), skills)) {
        read[place]++;
        const all = bases.map((b) => find(b, name, how)).filter(Boolean), at = all.find((a) => !r || f === MARKET || a.startsWith(r + '/')); // a user of a built folder gets that folder alone
        if (at === undefined && all.length) missing.push({ file: all[0], by: f, why: `stands in the repository and is not shipped in ${r}; ${f} needs it` });
        else if (at === undefined) missing.push({ file: bases.length > 1 ? name : P.normalize(P.join(bases[0], name)), by: f });
        else if (at !== f) { named.add(at); if (!at.endsWith('/')) todo.add(at); }
      }
    }
  }
  if (!roots.length) missing.push({ file: 'roots', by: 'roots', why: 'is an empty list, so nothing was read' });
  for (const r of roots) if (!served(r).length && !missing.some((m) => m.file === r)) missing.push({ file: r || '.', by: 'roots', why: 'is a root under which no file is served, so nothing was read there' });
  const said = (r, f) => served(r).some((o) => o !== f && !tests.test(o) && /\.(json|md|js|mjs|cjs)$/.test(o) && tree.read(o).includes(P.basename(f)));
  const inNamed = (f) => named.has(f) || [...named].some((n) => n.endsWith('/') && !built.includes(n.slice(0, -1)) && n !== './' && f.startsWith(n));
  const unnamed = built.flatMap((r) => served(r).filter((f) => !BY_PLACE.test(f.slice(r.length + 1)) && !inNamed(f) && !said(r, f)));
  const last = tree.went(roots);
  const went = last && last.then.filter((f) => !has.has(f) && roots.some((r) => isServed(r, f)));
  // nothing names what a platform finds by its place, so its loss is told by the last release, and not by a need
  const lost = (went ?? []).filter((f) => !gone.includes(f) && roots.some((r) => isServed(r, f) && BY_PLACE.test(r ? f.slice(r.length + 1) : f)));
  for (const file of lost) if (!missing.some((m) => m.file === file)) missing.push({ file, by: last.tag, why: `is not there; ${last.tag} shipped it and a platform finds it by its place, so no file names it (if it is meant, name it in gone)` });
  for (const file of gone) {
    if (has.has(file)) missing.push({ file, by: 'gone', why: 'stands in gone and is still there' });
    else if (last && !last.here && !last.then.includes(file)) missing.push({ file, by: 'gone', why: `stands in gone and ${last.tag} does not hold it: take it out of the list` });
  }
  return { roots: roots.map((r) => r || '.'), read, missing, unnamed, went: went && went.filter((f) => !lost.includes(f)), tag: last ? last.tag : null, here: Boolean(last?.here) };
}

/** Prints the answer, one line for each thing found. True when nothing is missing. */
export function tell({ roots, read, missing, unnamed, went, tag, here }, print = console.log) {
  print(`shipped files: ${Object.entries(read).map(([k, n]) => `${n} from ${k}`).join(', ')}, read in ${roots.join(' and ')}`);
  for (const { file, by, why = `is not there; ${by} needs it` } of missing) print(`FAIL ${file} ${why}`);
  for (const f of unnamed) print(`WARN ${f} is shipped and no other shipped file names it`);
  if (!went) print('what went since the last release is NOT COMPARED: there is no release tag to read here');
  if (here) print(`this commit is ${tag} itself: what went since the release before it is NOT COMPARED; the gate before the tag was set told it`);
  for (const f of went ?? []) print(`WENT ${f} was in ${tag} and is not shipped any more`);
  return missing.length === 0;
}
