# Release mirror

A Cloudflare Worker that copies the org repositories' newest Releases from GitHub into an R2 bucket served on a forge hostname (owner ruling BB-30, "one link"; UMB-445). The bucket is the second host behind the stable download link; the switch between hosts stays with `scripts/domain-failover.mjs`.

## When it runs

- **When GitHub tells it.** The organization's webhook posts to the Worker's `workers.dev` address. One signed `release` event with the action `published`, of a repository in `config.mjs`, copies that repository. The copy goes on after the answer, for the 30 seconds Cloudflare allows. This run only adds what is not there yet: it deletes no file, and writes over none that stood here when it began. If a maker changes a file at GitHub in the seconds in which it is copied, the older one can stand here for up to two days.
- **Once a day,** over the whole list. It finishes what a run left, and finds a release whose delivery never came: GitHub does not send a failed delivery again by itself. It is also the only run that takes anything away ([below](#what-it-takes-away)).

The door (`hook.mjs`) answers with a bare status and starts nothing for anything else: 405 for another method, 413 for a body over 1 MiB, 401 for a signature that does not match, 400 for a signed body that is no JSON, 204 for a signed event it has no use for (GitHub's first `ping` too), 500 while the webhook secret is not set. The signature is compared in constant time over the raw bytes. No body, signature or secret goes into a log line, the record or a mail, and the platform's own record of each request, which would hold the headers, is switched off.

## What a run does

1. Lists the bucket.
2. For each repository, asks GitHub's REST API for its releases (`GET /repos/<org>/<repo>/releases`, ten rows, one request), and asks by its own name for each version that the bucket holds and the list does not name. A draft is none. So a version is found when it is one of the ten newest Releases by their day, or when the bucket holds it already; a higher version behind ten later ones is not found, and no mail says so. The answer names each asset with its size and SHA-256.
3. Chooses what is kept: the newest `keep` (2) stable versions, and for a repository without a stable one, its newest pre-release. Stable is what GitHub does not mark as a pre-release. Newest goes by version, in the order of precedence of Semantic Versioning 2.0.0 (its item 11), and never by the day of publication. A tag that is no such version ranks last.
4. Copies each asset of a kept version that is not there through the `BUCKET` binding to `<repo>/<tag>/<file>`. The asset is asked for at the API, which names the file's host; that host is asked without the key, and only when it is one of `githubusercontent.com`. Where GitHub names a SHA-256 for the file, R2 enforces it on write and it is recorded on the object. The length must be the one the server announced and the API names; it is compared before the write, so a copy that fails leaves the key as it was.
5. Writes the record of a version, `.mirror/<repo>/<tag>.json`, LAST. A half-copied version has none and is finished by the next run. A version without files gets none.
6. In the daily run only: compares what GitHub said with the notes of the days before, and deletes what may go.
7. Writes `.mirror/last-run.json` (counts, the first few problems, no address), sends the daily mail if there is something to tell, and settles the failure streak (below).

The run stops at 45 external requests (the Free plan allows 50 per invocation); what is left waits for the next run. Questions come before copies. A GitHub error is a problem in the record, never a crash.

## What it takes away

Only the daily run deletes, and for three reasons. Each needs **two looks,** at least 20 hours apart:

> A look is a daily run in which GitHub answered for that thing. Two looks count only with the same answer, for a replaced file the same checksum, and only if no daily run between them was missing or saw the thing named again. What happened elsewhere is remembered until every repository has answered after it.

- A day without an answer does not count. What GitHub did say on a day on which another question failed does: another answer throws the first look away.
- A day on which a version only waits keeps a first look that gave the same reason, and throws away any other.
- A daily run that could not read or write its notes is a missing one, and so is one where more than 36 hours lie between two notes. The first look then begins anew on the next day with an answer.

Whole versions also lean on another one:

> A version stands here only when GitHub names at least one archive of it and each file it names is here with GitHub's checksum. Nothing goes as old, moved or withdrawn unless the version it leans on stands here.

An old version leans on each version that is kept, a moved one on the version its Release moved to, a withdrawn one on any one that is kept. One file that was taken out or replaced leans on none. An archive is a file whose name ends in `.zip`.

| Reason | What a look is |
| --- | --- |
| Withdrawn: a version, or one file of a version that stands | The repository's list answers and names another version, and the version's own name answers 404 or a draft. For a file: the version, asked for by its own name, no longer names it, and the file's own address at the API answers 404 |
| Replaced: a file that GitHub names with another checksum, fully uploaded | GitHub names the same new checksum at both looks. The new file is fetched and put in the old one's place. If that fails, the old one stays |
| Old: a version that ranks below each of those that are kept | GitHub still has each of its files with our checksum, and each kept version stands here |

A pre-release whose Release now stands under a newer tag was moved, not withdrawn, and counts as old. The mirror knows that by the number of the Release, which it writes beside each version, and only where the tag and the record both say pre-release, GitHub calls the newer one a pre-release, and that one stands here.

These stay until a person acts, and the daily mail names them every day:

- Everything of a repository whose list answers 404 or is empty.
- Whatever went missing or changed at GitHub within the same days as something else of a version that we keep, in any repository of the list. This also ends the daily try at a delete that the bucket refused.
- A withdrawn version, while no kept version of its repository stands here.
- A version whose archives and `SHA256SUMS.txt` are all gone at GitHub.
- A folder that holds a file without a checksum, here or at GitHub. A file that was put in by hand has none. The line also says what GitHub does not name of it, and what it names with another checksum.
- An old version that GitHub no longer has with our checksums. From the third daily run on also an old version, while one that is kept does not stand here.
- The folder of a repository that is not on the list.

What was withdrawn or replaced also waits while any repository of the list could not be looked at; old versions go on being cleaned in the repositories that answer. When the bucket cannot be listed, or the notes cannot be read or written, nothing at all is deleted. Anything else that stands in the bucket and is not ours to keep is named from the third daily run on. A folder `withdrawn/` at the top of the bucket is a person's own: it is never touched and never named. A version that has no file here needs no delete, gets no note and no line.

**What this does not promise.** A version that was withdrawn stays up for one to two days, and longer while GitHub gives no answer. The zone's cache can go on giving it out until a person clears it: the mail gives the addresses. A delete is not undone here, but what GitHub names again and we keep is copied again by the next daily run.

**A limit of what may stay.** A version that stays although it is none of the kept ones is asked for by its own name every day, once it is not among the ten newest. From about thirty-five of them in all repositories together the questions use up the daily run: it copies nothing new, and deletes nothing that was withdrawn, until a person deletes some. The mail names each of them every day, from the third daily run on at the latest.

**To take something down yourself:** take it away at GitHub first, or the next daily run copies it again. Then delete it in the bucket, clear the cache, and open the address in a private window: it must answer 404.

## The daily mail

It goes out only when there is something to tell. First what was withdrawn or replaced, each with its files, the two days and the addresses for the cache; then what waits for you, what the bucket refused to delete, and what could not be looked at, each with the day since when, every day until it is over. On a day on which the notes cannot be read, the mail says that and cannot name what waited. Old versions get no mail of their own; the next mail that goes names them last. The names are written to the notes before the delete, and stay there until the mail service has taken the mail, so one delete can be mailed twice. If no daily run comes to its end, no mail says so.

## Layout

| Key | Holds |
| --- | --- |
| `<repo>/<tag>/<file>` | a Release asset, byte for byte |
| `.mirror/<repo>/<tag>.json` | the record of a version, written when it is complete: each file's name, size, checksum and number at the API, the number of its Release, and whether that was a pre-release on the day it was copied |
| `.mirror/notes.json` | what the daily run knows from one day to the next: the looks, what was deleted and not yet mailed. Only that run writes it |
| `.mirror/last-run.json` | the last run's counts |
| `withdrawn/` | a person's own folder |
| `.mirror/streak.json` | the failure streak: `{ fails, reported }` (and `mailError` when a send failed) |

## The two secrets

Both are set by hand on the Worker, and a deploy keeps them:

| Secret | What for |
| --- | --- |
| `GITHUB_PUBLIC_READ_TOKEN` | the key for GitHub's REST API; it travels in the `Authorization` header to `api.github.com` and nowhere else. Without it nothing is asked and the run counts as failed |
| `GITHUB_WEBHOOK_SECRET` | the secret of the organization's webhook (events: Releases; content type `application/json`) |

## The failure mail (UMB-454)

The Worker counts consecutive runs that had an error, the daily ones and those a delivery started. At the first it sends ONE mail through its `send_email` binding, from `DIGEST_FROM` (the beat's antenna address) to `DIGEST_TO` (the verified destination address chosen at deploy). The mail names the run, the number of failed runs and each failing repository with its error, one line each (ten at most, then a count). It is sent once per trouble spell: a clean daily run ends the spell, and the next failed run starts another. A clean copy of one repository ends none, since it says nothing about the others. The mail does not wait for a second failure, because the cron runs once a day: a short outage at GitHub sends one too. A failed send leaves the spell unreported, so the next failed run tries again; a Worker with no `EMAIL` binding only counts. A run that merely deferred work (the request budget) is not a failure. The streak file is written only when it changes.

## Deploy

```text
node scripts/mirror/deploy-payload.mjs --bucket <name> --domain <host> --zone <zone> --from <sender> [--to <destination address>] [--name <worker>] [--cron "<5 fields>"] [--server claude-ai|cloudflare-api] [--out <file>]
```

The output is the body of a Cloudflare MCP `execute` call: modules embedded behind a git blob guard, the R2 bucket found or created, the Worker uploaded with the `BUCKET` binding (the binding is the grant: no R2 token exists) and the mail bindings `EMAIL` (restricted to the verified destination address, chosen as the next paragraph says), `DIGEST_TO` (secret), `DIGEST_FROM` (the `--from` sender, plain text) and `DOMAIN` (the bucket's hostname, plain text, for the addresses in the daily mail), the schedule set (default once a day, `23 3 * * *`), workers.dev switched on, the bucket's custom domain attached on the zone, and everything read back. The answer gives the address for the webhook (`url`) and the names of the secrets that are not set (`secretsNotSet`). Attaching the domain creates that hostname's own DNS record and nothing else. R2 must be enabled on the account first, which is the account owner's step.

**One call holds at most 60,000 characters.** The tool counts what it would print, and prints nothing over that: the seat that sends the call types all of it. Where the number comes from stands in [the watcher's README](../watcher/README.md#deploy-an-instance).

**Send the text as it is printed.** The payload holds a digest of everything it would do, and its first act is to compare it. One that was changed on its way answers `the payload is not the one that was made`, with the length it has and the length it should have, before it reads or writes anything. It is a guard against a slip, not against a person who changes the text and the digest together.

The destination is a verified Email Routing destination address of the Cloudflare account, read inside the sandbox (every page of the account's address list, before anything is matched or counted) and never returned. `--to` names it, matched without regard to case; if no verified address matches, the payload returns `destination <address> is not a verified Email Routing address, nothing written` and writes nothing. Without `--to` a redeploy keeps the destination in the running Worker's own `EMAIL` binding; if that address is no longer verified, or the Worker's settings cannot be read, the payload says so without naming the address and writes nothing. Without `--to` and with no such binding (a first deploy), an account with one verified address uses it, and an account with more than one returns `<N> verified destination addresses, name one with --to, nothing written` and writes nothing.

`--server` names the MCP server that runs the payload, `claude-ai` (the default) or `cloudflare-api`; the two take the upload in different shapes ([the watcher's README](../watcher/README.md#deploy-an-instance) says which). Every request after the upload has its own line in the answer: a step that fails is named in `failed` and the steps behind it still run, so the answer always says what is up. The custom domain has two such lines: `domain`, the lookup, and `domainAttach`, the attaching. An error's text comes back without the addresses it quotes.

## Tests

```text
node --test scripts/mirror/mirror.test.mjs scripts/mirror/deletes.test.mjs scripts/mirror/deploy-payload.test.mjs scripts/lib/worker-payload.test.mjs
```
