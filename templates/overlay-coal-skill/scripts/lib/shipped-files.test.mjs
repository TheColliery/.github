// The list of shipped files that comes from who needs them: one planted loss for each of the four places, and what must not be taken for a need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { shippedFiles, tell } from './shipped-files.mjs';

const hook = (file) => JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/' + file] }] }] } });
// a plugin in small: its built copy under plugin/, and beside it what the repository keeps
const PLUGIN = {
  LICENSE: '', NOTICE: '',
  '.claude-plugin/plugin.json': '{"name":"demo","version":"1.0.0"}',
  '.claude-plugin/marketplace.json': '{"name":"demo","plugins":[{"name":"demo","source":"./plugin"}]}',
  'plugin/.claude-plugin/plugin.json': '{"name":"demo","icon":"./icon.png","homepage":"https://example.invalid/x.png"}',
  'plugin/icon.png': '',
  'plugin/hooks/hooks.json': hook('hooks/end.js'),
  'plugin/hooks/end.js': "const w = require('./walk.cjs');\nawait import(lib('sweep.mjs'));\nconst s = path.join(__dirname, '..', 'config', 'schema.json');\n",
  'plugin/hooks/walk.cjs': '', 'plugin/config/schema.json': '{}',
  'plugin/scripts/lib/sweep.mjs': "import { deep } from './deep.mjs';\n// import './gone-long-ago.mjs';\n",
  'plugin/scripts/lib/deep.mjs': '',
  'plugin/scripts/lib/tables.mjs': '',
  'plugin/commands/stats.md': 'Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/stats.mjs"`.',
  'plugin/scripts/stats.mjs': '',
  'plugin/agents/seat.md': 'The prompt stands in `references/seat.md`.',
  'plugin/skills/wash/SKILL.md': 'Read [the method](references/method.md#start), then `node ./scripts/run.mjs` and [LIB]/tables.mjs.',
  'plugin/skills/wash/references/method.md': 'See `references/seat.md`, [home](https://example.invalid/a.md), [top](#top), `<clone>/scripts/configure.mjs`, `platform-configs/hooks/README.md`, `scripts/*.mjs` and `scripts/<name>.mjs`.',
  'plugin/skills/wash/references/seat.md': '', 'plugin/skills/wash/scripts/run.mjs': '',
  'scripts/build-plugin.mjs': '',
};
const ask = (files, { went = null, ...more } = {}) => shippedFiles('.', { ...more, tree: { files: Object.keys(files), read: (f) => files[f], went: () => went } });
const without = (...gone) => Object.fromEntries(Object.entries(PLUGIN).filter(([f]) => !gone.includes(f)));

test('a whole plugin: nothing is missing, nothing is unnamed, and each place says how many needs it gave', () => {
  assert.deepEqual(ask(PLUGIN), { roots: ['plugin'], read: { hooks: 1, manifests: 2, texts: 6, imports: 4 }, missing: [], unnamed: [], went: null, tag: null, here: false });
});

test('a file that went is missing, and the file that names it is told: one planted loss for each place, and the lines that always stand', () => {
  for (const [gone, by, shown = gone] of [
    ['plugin/hooks/end.js', 'plugin/hooks/hooks.json'], // hooks: the SessionEnd hook
    ['plugin/icon.png', 'plugin/.claude-plugin/plugin.json'], // manifests
    ['plugin/scripts/stats.mjs', 'plugin/commands/stats.md'], // texts: the stats command
    ['plugin/skills/wash/references/method.md', 'plugin/skills/wash/SKILL.md'],
    ['plugin/skills/wash/scripts/run.mjs', 'plugin/skills/wash/SKILL.md', './scripts/run.mjs'], // the skill's example
    ['plugin/scripts/lib/tables.mjs', 'plugin/skills/wash/SKILL.md', 'tables.mjs'],
    ['plugin/hooks/walk.cjs', 'plugin/hooks/end.js'], // imports
    ['plugin/config/schema.json', 'plugin/hooks/end.js'],
    ['plugin/scripts/lib/sweep.mjs', 'plugin/hooks/end.js', 'sweep.mjs'],
    ['plugin/scripts/lib/deep.mjs', 'plugin/scripts/lib/sweep.mjs'], // a library's own library
    ['LICENSE', 'every release'], ['NOTICE', 'every release'], ['.claude-plugin/plugin.json', 'every release'],
  ]) assert.deepEqual(ask(without(gone)).missing, [{ file: shown, by }], gone);
  // named by an agent and by a page of the skill: both are told
  assert.deepEqual(ask(without('plugin/skills/wash/references/seat.md')).missing.map((m) => m.by).sort(), ['plugin/agents/seat.md', 'plugin/skills/wash/references/method.md']);
});

