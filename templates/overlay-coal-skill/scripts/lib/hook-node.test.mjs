// Zero-dep tests for hook-node.mjs beside this file. A stand-in hook speaks when it sees one made-up Node number, AFFECTED; no real number is called affected here,
// so this file holds no second list. "A runner that reads as affected" is any runner whose NODE_OPTIONS make its children see AFFECTED: the real case, built on a healthy one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { asNode, hookNode, STATED_NODE } from './hook-node.mjs';

const AFFECTED = '99.0.0';
const isAffected = (version) => version === AFFECTED;
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hook node ')); // a space in the path, on purpose
process.on('exit', () => fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); // test.after is skipped where this file throws while it loads
const HOOK_BODY = `if (require.main === module) {
  const input = require('node:fs').readFileSync(0, 'utf8');
  if (process.versions.node === '${AFFECTED}') console.log('NOTICE');
  console.log(JSON.stringify([process.versions.node, process.version, input, process.argv.slice(2)]));
  process.exitCode = 3;
}`;
for (const name of ['hook.js', 'hook.cjs']) fs.writeFileSync(path.join(DIR, name), HOOK_BODY);

const KEYS = { PATH: path.dirname(process.execPath), SystemRoot: process.env.SystemRoot ?? '' };
const COMMON = { encoding: 'utf8', killSignal: 'SIGKILL', windowsHide: true };
const start = (args, options, input) => spawnSync(process.execPath, [...args], { ...COMMON, timeout: 60000, input, env: { ...KEYS, NODE_OPTIONS: options, HOME: DIR, USERPROFILE: DIR, TEMP: DIR, TMP: DIR, TMPDIR: DIR } });
const outcome = (r) => { assert.equal(r.status, 3, `the hook's own exit code is lost: ${r.status} ${r.error ?? ''} ${r.stderr}`); assert.equal(r.stderr, ''); return r.stdout.trim().split(/\r?\n/); };
const run = (args, options = '', name = 'hook.js') => outcome(start([...args, path.join(DIR, name), 'an argument'], options, 'the input'));
const seen = (version) => JSON.stringify([version, `v${version}`, 'the input', ['an argument']]);
const AFFECTED_RUNNER = asNode(AFFECTED)[0];

for (const name of ['hook.js', 'hook.cjs']) {
  test(`${name}: on a runner that reads as affected the hook speaks without the setting, and sees the stated number with it`, () => {
    assert.deepEqual(run([], AFFECTED_RUNNER, name), ['NOTICE', seen(AFFECTED)], 'the control: the runner\'s own number no longer reaches the hook, so this row proves nothing');
    assert.deepEqual(run(hookNode(isAffected, AFFECTED), AFFECTED_RUNNER, name), [seen(STATED_NODE)]);
  });
}

test('on a healthy runner the setting is empty: the hook sees the runner\'s own number, so a leg on another Node line still tests that line', () => {
  assert.deepEqual(hookNode(isAffected), []);
  assert.deepEqual(run(hookNode(isAffected)), [seen(process.versions.node)]);
});

test('the notice\'s own test states any number, a pre-release among them, and the hook still runs as the main file with its input, arguments and exit code', () => {
  assert.deepEqual(run(asNode('27.0.0-alpha.0.3')), [seen('27.0.0-alpha.0.3')]);
  assert.deepEqual(run(asNode(AFFECTED)), ['NOTICE', seen(AFFECTED)]);
});

test('a hook that is started through a shell takes the setting from NODE_OPTIONS, after the runner\'s own', () => {
  const shell = (options) => outcome(spawnSync('node hook.js "an argument"', { ...COMMON, timeout: 60000, shell: true, cwd: DIR, input: 'the input', env: { ...KEYS, NODE_OPTIONS: options, HOME: DIR, USERPROFILE: DIR, TEMP: DIR, TMP: DIR, TMPDIR: DIR } }));
  assert.deepEqual(shell(AFFECTED_RUNNER), ['NOTICE', seen(AFFECTED)]);
  assert.deepEqual(shell([AFFECTED_RUNNER, ...hookNode(isAffected, AFFECTED)].join(' ')), [seen(STATED_NODE)]);
});

test('where Node does not let the number be replaced, the hook stops with an error: a red test, never a hook that quietly saw the runner\'s own', () => {
  const locked = `--import=data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${AFFECTED}',configurable:false})`;
  const r = start([...asNode(STATED_NODE), path.join(DIR, 'hook.js')], locked, '');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /Cannot redefine property: node/);
});

test('a stated number that the notice names too is refused, on every runner: it would make each test speak again', () => {
  const all = () => true;
  for (const own of [AFFECTED, '1.0.0']) assert.throws(() => hookNode(all, own), new RegExp(`STATED_NODE ${STATED_NODE.replaceAll('.', '\\.')}`));
  assert.throws(() => hookNode((version) => version === STATED_NODE, '1.0.0'), /STATED_NODE/);
});

test('what is no version number is refused, so nothing else gets into the child\'s command line', () => {
  for (const bad of ['', 'v26.15.1', '26.15', "1.0.0'}),x(", '1.0.0 --inspect', undefined, null]) assert.throws(() => asNode(bad), /not a Node version/, String(bad));
});
