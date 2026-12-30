# Verifying {{REPO_NAME}}

{{REPO_NAME}} is verified under the same framework as its TheColliery siblings — Phoenix-13 hooks, reproducible builds, and event-driven independent scans. {{THREAT_MODEL_SUMMARY}}

## Reporting a Vulnerability

Report a security issue in this repo through GitHub's private vulnerability reporting — [Security → Report a vulnerability](https://github.com/{{ORG}}/{{REPO_NAME}}/security/advisories/new) — never a public issue; enabled and verified live at press. In scope: {{IN_SCOPE_SUMMARY}}. This is a one-person-maintained project: expect the report to be read and acknowledged, triaged against the scope above, and disclosed once a fix ships: every fixed vulnerability is named under Security in the changelog, and one that breaks a security promise the project makes is also published as a GitHub security advisory, unless its impact is limited or it reaches a niche configuration only. Published advisories are listed on the [Security Advisories](https://github.com/{{ORG}}/{{REPO_NAME}}/security/advisories) tab; this file does not repeat them. We acknowledge a report within 5 days, send an assessment within 10 days, and disclose publicly once the fix ships, or at 90 days at most. During an absence announced on the maintainer's GitHub profile, the 5 days count from the first day back. A vulnerability still unfixed at 90 days is disclosed in the same places and by the same rule as a fixed one, and the entry says that no fix exists yet. A public GitHub issue remains the right channel for an ordinary, non-security bug.

<!-- A fix whose advisory is still a draft: its write-up goes under one heading, "## Fixed Security Issues", right after this section, and stays only until its advisory is published; delete it in the commit that follows. A fix that is not a vulnerability gets no write-up here, only its CHANGELOG line; a vulnerability with no advisory (it stopped at the second gate: no security promise broken, a limited impact, or a niche configuration only) gets none either, and its Security entry in the CHANGELOG is its disclosure. -->

## What counts as a vulnerability

The shipped code is in scope: what this project installs and runs for a user, including anything it reads from a repository or file the user did not write. This repository's own tooling (its CI workflows, its release and build scripts, and its test harness, as a maintainer runs them on the maintainer's checkout) is welcome to report on, and a flaw in it is fixed as hardening. Either part earns a published advisory only when an outsider can reach the flaw, through input they control (a repository they clone, a file they send, a pull request from a fork, a network response) or from another user's account. A flaw that only the maintainer or the user feeds does not get one. A vulnerability an outsider can reach is always named under Security in the changelog; it gets an advisory as well when it breaks a security promise the project states or plainly implies, its impact is not limited, and it reaches more than a niche configuration. A flaw whose reach is unclear counts as reachable until the maintainers have decided.

## Commit & Tag Signatures

Release tags are SSH-signed (`gpg.format=ssh`) with the key below, and a release tag is what to check before you trust a release:

```bash
echo "* ssh-ed25519 {{SSH_PUBLIC_KEY}}" > {{REPO_NAME}}_signers
git config gpg.ssh.allowedSignersFile ./{{REPO_NAME}}_signers
git tag -v "$(git describe --tags --abbrev=0)"
```

It passes only when the line reads `Good "git" signature for *` and nothing after it says `No principal matched`: git prints `Good "git" signature` for a tag that any other key signed, too. A pass covers the tag, the commit it names and every file in that commit, and not what came after it: check that tag out (`git checkout --detach refs/tags/<tag>`) before you use the files, because a fresh clone stands on the newest commit. It does not cover a file attached to the release, such as a ZIP, which is built from that commit afterwards. A single commit needs no check of its own, and many do not verify with this key: a commit merged on GitHub carries GitHub's own signature, which shows that GitHub made the commit and that nobody has changed it since, and does not show that the maintainer looked at it.

When the signing key changes, the older key stays listed here beside the new one, as a second `echo` line that ends in `>> {{REPO_NAME}}_signers`: a tag signed before the change verifies only against the key that signed it. A key that was replaced because somebody else may hold it is taken out instead, and this section says from which date. The check above then refuses every tag that key signed; go by it and not by GitHub's badge, which may still read Verified.

## Dist Integrity

`plugin/` is generated, never hand-edited. `node scripts/build-plugin.mjs` reproduces it from source; `node scripts/verify.mjs` byte-checks dist-sync in BOTH directions (stale file and source-less orphan both fail) plus manifests, factory-config-vs-schema, and version pins; `node scripts/test.mjs` runs the zero-dependency suite with an explicit file list. Zero dependencies — no lockfile, nothing to `npm audit`.

<!-- version-transition: SkillSpector scan — the re-scan is meant to fire on one event (E2: this repo's own version bump, gated by a per-repo baseline diff), but that machinery is wired in no room yet, so today a re-scan is run by hand; a genuinely new attack surface is a second trigger, also by hand. (E1, a weekly new-SkillSpector-version watcher, was retired on the owner's word on 2026-09-26.) Fill {{SCANNER_TAG_RELATION}} with one of: upstream's tag `vX.Y.Z` (the commit is that tag's) · N commits after upstream's tag `vX.Y.Z` · N commits before upstream's first tag, `v2.5.0`. Record the version/score/date/commit here only after a real scan. A re-scan REPLACES the "Last scan" paragraph: this section holds one scan, never a list of earlier ones. Keep it lean, about 2,000 characters (the whole file about 12,000; a signal, not a cap: going over is stated with its reason in the commit body): the files scanned out of the total, the score, how many findings are real, and one line per finding class. The reasons go in the commit body of every commit that changes this entry, not here: one per finding, or one per class with every finding's file and line listed under it. -->
## Independent Scanning — NVIDIA SkillSpector

Last scan: {{REPO_NAME}} **{{SCANNED_VERSION}}** dist (`plugin/`), on **{{SCAN_DATE}}**, with [NVIDIA SkillSpector](https://github.com/NVIDIA/skillspector) **{{SCANNER_VERSION}}** (self-reported version string; scan pinned to commit `{{SCANNER_COMMIT}}`, {{SCANNER_TAG_RELATION}}), static stage (`--no-llm`, the documented FP-prone baseline). {{SCAN_RESULT_SUMMARY}}

A re-scan is run when this repo's own version bump calls for it (the automatic baseline-diff trigger is planned and not yet wired) or on a genuinely new attack surface, not on every release — this pins the last version actually verified. Earlier scans are in this file's git history.

## Structural Safety

{{STRUCTURAL_SAFETY_BULLETS}}

Honest scope: these measures are the series' data-safety discipline — injection-safe, path-safe, snapshot-reversible deletes, scrubbed output, offline code, opt-in zero-transmission (where applicable). No formal verification, no crypto-at-rest, no "military-grade" claim.
