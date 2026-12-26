---
description: {{TOOL}} self-update—check for a newer version and offer to apply it, or set how updates are handled
---

The **agent** checks (online); the **hook** only schedules (it never networks). With no network, say so, name the
update command below for later, and skip step 2; step 3 needs no network. Never assume a version.

1. **Check.** Read the newest published version from the repository's GitHub releases page or API. If only git is at hand, change to your home folder first and, only if that worked, run `git --git-dir=/dev/null ls-remote --refs --tags --sort=-v:refname https://github.com/TheColliery/{{TOOL}}.git` there, in the same shell call. Never run it from the folder of the project you are working in, even where that is your home folder.
   Compare the newest `vX.Y.Z` with the `version` in the installed plugin's own `.claude-plugin/plugin.json` (the plugin's folder, never the project's).
2. **Offer (consent-gated, the only token spend).** Newer available: OFFER `claude plugin update {{TOOL}}@{{TOOL}}`
   (the plugin id, in lower case), then a restart; on a file-copy install, offer to copy the updated files again.
   Already current: say so in one line.
3. **Cadence.** {{PLACEHOLDER}}—where this tool keeps `updateMode` (`ask` | `auto` | `remind` | `off`) and
   `updateCheckDays`, and which file a user edits. A project value may only quieten a global one.

This never applies an update by itself: it offers, the user runs it.
