import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rulesetCoversRules, anyRulesetCovers, GATE_RULESET_BYPASS, bypassActorsDiffer, gateBypassVerdicts, rulesetMatchesSpec, planRulesetSpec, rulesetWriteBody, leftoverRulesets, GATE_CHECK_SOURCE, gateCheckSourceVerdicts, gateCheckSourceBody } from './lib/ruleset-match.mjs';

const WANTED = ['deletion', 'non_fast_forward'];

// Shape lifted from the real GitHub single-ruleset GET response
// (GET /repos/{owner}/{repo}/rulesets/{id}) -- the fields rulesetCoversRules reads.
function ruleset(overrides = {}) {
  return {
    name: 'verify-required',
    enforcement: 'active',
    target: 'branch',
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }],
    ...overrides,
  };
}

test('rulesetCoversRules: a differently-NAMED ruleset with the same rules still covers -- the whole point of CWK-069 (RED against the pre-fix name-only comparison)', () => {
  assert.equal(rulesetCoversRules(ruleset({ name: 'ci-required' }), WANTED), true);
});

test('rulesetCoversRules: a ruleset carrying EXTRA rule types beyond the wanted set still covers (superset, not exact match)', () => {
  assert.equal(
    rulesetCoversRules(ruleset({ rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'required_status_checks', parameters: {} }] }), WANTED),
    true,
  );
});

test('rulesetCoversRules: missing one wanted type does not cover', () => {
  assert.equal(rulesetCoversRules(ruleset({ rules: [{ type: 'deletion' }] }), WANTED), false);
});

test('rulesetCoversRules: enforcement "disabled" (or "evaluate") does not cover -- an inactive ruleset enforces nothing', () => {
  assert.equal(rulesetCoversRules(ruleset({ enforcement: 'disabled' }), WANTED), false);
  assert.equal(rulesetCoversRules(ruleset({ enforcement: 'evaluate' }), WANTED), false);
});

test('rulesetCoversRules: target "tag" (not "branch") does not cover', () => {
  assert.equal(rulesetCoversRules(ruleset({ target: 'tag' }), WANTED), false);
});

test('rulesetCoversRules: a ruleset scoped to a feature branch pattern, not the default branch, does not cover', () => {
  assert.equal(
    rulesetCoversRules(ruleset({ conditions: { ref_name: { include: ['refs/heads/release/*'], exclude: [] } } }), WANTED),
    false,
  );
});

test('rulesetCoversRules: "~ALL" also counts as covering the default branch', () => {
  assert.equal(
    rulesetCoversRules(ruleset({ conditions: { ref_name: { include: ['~ALL'], exclude: [] } } }), WANTED),
    true,
  );
});

test('rulesetCoversRules: null/undefined ruleset -> false, never throws', () => {
  assert.equal(rulesetCoversRules(null, WANTED), false);
  assert.equal(rulesetCoversRules(undefined, WANTED), false);
});

test('anyRulesetCovers: one covering ruleset among several non-covering ones is enough', () => {
  const list = [
    ruleset({ name: 'unrelated', target: 'tag' }),
    ruleset({ name: 'ci-required', rules: [{ type: 'deletion' }] }),
    ruleset({ name: 'the-real-one' }),
  ];
  assert.equal(anyRulesetCovers(list, WANTED), true);
});

test('anyRulesetCovers: an empty list never covers', () => {
  assert.equal(anyRulesetCovers([], WANTED), false);
});

// --- UMB-131: the gate ruleset's bypass list ---------------------------------------------
// CoalMine's `dependabot-auto-merge-gate` lost its bypass actor in the 2026-09-17 org
// transfer (`bypass_actors: []`) and `--settings` never noticed: it compared only whether
// SOME ruleset covers deletion+non_fast_forward. The canon (SWEEP-MARKS.md, the gate row)
// states the value: RepositoryRole Admin (actor_id 5), bypass_mode always.

const ADMIN_ALWAYS = { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' };

function gate(overrides = {}) {
  return {
    name: 'dependabot-auto-merge-gate',
    enforcement: 'active',
    target: 'branch',
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'all-green' }] } }],
    bypass_actors: [ADMIN_ALWAYS],
    ...overrides,
  };
}

test('GATE_RULESET_BYPASS is exactly the canon value: RepositoryRole 5, always', () => {
  assert.deepEqual(GATE_RULESET_BYPASS, [ADMIN_ALWAYS]);
});

test('bypassActorsDiffer: the canon list matches -> null (order and key order do not matter)', () => {
  assert.equal(bypassActorsDiffer([ADMIN_ALWAYS]), null);
  assert.equal(bypassActorsDiffer([{ bypass_mode: 'always', actor_type: 'RepositoryRole', actor_id: 5 }]), null);
});

