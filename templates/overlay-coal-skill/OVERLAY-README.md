# overlay-coal-skill

Applied on top of `templates/published-code/` by `new-repo.mjs --overlay coal-skill` for a
Coal* skill repo—the 5 Standard Systems' shipping mechanics.

## CONTRIBUTING gate commands

`templates/published-code/CONTRIBUTING.md` leaves `{{GATE_COMMANDS}}` for the repo's own gate
commands, because the generic scaffold also serves repos that are not Coal skills. For a Coal
skill, paste this block in its place:

```bash
node scripts/build-plugin.mjs   # re-sync the plugin distribution from source
node scripts/verify.mjs         # validates config schemas, dist-sync, and repo consistency
node scripts/test.mjs           # runs the zero-dependency test runner (node --test)
```

## CONTRIBUTING development rules

`templates/published-code/CONTRIBUTING.md` leaves `{{DEVELOPMENT_RULES}}` at the top of its
"Development Rules" list for the same reason: the three bullets below are about a plugin
distribution and a hook layer, which a generic published-code repo does not have. For a Coal
skill, paste them in its place (`{{SSOT_FILE}}` and `{{SSOT_CONTENT}}` name the file the
generated copies are built from, and what it holds):

- **{{SSOT_FILE}} is the Single Source of Truth** for {{SSOT_CONTENT}}—edit there, then rebuild `plugin/`. Do not hand-edit the generated distribution.
- **Synchronize `plugin/`:** rebuild the distribution after modifying source, hooks, or the manifest.
- **Keep hooks Phoenix-pure:** zero dependencies, fail-silent (wrap in try/catch, never exit non-zero), 100% local—hooks ship a hermetic spawn test.

## Adopt it as one set

A room carries exactly one release workflow, `claude-ai-zips.yml` or `create-release.yml`, and adopts it as ONE set: the workflow, every script it runs, every file those import, and the test beside each, all byte-equal by blob id. Two blobs alone broke a room's tag-push run: the workflow ran a `release-notes.mjs` the room had not updated.

```bash
node scripts/overlay-set.mjs claude-ai-zips.yml   # the set for that workflow, one "<blob id>  <path>" line per file
git hash-object scripts/release-notes.mjs         # a room's copy, to compare with the blob id above
node scripts/skeleton-check.mjs                   # every live room, file by file: identical, DIFFERS (both blob ids) or ABSENT
```

The set is derived from the workflow, so the list cannot rot. The files it names as `room-owned` (`scripts/verify.mjs`, `scripts/lib/desc-cap.mjs`, `scripts/lib/claude-ai-trim.mjs`) are written by the room and checked for presence only. Both workflows also check, right after the derive step, that `release-title.txt`, `release-body.md`, `release-prerelease.txt` and `release-latest.txt` exist, and stop with a message that names the stale `release-notes.mjs` before any `gh release` call.

## Included this pass

- `.github/workflows/claude-ai-zips.yml` + `scripts/build-claude-ai-zips.mjs`—the
  claude.ai ZIP-packaging pair, reconciled from the three live copies (CoalMine ·
  CoalFace · CoalLedger). **CoalMine is the canonical source**
  (explicitly the flock exemplar in its own `MEMORY.md`; its own
  `claude-ai-zips.yml` was the most recently touched of the three, `2026-08-22`).
  CoalFace's fork's two real improvements are now **merged in** (letter (B),
  2026-09-03, citing CoalFace commit `6f1f3458009c039de44fa2c3fcd548222b0ebc2b`): the
  ref-type + stability check is one env-driven step instead of a job-level `if:` plus a
  separate step, and the step's own `name:` carries the full provenance rationale
  inline (double-quoted, so GitHub's YAML parser does not truncate it at the first
  unescaped `#`—the exact defect CoalFace's own review found and fixed in this
  same file).
  2026-10-02: the Zip step zips each staged skill FOLDER from its parent (the archive holds
  `<name>/SKILL.md`; claude.ai does not recognize a `SKILL.md` at the archive root), and a following step
  lists every archive with `unzip -Z1` and fails the run when one does not, before any Release or asset is
  written. Each staged folder also carries the repository root's `LICENSE` and `NOTICE`: the staging script refuses
  to run where the root lacks one, and the same step asks every archive for both by name. The description trim to 200 stays until one real upload at the vendor's stated 1,024 is on record.
