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
  assert.deepEqual(ask(PLUGIN), { roots: ['plugin'], read: { hooks: 1, manifests: 2, texts: 6, imports: 4 }, missing: [], unnamed: [], went: null, tag: null });
});

test('a file that went is missing, and the file that names it is told: one planted loss for each place, and the lines that always stand', () => {
  for (const [gone, by, shown = gone] of [
    ['plugin/hooks/end.js', 'plugin/hooks/hooks.json'], // hooks: the SessionEnd hook
    ['plugin/icon.png', 'plugin/.claude-plugin/plugin.json'], // manifests
    ['plugin/scripts/stats.mjs', 'plugin/commands/stats.md'], // texts: the stats command
    ['plugin/skills/wash/references/method.md', 'plugin/skills/wash/SKILL.md', 'references/method.md'],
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
  for (const text of ['${CLAUDE_PLUGIN_ROOT}/scripts/stats.mjs', '"$CLAUDE_PLUGIN_ROOT/scripts/stats.mjs"']) assert.deepEqual(ask({ ...files, 'plugin/commands/stats.md': 'Run ' + text + ' now.' }).missing, [{ file: 'plugin/scripts/stats.mjs', by: 'plugin/commands/stats.md' }], text);
  assert.deepEqual(ask({ ...files, 'plugin/commands/stats.md': 'Run ${CLAUDE_SKILL_DIR}/scripts/stats.mjs now.' }).missing, [], 'a path from the skill is looked for in the skills');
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
  assert.deepEqual(ask({ ...PLUGIN, 'plugin/scripts/lib/plain.cjs': '', 'plugin/scripts/stats.mjs': "require('./lib/plain')" }).unnamed, [], 'a name without its ending');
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
  assert.deepEqual(ask(gone, { went }).went, ['hooks.json', 'bin/ag.js', 'plugin/scripts/old.mjs'], 'what went is compared over every served root, and not over what the repository keeps');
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
  const a = shippedFiles(repo); assert.deepEqual([a.missing, a.went, a.tag], [[], ['plugin/commands/old.md', 'plugin/scripts/old.mjs'], 'v1.0.0']);
});
