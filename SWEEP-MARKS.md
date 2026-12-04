# SWEEP-MARKS—the event → doc-spot registry

Every recurring event below silently rots a FIXED set of surfaces. This file is the
canonical mark list: when the event fires, EVERY mark gets swept in the same batch —
no mark is optional, and the reader-facing "front doors" come before the archives.
(Born 2026-07-03 after three front-door misses in one day: the tool README benchmark
headline, the org-landing benchmark row, and Thai prose reaching a public doc.)

**Integration with the org dispatch model:** any sub dispatched for one of these events
gets the event's mark list embedded verbatim in its contract; the review lane verifies
every mark was touched (or explicitly N/A); the belt end gates the push on mark-complete—the room's department head for a room, MAIN only for an org-level surface with no head (`AGENTS.md`, THE BELT-END ROSTER).

**Owners.** Every mark below names the role that SWEEPS it—the marks are DIVIDED among the
staff, never defaulted to main. The roles: the three residents of the affected repo (**coder** ·
**doc-writer** · **reviewer**), the three org-level deputies (**`.github` deputy** = landing +
pattern docs · **skillspector deputy** = scan pins · **benchmark deputy** = every measured number
the series publishes), the room's **department head** (the belt end: FINAL CHECK, then the tag, the Release and the push for its own room), and **MAIN** (org-level surfaces with no head, plus their machine-local mechanics).

**The belt end's final check.** The belt end does NOT sweep marks—it is the room's department head for its own room, MAIN only for an org-level surface with no head (`AGENTS.md`, THE BELT-END ROSTER). It verifies **mark-complete WITH EVIDENCE** —
every mark touched or explicitly N/A, each carrying the evidence its owner produced—then runs the
gates/build AS the gate, and commits, tags, pushes, releases; main reads the head's return and can overrule it. A mark reported as swept WITHOUT
evidence counts as UNSWEPT: a sub's output is suspect input until source-verified.