- `.github/workflows/create-release.yml`—the bare tag-push Release creator for a room
  that ships **no** claude.ai ZIPs. A room carries exactly one of this file and
  `claude-ai-zips.yml`, never both. It runs the same derive, create and re-read steps from
  the same three scripts (`scripts/release-notes.mjs`, `scripts/verify-release-shape.mjs`,
  `scripts/lib/release-shape.mjs`), copied byte-identical with their tests; nothing else of
  this overlay is required for it. Both workflows post a Release only for an annotated tag, and a room whose registry publishes only from a signed tag sets the repository variable `RELEASE_REQUIRE_SIGNED_TAG` to `true` (default off; RELEASE-PATTERN.md, "Which tags get a Release"). Both workflows also run by `workflow_dispatch` from the default branch, with a `tag` input, to post the Release for a tag that already exists, and with `launch_form` for a repo's one launch-form Release, which a newer pre-release tag re-points while no stable Release exists (an edit of a published Release that Immutable Releases closes, so the launch form is re-decided before Immutable Releases is switched on) (RELEASE-PATTERN.md, "The posting path for a tag that already exists"); both workflows create the Release as a draft and publish it last (`claude-ai-zips.yml` after its assets are attached, `create-release.yml` after the byte re-read). Both workflows pass `--latest=false` for a tag older than
  the current Latest, and the derive step checks that the released CHANGELOG entry is
  followed by the previous stable tag's heading.
- `build-claude-ai-zips.mjs` imports `./lib/desc-cap.mjs` and `./lib/claude-ai-trim.mjs`
  at run time—**those two library files are NOT copied here.** They are general
  cross-platform description-capping utilities (part of the config-schema tooling,
  not zip-specific)—copy them from a live room (e.g. `CoalMine/scripts/lib/`) when
  scaffolding a new repo, or build them fresh per the same contract: `desc-cap.mjs`
  exports `frontmatterField(text, key)`; `claude-ai-trim.mjs` exports
  `trimDescription(str, cap)` + `CLAUDE_AI_DESC_CAP` (200).
