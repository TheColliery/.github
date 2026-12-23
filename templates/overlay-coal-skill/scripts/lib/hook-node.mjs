// hook-node.mjs -- the Node version a shipped hook sees when a test spawns it. Dev-only: the tests import it, the plugin never does. Zero dependencies.
//
// WHY: a hook that says something about the Node it runs on (a notice that names versions with a known flaw) makes every test that spawns it depend on the runner's
// own Node. On a runner of such a version a test that expects silence, an exact text or a first line goes red, and nothing is broken.
// THE RULE: a test that spawns a shipped hook states the Node version the hook sees. Only the notice's own test lets it vary.
//
// USE, beside the spawn helper of each file that starts a hook. `isAffected` is the one function the notice itself decides by, so there is no second list:
//   const PIN = hookNode(isAffected);
//   spawnSync(process.execPath, [...PIN, HOOK], ...);
// The notice's own test:        spawnSync(process.execPath, [...asNode('<version>'), HOOK], ...);
// A hook started by a shell:    env.NODE_OPTIONS = [<what it holds>, ...PIN].join(' ');
// THE PROOF on a healthy machine: put the output of the line below, with an affected version, into NODE_OPTIONS and run each file that starts a hook,
// once without the setting and once with it. Red, then green, is the proof. Green both times proves nothing yet: a spawn whose `env` does not hand NODE_OPTIONS on shows its hook the real number.
//   node -e "import('./scripts/lib/hook-node.mjs').then((m) => console.log(m.asNode('<version>')[0]))"
//
// A healthy runner's own number is left alone, so a CI leg on another Node line still tests that line.
// NOT DONE HERE: only the number changes, not what the engine can do. A Node that will not let the number be replaced stops the hook with an error, so the test is red, never quiet.

// The number a hook is shown on an affected runner. When a notice comes to name it too, hookNode refuses and this line moves.
export const STATED_NODE = '26.15.1';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The one argument that makes a Node child see `version` in both places a script can read it, `process.versions.node` and `process.version`. No space and no double quote in it, so it also fits NODE_OPTIONS. */
export function asNode(version) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new TypeError(`not a Node version: ${JSON.stringify(version)}`);
  return [`--import=data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${version}'});Object.defineProperty(process,'version',{value:'v${version}'})`];
}

/** The arguments to put before a hook's path: none on a healthy runner, the stated number on an affected one. */
export function hookNode(isAffected, own = process.versions.node) {
  if (isAffected(STATED_NODE)) throw new Error(`STATED_NODE ${STATED_NODE} is named as affected too; state a version in hook-node.mjs that is not`);
  return isAffected(own) ? asNode(STATED_NODE) : [];
}