test('a path from ${CLAUDE_PLUGIN_ROOT} is looked for in the served root alone: a file of the same name in a skill does not stand for it', () => {
  const files = { ...without('plugin/scripts/stats.mjs'), 'plugin/skills/wash/scripts/stats.mjs': '' };
  for (const text of ['${CLAUDE_PLUGIN_ROOT}/scripts/stats.mjs', '"$CLAUDE_PLUGIN_ROOT/scripts/stats.mjs"', '"${CLAUDE_PLUGIN_ROOT}"/scripts/stats.mjs']) assert.deepEqual(ask({ ...files, 'plugin/commands/stats.md': 'Run ' + text + ' now.' }).missing, [{ file: 'plugin/scripts/stats.mjs', by: 'plugin/commands/stats.md' }], text);
  for (const text of ['"${MY_CLAUDE_PLUGIN_ROOT}"/scripts/stats.mjs', '$MY_CLAUDE_PLUGIN_ROOT/scripts/stats.mjs']) assert.deepEqual(ask({ ...files, 'plugin/commands/stats.md': 'Run ' + text + ' now.' }).missing, [], text);
  assert.deepEqual(ask({ ...files, 'plugin/commands/stats.md': 'Run ${CLAUDE_SKILL_DIR}/scripts/stats.mjs now.' }).missing, [], 'a path from the skill is looked for in the skills');
});

test('a file that a platform finds by its place went: no file names it, so the last release tag does, and it is a FAIL unless the room says it meant it', () => {
  const lost = ['plugin/hooks/hooks.json', 'plugin/skills/wash/SKILL.md', 'plugin/commands/stats.md'], went = { tag: 'v1.0.0', then: [...Object.keys(PLUGIN), 'plugin/scripts/old.mjs'] };
  for (const f of lost) {
    const a = ask(without(f), { went }); assert.deepEqual(a.missing.map((m) => m.file), [f]); assert.deepEqual(a.went, ['plugin/scripts/old.mjs'], 'told once, and a leftover is no FAIL');
    const meant = ask(without(f), { went, gone: [f] }); assert.deepEqual([meant.missing, meant.went], [[], [f, 'plugin/scripts/old.mjs']]);
  }
  assert.deepEqual(ask(without(...lost), { went }).missing.map((m) => m.file).sort(), [...lost].sort());
  assert.equal(ask(without('.claude-plugin/plugin.json'), { went, roots: ['', 'plugin'] }).missing.length, 1, 'a file that every release has is told once');
  const lines = []; assert.equal(tell(ask(without(lost[0]), { went }), (l) => lines.push(l)), false);
  assert.ok(lines.includes('FAIL plugin/hooks/hooks.json is not there; v1.0.0 shipped it and a platform finds it by its place, so no file names it (if it is meant, name it in gone)'), lines.join('\n'));
});

test('the list of what is meant to be gone empties itself: a name that still stands fails, and so does one that the last tag does not hold', () => {
  const went = { tag: 'v1.1.0', then: Object.keys(PLUGIN) }, gone = ['plugin/icon.png', 'plugin/commands/old.md'], why = (a) => a.missing.map((m) => `${m.file} ${m.why}`);
  assert.deepEqual(why(ask(PLUGIN, { went, gone })), ['plugin/icon.png stands in gone and is still there', 'plugin/commands/old.md stands in gone and v1.1.0 does not hold it: take it out of the list']);
  assert.deepEqual(why(ask(PLUGIN, { went: { ...went, here: true }, gone })), ['plugin/icon.png stands in gone and is still there'], 'on the commit of the tag itself the removal is what that release brings');
  assert.deepEqual(why(ask(PLUGIN, { gone })), ['plugin/icon.png stands in gone and is still there'], 'with no tag to read');
});

test('on the commit of the release tag itself the release is compared with itself: a line says so, and nothing fails for it', () => {
  const say = (went) => { const lines = []; return [tell(ask(PLUGIN, { went }), (l) => lines.push(l)), lines.filter((l) => /NOT COMPARED/.test(l))]; }, then = Object.keys(PLUGIN);
  assert.deepEqual(say({ tag: 'v1.1.0', then, here: true }), [true, ['this commit is v1.1.0 itself: what went since the release before it is NOT COMPARED; the gate before the tag was set told it']]);
  assert.deepEqual(say({ tag: 'v1.1.0', then, here: false }), [true, []]);
});

