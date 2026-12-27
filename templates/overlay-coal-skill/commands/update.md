---
description: {{TOOL}} self-update—check for a newer version and offer to apply it, or set how updates are handled
---

The **agent** checks (online); the **hook** only schedules (it never networks). With no network, or no
answer from step 1, say so and name the update of step 2 for later (the command, or on a file-copy install the copy),
without asking for it now; step 3 needs no network. Never assume git, a network or a version.

1. **Check.** Read the newest published version from the repository's GitHub releases page or API. If only git is at hand, change to your home folder first (in cmd with `cd /d "%USERPROFILE%"`) and, only if that worked, run `git --git-dir=/dev/null ls-remote --refs --tags --sort=-v:refname https://github.com/TheColliery/{{TOOL}}.git` there, in the same shell call; in PowerShell or cmd on Windows, run the same line with `--git-dir=NUL` instead. Never run it from the folder of the project you are working in; where that is your home folder, do not ask git: step 1 has no answer.
   Compare the newest `vX.Y.Z` with the `version` in the installed plugin's own `.claude-plugin/plugin.json` (the plugin's folder, never the project's).
2. **Offer (consent-gated, the only token spend).** Newer available: OFFER `claude plugin update {{TOOL}}@{{TOOL}}`
   (the plugin id, in lower case), then a restart; on a file-copy install, offer to copy the updated files again.
   Already current: say so in one line.
3. **Cadence.** {{PLACEHOLDER}}—where this tool keeps `updateMode` (`ask` | `auto` | `remind` | `off`) and
   `updateCheckDays`, and which file a user edits. A project value may only quieten a global one.

This never applies an update by itself: it offers, the user runs it.