test('bypassActorsDiffer: an EMPTY list -- the real CoalMine shape after the transfer -- differs, RED against a check that never looked', () => {
  const d = bypassActorsDiffer([]);
  assert.ok(d);
  assert.deepEqual(d.live, []);
  assert.deepEqual(d.want, [ADMIN_ALWAYS]);
});

test('bypassActorsDiffer: a missing/null list reads as empty, never throws', () => {
  assert.ok(bypassActorsDiffer(undefined));
  assert.ok(bypassActorsDiffer(null));
});

test('bypassActorsDiffer: a different mode, a different actor id, or an EXTRA actor all differ (exact set, not "contains")', () => {
  assert.ok(bypassActorsDiffer([{ ...ADMIN_ALWAYS, bypass_mode: 'pull_request' }]));
  assert.ok(bypassActorsDiffer([{ ...ADMIN_ALWAYS, actor_id: 4 }]));
  assert.ok(bypassActorsDiffer([ADMIN_ALWAYS, { actor_id: 1, actor_type: 'OrganizationAdmin', bypass_mode: 'always' }]));
});

test('gateBypassVerdicts: a gate ruleset with the canon bypass -> one ok verdict', () => {
  const v = gateBypassVerdicts([gate()]);
  assert.equal(v.length, 1);
  assert.equal(v[0].ok, true);
  assert.match(v[0].text, /"dependabot-auto-merge-gate" bypass_actors: identical/);
});

test('gateBypassVerdicts: the real CoalMine shape (gate with bypass_actors []) -> DIFFERS naming the ruleset, want and live', () => {
  const v = gateBypassVerdicts([gate({ bypass_actors: [] })]);
  assert.equal(v.length, 1);
  assert.equal(v[0].ok, false);
  assert.match(v[0].text, /"dependabot-auto-merge-gate" bypass_actors: DIFFERS/);
  assert.match(v[0].text, /want \[.*"actor_id":5.*\], live \[\]/);
});

test('gateBypassVerdicts: no active required-status-checks ruleset on the default branch -> one DIFFERS verdict (a disabled, tag-targeted or feature-branch gate does not count)', () => {
  for (const list of [[], [gate({ enforcement: 'disabled' })], [gate({ target: 'tag' })], [gate({ conditions: { ref_name: { include: ['refs/heads/release/*'], exclude: [] } } })]]) {
    const v = gateBypassVerdicts(list);
    assert.equal(v.length, 1);
    assert.equal(v[0].ok, false);
    assert.match(v[0].text, /no active required_status_checks ruleset/);
  }
});

test('gateBypassVerdicts: a ruleset without a required_status_checks rule (e.g. main-guard) is not a gate and is not judged on bypass', () => {
  const mainGuard = gate({ name: 'main-guard', rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }], bypass_actors: [] });
  const v = gateBypassVerdicts([mainGuard, gate()]);
  assert.equal(v.length, 1);
  assert.equal(v[0].ok, true);
});

test('gateBypassVerdicts: two gates are each judged', () => {
  const v = gateBypassVerdicts([gate(), gate({ name: 'second-gate', bypass_actors: [] })]);
  assert.deepEqual(v.map((x) => x.ok), [true, false]);
});

// UMB-112 row 21: `ref_name.exclude` was never read, so a `~ALL` ruleset that EXCLUDES the default branch
// counted as covering it.
const exclusion = (exclude) => ruleset({ conditions: { ref_name: { include: ['~ALL'], exclude } } });

test('rulesetCoversRules: ~ALL that EXCLUDES the default branch does NOT cover it -- by name, by ~DEFAULT_BRANCH, by glob (UMB-112 row 21)', () => {
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/main']), WANTED, 'main'), false);
  assert.equal(rulesetCoversRules(exclusion(['~DEFAULT_BRANCH']), WANTED), false, 'needs no branch name');
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/ma*']), WANTED, 'main'), false);
});