test('a hook config that is empty or not JSON ends the gate by its name; one with lines of comment is read', () => {
  for (const text of ['', '{']) assert.throws(() => ask({ ...PLUGIN, 'plugin/hooks/hooks.json': text }), /^Error: plugin\/hooks\/hooks\.json is not JSON/);
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/hooks/hooks.json': '// by hand\n' + hook('hooks/end.js') }).missing, []);
});

test('the ways to name a file: bold, a table cell, a list without blanks, a yaml or txt page, and the folder of a script by its own name', () => {
  const page = 'plugin/skills/wash/more.md', script = 'plugin/scripts/stats.mjs', named = (by, text) => ask({ ...PLUGIN, [by]: text }).missing.map((m) => m.file);
  for (const text of ['Read **references/x.md** now.', '|references/x.md|', '*references/x.md*']) assert.deepEqual(named(page, text), ['references/x.md'], text);
  assert.deepEqual(named(page, 'references/x.md,references/y.md'), ['references/x.md', 'references/y.md']);
  for (const end of ['yaml', 'yml', 'txt']) assert.deepEqual(named(page, `\`references/x.${end}\``), ['references/x.' + end]);
  for (const at of ['<skill folder>', '<skill>', '<plugin root>']) assert.deepEqual(named(page, 'Run `node ' + at + '/scripts/x.mjs`.'), ['scripts/x.mjs'], at);
  assert.deepEqual(named(page, 'Run `node <clone>/scripts/x.mjs` or `<your repo>/scripts/x.mjs`.'), [], 'a folder of the reader is no folder of the plugin');
  for (const code of ["path.join(import.meta.dirname, 'x.js')", "const HERE = path.dirname(fileURLToPath(import.meta.url));\nspawn(path.join(HERE, 'x.js'))", "const at = dirname(url.fileURLToPath(import.meta.url));\njoin(at, 'x.js')", "const D = import.meta.dirname;\nresolve(D, 'x.js')"]) assert.deepEqual(named(script, code), ['plugin/scripts/x.js'], code);
  assert.deepEqual(named(script, "const HERE = process.cwd(); path.join(HERE, 'x.js')"), [], 'a name that is not the folder of the script');
});

test('a link is looked for from its own page alone, as a reader follows it; a path in the text is looked for in the skill and the plugin too', () => {
  const files = { ...without('plugin/skills/wash/references/method.md'), 'plugin/references/method.md': '' };
  assert.deepEqual(ask(files).missing, [{ file: 'plugin/skills/wash/references/method.md', by: 'plugin/skills/wash/SKILL.md' }]);
  assert.deepEqual(ask({ ...files, 'plugin/skills/wash/SKILL.md': 'Read `references/method.md`.' }).missing, []);
});

test('an ending that only a module may leave out does not stand for a file that a hook or a text names', () => {
  const sh = { ...PLUGIN, 'plugin/hooks/hooks.json': hook('hooks/end.sh') };
  for (const near of ['plugin/hooks/end.sh/index.js', 'plugin/hooks/end.sh.js']) assert.deepEqual(ask({ ...sh, [near]: '' }).missing, [{ file: 'plugin/hooks/end.sh', by: 'plugin/hooks/hooks.json' }], near);
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/scripts/lib/parts/index.js': '', 'plugin/scripts/stats.mjs': "require('./lib/parts')" }).missing, []);
});

test('a file that only the repository has does not serve a user: a need of the built folder is looked for in the built folder', () => {
  const out = { ...PLUGIN, 'plugin/scripts/stats.mjs': "import '../../scripts/dev-only.mjs';", 'scripts/dev-only.mjs': '' };
  assert.deepEqual(ask(out).missing.map((m) => [m.file, m.by, m.why]), [['scripts/dev-only.mjs', 'plugin/scripts/stats.mjs', 'stands in the repository and is not shipped in plugin; plugin/scripts/stats.mjs needs it']]);
});

