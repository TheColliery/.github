# overlay-npm-dependabot

Applied on top of `templates/private-working/` (or any kind whose skeleton ships no
`.github/dependabot.yml`) for a repo that holds an npm manifest: the canon's `dependabot.yml`
row (`SERIES-CANON.md`) makes the file a MUST once a `package.json` stands anywhere in the
repo, and the base skeleton stays without it, since a repo with no manifest has nothing for
Dependabot to update.

## What it carries

- **`.github/dependabot.yml`**: one `npm` entry in the house slot (weekly, Thursday 11:30,
  Asia/Bangkok), the published-code file's `cooldown` (7 days), one grouped pull request per
  entry, and `assignees`. No `github-actions` entry (a private repo's action pins are not
  this overlay's job) and no auto-merge workflow: a private repo ships none, so every bump
  waits for a human.

## How a repo reaches it

- **A new repo:** `node scripts/new-repo.mjs private-working --overlay npm-dependabot
  --directory /<folder> --name <repo> <target-dir>`. The directory is the folder that holds
  the `package.json`, as a Dependabot path from the repository root (`/` for the root, the
  default). It must start with `/`, hold no `..`, no double quote, no backslash and no
  placeholder braces, because it stands inside double quotes in a YAML file.
- **An existing repo** (the script never writes into a non-empty folder): copy
  `.github/dependabot.yml` from this overlay and write the folder over the directory
  placeholder by hand; for a second folder that holds a manifest, repeat the whole entry
  with its own directory. `node scripts/skeleton-check.mjs` reads the file as present once it
  names an `npm` entry (its `[dependabot]` line); it does not read whether the directory
  reaches every folder.

## NOT included

- The `github-actions` entry for a private repo (waiting on a read of what its pull requests cost).
- Counting the `[dependabot]` line into the exit code of `skeleton-check.mjs` (it is report-only today).