test('rulesetCoversRules: ~ALL excluding some OTHER branch still covers the default branch (UMB-112 row 21 control)', () => {
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/release/*']), WANTED, 'main'), true);
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/dev']), WANTED, 'main'), true);
  assert.equal(rulesetCoversRules(exclusion([]), WANTED, 'main'), true);
});

test('rulesetCoversRules: the default-branch name is optional -- omitted, a ~DEFAULT_BRANCH include with an empty exclude still covers (existing callers unchanged)', () => {
  assert.equal(rulesetCoversRules(ruleset(), WANTED), true);
});

test('anyRulesetCovers / gateBypassVerdicts pass the default branch through: a gate that excludes it is not the gate (UMB-112 row 21)', () => {
  const gate = { ...exclusion(['refs/heads/main']), rules: [{ type: 'required_status_checks' }], bypass_actors: [] };
  assert.equal(anyRulesetCovers([exclusion(['refs/heads/main'])], WANTED, 'main'), false);
  const v = gateBypassVerdicts([gate], undefined, 'main');
  assert.equal(v.length, 1);
  assert.match(v[0].text, /no active required_status_checks ruleset/);
});

// UMB-112 residue 9: GitHub lets a ruleset name the default branch outright (`refs/heads/main`) instead of
// with `~DEFAULT_BRANCH`. rulesetCoversRules only recognised the two symbolic forms, so a ruleset written
// the explicit way was reported as not covering -- a false "main-guard missing", and a name-blind write
// path would then try to CREATE a second, redundant ruleset (the failure CWK-069 exists to prevent). The
// include list is now matched against the default ref with the same fnmatch-style matcher the exclude
// list already uses -- which needs the default branch NAME, so without it an explicit include still
// cannot be judged (false, never a guess).
test('rulesetCoversRules: an explicit refs/heads/<default> include covers the default branch (UMB-112 residue 9)', () => {
  const rs = ruleset({ conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } } });
  assert.equal(rulesetCoversRules(rs, WANTED, 'main'), true);
});

test('rulesetCoversRules: an explicit include cannot be judged without the default branch name -- false, never a guess (UMB-112 residue 9)', () => {
  const rs = ruleset({ conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } } });
  assert.equal(rulesetCoversRules(rs, WANTED), false);
});

test('rulesetCoversRules: an explicit include of ANOTHER branch does not cover the default branch (UMB-112 residue 9 control)', () => {
  const rs = ruleset({ conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } } });
  assert.equal(rulesetCoversRules(rs, WANTED, 'trunk'), false);
  const rel = ruleset({ conditions: { ref_name: { include: ['refs/heads/release/*'], exclude: [] } } });
  assert.equal(rulesetCoversRules(rel, WANTED, 'main'), false);
});

test('rulesetCoversRules: a glob include that reaches the default branch covers it (UMB-112 residue 9)', () => {
  for (const inc of ['refs/heads/ma*', 'refs/heads/**', 'refs/heads/m?in']) {
    const rs = ruleset({ conditions: { ref_name: { include: [inc], exclude: [] } } });
    assert.equal(rulesetCoversRules(rs, WANTED, 'main'), true, inc);
  }
});

test('rulesetCoversRules: an explicit include that the same ruleset also EXCLUDES does not cover (UMB-112 residue 9 x row 21)', () => {
  const rs = ruleset({ conditions: { ref_name: { include: ['refs/heads/main'], exclude: ['refs/heads/main'] } } });
  assert.equal(rulesetCoversRules(rs, WANTED, 'main'), false);
});

test('gateBypassVerdicts: a gate that names the default branch explicitly is still found and judged (UMB-112 residue 9)', () => {
  const gate = ruleset({
    name: 'explicit-gate',
    conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
    rules: [{ type: 'required_status_checks' }],
    bypass_actors: [...GATE_RULESET_BYPASS],
  });
  const v = gateBypassVerdicts([gate], GATE_RULESET_BYPASS, 'main');
  assert.equal(v.length, 1);
  assert.equal(v[0].ok, true, v[0].text);
});

// ---------------------------------------------------------------------------------------------
// Rulesets canon (owner 2026-09-24): a ruleset IS the spec only when its bypass list is the spec's
// (empty), its rules and refs cover the spec, and it is active. Matching stays by rules, not name.

const MAIN_GUARD = { name: 'main-guard', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }], bypass_actors: [] };
const TAG_IMMUTABLE = { name: 'tag-immutable', target: 'tag', enforcement: 'active', conditions: { ref_name: { include: ['refs/tags/**'], exclude: [] } }, rules: [{ type: 'update' }, { type: 'deletion' }, { type: 'non_fast_forward' }], bypass_actors: [] };
const ADMIN = [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }];

test('rulesetMatchesSpec: an ADMIN-bypass main-guard is NOT the canon, an empty-bypass one is -- the bypass list is judged, not only the rules (RED against a rules-only matcher)', () => {
  assert.equal(rulesetMatchesSpec({ id: 1, ...MAIN_GUARD }, MAIN_GUARD, 'main'), true);
  assert.equal(rulesetMatchesSpec({ id: 1, ...MAIN_GUARD, bypass_actors: ADMIN }, MAIN_GUARD, 'main'), false);
  assert.equal(rulesetMatchesSpec({ id: 1, ...MAIN_GUARD, bypass_actors: undefined }, MAIN_GUARD, 'main'), true, 'a missing bypass_actors reads as empty');
});

test('rulesetMatchesSpec: a differently NAMED ruleset with the same rules and an empty bypass still is the canon (CWK-069 kept); a disabled one, or a branch ruleset asked for a tag spec, is not', () => {
  assert.equal(rulesetMatchesSpec({ ...MAIN_GUARD, name: 'my-own-guard' }, MAIN_GUARD, 'main'), true);
  assert.equal(rulesetMatchesSpec({ ...MAIN_GUARD, enforcement: 'disabled' }, MAIN_GUARD, 'main'), false);
  assert.equal(rulesetMatchesSpec({ ...MAIN_GUARD }, TAG_IMMUTABLE, 'main'), false);
  assert.equal(rulesetMatchesSpec({ ...MAIN_GUARD, rules: [{ type: 'deletion' }] }, MAIN_GUARD, 'main'), false, 'a missing rule type');
});

test('rulesetMatchesSpec (tag): refs/tags/** or ~ALL covers; an exclude, a narrower include, a missing rule, or a bypass does not', () => {
  assert.equal(rulesetMatchesSpec(TAG_IMMUTABLE, TAG_IMMUTABLE), true);
  assert.equal(rulesetMatchesSpec({ ...TAG_IMMUTABLE, conditions: { ref_name: { include: ['~ALL'], exclude: [] } } }, TAG_IMMUTABLE), true);
  assert.equal(rulesetMatchesSpec({ ...TAG_IMMUTABLE, conditions: { ref_name: { include: ['refs/tags/**'], exclude: ['refs/tags/v0*'] } } }, TAG_IMMUTABLE), false, 'an exclude lets a tag slip past');
  assert.equal(rulesetMatchesSpec({ ...TAG_IMMUTABLE, conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } } }, TAG_IMMUTABLE), false, 'a narrower include');
  assert.equal(rulesetMatchesSpec({ ...TAG_IMMUTABLE, rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }] }, TAG_IMMUTABLE), false, 'update missing: a tag could still be moved');
  assert.equal(rulesetMatchesSpec({ ...TAG_IMMUTABLE, bypass_actors: ADMIN }, TAG_IMMUTABLE), false);
});

test('planRulesetSpec: in-sync / update-by-name / create / conflict, and a DISABLED same-named ruleset is found (a POST would 422 on the name)', () => {
  assert.deepEqual(planRulesetSpec([{ id: 1, ...MAIN_GUARD }], MAIN_GUARD, 'main'), { action: 'in-sync' });
  const admin = { id: 7, ...MAIN_GUARD, bypass_actors: ADMIN };
  const upd = planRulesetSpec([admin], MAIN_GUARD, 'main');
  assert.equal(upd.action, 'update');
  assert.equal(upd.id, 7);
  const off = planRulesetSpec([{ id: 8, ...MAIN_GUARD, enforcement: 'disabled' }], MAIN_GUARD, 'main');
  assert.equal(off.action, 'update', 'a disabled main-guard is converged, not duplicated');
  assert.deepEqual(planRulesetSpec([], MAIN_GUARD, 'main'), { action: 'create' });
  assert.deepEqual(planRulesetSpec([{ id: 9, ...TAG_IMMUTABLE }], MAIN_GUARD, 'main'), { action: 'create' }, 'a tag ruleset never satisfies a branch spec');
  const heavy = planRulesetSpec([{ id: 5, ...MAIN_GUARD, rules: [...MAIN_GUARD.rules, { type: 'required_status_checks' }], bypass_actors: ADMIN }], MAIN_GUARD, 'main');
  assert.equal(heavy.action, 'conflict');
  assert.match(heavy.reason, /required_status_checks/);
});

test('planRulesetSpec: the dependabot gate (required_status_checks, admin bypass) never satisfies main-guard and is never the PUT target', () => {
  const gate = { id: 3, name: 'dependabot-auto-merge-gate', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'required_status_checks' }], bypass_actors: ADMIN };
  assert.deepEqual(planRulesetSpec([gate], MAIN_GUARD, 'main'), { action: 'create' });
});

test('rulesetWriteBody: exactly the canon fields, bypass_actors always an array', () => {
  assert.deepEqual(rulesetWriteBody({ ...MAIN_GUARD, bypass_actors: undefined, $note: 'x' }), { name: 'main-guard', target: 'branch', enforcement: 'active', conditions: MAIN_GUARD.conditions, rules: MAIN_GUARD.rules, bypass_actors: [] });
});

test('leftoverRulesets: only a disabled, same-named ruleset carrying ONLY the listed rule types; a same-named ruleset that does real work stays', () => {
  const spec = [{ name: 'Code Quality Copilot review for default branch', enforcement: 'disabled', rules: ['copilot_code_review'] }];
  const left = { id: 1, name: spec[0].name, enforcement: 'disabled', rules: [{ type: 'copilot_code_review' }] };
  assert.deepEqual(leftoverRulesets([left], spec).map((r) => r.id), [1]);
  assert.deepEqual(leftoverRulesets([{ ...left, enforcement: 'active' }], spec), [], 'an ACTIVE one is not a leftover');
  assert.deepEqual(leftoverRulesets([{ ...left, rules: [{ type: 'copilot_code_review' }, { type: 'deletion' }] }], spec), [], 'it does real work');
  assert.deepEqual(leftoverRulesets([{ ...left, name: 'other' }], spec), []);
  assert.deepEqual(leftoverRulesets([left], undefined), []);
});

// ---- UMB-216 (c), AR-75 (3): a required check names its SOURCE -----------------------------------
// LIVE_CHECKS is the unsourced shape, the one all nine gates then existing had when read on 2026-09-25 (integration_id null, "any source": any app installed on the repo -- five were -- could post a passing `all-green`);
// since the owner's signatures of 2026-12-03 all ten live gates carry the canon shape, so this fixture stands for a gate that has drifted.
// The canon: the GitHub Actions app (id 15368, GET /apps/github-actions) is the one source.
const GATE = (checks) => ({
  id: 18703484, name: 'dependabot-auto-merge-gate', enforcement: 'active', target: 'branch',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
  rules: [{ type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false, required_status_checks: checks } }],
});
const LIVE_CHECKS = [{ context: 'all-green', integration_id: null }, { context: 'analyze (javascript)', integration_id: null }];
const CANON_CHECKS = [{ context: 'all-green', integration_id: 15368 }, { context: 'analyze (javascript)', integration_id: 15368 }];

test('GATE_CHECK_SOURCE is the GitHub Actions app, id 15368', () => {
  assert.deepEqual(GATE_CHECK_SOURCE, { integration_id: 15368, app: 'GitHub Actions' });
});

test('gateCheckSourceVerdicts: the live any-source shape DIFFERS naming every check; the canon shape is identical; main-guard is not judged; no gate is one not-ok (RED before the check existed)', () => {
  const live = gateCheckSourceVerdicts([GATE(LIVE_CHECKS), ruleset({ name: 'main-guard' })], 'main');
  assert.equal(live.length, 1);
  assert.equal(live[0].ok, false);
  assert.match(live[0].text, /any source/);
  assert.match(live[0].text, /all-green/);
  assert.match(live[0].text, /analyze \(javascript\)/);
  const canon = gateCheckSourceVerdicts([GATE(CANON_CHECKS)], 'main');
  assert.deepEqual(canon.map((v) => v.ok), [true]);
  assert.match(canon[0].text, /GitHub Actions/);
  const mixed = gateCheckSourceVerdicts([GATE([CANON_CHECKS[0], LIVE_CHECKS[1]])], 'main');
  assert.equal(mixed[0].ok, false);
  assert.doesNotMatch(mixed[0].text.split('any source')[1] ?? '', /all-green/, 'only the unsourced check is named');
  assert.equal(gateCheckSourceVerdicts([ruleset({ name: 'main-guard' })], 'main').length, 1);
  assert.equal(gateCheckSourceVerdicts([ruleset({ name: 'main-guard' })], 'main')[0].ok, false);
});

test('gateCheckSourceBody: the full PUT body is the ruleset as read with ONLY integration_id added on each required check; nothing else moves, the input is not mutated', () => {
  const g = GATE(LIVE_CHECKS);
  const before = JSON.stringify(g);
  const body = gateCheckSourceBody(g);
  assert.equal(JSON.stringify(g), before, 'input untouched');
  assert.deepEqual(Object.keys(body).sort(), ['bypass_actors', 'conditions', 'enforcement', 'name', 'rules', 'target']);
  assert.deepEqual(body.bypass_actors, g.bypass_actors);
  assert.deepEqual(body.conditions, g.conditions);
  assert.deepEqual(body.rules[0].parameters.required_status_checks, CANON_CHECKS);
  assert.equal(body.rules[0].parameters.strict_required_status_checks_policy, false);
  // a second rule type rides through verbatim
  const g2 = { ...g, rules: [...g.rules, { type: 'non_fast_forward' }] };
  assert.deepEqual(gateCheckSourceBody(g2).rules[1], { type: 'non_fast_forward' });
  // a check already sourced keeps its source
  assert.deepEqual(gateCheckSourceBody(GATE(CANON_CHECKS)).rules[0].parameters.required_status_checks, CANON_CHECKS);
});

// ---- 14h, UMB3-006 (CodeRabbit on ruleset-match.mjs: L43, L166, L193-196) ----

test('rulesetCoversRules: a CONCRETE exclude cannot be judged without the default branch name -- false, never a guess; with the name, judged as before (UMB3-006)', () => {
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/main']), WANTED), false, 'a named exclude may be the default branch');
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/dev']), WANTED), false, 'coverage cannot be established');
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/release/*']), WANTED), false);
  assert.equal(rulesetCoversRules(exclusion(['~DEFAULT_BRANCH']), WANTED), false, 'the symbolic form still needs no name');
  assert.equal(rulesetCoversRules(exclusion(['refs/heads/dev']), WANTED, 'main'), true, 'with the name: another branch excluded, the default branch covered');
  assert.equal(rulesetCoversRules(exclusion([]), WANTED), true, 'no exclude at all: nothing to judge');
});

test('planRulesetSpec: a same-named ruleset that protects refs the spec does not name is a conflict, never PUT over (the replacement would drop that protection); an extra exclude or a spec that names ~ALL is not (UMB3-006)', () => {
  const wide = { id: 6, ...MAIN_GUARD, conditions: { ref_name: { include: ['~DEFAULT_BRANCH', 'refs/heads/release/**'], exclude: [] } }, bypass_actors: ADMIN };
  const c = planRulesetSpec([wide], MAIN_GUARD, 'main');
  assert.equal(c.action, 'conflict');
  assert.equal(c.id, 6);
  assert.match(c.reason, /refs\/heads\/release\/\*\*/);
  const all = planRulesetSpec([{ id: 6, ...MAIN_GUARD, conditions: { ref_name: { include: ['~ALL'], exclude: [] } }, bypass_actors: ADMIN }], MAIN_GUARD, 'main');
  assert.equal(all.action, 'conflict', 'a ~ALL ruleset protects more than the default branch');
  const same = planRulesetSpec([{ id: 6, ...MAIN_GUARD, conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: ['refs/heads/x'] } }, bypass_actors: ADMIN }], MAIN_GUARD, 'main');
  assert.equal(same.action, 'update', 'an exclude is dropped by the PUT, which widens coverage');
  const tagWide = { id: 4, ...TAG_IMMUTABLE, conditions: { ref_name: { include: ['refs/tags/**', 'refs/tags/odd/*'], exclude: [] } }, bypass_actors: ADMIN };
  assert.equal(planRulesetSpec([tagWide], TAG_IMMUTABLE).action, 'conflict');
  const allSpec = { ...MAIN_GUARD, conditions: { ref_name: { include: ['~ALL'], exclude: [] } } };
  const covered = planRulesetSpec([{ id: 6, ...allSpec, conditions: { ref_name: { include: ['~ALL', 'refs/heads/release/**'], exclude: [] } }, bypass_actors: ADMIN }], allSpec, 'main');
  assert.equal(covered.action, 'update', 'a spec that names ~ALL already covers every pattern');
});

