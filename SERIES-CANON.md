# Series Canon—L1 (TheColliery)

> The series-wide shape every repo in every zone shares, written per **REPO KIND** rather than per species—the shape found when the seven Coal\* repos were measured against each other (internal record, 2026-09-04). Companion to [SKILL-REPO-PATTERN.md](./SKILL-REPO-PATTERN.md), which is the **L2** layer on top of this one—the Coal* skill-repo species' own overlay (the 5 Standard Systems). Scope: the three series zones—**CoalWorks · LLMWorks · Articles**—a partner workspace under the same parent directory is not part of the series and is out of scope here.
> **A single GitHub "template repository" object cannot express this shape.** The de-facto common shape breaks by REPO KIND, not by a single central template, so L1 is written per kind here, and the [`templates/<kind>/`](./templates/) directory in this repo is the machine-checkable embodiment of it—never a loose prose restatement.

## The two layers

| Layer | Scope | Home |
|---|---|---|
| **L1—series-wide** | Every repo in every zone, grouped by REPO KIND (published-code · private-working · article) | This file + [`templates/<kind>/`](./templates/) |
| **L2—skill-repo species** | The Coal* rooms additionally, on top of L1 | [SKILL-REPO-PATTERN.md](./SKILL-REPO-PATTERN.md) |

A Coal* room is a `published-code` repo (L1) carrying the 5 Standard Systems (L2) on top. An LLM-deploy repo or an article repo is L1 only, with its own species overlay where one exists (`templates/overlay-llm-deploy/`). **Nothing below is invented**: where the docs were silent, the majority shape found by measurement is written down here, WITH its deriving command, so the next measurement can check whether it has rotted.