**ORG-SYNC RIDES THE PUSH.** Nothing automated keeps the org landing true—the derivable half
(version · topics · license · counts) is already dynamic, and every drift found in practice has been
a JUDGMENT claim no machine can own. The chokepoint is the push, so the sync rides it: on a release,
a capability change, a platform tier moving, a benchmark re-run, or a description/install-path
change—not every commit—the org docs are re-synced before the push. The ROOM supplies the claim
text for its own tool; nobody authors a claim about a room they do not own. The pusher NAMES who synced
the org docs or marks it N/A (a room's department head for its own room, main for an org-level surface)—"pushed" is not a report, and silence means the station did not run.

## Mechanically gated (no longer swept by eye)

`scripts/verify-landing.mjs`—run in CI on every push + PR (`.github/workflows/verify-landing.yml`)
— FAILS the build on the subset a machine can check in THIS repo, so a human never has to catch it:

- **Event 1 mark 3**—every `benchmarks/<Tool>/` has a row in the profile Benchmarks table.
- **Event 1 mark 4 (date half)**—every `benchmarks/<Tool>/` carries at least one dated (`YYYY-MM-DD`) record (matches what `verify-landing` actually gates; per-file dating stays the manual convention).
- **Language-universal**—no unmarked Thai in the visitor front doors (`profile/` · `benchmarks/` ·
  root `README.md`); intentional Thai (translation-benchmark DATA, e.g. scored Thai output) declares
  `<!-- lang-exempt: reason -->` (the "name the intentional divergence" rule).

The gate sees only THIS repo, so everything else stays MANUAL: cross-repo README front doors
(Event 1 mark 2—each tool's own repo), version provenance, prose judgment, and Events 2–4's
cross-repo marks. **A green gate is NOT "all marks swept"**—it clears only the local mechanical
subset. The rest is still the review lane + the human reading the rendered landing.

---

## Event 1—Benchmark re-run (per tool) · 4 marks

| # | Mark | Where | Owner |
|---|---|---|---|
| 1 | The benchmark record (full tables, method, caveats) | `.github/benchmarks/<Tool>/RESULTS.md` | benchmark deputy |
| 2 | The tool repo's README benchmark headline (the front door) | `<Tool>/README.md` § Benchmark | that room's doc-writer—PLACES the digest the benchmark deputy hands over |
| 3 | The org landing Benchmarks table row | `.github/profile/README.md` § Benchmarks | benchmark deputy—**report the sync by name, or mark it N/A; silence = the station did not run** |
| 4 | Provenance on every figure: test DATE + tested tool VERSION + engine labels | inside marks 1-3 | benchmark deputy—one owner for the DATA wherever it appears, so a number is never placed by someone who did not measure it |

Rules: public docs are language-universal (English)—marks 3, 4-date, and the Thai rule are now
CI-gated (see "Mechanically gated" above); mark 2 (the tool repo's own README) and the tested-VERSION
half of provenance are still manual. A figure without date+version is not publishable.

## Event 2—Version release (per repo) · 9 marks (+1 anti-mark)

| # | Mark | Where | Owner |
|---|---|---|---|
| 1 | `version-pin:` lines match plugin.json (mechanical gate) | `verify.mjs checkVersionPins` | coder (owns `verify.mjs`) |
| 2 | CHANGELOG entry (keep-a-changelog) | `CHANGELOG.md` | coder; doc-writer reviews the shape |
| 3 | SIGNED annotated tag pushed | `git tag -s vX.Y.Z` (`scripts-quality.md` §3) + `--follow-tags` | the room's department head |
| 4 | GitHub Release—STABLE tags only (beta = tag-only, except the ONE launch-form Release of a repo's first pre-release version, RELEASE-PATTERN.md). The notes carry the CHANGELOG entry's content; a gate receipt (test counts · VERIFY · CI) or a cross-repo pointer may ride along ONLY if verified at press | the tag-push workflow (`claude-ai-zips.yml`, or `create-release.yml` for a room with no ZIPs) | POSTER = the workflow: it derives the title + body from the CHANGELOG entry, creates the Release as a draft, re-reads it byte for byte and publishes it last (a tag already cut with no Release, and the launch-form Release, are posted by the same workflow through its `workflow_dispatch` path, RELEASE-PATTERN.md "The posting path for a tag that already exists") ([re-read rail](RELEASE-PATTERN.md#a-release-body-is-re-read-after-every-write), UMB-050). DRAFTER = the doc-writer (the entry) · CHECKER = the reviewer (the entry against RELEASE-PATTERN, FIRST) · SIGNER = the department head, who presses the version bump and reads the posted Release back. A room with neither workflow: the head's REST post is a named interim, stated in its return, with the same re-read |
| 5 | **Repo details—the front-MOST door, checked BEFORE the README** (About description incl. counts/status · topics · website link · Releases panel shows the new stable · license auto-detect) | repo settings + the rendered repo page | room reviewer (standing duty) |
| 6 | Org landing suite table (version/status per tool) | `.github/profile/README.md` | `.github` deputy—**report the sync by name, or mark it N/A; silence = the station did not run** |
| 7 | RETIRED 2026-10-25 (the owner retired the offline-push mirror and its refresh script, UMB3-108). The number stays so older citations of mark 7 still resolve; no action | — | — |
| 8 | Installed + cross-agent copies | `update-tools.ps1` | MAIN |
| 9 | **CI green on the release commit + Code scanning 0 new alerts—checked AFTER the push** (the release is not "done" at the push; a red check sits on the repo front door). The pusher reads the CI verdict and the review lane owns the code-scanning check; a local-green/CI-red split usually means the PUSHED content differs from the working tree (e.g. a `git add` pathspec that missed a source dir—hit live at CT v1.2.0). **EXPERIMENT RECORD (2026-07-16, deployed AND retired same day—do not re-propose):** an `alert-on-red.yml` net + a codeql fail-on-open-alerts step replaced this ritual for ~2 hours; its first live fire (CoalHearth) proved the design wrong—it DUPLICATED GitHub's native workflow-failure notification (a double ping), held CodeQL red the whole time a known-FP alert stayed open (re-ping per scheduled run + blocked Dependabot auto-merge), and painted a "code scanning configuration error" banner. USER ruling: what already works, don't touch. The ONE real gap that survives: GitHub has NO documented notification for NEW default-branch code-scanning alerts (verified vs docs 2026-07-16)—this mark's post-push alert check is currently the only coverage. | Actions runs + Security tab, via REST | the room's department head READS the CI verdict for its own push (a push is not finished until its pusher has read it); the room reviewer checks Code scanning for 0 new alerts (its standing duty) |

Release title + notes shape → [RELEASE-PATTERN.md](./RELEASE-PATTERN.md); the fill-in skeleton for
marks 2 and 4 → [RELEASE-NOTES-TEMPLATE.md](./RELEASE-NOTES-TEMPLATE.md).

**Prose mark—the template's own drift, not the release's.** Marks 2 and 4 are filled FROM
`RELEASE-NOTES-TEMPLATE.md`, so the template itself rots the moment `RELEASE-PATTERN.md` or
`scripts-quality.md` §3 is amended and nobody re-reads it—a skeleton that has drifted from the
rules it implements teaches the drift to every room that fills it. **On any amendment to either of
those two files, re-check the template against it in the SAME change**—the §3 "rules already
binding" list and the §1 skeleton are the two spots that go stale. Its worked example is REAL and
therefore also perishable: re-verify the cited tag still renders as quoted, or replace the example.
**Owner:** the `.github` deputy (the template is a pattern-doc surface, not a per-release artifact)
— report it by name or mark it N/A; silence = the station did not run. Deliberately NOT a numbered
mark: it fires on a pattern-doc amendment, not on a release, and adding a row would desync the
`· 9 marks` header and the umbrella `AGENTS.md` bullet that repeats all four counts.

**Anti-mark:** `SECURITY.md`'s SkillSpector pin is NEVER bumped on a release—it names
the last ACTUAL scan (Event 3 owns it). Bumping it without a scan fabricates coverage.
**Owner:** the skillspector deputy owns the pin; the room reviewer's job is to make sure
nobody TOUCHES it.

## Event 3—SkillSpector re-scan (planned on E2, a room's version bump, wired in no room yet, so run by hand today; E1, a new scanner version, retired 2026-09-26) · 3 marks

| # | Mark | Where | Owner |
|---|---|---|---|
| 1 | SECURITY.md scan pin: scanner version + coverage (files scanned out of the total) + score + the count of real findings + the finding classes, one line of reason each, in about 2,000 characters (a signal, never a cap). The reasons go in the body of every commit that changes the entry: one per finding, or one per class with every finding's file and line listed under it. The new scan REPLACES the previous scan's text; the section holds the latest scan only, and the earlier ones stay in the file's git history ([`DOC-PATTERN.md`](./DOC-PATTERN.md) §SECURITY.md row 5) | every scanned repo's `SECURITY.md` (×7—CoalMine, CoalTipple, CoalBoard, CoalHearth, CoalFace, CoalWash, CoalLedger) | skillspector deputy; each room's reviewer verifies its OWN repo's edit |
| 2 | Scan reports stay local | `skillspector-*.json` gitignored, never committed | skillspector deputy |
| 3 | The scan record (dated, per-repo scores, FP verdicts) | machine-local registry/memory | skillspector deputy |

**Trigger: the owner's order of 2026-09-20 is that a room's version bump re-scans that room (E2), gated by a per-room baseline diff, and that this is never a manual switch. Status today: planned, wired in no room yet (UMB-136 to UMB-140), so a re-scan is run by the skillspector deputy by hand until the machinery lands, and this section says "automatic" only from the day a room's pre-publish step and post-release workflow exist.** When the whole fleet
has been scanned on one version, the `.github` deputy bumps `.skillspector-version` to it.
E1, the weekly `skillspector-version-watch.yml` that opened an issue when upstream moved past
`.skillspector-version`, was retired on the owner's word on 2026-09-26; a new upstream version
is no longer watched.

Rules: scan LAST—on the version a batch declared done, never a mid-batch snapshot.
Verify every finding before writing a verdict; a sub's clean-scan claim is suspect input.

**Split-baseline hazard (found 2026-07-09):** the root `.skillspector-version` baseline (the
retired version-watch workflow diffed against it) is ONE number, but the fleet can straddle two scanner
versions—CoalWash + CoalLedger launched already scanned at v2.3.11 while the other 5 siblings
(and the baseline file) still sit at v2.3.9. A single pin can't represent a split fleet; only a
suite-wide re-scan that brings every repo to the SAME version, then bumps the baseline to match,
closes it. **Owner:** the skillspector deputy tracks it. **Closed 2026-09-24:** the E1 fleet re-scan
brought all seven rooms to SkillSpector 2.12.0 and the baseline moved 2.3.9 → 2.12.0 with it; the
per-room `SECURITY.md` pins follow as each room commits its own.

## Event 4—New skill/tool launch (a new sibling) · 10 marks

| # | Mark | Where | Owner |
|---|---|---|---|
| 1 | Org landing "Active Repositories" badge list (a beta room is marked `(beta)`; its Downloads/Developers badges are the ones `update-readme.mjs` rewrites, mark 3) | `.github/README.md` (the list lives in this root README; `profile/README.md` carries the suite table, mark 2) | `.github` deputy |
| 2 | Org landing suite/profile table row | `.github/profile/README.md` | `.github` deputy |
| 3 | Traffic workflow repo list + badge specs + its test | `scripts/update-readme.mjs` (+ `scripts/update-readme.test.mjs`), run by `.github/workflows/update-readme.yml` | `.github` deputy |
| 4 | Installer menu + install prose/table | `install.mjs` (the repo file to EDIT; `colliery-install.mjs` is only the local name the documented `curl -o` writes) + the install sections of both org READMEs (`README.md`, `profile/README.md`); a room with nothing installable is N/A here, stated not skipped | `.github` deputy |
| 5 | EVERY sibling repo's "Part of TheColliery—siblings:" line + doctrine paragraph | all N tool READMEs | each room's doc-writer—N parallel single-room dispatches, never one sub across repos |
| 6 | Flock-canonical shapes conform (workflows, gitignore, doc shapes) | `SKILL-REPO-PATTERN.md` checklist | the NEW room's coder |
| 7 | Tool registry entry | machine-local `SKILL_REGISTRY.md` | MAIN |
| 8 | Updater registration | machine-local `update-tools.ps1` | MAIN |
| 9 | New repo's own repo-details (About description + topics + website per DOC-PATTERN's repo-details shape; Releases panel seeded) | repo settings | the NEW room's reviewer |
| 10 | GitHub team `Coal*` (a Coal* room only, else N/A): add the repo to the team at Read and re-issue the description with the new room named. The description is DERIVED from the team's own repo list, never hand-typed | org team `TheColliery/coal`—`node scripts/new-repo.mjs --apply-settings published-code --repo TheColliery/<Room> --dry-run`, then the same without `--dry-run`; read the team back at the API | MAIN (an org-level write; the script does the PUT + PATCH) |

Rule: a suite-size number (tool count, sibling list) is a one-flock invariant—grep-sweep
every surface that enumerates the suite, then read the RENDERED landing as a human.

**Front-most rule (USER 2026-07-08):** the repo-details surface (About · topics · Releases
panel) is the gate a visitor passes BEFORE ever seeing the README—it outranks the README
in sweep order, and the review lane verifies it FIRST on every release/launch. A polished
README behind a stale About loses the visitor before the README loads.
`node scripts/skeleton-check.mjs --details` is its instrument: one read-only table of every org repo's About description, website, topics and visibility against `DOC-PATTERN.md` §Repo details, a FAIL line per gap—it reports, and a room's own values stay with its reviewer.

### GitHub repo settings—the creation-time setup · **Owner: MAIN** (the marks above keep enumeration IN SYNC; this is the one-time repo CONFIG the mark registry did not cover)

> **The settings half is the one that gets SKIPPED** (proven live at the CoalWash + CoalLedger launch, 2026-07-09: the 8 enumeration marks + repo-details were done, but Discussions / delete-branch-on-merge / secret-scanning + push-protection + Dependabot-security-updates were all left at their disabled defaults). Why: the enumeration marks produce a visible FILE DIFF (you see the row you added), the settings produce NONE (an API state change, invisible in git)—so a launch that "looks done" in the diff is not. **On every new-sibling launch, run BOTH halves and VERIFY the settings via the API afterward, comparing against a live sibling** (`GET /repos/{owner}/{repo}` + `.../actions/permissions/workflow`).

The marks above sweep the enumeration surfaces so a new sibling is *listed* everywhere. Separately, a new repo needs its GitHub SETTINGS set once—the mark registry covers up-to-date drift, NOT creation. Apply these (API-scriptable via `PATCH /repos/{owner}/{repo}` + the code-security/actions endpoints):

| Setting | Value | Field / where |
|---|---|---|
| Features: Issues ON · Discussions OFF | `has_issues` true · `has_discussions` false | bug reports go to Issues; org announcements live in the `.github` repo's own Discussions, the one repo with them on (owner BB-186 = (ก), 2026-10-17: closed is the intent; live read the same day: on for `.github` only, off on the other 17 org repos) |
| Features: Projects · Wiki | OFF | `has_projects` · `has_wiki` (unused; docs live in README/references) |
| PR: auto-delete head branch | ON | `delete_branch_on_merge` (tidy after a merged Dependabot PR) |
| PR: auto-merge | ON | `allow_auto_merge`—REQUIRED by the Dependabot auto-merge gate below (was OFF/"human merges" until 2026-07-09; the maintainer merged every green bump by hand → days of latency, so it is now automated BEHIND a CI gate, never gateless) |
| Ruleset `dependabot-auto-merge-gate` | active | branch ruleset on `~DEFAULT_BRANCH`, `required_status_checks` = the stable CI contexts (`all-green` + `analyze (javascript)` for a skill repo; `verify` for `.github`), each from a workflow whose `pull_request` trigger carries NO path filter (a workflow a filter skips leaves its required check Pending and blocks the merge: [`SKILL-REPO-PATTERN.md`](SKILL-REPO-PATTERN.md), the required-workflow MUST), `strict_required_status_checks_policy: false`, **bypass_actors = RepositoryRole Admin (actor_id 5, `always`)** on every gate but the one named divergence below, so the maintainer's direct pushes have ZERO friction (`skeleton-check.mjs --settings` compares this list per repo since UMB-131—an org transfer once dropped it silently). **Each required check names its SOURCE: the GitHub Actions app (`integration_id` 15368), never "any source"** (owner AR-75 (3), 2026-09-25)—with the source open, any app installed on the repo could post a passing `all-green`; `--settings` reports an unsourced check as DIFFERS, and `scripts/gate-check-source.mjs` prepares the full PUT body per repo (dry run) and applies one repo per run on the owner's word. **Read at the API on 2026-12-03, after the owner's signatures of the day:** all ten gates name that source on every required check: this org repo (`verify`; card BB-713), the eight Coal* rooms (18 of 18 checks; card BB-721; CoalGob's gate is new, card BB-709, id 28600463, `all-green` + `analyze (javascript)` + `check`, a copy of CoalHearth's) and Kolwen (card BB-711); on 2026-09-25 all nine gates then existing carried `integration_id: null`. **Named divergence, Kolwen's gate (cards BB-711 (1) and BB-722 (1), the owner's word):** two things in this one gate hold its `main`: a `pull_request` rule, so a change arrives through a pull request, and the two required checks (`all-green` and `analyze (javascript)`, both from `integration_id` 15368). The rule's parameters as read back at the API on 2026-12-03: `required_approving_review_count` 0; `allowed_merge_methods` `merge`, `squash` and `rebase`; `require_extra_approval_for_unattributed_changes` true; `dismiss_stale_reviews_on_push`, `require_code_owner_review`, `require_last_push_approval`, `required_review_thread_resolution` and `dismissal_restriction` off; `required_reviewers` empty. The gate's bypass list is EMPTY on purpose: by itself an empty list requires no pull request, it makes the rule and the checks bind the owner too. `skeleton-check.mjs --settings` reads this gate against these values (`GATE_DIVERGENCES` in `scripts/lib/ruleset-match.mjs`) and prints them as a named divergence. The gate also carries `deletion` and `non_fast_forward`, which `main-guard` there carries too (read at the API on 2026-12-03; a harmless duplicate, the canon gate is `required_status_checks` only). This makes `gh pr merge --auto` WAIT for green instead of merging instantly—it is load-bearing, not optional. `POST /repos/{o}/{r}/rulesets`. |
| Ruleset `main-guard` | active | branch ruleset on `~DEFAULT_BRANCH`, rules `deletion` + `non_fast_forward`, **bypass_actors = EMPTY** (rulesets canon, owner 2026-09-24; a deliberate history rewrite means the owner disables it in the UI first). Every PUBLIC repo; N/A on a private repo (403 on the Free plan). `node scripts/new-repo.mjs --apply-settings <kind> --repo <o>/<r> --only rulesets` applies it, `skeleton-check.mjs --settings` compares it (rules AND bypass list). |
| Ruleset `tag-immutable` | active | tag ruleset on `refs/tags/**`, rules `update` + `deletion` + `non_fast_forward`, **bypass_actors = EMPTY**; creating a tag stays free. Same apply and compare as `main-guard`. |
| Security & analysis | ALL ON | secret-scanning · push-protection · Dependabot alerts + security-updates · private-vulnerability-reporting |
| Actions: workflow token | read | `default_workflow_permissions=read` (least-privilege GITHUB_TOKEN) |
| Actions: can approve PRs | OFF | `can_approve_pull_request_reviews=false` |
| Default branch | `main` | |
| FUNDING.yml | `github: HetCreep` | the org-wide default (`.github` repo) reaches ORG repos; a repo OUTSIDE the org (e.g. HetCreep-owned) needs its OWN `.github/FUNDING.yml` |
| Scorecard posture findings | dismiss-with-reason | BranchProtection / Fuzzing / CIIBestPractices = solo-repo not-fixable, dismissed per repo |

The repo FILES (SHA-pinned CI workflows incl. the `all-green` summary job · `dependabot-auto-merge.yml` [top-level `contents: read`, job-level write only—Scorecard Token-Permissions] · gitignore private-governance ignores · markdownlint · LICENSE · SECURITY/CONTRIBUTING/PRIVACY · dependabot.yml · codeql.yml · scorecard.yml) live in [`SKILL-REPO-PATTERN.md`](SKILL-REPO-PATTERN.md)—copy that shape. This table = the API/UI settings that file-shape does not carry. (Scriptable end-to-end: a `repo-setup.mjs` could PATCH all of these in one shot; a checklist is the honest floor for a rare event.)

---

Companion shapes live in [`SKILL-REPO-PATTERN.md`](SKILL-REPO-PATTERN.md); the release
mechanics live in each repo's release gate. This file only answers: *which spots, how many.*