// UMB3-006 (L166), CONSIDERED: rulesetMatchesSpec judges a branch spec by the DEFAULT branch alone. That is the whole spec today, so this tripwire pins the assumption: the day a shipped branch spec names
// another ref, this goes red and the match must judge every named ref (as the tag path does) before the spec ships.
test('every shipped branch ruleset spec names only ~DEFAULT_BRANCH, the one ref rulesetMatchesSpec judges (UMB3-006 tripwire)', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');
  const files = fs.readdirSync(dir).filter((f) => /^repo-settings\..+\.json$/.test(f)).sort();
  assert.ok(files.length >= 2, files.join(','));
  for (const f of files) {
    const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (s.ruleset && s.ruleset.target === 'branch') assert.deepEqual(s.ruleset.conditions.ref_name.include, ['~DEFAULT_BRANCH'], f);
  }
});

// ---- a gate the canon states differently (2026-12-03): the instrument reads the pull_request rule and its parameters against the SWEEP-MARKS gate row, and prints the intended state as a named
// divergence instead of drift. The fixture is the ruleset as read back at the API on 2026-12-03.
const RM = await import('./lib/ruleset-match.mjs');
const PULL = Object.freeze({
  required_approving_review_count: 0, dismiss_stale_reviews_on_push: false, required_reviewers: [], require_code_owner_review: false, dismissal_restriction: { enabled: false, allowed_actors: [] },
  require_last_push_approval: false, required_review_thread_resolution: false, require_extra_approval_for_unattributed_changes: true, allowed_merge_methods: ['merge', 'squash', 'rebase'],
});
const divergentGate = ({ pull = PULL, bypass = [], noPull = false } = {}) => ({
  id: 22063548, name: 'dependabot-auto-merge-gate', target: 'branch', enforcement: 'active', conditions: { ref_name: { exclude: [], include: ['~DEFAULT_BRANCH'] } },
  rules: [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'all-green', integration_id: 15368 }, { context: 'analyze (javascript)', integration_id: 15368 }] } },
    ...(noPull ? [] : [{ type: 'pull_request', parameters: pull }])],
  ...(bypass === 'unlisted' ? {} : { bypass_actors: bypass }), // not undefined: a default parameter would put the empty list back
});
const verdicts = (rs) => RM.gateDivergenceVerdicts([rs], RM.gateDivergence('Kolwen-AI/Kolwen'), 'main');
const notOk = (v) => v.filter((x) => !x.ok).map((x) => x.text);