**The kind is a property of the repository, not only of this file (2026-10-21).** Two organization custom properties, both single-select and required: `repo-kind` (the three kinds below, plus `org-hub`) and `zone` (`CoalWorks` · `LLMWorks` · `Articles` · `org`). `org-hub` is this repository's own kind, the owner's ruling (it holds the landing, the canon, the templates and the org's tools, so `published-code` alone does not describe it); it has no template, because the org has one. `org` is the zone of a repository that serves every zone (`tool-yard`). A new repository is born with the properties' defaults (`private-working`, `org`), so `node scripts/new-repo.mjs --apply-settings <kind> --repo <owner>/<name> --zone <zone>` sets the real values and reads them back. Re-derive every repository's values: `GET /orgs/TheColliery/properties/values`.

## L1 by repo kind

| | `published-code` | `private-working` | `article` |
|---|---|---|---|
| Visibility | Public | Private | Public |
| Docs spine | Full [DOC-PATTERN.md](./DOC-PATTERN.md) spine (README/SECURITY/CONTRIBUTING/CODE_OF_CONDUCT/PRIVACY). The README's own rows split the same way: an L1 floor every published-code repo carries, and the L2 rows (`Commands`, `Permissions`, `Benchmark`) that belong to the Coal* skill overlay—a non-skill repo declares each of those N/A in one line, never leaves it silent | None—LICENSE only | LICENSE + CONTRIBUTING + CHANGELOG |
| GOVERNANCE | MUST: every public repo states its governance—who decides, how a change is accepted, who writes the changes (AI agents under the maintainer's rules and direction, the `Co-Authored-By` trailer as the record)—either inherited from the org-default `GOVERNANCE.md` or in its own file of the same shape (OpenSSF Best Practices, silver: governance) | N/A—a private working repo has no public reader | Its own `GOVERNANCE.md` (the template ships the placeholder) |
| Accessibility statement | prefer: an `ACCESSIBILITY.md`, inherited from the org default (`.github/ACCESSIBILITY.md` in this repo) or stated in the repo's own file, which wins as a NAMED divergence. GitHub shows it as an Accessibility tab and an About link; it looks for the file in `.github`, the repository root and `docs`, in that order, and a repo without one inherits the org `.github` repository's (GitHub docs, "Adding an accessibility page to your repository", read 2026-10-09; what a statement holds, W3C WAI, "Developing an Accessibility Statement", <https://www.w3.org/WAI/planning/statements/>, read 2026-10-09). The text claims only what DOC-PATTERN backs (alt text, link text, heading hierarchy) and states that no conformance level is claimed | N/A: a private repo has no public overview to show it on | As `published-code` |
| `.gitattributes` | MUST, every series repo, existing as well as new (Git gitattributes(5): line endings are a repo property, never a per-machine `core.autocrlf` setting). The shape is NEW-REPO-WIZARD.md step 4: `* text=auto eol=lf` · `/.githooks/** text eol=lf` · `*.ps1`/`*.cmd`/`*.bat` `text eol=crlf`. A divergence is named inside the file with its reason. Re-derive: `md5sum */*/.gitattributes` from the umbrella | Same shape; `templates/private-working/` ships it since UMB-232 | Same shape |
| Community files | The org defaults in this repo's `.github/` folder (PR template, Code of Conduct, CONTRIBUTING, SUPPORT, SECURITY); a room's own file wins as a NAMED divergence. The PR template ships in the skeleton | None shipped in the skeleton | The PR template ships in the skeleton; the rest are inherited from the org defaults |
| Org default: Dependabot malware alerts | On for a public repository: the organization's security configuration "TheColliery baseline" carries Dependabot malware alerts (the owner pressed it on 12 public repositories, 2026-10-09, BB-98); attach the configuration to a new repo at creation | Not available for the private configuration on the Free plan (the "TheColliery private" configuration cannot carry it); nothing to set | Same as `published-code` for a public article repo |
| Org default: commit comments | Disabled by default at the organization (Settings, Repository, General: "Disabled by default", 2026-10-09); a repository may override, and existing comments stay | Same | Same |
| LICENSE | Full text (never SPDX-only, never a stub) | Full text | Full text; the code part (`scripts/`, `.githooks/`, `.github/workflows/`) carries its own Apache-2.0 `scripts/LICENSE` (BB-221 (a)), the document keeps the root `LICENSE` (CC BY-NC-ND 4.0 by default) |
| `.githooks/` | `pre-commit` + `pre-push`; MUST, every kind: the first line is the trap of the canon's hooks, with no `exec` and no `exit 0` after it, so a gate that is stopped from outside refuses, and a finished gate prints its last line: a push or a commit is judged by that line, read as the last one of the hook's output, and then by git's own answer (next step, not built: run each check as `<check> & wait $!`, which answers a stop at once) | `pre-push` | `pre-commit` + `pre-push`, carrying only the secret scan (the Secret scan row) |
| Secret scan | MUST (UMB-282 (a)): the house scan runs before a commit and before a push, and a commit hook ends with `node scripts/secret-gate.mjs --commit`, the scan of the tree about to be committed. GitHub scans a public repository for provider tokens at no cost; the house scan adds a provider-shaped token anywhere on a line (a URL or an HTTP header included) before the push, a private key in every container it knows (a PEM header; PuTTY, ssh.com SSH2, age (its post-quantum identity too, in upper or lower case), a JWK private member (a symmetric key's `"k"` too; a `"d"` in a JSON object seen whole is not one when neither that object nor one around it holds `"kty"`, another JWK member or a spread), minisign and signify (by the key line, never the comment line), BIP-32, Nostr, WireGuard and a GnuPG s-expression (canonical form included) by their own markers, a whole PEM or a PKCS#12 store wrapped in base64; DER, PKCS#12, a Java key store and an OpenPGP secret key from a whole file's bytes), a password in a file named `.netrc` or `_netrc`, and a high-entropy value assigned to a secret-named key, or set under one by a command that names a variable and takes its value as the next word (`setx`, `setenv`, fish `set -x`, a Dockerfile's `ENV`, .NET's `SetEnvironmentVariable`) (a name with `auth` as a whole segment included, Docker's `"auth"` member among them; a hex-only value of 32 or more characters included, unless the name says hash, sha, digest, checksum, fingerprint, integrity, commit, etag or cache, or is a file's own name beside a 40- or 64-character id), and a 32-character hex account id, and it does NOT catch a credential inside a URL or connection string unless the credential is provider-shaped, an HTTP authentication header whose value is a scheme and a token (Authorization: Bearer <key>, X-Api-Token: Bearer <key>) unless that token is provider-shaped, a secret passed to any other command as a bare word, an account id of any other shape, a key split across lines, a key container inside another file (an archive, or a base64 text other than a PKCS#12 store), these forms inside a named container (a GnuPG private key with a line break after its first token; an encrypted PKCS#8 key under a PBES1 scheme; a JWK whose `"k"` is shorter than 22 characters, whose `"k"` was pushed without its `"kty"` in one hunk, or whose `"d"` or `"k"` value was pushed without its name in one hunk, which the tree scan finds; a WireGuard `PresharedKey`), a secret-named value whose name holds a NUL byte, a hex-only value with dashes or of fewer than 32 characters, a Cloudflare token made before its prefixed format, a `password` in .netrc syntax in a file of any other name or, in a `.netrc` file, a password that is wholly of a reference's shape (`$NAME` in capitals, `${...}`, `{{...}}`, `%NAME%`, `<...>`, `[...]`; a spaced placeholder that holds a keyword, `<your password here>`, is not one and is reported), or one on the line after its keyword when the password is itself a .netrc keyword, or a pushed value line added under a `password` keyword line the push left unchanged (the tree scan finds it), a minisign or signify key line that is wrapped or cut, a binary key container that one pushed commit edited only in printable UTF-8 bytes and a later pushed commit removed (the tree scan finds it while it is tracked), or a key in UTF-16 text with no byte-order mark that is dense with characters whose own low byte is NUL now and then (random CJK, about 1 in 256), which defeats the rule that tells UTF-16 from binary by where its NULs fall (a byte-order mark decides such a file). A key in a file with a binary-looking name (`.png`, `.zip`, `.bin` and the like) whose first 8,000 bytes are binary is not read as text by the commit-time tree scan, as git's own text-or-binary rule does: there it is searched for a provider-shaped token and a private key's own marker, as plain ASCII or in UTF-16 or UTF-32, and for a key container its first bytes open, and a password or a secret-named value is not found there; the push-time scan reads it as text and finds them. A private key found by its marker is acknowledged with the key body under it, so another key put in its place is a new hit (a body wrapped at fewer than 8 characters a line, or in lines of four words or more where no one run of key fills half the line, is left out of the acknowledgement). Text the scanner reads as UTF-16 or UTF-32 and larger than 8 MiB is not decoded: the scan fails with a `wide-text-too-large-to-decode` hit naming the file, until the fingerprint it prints, which covers those exact bytes at that path, is acknowledged; acknowledging it lets those bytes pass without the wide-text scan, so check them for keys first. Ten files, shipped in the skeleton: `scripts/lib/secret-scan.mjs` and its test in three files (`secret-scan.test.mjs`, `-2`, `-3`), byte-equal in every carrier (a parity check measures it); the test is a carried file the canon owns, so a room that needs cases of its own adds them in a test file of its own name, never by editing the carried test (21j). A staged path that is not valid UTF-8 is refused with a rename command of the gate's own (`--rename-odd`); a rename stopped after its add (a kill prints nothing) leaves both names staged on one blob, and running it again prints the two commands that finish or undo it (21l); and `scripts/secret-gate.mjs` with its test in five files (`secret-gate.test.mjs`, `-2` to `-5`) as the caller. A first part fails when another is missing. The hook pair calls the caller first: the tracked tree on `pre-commit`, and `--pre-push` with the added lines of every pushed commit, message and tag on `pre-push`. A new branch is measured against the remote's tracking refs only when the address git gives the hook for that push is the very text the remote fetches from; to any other address, or once that remote's address has changed since those refs were fetched, it is read whole. Three cases the gate cannot see: an address changed before its first run that saw the remote's tracking refs, refs filled by a fetch from an address given for that one fetch, and two remotes whose fetch lines were written by hand into one folder of refs; the remedy for the first two is to remove the remote, add it again and fetch. The gate keeps a digest of each remote's address in the clone's own git config (`remote.<name>.secretgateaddress`), on a plain run too once the clone holds tracking refs of that remote, and the word `moved` in its place when the address changes while those refs are there; a run that has to write there and cannot fails and says what to do. A scan that cannot run fails the hook. A known public value is acknowledged by its fingerprint in `secret-scan.acks`, read from a committed tree only, and a hit never prints its value | MUST: the repository's own gate runs the same scanner before every push, because a private repository on the Free plan has no server-side scan at all | MUST, as `published-code`: the ten files and the hook pair are in the `article` skeleton |
| Workflows | `ci.yml` · `codeql.yml` · `markdownlint.yml` · `scorecard.yml` · `coverage.yml` (report-only—never a gate, never a required check) · `dependabot-auto-merge.yml` · `link-check.yml` (MUST per SKILL-REPO-PATTERN, but each room ships its OWN engine and no canonical one exists, so the template carries no copy—a named divergence, not silence) · `front-door-links.yml` (the OUTWARD links of the front doors, on change and weekly; template-carried with its engine, UMB3-035 row C9) | one `gate.yml` (single OS/Node—sized to the one dollar allowance of Actions use every private repo shares (money, not minutes), never the 3-OS×2-Node published-code matrix) · an OPTIONAL second file `walks.yml` for a room whose suite outgrows the one job (2026-11-29, card BB-644 signed (1)): its long files (its "walks") run on a weekly `schedule` and on `workflow_dispatch` (the out-of-round button), never on a push or a pull request; it is off until the room sets the repository variable `WALKS_ENABLED` to `true` and lists its own walk files in `scripts/walks.txt`, so a room without walks changes nothing and is not drift (it is not a skeleton file); its `timeout-minutes` and per-file clock are the room's own, sized from its measured walk time, never the canon's number; it runs Thursday 01:07 UTC (08:07 in Bangkok), about four hours before the weekly reset round (Thursday 12:00 Bangkok, the Dependabot weekly row and the content round of the umbrella's `.claude/EVENT-TRIGGERS.md`), so its result is ready when that round reads CI, and a red goes back to the room that made the change like any red; the cost, read at GitHub's billing page on 2026-11-29: a Linux 2-core minute is $0.006, rounded up per job, drawn from the Team plan's $18 USD a month that every private repository shares; and GitHub disables a scheduled workflow for inactivity only in a PUBLIC repository (60 days; its events page, read 2026-11-29), and says nothing of a private one | `check.yml` + `watch-sources.yml` (monthly cron) + `create-release.yml` (the Release by the machine, BB-19) |
| `dependabot.yml` | Yes | Not shipped in the base skeleton: a repo with no manifest has nothing for Dependabot to update. MUST once the repo holds an npm manifest (a `package.json`, at any depth, outside `node_modules`): `.github/dependabot.yml` with one `npm` entry for each folder that holds one, a weekly `schedule` in the house slot (Thursday 11:30, Asia/Bangkok), the published-code file's `cooldown`, `groups` (one grouped pull request per npm entry for its version updates; a security update is not in the group and not in the weekly slot) and `assignees`, and no auto-merge workflow: a private repo ships none, so a bump waits for a human. The canonical file is `templates/overlay-npm-dependabot/.github/dependabot.yml`: a new repo takes it with `new-repo.mjs private-working --overlay npm-dependabot --directory /<folder>` (in Git Bash an argument that starts with `/` is rewritten, so set `MSYS_NO_PATHCONV=1` for the command, and give the target as a relative or `C:/` path, since the variable stops the rewrite of the target too), an existing one copies it and writes the folder over the directory placeholder (repeating the whole entry for each folder) only where the repo has no `.github/dependabot.yml`; where the file exists, add the npm entry to its `updates` list instead, never overwrite it. The base skeleton stays without it. Dependabot's own job on a standard GitHub-hosted runner does not count against the included Actions minutes (GitHub Docs, "About Dependabot on GitHub Actions runners", read 2026-12-04); the bump pull request's own `gate.yml` run does. Another ecosystem counts when this row names it, not before. FOURTH TENSE: `scripts/skeleton-check.mjs` reports a gap as its `[dependabot]` line, which raises no exit code, and it does not read whether an entry's `directory` reaches every folder that holds a manifest, reads the tree only six folders down (a manifest deeper reads no gap), and reads an entry only in block style (an entry in flow style, `{ package-ecosystem: npm }`, reads as no npm entry) | Not shipped in the base skeleton |
| Repository rulesets | `main-guard` + `tag-immutable`, active, empty bypass list; the required-status-check gate is separate | `private-main-guard`, ONE organization ruleset for every private repo (`deletion` + `non_fast_forward` on the default branch, empty bypass list); active on GitHub Team; on Free unverified (below) | A public article: `main-guard` + `tag-immutable`, active, empty bypass list. A private article (`article (private)`): the organization ruleset `private-main-guard` only, no ruleset of its own (below) |
| Release mechanics | Full [RELEASE-PATTERN.md](./RELEASE-PATTERN.md) chain | N/A—a private working repo does not cut public Releases | Full chain where the repo tags versions |
| Publishing dialect | N/A unless the repo also publishes to GitBook | N/A | GitBook shared dialect where the repo is GitBook-synced |
| Typography | Public-class prose (README, docs, SECURITY, and the like) uses an unspaced em dash—like this—for a parenthetical break, never a spaced dash or an ASCII double hyphen (DOC-PATTERN.md, owner ruling 2026-09-03) | N/A by declaration—a private repo's own prose is not held to a public presentation convention | Same as `published-code`—public-class prose uses the unspaced em dash |

**Source of truth**: [`templates/published-code/`](./templates/published-code/), [`templates/private-working/`](./templates/private-working/), [`templates/article/`](./templates/article/) in this repo—versioned beside this doc and diffable against any live clone with [`scripts/skeleton-check.mjs`](./scripts/skeleton-check.mjs) (`node scripts/skeleton-check.mjs`). A table cell above that disagrees with the directory is this FILE's bug, never the directory's—re-derive before trusting either.

## Article variants—the marker discipline

An `article` repo can depart from the plain public row above in more than one way—not
published at all, or published by a mechanism that never produces the file the plain
row's signature checks for. **The declared discipline for every such departure: a
repo-root MARKER FILE, never a rule inferred from folder location or from what a repo
happens to lack.** A folder sitting directly under a zone with no `.git` cannot, on its
own, say WHY it has none—a scaffolding-in-progress room, a scratch directory, and a
genuinely finished repo published by an unusual mechanism all look identical from
outside. A marker is a maintainer's own deliberate statement, checked first and
unconditionally by [`classify()`](./scripts/lib/skeleton-check-lib.mjs), and it costs
one exported constant plus one `classify()` branch per variant—cheaper than defining
what a "member" is well enough for a location-based rule to tell those cases apart, and
it never guesses.

### A private, unpublished instance of `article`

An `article` repo that is never published (no GitBook sync, no public Release) declares
this with a repo-root marker file, `.article-private`—an empty sentinel; its presence
is the whole signal, since classification here reads only the filesystem, never external
metadata. [`scripts/skeleton-check.mjs`](./scripts/skeleton-check.mjs) reports this
variant as `article (private)`.

The declaration changes four cells from the table above, by design—a stated property
of the variant, never an unfilled gap:

| L1 cell | `article` | `article (private)` |
|---|---|---|
| Docs spine | LICENSE + CONTRIBUTING + CHANGELOG | LICENSE + CHANGELOG—**CONTRIBUTING not required** (a single-maintainer private spec invites no contribution) |
| Release mechanics | Full chain where the repo tags versions | **N/A by declaration**—a private, unpublished repo cuts no public Releases |
| Publishing dialect | GitBook shared dialect where GitBook-synced | **N/A by declaration**—never published, not merely unmeasured |
| Repository rulesets | `main-guard` + `tag-immutable` | **The organization ruleset `private-main-guard` only**—a private repo takes it for its default branch and sets no tag ruleset (the Repository rulesets section) |

Workflows and LICENSE are unchanged from the public `article` row: a private spec with
external references still needs the same staleness-watching shape, and the LICENSE
row's own law (full text, never a stub) binds regardless of visibility.

### A publicly-published instance of `article` via GitBook change request

An `article` repo can also be genuinely public and fully published, yet never carry
`.gitbook.yaml`—that file is git-sync configuration, and a room that publishes by
submitting a one-off GitBook *change request* instead of continuous git-sync has nothing
to configure it with. It has no `.git` of its own either. Without a signal, this reads
as UNCLASSIFIED even though it is a complete, working `article`. This declares with its
own repo-root marker, `.article-changerequest`—an empty sentinel, checked before the
plain `.gitbook.yaml` signature since it is the more specific claim.
[`scripts/skeleton-check.mjs`](./scripts/skeleton-check.mjs) reports this variant as
`article (change-request)`.

The declaration changes one cell on its own (the no-remote case below adds the
workflow cells)—this variant is public and fully published, so nothing about
visibility or release mechanics differs from the plain row:

| L1 cell | `article` | `article (change-request)` |
|---|---|---|
| Docs spine | LICENSE + CONTRIBUTING + CHANGELOG | Unchanged—CONTRIBUTING stays required (this room is public and does want contributors) |
| Publishing dialect | GitBook shared dialect, git-synced | **GitBook change-request dialect—`.gitbook.yaml` is never expected and is not a finding when absent** |

Workflows, LICENSE, and Release mechanics are unchanged from the public `article` row:
a change-request room still needs the same staleness-watching shape, still owes the full
LICENSE text, and still cuts Releases the same way a git-synced article does.

One case changes the workflow cells too: a change-request room with no git remote of its
own. That is a folder with no `.git`, or a `.git/config` with no `[remote]` section. A
workflow runs only from the root of a repository on GitHub, so `check.yml`,
`watch-sources.yml` and `create-release.yml` placed there would never execute. The check reads those three cells
N/A and prints the reason, rather than ABSENT, because the only way to clear an ABSENT
would be a green cell for a workflow that never runs. No machine then runs the staleness
watch; the room carries it by hand. A `.git` file (a worktree
or submodule) is not treated as remote-less, so the plain verdict stays.

### No fourth or sixth kind exists for either of these

One known instance of a departure does not justify a new template directory, a new
column in the L1 table above, or a location-based rule—a marker declares a VARIANT of
the existing `article` kind, not a species of its own. Both variants above share
`article`'s own template directory; `templates/article (private)/` and
`templates/article (change-request)/` do not exist and are not planned.

## Three universal facts, ruled 2026-09-04

Measuring the seven Coal* repos against each other (internal record) found three facts true of **all seven** at once—a canon-level question, not seven separate per-repo fixes.

1. **`concurrency:` groups.** Measured zero of seven repos carrying a `concurrency:` block before this ruling—the canon was silent, not the repos drifting. **Now ruled** in [SKILL-REPO-PATTERN.md](./SKILL-REPO-PATTERN.md) (see "Workflow permissions, dangerous patterns, and branch protection") and applied to every workflow under [`templates/`](./templates/). Re-derive any live-repo gap with `node scripts/skeleton-check.mjs`—a repo's own adoption pass is that repo's, not this repo's.
2. **No doctor/repair verb.** Six of seven repos confirmed absent (the seventh unmeasured this pass). This canon already treats a doctor/repair verb as a recommended practice rather than a requirement—the measurement confirms that calibration was already right, not a gap to close. A future doctor verb is a per-repo quality improvement, never a canon requirement.
3. **Shared release-gate coverage.** The factory's shared release gate covers 3 of the 7 Coal* repos (CoalMine, CoalTipple, CoalBoard)—measured 2026-09-04 (internal record). The remaining four (CoalLedger, CoalWash, CoalHearth, CoalFace) release without it today. This is a fact about the shared release tooling, not a per-repo gap—widening its coverage is a tooling change, noted here rather than fixed here.

## Tag protection

A repo whose release mechanism publishes on a tag push to a public package registry or index—the shape `templates/overlay-llm-deploy/`'s PyPI publish workflow ships—needs a GitHub tag-protection ruleset restricting who may create or push a tag matching that release pattern (for example `v*`, or a project-specific prefix). Without one, anyone with push access can trigger a real publish by pushing an unintended tag, and a cancelled or duplicated publish to a package index is not always retryable. This canon states the requirement; applying the ruleset to a live repo's GitHub settings is a separate, per-repo action—no template file can carry a repository setting.

## Repository rulesets

Every PUBLIC repo carries two rulesets with an EMPTY bypass list (owner ruling 2026-09-24): `main-guard`, a branch ruleset on `~DEFAULT_BRANCH` with `deletion` + `non_fast_forward`, and `tag-immutable`, a tag ruleset on `refs/tags/**` with `update` + `deletion` + `non_fast_forward`. A published tag is therefore never moved or deleted, and the default branch is never deleted or force-pushed, by anyone holding a token. Creating a tag and pushing to the default branch stay free. This is stricter than the tag-protection requirement above, which restricts who may CREATE a release tag; that requirement still stands for a repo that publishes to a package registry on a tag push. The exact rules, the empty bypass list and the leftover deletion live in `templates/repo-settings.<kind>.json`, and `node scripts/skeleton-check.mjs --settings` diffs a live repo against them.

Every PRIVATE repo, of any kind, is covered by ONE organization ruleset in place of the public pair, `private-main-guard` (id 27358894, created 2026-11-16 when the org moved to GitHub Team): `deletion` + `non_fast_forward` on `~DEFAULT_BRANCH`, targeting repositories by the system property `visibility` = `private`, so a repository made private is covered the day it is, whatever its `repo-kind`, and `new-repo.mjs --apply-settings` writes nothing per repo for it. Its bypass list is EMPTY, the same shape as the public repos' (main's ruling 2026-11-16): every seat pushes as the owner, so a standing bypass for his role would let the guard stop nothing of ours. The recovery is the owner, or a seat on his word, disabling the ruleset for the one operation and enabling it again, never a standing bypass. It requires no pull request, no code-owner review, no required reviewers and no status check: the org has one member, who could not approve his own pull request, and a private repo's CI stops when the month's included Actions allowance (dollars, not minutes) is spent, so a required check would freeze every room. **Code owners and required reviewers are available on Team and are not used while the org has one member**; a second member turns them on by an edit to this paragraph and to the organization ruleset. No tag ruleset is set on the private repos. Two more organization rulesets stand on private repos and guard the repositories themselves, not a branch: `org-repo-guard` and `private-stays-private` ([Repository policies](#repository-policies), below). Read again at the API on 2026-11-29 through `ChotUnitDatum`, one of the private repositories the read token reaches: the organization plan is `team`, the three rulesets (`private-main-guard` 27358894, `org-repo-guard` 27360999, `private-stays-private` 27361161) are all listed as active with source Organization, and the rules in force on its `main` are `deletion` and `non_fast_forward` (from the first) and `repository_delete`, `repository_transfer` and `repository_visibility` (from the other two). The organization's own ruleset list answers 403 to the read token, so their bypass lists and conditions are not re-read here.

**A private article** (the `article (private)` variant, [above](#a-private-unpublished-instance-of-article); ChotUnitDatum today) carries that organization ruleset and nothing of its own: the article canon's `main-guard` is read as already held by it (the tools read inherited rulesets, so `node scripts/new-repo.mjs --apply-settings article --repo <owner>/<name> --dry-run --only rulesets` reads `main-guard` as IN-SYNC), and `tag-immutable` is the public article's, so `--apply-settings` skips it on a private repo and reports it N/A. `node scripts/skeleton-check.mjs --settings` makes no settings judgment for the variant (it has no `repo-settings.article (private).json`). Both were read 2026-11-16 and are tested (`scripts/new-repo.test.mjs`).

The network stands only on a paid plan. GitHub's page for organization rulesets reads "For customers on GitHub Team or GitHub Enterprise plans you can create rulesets in your organization" ([Creating rulesets for repositories in your organization](https://docs.github.com/en/organizations/managing-organization-settings/creating-rulesets-for-repositories-in-your-organization), read 2026-11-16), and filter targeting over system properties such as `visibility` came to Team and Enterprise in 2025 ([GitHub changelog, filter-based ruleset targeting](https://github.blog/changelog/2025-06-23-filter-based-ruleset-targeting/), read 2026-11-16). On Free a private repo could not be given a ruleset (a repository ruleset answered 403 on 2026-09-03). What a downgrade does to this one is unverified: GitHub's docs, read 2026-11-16, say the organization "will lose access to any functionality that is not included in the new plan" ([Downgrading your account's plan](https://docs.github.com/en/billing/how-tos/manage-plan-and-licenses/downgrade-plan)) and list "Protected branches in private repositories" among what moves out of reach from Team to Free ([FAQ about changes to GitHub's plans](https://docs.github.com/en/get-started/learning-about-github/faq-about-changes-to-githubs-plans)); neither says whether an organization ruleset is kept configured or deleted. Read it back with `GET /orgs/TheColliery/rulesets/27358894`, and what it covers with `GET /repos/TheColliery/<repo>/rules/branches/<default branch>`.

### Repository policies

Two more organization rulesets guard the repositories themselves, not a branch. Each is an organization ruleset with `target: repository`, **active, with an EMPTY bypass list**, set on 2026-11-16 on the owner's order and read back the same day:

| Policy (ruleset id) | Targets | Rule | What it guards |
|---|---|---|---|
| `org-repo-guard` (27360999) | every repository, present and future (`~ALL`) | `repository_delete` + `repository_transfer` | A repository cannot be deleted or transferred to another owner while the ruleset is active. |
| `private-stays-private` (27361161) | repositories whose system property `visibility` = `private` (8 on 2026-11-16) | `repository_visibility`, only `private` allowed | A private repository cannot be made public or internal. |

What a new repository meets: a new PUBLIC repo meets `org-repo-guard` from the day it is created, so a repo made by mistake is deleted only after the owner disables it; `private-stays-private` does not apply to it, because its target is private repositories only. A new PRIVATE repo meets both, and so publishing a private room needs `private-stays-private` disabled for that one change. Two policies of the same GitHub screen are NOT set, on purpose: restricting repository creation (it would block the owner's own new repositories) and restricting repository names.

**The recovery** is the same as for `private-main-guard`: the owner, or a seat on his word, disables the one ruleset for the one operation (a deletion, a transfer, making a repository public) and enables it again; there is no standing bypass. **The route:** `GET` and `PUT /orgs/TheColliery/rulesets/{id}` with the write token (`GITHUB_TOKEN`); the read token answers 403 at organization level, though `GET /repos/TheColliery/<repo>/rulesets` with it lists the policies that apply to that repo. GitHub's REST page for organization rulesets, read 2026-11-16, lists `repository` among the values of a ruleset's `target` ("branch", "tag", "push", "repository") and documents no repository rule types, and the page for creating organization rulesets mentions only preventing renames. So what each rule guards is taken from the rule names the API returns, not from a page: re-read before relying on it. Like `private-main-guard`, these are organization rulesets, so they need GitHub Team and what a downgrade does to them is unverified (above).

**What the tools know:** neither `new-repo.mjs --apply-settings` nor `skeleton-check.mjs --settings` is told about these two, on purpose. They are organization-level, with no per-repository state to apply or diff, and the read token that `--settings` runs on cannot read them. Both tools still read every repo they apply to (read 2026-11-16, `--dry-run` and a read-only `--settings` run on CoalMine and ChotUnitDatum): the repository-target rulesets are listed among a repo's rulesets and skipped, because a spec is matched only against rulesets of its own target.

### What GitHub Team gives and what the house relies on

The org is on GitHub Team since 2026-11-16 (one seat). The owner's order is to rely on every feature of the plan that fits the house. One row per feature of the plans page's Team list, with the house's use of it. Source for the left column: [GitHub's plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans#github-team), read 2026-11-16 (the page shows no date); the scheduled-reminders sentence is from [Managing scheduled reminders for your team](https://docs.github.com/en/organizations/organizing-members-into-teams/managing-scheduled-reminders-for-your-team), read the same day.

| Team feature (the plans page's words) | The house |
|---|---|
| "$18 USD of included compute usage per month for eligible GitHub Actions and cloud sandbox usage" | Used; re-measured at the 2026-12-01 reset (UMB4-034). |
| "2 GB GitHub Packages storage" | Not used: the house publishes no packages. |
| "GitHub Support via email" | Used for a question GitHub's pages do not answer (the first: what a downgrade does to organization rulesets and repository policies). A seat drafts it; the owner sends it. |
| "The option to purchase GitHub Advanced Security products": Code Security and Secret Protection | Not bought. A 30-day trial is a ticket for 2026-12-01. Until then no private repo carries secret scanning or code scanning. |
| "The option to purchase GitHub Code Quality" | Not bought: CoalMine covers code health. Re-read beside the Advanced Security trial. |
| Required, multiple and team pull request reviewers; code owners | Named in this canon, switched on when a second member joins (above). |
| Protected branches | Covered by the rulesets above. |
| Scheduled reminders | Not used. The reminders page says they "send a message to your team in Slack"; the house does not use Slack for GitHub. |
| GitHub Pages and wikis in private repositories | Not used. The page says "To publish a GitHub Pages site privately, you need to have an organization account" and "your organization must use GitHub Enterprise Cloud", so on Team a Pages site from a private repo is published publicly (the house's reading of those two sentences). Docs live in the repos, GitBook and Cloudflare. |
| Security overview | Used: the owner's one-screen view of every repo's alerts, beside the seats' `alert-sweep.mjs`. |
| Repository insights graphs in private repositories | Available; no routine use. |
| "The option to enable or disable GitHub Codespaces" for the organization's private repositories | Read 2026-11-16: `GET /orgs/TheColliery/codespaces/access` answers `visibility: all_members` (enabled for every member; the org has one), no codespace exists, and the Codespaces budget is $0 with stop. Left as found; changing it is the owner's. |

## A declared absence has a home

The docs spine in the table above is a floor, not a mandate frozen at day one—a young repo may legitimately not yet carry every spine document it lists. The repo's own README Status line is where that is stated (for example, "CONTRIBUTING: not until v1"). A comparison against this canon treats a spine document named absent there as N/A-with-reason, never as drift—the declaration is what turns a gap into a decision.

## A private-working repo's own surfaces are its own

The `private-working` row above states a floor, not a ceiling. A private-working repo may carry additional surfaces this canon does not name—a bespoke evidence tier, a project-specific queue file, a custom verification gate, design artefacts—and those are that room's own choice. Absence from this table is not drift; this canon names only what every `private-working` repo shares, never everything a given one may add on top.

## A kind signal for `private-working`, the same marker discipline as the article variants

`private-working`'s own classification signature is the workflow file its floor already
requires (`.github/workflows/gate.yml`, present without a `ci.yml`)—but that signature
is only visible once a repo has actually adopted the workflow. A repo that is genuinely
private-working in every other respect, but has not yet wired `gate.yml`, reads
UNCLASSIFIED with no way to say which kind it is—the same shape the two article
variants above already closed, applied here to the third kind.

This declares with a repo-root marker, `.private-working`—an empty sentinel,
checked before the structural `gate.yml` signature since it is the more specific,
deliberate claim. A repo that has already adopted `gate.yml` needs no marker at all;
the structural signature keeps working unchanged.

**Why a marker, not a rule inferred from the repo being private:** visibility (a
GitHub access-control setting) and KIND (a structural shape this canon defines) are
genuinely orthogonal properties. A private repo is not intrinsically `private-working`
— it may be a `published-code` room still in its private, pre-launch phase, the way
many repositories start private and go public later. A rule that classified by
visibility alone would misclassify that repo the moment it gained a GitHub remote,
before its own CI workflows ever landed. The marker never has this failure mode: it
states intent directly, the same reasoning the two article-variant markers above
already use. A visibility-based rule would also need a live REST read (or a local
hint that does not exist) to know a repo's visibility at all—a marker keeps
classification a pure, offline, filesystem-only operation, exactly as it is for
every other kind.

## What this file does not cover

- The 5 Standard Systems and every skill-repo-specific mechanism—[SKILL-REPO-PATTERN.md](./SKILL-REPO-PATTERN.md) (L2).
- Release-body shape and the publish chain—[RELEASE-PATTERN.md](./RELEASE-PATTERN.md).
- Doc writing pattern (headings, spine, data-verbatim)—[DOC-PATTERN.md](./DOC-PATTERN.md).

<!-- coalmine: verified 2026-09-04 · exemplar: a cross-repo measurement across the seven Coal* repos (internal record), re-verified against each repo's own templates/workflows at write time · revalidate 90d -->