test('an import with a blank before its bracket is read, and a folder with no index does not stand for a module', () => {
  const named = (code, more = {}) => ask({ ...PLUGIN, ...more, 'plugin/scripts/stats.mjs': code }).missing.map((m) => m.file);
  for (const code of ["await import ('./gone.mjs');", "require ('./gone.mjs');", "await import (lib('gone.mjs'));"]) assert.equal(named(code).length, 1, code);
  assert.deepEqual(named("require('./lib/parts')", { 'plugin/scripts/lib/parts/README.md': '' }), ['plugin/scripts/lib/parts']);
  assert.deepEqual(named("path.join(__dirname, 'lib', 'parts')", { 'plugin/scripts/lib/parts/README.md': '' }), [], 'a folder that a script joins is a folder');
});

test('a root under which nothing is served fails, however it is written, and so does an empty list', () => {
  for (const root of ['plugn', './plugn/', '../plugin']) assert.deepEqual(ask(PLUGIN, { roots: ['plugin', root] }).missing.map((m) => m.why), ['is a root under which no file is served, so nothing was read there'], root);
  assert.deepEqual(ask(PLUGIN, { roots: [] }).missing.map((m) => `${m.file} ${m.why}`), ['roots is an empty list, so nothing was read']);
});

test('node finds a module without its ending for require alone, and a folder by its index or by the main of its package.json', () => {
  const named = (code, more = {}) => ask({ ...PLUGIN, 'plugin/scripts/lib/plain.js': '', ...more, 'plugin/scripts/stats.mjs': code }).missing.map((m) => m.file), at = 'plugin/scripts/lib/parts';
  assert.deepEqual(named("require('./lib/plain')"), []); assert.deepEqual(named("import './lib/plain';"), ['plugin/scripts/lib/plain']); assert.deepEqual(named("path.join(__dirname, 'lib', 'plain')"), [], 'what is joined may be handed to require');
  assert.deepEqual(named("require('./lib/parts')", { [at + '/index.js']: '' }), []); assert.deepEqual(named("import './lib/parts';", { [at + '/index.js']: '' }), [at]);
  const pack = { [at + '/package.json']: '{"main":"a"}' }; assert.deepEqual(named("require('./lib/parts')", { ...pack, [at + '/a.js']: "require('./b.js');" }), [at + '/b.js'], 'and it is read in its turn'); assert.deepEqual(named("require('./lib/parts')", pack), [at]);
  assert.deepEqual(named("new URL('./lib/', import.meta.url)"), [], 'an address may be a folder');
  assert.deepEqual(named("new URL('./gone.json', import.meta.url)"), ['plugin/scripts/gone.json']);
});