test('a named gate divergence: the gate as the canon row states it reads as expected, both lines saying NAMED DIVERGENCE -- RED before 03g', () => {
  const v = verdicts(divergentGate());
  assert.deepStrictEqual(notOk(v), []);
  assert.equal(v.length, 2, 'the bypass list and the pull_request rule');
  for (const x of v) assert.match(x.text, /NAMED DIVERGENCE/);
  const reordered = verdicts(divergentGate({ pull: { ...PULL, allowed_merge_methods: ['rebase', 'merge', 'squash'] } }));
  assert.deepStrictEqual(notOk(reordered), [], 'the merge methods are a set');
});

test('a named gate divergence turns red when the pull_request rule is removed, and when any one stated parameter changes -- RED before 03g', () => {
  const gone = notOk(verdicts(divergentGate({ noPull: true })));
  assert.equal(gone.length, 1);
  assert.match(gone[0], /pull_request rule: DIFFERS \(no pull_request rule on the gate/);
  const changed = {
    required_approving_review_count: 1, dismiss_stale_reviews_on_push: true, required_reviewers: [{ reviewer: { id: 1 } }], require_code_owner_review: true,
    dismissal_restriction: { enabled: true, allowed_actors: [] }, require_last_push_approval: true, required_review_thread_resolution: true,
    require_extra_approval_for_unattributed_changes: false, allowed_merge_methods: ['squash'],
  };
  assert.deepStrictEqual(Object.keys(changed).sort(), Object.keys(RM.gateDivergence('Kolwen-AI/Kolwen').pull_request).sort(), 'every stated parameter has a witness');
  for (const [key, value] of Object.entries(changed)) {
    const red = notOk(verdicts(divergentGate({ pull: { ...PULL, [key]: value } })));
    assert.equal(red.length, 1, key + ': ' + red.join(' | '));
    assert.ok(red[0].includes(key), 'the line names the parameter: ' + red[0]);
    const missing = { ...PULL }; delete missing[key];
    const gap = verdicts(divergentGate({ pull: missing })).filter((x) => !x.ok);
    assert.equal(gap.length, 1, key + ' absent from the answer is not the stated value');
    assert.ok(!gap[0].unread && /pull_request rule: DIFFERS/.test(gap[0].text) && gap[0].text.includes(key + ' want ') && gap[0].text.includes('live absent'), key + ' absent reads DIFFERS: a read with no credential shows every parameter, so this is no limit of the token: ' + gap[0].text);
    const both = verdicts(divergentGate({ pull: { ...missing, ...(key === 'require_code_owner_review' ? { required_approving_review_count: 1 } : { require_code_owner_review: true }) } })).filter((x) => !x.ok);
    assert.ok(!both[0].unread && /pull_request rule: DIFFERS/.test(both[0].text), key + ' absent beside a parameter that differs still reads DIFFERS: ' + both[0].text);
  }
});

test('a named gate divergence turns red when a bypass actor is added, when the answer carries no bypass list at all, and when there is no gate -- RED before 03g', () => {
  const added = notOk(verdicts(divergentGate({ bypass: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] })));
  assert.equal(added.length, 1);
  assert.match(added[0], /bypass_actors: DIFFERS \(want \[\]/);
  const unread = verdicts(divergentGate({ bypass: 'unlisted' })).filter((x) => !x.ok);
  assert.equal(unread.length, 1, 'a token that cannot read the list never reads as an empty one');
  assert.equal(unread[0].unread, true);
  assert.match(unread[0].text, /bypass_actors: UNREAD \(the answer carries no list/);
  assert.ok(!added.some((x) => /UNREAD/.test(x)), 'a list that is read and wrong stays DIFFERS');
  const none = RM.gateDivergenceVerdicts([], RM.gateDivergence('Kolwen-AI/Kolwen'), 'main');
  assert.equal(none.length, 1);
  assert.equal(none[0].ok, false);
});

test('only the named repository diverges: every other repository has no entry, so its gate is judged as before; the name is matched without its letter case -- RED before 03g', () => {
  assert.ok(RM.gateDivergence('kolwen-ai/KOLWEN'));
  for (const name of ['TheColliery/CoalMine', 'TheColliery/.github', 'TheColliery/Kolwen', 'Kolwen-AI/Other', 'constructor', '__proto__', undefined]) assert.equal(RM.gateDivergence(name), null, String(name));
});

const gateRowNamed = () => {
  const row = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'SWEEP-MARKS.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('| Ruleset `dependabot-auto-merge-gate`'));
  return row.slice(row.indexOf("Named divergence, Kolwen"));
};
// true when the row's own item for the key says this value; an item ends at ';', and the switches that are off share one item
const rowSays = (named, key, value) => {
  if (value === false || value?.enabled === false) return Boolean(/;\s(`[a-z_]+`(?:,\s`[a-z_]+`)*\sand\s`[a-z_]+`)\soff;/.exec(named)?.[1].includes('`' + key + '`'));
  const at = named.indexOf('`' + key + '` ');
  if (at === -1) return false;
  const item = named.slice(at + key.length + 3).split(/[;.]/)[0].trim();
  if (Array.isArray(value)) {
    if (value.length === 0) return item === 'empty';
    return JSON.stringify([...item.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).sort()) === JSON.stringify([...value].sort());
  }
  return item === String(value);
};

test('SWEEP-MARKS.md\'s gate row states the values the instrument holds, and says the second main-guard fact with its dated read -- RED before 03g', () => {
  const named = gateRowNamed();
  const want = RM.gateDivergence('Kolwen-AI/Kolwen');
  for (const [key, value] of Object.entries(want.pull_request)) assert.ok(rowSays(named, key, value), 'the row says ' + key + ' as the table holds it');
  assert.deepStrictEqual(want.bypass_actors, []);
  assert.match(named, /bypass list is EMPTY/);
  assert.match(named, /`GATE_DIVERGENCES`/, 'the row names where the instrument holds them');
  assert.match(named, /which `main-guard` there carries too \(read at the API on 2026-12-03/, 'a fact the gate\'s own file does not show carries its own read');
});

test('the doc-twin reading follows the table: a value the table would hold instead is not read out of the row -- RED before 03h', () => {
  const named = gateRowNamed();
  const other = [
    ['allowed_merge_methods', ['squash', 'rebase']], ['allowed_merge_methods', ['merge', 'squash']], ['allowed_merge_methods', ['merge']], ['allowed_merge_methods', ['merge', 'squash', 'rebase', 'ff']],
    ['required_approving_review_count', 1], ['require_extra_approval_for_unattributed_changes', false], ['require_code_owner_review', true], ['required_reviewers', [{ id: 1 }]],
  ];
  for (const [key, value] of other) assert.equal(rowSays(named, key, value), false, key + ' ' + JSON.stringify(value));
});

// UMB4-171: a field the answer omits is not a difference. The canon judge of every other gate says so about the bypass list too.
test('gateBypassVerdicts: a gate whose answer carries no bypass list reads UNREAD, never DIFFERS and never identical -- RED before UMB4-171', () => {
  const { bypass_actors: dropped, ...unlisted } = gate();
  const v = gateBypassVerdicts([unlisted]);
  assert.equal(v.length, 1);
  assert.equal(v[0].ok, false);
  assert.equal(v[0].unread, true);
  assert.match(v[0].text, /"dependabot-auto-merge-gate" bypass_actors: UNREAD \(the answer carries no list/);
  assert.ok(!gateBypassVerdicts([gate({ bypass_actors: [] })])[0].unread, 'an empty list that is read is a difference');
});

// UMB4-183 1.A (the auditor's mutant: the rule is looked for in every ruleset of the answer)
test('a named gate divergence: the pull_request rule must sit IN the gate; the same rule in another ruleset of the answer does not count', () => {
  const beside = { id: 2, name: 'beside', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, bypass_actors: [], rules: [{ type: 'pull_request', parameters: PULL }] };
  const red = notOk(RM.gateDivergenceVerdicts([divergentGate({ noPull: true }), beside], RM.gateDivergence('Kolwen-AI/Kolwen'), 'main'));
  assert.equal(red.length, 1, red.join(' | '));
  assert.match(red[0], /pull_request rule: DIFFERS \(no pull_request rule on the gate/);
});

// UMB4-183 1.B (the auditor's mutant: lists are compared by length only)
test('a named gate divergence: a list of the same length with other content is not the stated list', () => {
  for (const methods of [['merge', 'squash', 'squash'], ['merge', 'squash', 'fast_forward']]) {
    const red = notOk(verdicts(divergentGate({ pull: { ...PULL, allowed_merge_methods: methods } })));
    assert.equal(red.length, 1, methods.join(',') + ': ' + red.join(' | '));
    assert.match(red[0], /pull_request rule: DIFFERS \(allowed_merge_methods /);
  }
});