- **The `config` mechanism (5 Standard Systems #1), 2026-09-03 —
  sourced from CoalMine's live exemplar, genericized:**
  - `scripts/lib/config-schema.mjs`—the single source-of-truth key table
    (`CONFIG_SCHEMA` + `validateValue`), shape copied verbatim from
    `CoalMine/scripts/lib/config-schema.mjs`. **The key list itself is a
    `{{PLACEHOLDER}}`—every real room's keys are genuinely bespoke; fill it in,
    never ship the empty array.**
  - `scripts/configure.mjs`—the `.{{TOOL}}.json` CLI configurator, simplified from
    `CoalMine/scripts/configure.mjs`. Keeps the two-tier cascade (global
    `~/.claude/.{{TOOL}}.json`, project `<gitroot>/.{{TOOL}}.json`, project wins per
    key)—CoalMine's own three-agent-dir walk (`.claude`/`.agents`/`.gemini` +
    legacy root dotfile) is that room's own namespace-campaign migration history
    (`TheColliery/MEMORY.md`'s 2026-08-08 entry), not a day-one requirement; port
    `CoalMine/scripts/lib/config-paths.mjs` later if a room needs multi-agent-dir
    discovery.
  - `scripts/lib/repo-fs.mjs`—the config's file routes for `configure.mjs`,
    ported from `CoalFace/scripts/lib/repo-fs.mjs`: the write goes through a temp
    file and a rename, so a link at the global config is replaced, never written through,
    and a kill mid-write leaves the old config whole. `configure.test.mjs` runs a copy
    of `configure.mjs` against a one-key stub schema to prove it. It refuses, writing
    nothing, a project config that is a link, a config it cannot read and one that is read-only, or whose
    owner an ACL denies write on Windows: only a
    missing file starts a new config. A malformed config is backed up to `.bak` and
    rebuilt, exit 1; a `.bak` that holds anything else is never replaced, and the run is
    refused. The config is read again right before each write, and one that another
    program changed meanwhile is refused too; a change made between that read and the
    write that follows it at once is not seen. Every argument is judged
    first, so a wrong one writes nothing. A HARD kill (the process ended between making
    the temp file and renaming it) leaves `.{{TOOL}}.json.tmp-<pid>` beside the config;
    the old config is intact, and a later run is not blocked (its temp has its own
    process id), so the leftover stays until it is deleted by hand. Nothing sweeps it on
    its own, because the script cannot tell a dead run's temp from a live one's.
  - `scripts/lib/project-root.cjs`—the flock's one walk to the project root, the same bytes
    as the rooms' (`CoalMine/scripts/lib/project-root.js`, where its own tests live): a
    `.git` above the start folder counts inside the home folder, or where the runner owns
    it; on Windows only inside the home folder, because Node reports no owner there. It is
    `.cjs` so that it loads whatever `type` a `package.json` names. A home folder that is not an absolute path is no home, so `--global` is refused.
  - `scripts/lib/read-text.cjs`—the flock's one text decoder, taken as bytes from
    `CoalHearth`: bytes in, `{ text, why }` out, and a refusal is a value the caller must
    handle. `configure.mjs` reads the config through it and refuses, writing nothing,
    a file that is not UTF-8 text. It is `.cjs` so that one file serves both the hooks
    (`require`) and the scripts (`import`): a room whose shipped hooks read text copies
    the same blob into the folder it ships and points its scripts at that copy.
    `read-text-forms.mjs` is the table of forms each room runs over its own readers.
  - `scripts/lib/config-keys.mjs`—the documentation-vs-schema drift gate
    (`checkConfigKeys` + `checkConfigReadPath`), wired into `verify.mjs`. Mechanism
    copied verbatim from `CoalMine/scripts/lib/config-keys.mjs`;
    CoalMine's own measured false-positive counts and its own `PENDING_KEYS`/
    `NOT_CONFIG`/`BLIND_KEYS` entries are **not** ported—those are that room's own
    measurements against its own surfaces. Re-measure this tool's own false-positive
    rate before trusting the KEY_SHAPE regex as-is; fill the three declaration
    objects with this tool's own keys (every room hits `BLIND_KEYS` at least once,
    since the umbrella's 5 Standard Systems #2 mandates a `language` key that fails
    the camelCase shape rule by construction).
  - `commands/stats.md`—the `/stats` measurement command (5 Standard Systems #5),
    genericized from `CoalMine/commands/stats.md`. `{{unit}}`/`{{PLACEHOLDER}}` mark
    the per-tool natural metric (savings/findings/fidelity per the umbrella's own
    metric taxonomy)—fill in before shipping.
  - `commands/update.md`—the `/update` self-update command (5 Standard Systems #3). A room
    copies its opening from "With no network" on, and the sentence of its step 1, letter for
    letter, with its own repository name, and keeps its own text for the rest: where its
    config lives, what its modes do.
  - **The line a hook prints when an update check is due** has its one place here. A room's
    hook prints the line of its mode letter for letter, with its own plugin id in lower case;
    a hook that does not read the mode prints the first. The line sends the agent to the
    command and tells no check of its own, so the two never say two things. A room whose
    `ask` only asks how updates are to be handled keeps that question.

    ```text
    [self-update due] Offer the update check; on a yes, do steps 1 and 2 of the /{{TOOL}}:update command (`commands/update.md` in the plugin's folder) as they are written there, and check in no other way. With no network, or no answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy), without asking for it now. The hook only scheduled this.
    [self-update due] Standing consent for the check (updateMode auto): do now steps 1 and 2 of the /{{TOOL}}:update command (`commands/update.md` in the plugin's folder) as they are written there, and check in no other way. With no network, or no answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy), without asking for it now. The hook only scheduled this.
    [self-update due] Reminder only (updateMode remind): tell the user in one line that an update check is due and that /{{TOOL}}:update runs it. Do not check and do not ask.
    ```

These five pieces are real, working code (not prose stubs)—but every one carries a
`{{PLACEHOLDER}}`/`{{TOOL}}` that must be filled with the new room's own real keys
before it ships. Do not ship any of them with the placeholder still in.