test('the plugin root in a hook command, as a shell line writes it: with or without braces, quoted alone, after a sign, behind a backslash, with the slashes of Windows', () => {
  const told = (command) => ask({ ...PLUGIN, 'plugin/hooks/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }) }).missing.map((m) => m.file);
  for (const root of ['$CLAUDE_PLUGIN_ROOT', '${CLAUDE_PLUGIN_ROOT}', '$env:CLAUDE_PLUGIN_ROOT', '${env:CLAUDE_PLUGIN_ROOT}', '%CLAUDE_PLUGIN_ROOT%']) {
    for (const line of ['node ROOT/hooks/gone.js', 'node "ROOT/hooks/gone.js"', "node 'ROOT/hooks/gone.js' --quiet", 'node "ROOT"/hooks/gone.js', 'sh -c "node \\"ROOT/hooks/gone.js\\""', 'sh -c "node \\"ROOT\\"/hooks/gone.js"', 'sh -c "node \\ROOT/hooks/gone.js"', 'true;ROOT/hooks/gone.js', 'X=ROOT/hooks/gone.js', 'node ROOT\\hooks\\gone.js', 'node "ROOT\\hooks\\gone.js"']) {
      const command = line.replace('ROOT', () => root); assert.deepEqual(told(command), ['plugin/hooks/gone.js'], command);
    }
  }
  for (const command of ['node $CLAUDE_PLUGIN_ROOTS/hooks/gone.js', 'node $MY_CLAUDE_PLUGIN_ROOT/hooks/gone.js', 'node $HOME/hooks/gone.js', 'echo $CLAUDE_PLUGIN_ROOT']) assert.deepEqual(told(command), [], command);
  assert.deepEqual(told('node ${CLAUDE_PLUGIN_ROOT}/hooks/gone.js --config ${HOME}/config.json'), ['plugin/hooks/gone.js'], 'another variable behind it hides nothing');
  for (const end of ['\necho ok', '\r\necho ok', '\t--quiet']) assert.deepEqual(told('node ${CLAUDE_PLUGIN_ROOT}/hooks/gone.js' + end), ['plugin/hooks/gone.js'], 'a line break or a tab ends the name');
  assert.deepEqual(told('node $CLAUDE_PLUGIN_ROOT/hooks/gone.js\nnode $CLAUDE_PLUGIN_ROOT/hooks/two.js'), ['plugin/hooks/gone.js', 'plugin/hooks/two.js'], 'two scripts on two lines');
  assert.deepEqual(told('node ./scripts/CLAUDE_PLUGIN_ROOT/gone.js'), ['plugin/scripts/CLAUDE_PLUGIN_ROOT/gone.js'], 'a folder of that name is no variable');
});

test('a marketplace that serves the repository itself beside a folder is read at both, and a page of the repository that went is told', () => {
  const both = { ...PLUGIN, '.claude-plugin/marketplace.json': '{"plugins":[{"source":"./"},{"source":"./plugin"}]}', 'hooks.json': hook('bin/gone.js') };
  assert.deepEqual([ask(both).roots, ask(both).missing], [['.', 'plugin'], [{ file: 'bin/gone.js', by: 'hooks.json' }]]);
  for (const page of ['README.md', 'CHANGELOG.md', 'PRIVACY.md', 'SECURITY.md']) {
    const went = { tag: 'v1.0.0', then: [page, 'docs/README.md'] };
    assert.deepEqual(ask(PLUGIN, { went, roots: ['', 'plugin'] }).missing.map((m) => m.file), [page]); assert.deepEqual(ask(PLUGIN, { went }).missing, [], 'a user of the built folder does not get it');
  }
});

test('an address on another base is no file, and what follows ? or # in an import is no part of its name', () => {
  const named = (code) => ask({ ...PLUGIN, 'plugin/scripts/stats.mjs': code }).missing.map((m) => m.file);
  assert.deepEqual(named("new URL('./status.json', 'https://example.invalid/')"), []);
  for (const base of ['import.meta.url', '(import.meta.url)', 'import . meta . url']) assert.deepEqual(named(`new URL('./gone.json', ${base})`), ['plugin/scripts/gone.json'], base);
  for (const tail of ['?n=1', '#a']) { assert.deepEqual(named(`await import('./lib/deep.mjs${tail}')`), []); assert.deepEqual(named(`await import('./gone.mjs${tail}')`), ['plugin/scripts/gone.mjs']); }
});

test('roots as a person writes them', () => {
  for (const root of ['./plugin', 'plugin/', './plugin/']) assert.deepEqual(ask(without('plugin/hooks/end.js'), { roots: [root] }), ask(without('plugin/hooks/end.js'), { roots: ['plugin'] }), root);
  const bad = { ...PLUGIN, '.claude-plugin/plugin.json': '{"icon":"./none.png"}' };
  for (const root of ['.', './', '']) assert.deepEqual(ask(bad, { roots: [root] }).missing, [{ file: 'none.png', by: '.claude-plugin/plugin.json' }], root);
  const two = { ...PLUGIN, '.claude-plugin/marketplace.json': '{"plugins":[{"source":"./plugin"},{"source":"./second"}]}', 'second/.claude-plugin/plugin.json': '{}' };
  assert.deepEqual([ask(two).roots, ask(two).missing], [['plugin', 'second'], []], 'the marketplace itself names every folder it serves');
});

test('a folder does not stand for a file of its name', () => {
  assert.deepEqual(ask({ ...without('plugin/hooks/end.js'), 'plugin/hooks/end.js/README.md': '' }).missing, [{ file: 'plugin/hooks/end.js', by: 'plugin/hooks/hooks.json' }]);
});

test('a path in any folder a plugin is made of is a need, in a skill, a command and an agent', () => {
  for (const part of ['references', 'scripts', 'lib', 'hooks', 'bin', 'assets', 'config', 'agents', 'commands', 'skills']) {
    for (const by of ['plugin/skills/wash/more.md', 'plugin/commands/more.md', 'plugin/agents/more.md']) assert.deepEqual(ask({ ...PLUGIN, [by]: `Open ${part}/x.json.` }).missing, [{ file: part + '/x.json', by }], part);
  }
});

test('what is no need: an address, a name with no path in it, a test file and its fixtures', () => {
  const a = ask({ ...PLUGIN, 'plugin/plugin.json': '{"logo":"https://example.invalid/l.png","hooks":{"source":"registry"}}', 'plugin/scripts/stats.test.mjs': "import './nothing.mjs';", 'plugin/scripts/fixtures/hooks.json': hook('hooks/none.js') });
  assert.deepEqual(a.missing, []); assert.equal(a.read.manifests, 2);
});

test('the built folder itself: a marketplace that serves a folder which is not there is a FAIL, and never a quiet run over nothing', () => {
  const a = ask(Object.fromEntries(Object.entries(PLUGIN).filter(([f]) => !f.startsWith('plugin/'))));
  assert.deepEqual(a.missing, [{ file: 'plugin', by: '.claude-plugin/marketplace.json' }]);
});

test('a manifest that is not JSON ends the gate by its name, never as a manifest that names nothing', () => {
  assert.throws(() => ask({ ...PLUGIN, '.claude-plugin/marketplace.json': '{' }), /^Error: \.claude-plugin\/marketplace\.json is not JSON/);
  assert.throws(() => ask({ ...PLUGIN, 'plugin/.claude-plugin/plugin.json': '' }), /plugin\/\.claude-plugin\/plugin\.json is not JSON/);
});

test('a shipped file whose name stands in no other shipped file is a WARN, and a name put together at run time still counts as a name', () => {
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/scripts/lib/orphan.mjs': '' }).unnamed, ['plugin/scripts/lib/orphan.mjs']);
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/scripts/lib/late.mjs': '', 'plugin/scripts/stats.mjs': "const f = 'late.mjs';" }).unnamed, []);
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/scripts/lib/plain.js': '', 'plugin/scripts/stats.mjs': "require('./lib/plain')" }).unnamed, [], 'a name without its ending');
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/plugin.json': '{"commands":"./more/"}', 'plugin/more/a.md': '' }).unnamed, [], 'a manifest that names the folder names what is in it');
  assert.deepEqual(ask({ ...PLUGIN, 'scripts/dev-only.mjs': '' }).unnamed, [], 'what the repository keeps beside the built folder is not shipped');
});

test('a repository that is installed whole is read as a root too: its own hooks.json, its texts and a template with a placeholder and comments', () => {
  const whole = { ...PLUGIN, 'plugin.json': '{"name":"demo","logo":"assets/logo.svg"}', 'assets/logo.svg': '', 'hooks.json': '{"demo":{"Stop":[{"command":"node bin/ag.js Stop"}]}}', 'bin/ag.js': '', 'platform-configs/hooks/x-hooks.json': '// copy bin/old.js by hand\n{"command": "node __DEMO_DIR__/bin/ag.js"}' };
  const a = ask(whole); assert.deepEqual(a.roots, ['.', 'plugin']); assert.deepEqual(a.missing, []); assert.equal(a.read.hooks, 3);
  assert.deepEqual(ask({ ...whole, 'bin/ag.js': "import '../scripts/lib/one.mjs';", 'scripts/lib/one.mjs': "import './two.mjs';" }).missing, [{ file: 'scripts/lib/two.mjs', by: 'scripts/lib/one.mjs' }], 'a script is followed into a folder that is not read by itself');
  const { 'bin/ag.js': _, ...less } = whole;
  assert.deepEqual(ask(less).missing, [{ file: 'bin/ag.js', by: 'hooks.json' }, { file: 'bin/ag.js', by: 'platform-configs/hooks/x-hooks.json' }]);
  assert.deepEqual(ask(less, { roots: ['plugin'] }).missing, [], 'a room that serves its built folder alone says so');
  const went = { tag: 'v1.0.0', then: ['hooks.json', 'bin/ag.js', 'scripts/dev-only.mjs', 'plugin/scripts/old.mjs'] }, { 'hooks.json': __, ...gone } = less;
  assert.deepEqual(ask(gone, { went, gone: ['hooks.json'] }).went, ['hooks.json', 'bin/ag.js', 'plugin/scripts/old.mjs'], 'what went is compared over every served root, and not over what the repository keeps');
  assert.deepEqual(ask(gone, { went, roots: ['plugin'] }).went, ['plugin/scripts/old.mjs']);
  const asked = [], tree = { files: Object.keys(gone), read: (x) => gone[x], went: (roots) => { asked.push(roots); return went; } };
  shippedFiles('.', { tree }); shippedFiles('.', { tree, roots: ['plugin'] });
  assert.deepEqual(asked, [['', 'plugin'], ['plugin']], 'the reader is asked for the served roots, and not for the built folder alone');
});

test('tell: one line for each thing found, false only for what is missing, and a place that gives nothing shows its 0', () => {
  const say = (a) => { const lines = []; return [tell(a, (l) => lines.push(l)), lines]; };
  assert.deepEqual(say(ask(PLUGIN)), [true, ['shipped files: 1 from hooks, 2 from manifests, 6 from texts, 4 from imports, read in plugin', 'what went since the last release is NOT COMPARED: there is no release tag to read here']]);
  const then = { tag: 'v1.0.0', then: ['plugin/icon.png', 'plugin/scripts/old.mjs'] };
  assert.deepEqual(say(ask({ ...PLUGIN, 'plugin/x.txt': '' }, { went: then })), [true, ['shipped files: 1 from hooks, 2 from manifests, 6 from texts, 4 from imports, read in plugin', 'WARN plugin/x.txt is shipped and no other shipped file names it', 'WENT plugin/scripts/old.mjs was in v1.0.0 and is not shipped any more']]);
  const [good, lines] = say(ask(without('plugin/hooks/hooks.json', 'plugin/icon.png')));
  assert.equal(good, false); assert.match(lines[0], /^shipped files: 0 from hooks, /); assert.ok(lines.includes('FAIL plugin/icon.png is not there; plugin/.claude-plugin/plugin.json needs it'));
});

test('from the disk: the files are walked, and a file that went together with its last mention is told from the last release tag', () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-files-'));
  process.on('exit', () => fs.rmSync(box, { recursive: true, force: true, maxRetries: 5 }));
  for (const k of ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR']) process.env[k] = box; // the helper starts git too, and git reads its settings there
  const repo = path.join(box, 'repo'), git = (...args) => { const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: box, USERPROFILE: box, TEMP: box, TMP: box, TMPDIR: box, GIT_CONFIG_NOSYSTEM: '1' } }); assert.equal(r.status, 0, r.stderr); };
  for (const [f, text] of Object.entries({ ...PLUGIN, 'plugin/commands/old.md': 'Run `${CLAUDE_PLUGIN_ROOT}/scripts/old.mjs`.', 'plugin/scripts/old.mjs': '' })) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  fs.mkdirSync(path.join(repo, 'plugin/node_modules')); fs.writeFileSync(path.join(repo, 'plugin/node_modules/dep.mjs'), "import './none.mjs';");
  const first = shippedFiles(repo); assert.deepEqual([first.missing, first.unnamed], [[], []], 'an installed package is not read'); assert.equal(first.went, null, 'no git here: not compared');
  fs.rmSync(path.join(repo, 'plugin/node_modules'), { recursive: true });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'one'); git('tag', '-a', 'v1.0.0', '-m', 'v1.0.0');
  assert.deepEqual(shippedFiles(repo).went, []);
  fs.rmSync(path.join(repo, 'plugin/scripts/old.mjs')); assert.deepEqual(shippedFiles(repo).missing, [{ file: 'plugin/scripts/old.mjs', by: 'plugin/commands/old.md' }]);
  fs.rmSync(path.join(repo, 'plugin/commands/old.md'));
  assert.deepEqual(shippedFiles(repo).missing.map((m) => m.file), ['plugin/commands/old.md'], 'a command that went as a whole');
  const gone = ['plugin/commands/old.md'], a = shippedFiles(repo, { gone }); assert.deepEqual([a.missing, a.went, a.tag], [[], ['plugin/commands/old.md', 'plugin/scripts/old.mjs'], 'v1.0.0']);
  git('add', '-A'); git('commit', '-q', '-m', 'two'); assert.deepEqual(shippedFiles(repo, { gone }).missing, [], 'before the release');
  git('tag', 'lab-1'); const lab = shippedFiles(repo); assert.deepEqual([lab.tag, lab.missing.map((m) => m.file)], ['v1.0.0', gone], 'a tag that is no release hides nothing');
  git('tag', '-a', 'v1.1.0', '-m', 'v1.1.0'); assert.deepEqual(shippedFiles(repo, { gone }).missing, [], 'at its own tag, where the push of the release runs the gate again');
  git('commit', '-q', '--allow-empty', '-m', 'three'); assert.deepEqual(shippedFiles(repo, { gone }).missing.map((m) => m.file), gone, 'after it, the name has to leave the list');
});
