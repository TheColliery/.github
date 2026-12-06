# overlay-npm-dependabot

Applied on top of `templates/private-working/` (or any kind whose skeleton ships no
`.github/dependabot.yml`) for a repo that holds an npm manifest: the canon's `dependabot.yml`
row (`SERIES-CANON.md`) makes the file a MUST once a `package.json` stands anywhere in the
repo, and the base skeleton stays without it, since a repo with no manifest has nothing for
Dependabot to update.

## What it carries

- **`.github/dependabot.yml`**: one `npm` entry in the house slot (weekly, Thursday 11:30,
  Asia/Bangkok), the published-code file's `cooldown` (7 days), one grouped pull request per
  entry for its version updates (a security update is not in the group and not in the weekly
  slot: where Dependabot security updates are enabled for the repository, Dependabot tries to
  open a pull request for an alert raised on a vulnerable dependency), and `assignees`. No
  `github-actions` entry (a private repo's action pins are not this overlay's job) and no
  auto-merge workflow: a private repo ships none, so every bump waits for a human. It sets no
  `commit-message` prefix (the published-code file sets `prefix: ci`), so Dependabot's own
  default title applies.

## How a repo reaches it

- **A new repo:** `node scripts/new-repo.mjs private-working --overlay npm-dependabot
  --directory /<folder> --name <repo> <target-dir>`. The directory is the folder that holds
  the `package.json`, as a Dependabot path from the repository root (`/` for the root, the
  default). It must start with `/`, hold no `..` and no empty segment (`//`, a trailing `/`),
  no double quote, no backslash and no placeholder braces, and only characters the YAML
  reader allows (U+0020 to U+007E, U+00A0 to U+D7FF except U+2028 and U+2029, U+E000 to U+FFFD, and the astral planes), because it
  stands inside double quotes in a YAML file. In Git Bash an argument that starts with `/` is
  rewritten into a Windows path: set `MSYS_NO_PATHCONV=1` for the command, and give the target as a relative or `C:/` path (the variable stops the rewrite of the target too, so a `/c/...` target
  would land under `\c\...` on the current drive). A flag the script does not read (`--dir`, `--directory=/x`, `--__proto__`) and a third positional word (a one-dash `-directory /x`) are refused, never read as absent.
- **An existing repo** (the script never writes into a non-empty folder): copy
  `.github/dependabot.yml` from this overlay and write the folder over the directory
  placeholder by hand, only where the repo has no `.github/dependabot.yml`; where the file
  exists, add the npm entry to its `updates` list instead, and never overwrite it (a copy
  over it removes the entries it holds). For a second folder that holds a manifest, repeat the
  whole entry with its own directory. `node scripts/skeleton-check.mjs` reads the file as
  present once it names an `npm` entry (its `[dependabot]` line); it does not read whether the
  directory reaches every folder.

## NOT included

- The `github-actions` entry for a private repo (waiting on a read of what its pull requests cost).
- Counting the `[dependabot]` line into the exit code of `skeleton-check.mjs` (it is report-only today).
