# Release mirror

A Cloudflare Worker that copies the org repositories' newest Releases from GitHub into an R2 bucket served on a forge hostname (owner ruling BB-30, "one link"; UMB-445). The bucket is the second host behind the stable download link; the switch between hosts stays with `scripts/domain-failover.mjs`.

## When it runs

- **When GitHub tells it.** The organization's webhook posts to the Worker's `workers.dev` address. One signed `release` event with the action `published`, of a repository in `config.mjs`, copies that repository. The copy goes on after the answer, for the 30 seconds Cloudflare allows.
- **Once a day,** over the whole list. This is the catch-up: it finishes what a run left, and finds a release whose delivery never came. GitHub does not send a failed delivery again by itself.

The door (`hook.mjs`) answers with a bare status and starts nothing for anything else: 405 for another method, 413 for a body over 1 MiB, 401 for a signature that does not match, 400 for a signed body that is no JSON, 204 for a signed event it has no use for (GitHub's first `ping` too), 500 while the webhook secret is not set. The signature is compared in constant time over the raw bytes. No body, signature or secret goes into a log line, the record or a mail, and the platform's own record of each request, which would hold the headers, is switched off.

## What a run does

1. For each repository, asks GitHub's REST API for its releases (`GET /repos/<org>/<repo>/releases`, one request) and takes the newest `keep` (2) by their day of publication. A draft is none. The answer names each asset with its size and SHA-256.
2. For a release whose marker `.mirror/<repo>/<tag>.json` does not name the same files, or names one the bucket no longer holds, copies each asset through the `BUCKET` binding to `<repo>/<tag>/<file>`. The asset is asked for at the API, which names the file's host; that host is asked without the key, and only when it is one of `githubusercontent.com`. Where GitHub names a SHA-256 for the file, R2 enforces it on write and it is recorded on the object, which is how a later run knows to skip it; where it names none, the size alone decides. The stored length must also be the one the server announced and the API names, or the object is deleted and the failure reported.
3. Writes the marker LAST. A half-copied release has no marker, is finished next run, and an asset the bucket already holds with the same recorded checksum is not downloaded again.
4. Deletes, by name, every key of that repository whose tag is no longer among the newest `keep`, and its markers. A repository whose list failed or came back empty is never pruned, nor one whose full page names fewer than `keep` releases. What was stored after the run began stays: it is another run's, and the next run decides on it.
5. Writes `.mirror/last-run.json` (counts, the first few problems, no address).
6. Settles the failure streak (below).

The run stops at 45 external requests (the Free plan allows 50 per invocation); what is left waits for the next run. A GitHub error is a problem in the record, never a crash.

## Layout

| Key | Holds |
| --- | --- |
| `<repo>/<tag>/<file>` | a Release asset, byte for byte |
| `.mirror/<repo>/<tag>.json` | the marker: the files' names, sizes and checksums, written when the release is complete |
| `.mirror/last-run.json` | the last run's counts |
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

The output is the body of a Cloudflare MCP `execute` call: modules embedded behind a git blob guard, the R2 bucket found or created, the Worker uploaded with the `BUCKET` binding (the binding is the grant: no R2 token exists) and the mail bindings `EMAIL` (restricted to the verified destination address, chosen as the next paragraph says), `DIGEST_TO` (secret) and `DIGEST_FROM` (the `--from` sender, plain text), the schedule set (default once a day, `23 3 * * *`), workers.dev switched on, the bucket's custom domain attached on the zone, and everything read back. The answer gives the address for the webhook (`url`) and the names of the secrets that are not set (`secretsNotSet`). Attaching the domain creates that hostname's own DNS record and nothing else. R2 must be enabled on the account first, which is the account owner's step.

**One call holds at most 60,000 characters.** The tool counts what it would print, and prints nothing over that: the seat that sends the call types all of it. Where the number comes from stands in [the watcher's README](../watcher/README.md#deploy-an-instance).

**Send the text as it is printed.** The payload holds a digest of everything it would do, and its first act is to compare it. One that was changed on its way answers `the payload is not the one that was made`, with the length it has and the length it should have, before it reads or writes anything. It is a guard against a slip, not against a person who changes the text and the digest together.

The destination is a verified Email Routing destination address of the Cloudflare account, read inside the sandbox (every page of the account's address list, before anything is matched or counted) and never returned. `--to` names it, matched without regard to case; if no verified address matches, the payload returns `destination <address> is not a verified Email Routing address, nothing written` and writes nothing. Without `--to` a redeploy keeps the destination in the running Worker's own `EMAIL` binding; if that address is no longer verified, or the Worker's settings cannot be read, the payload says so without naming the address and writes nothing. Without `--to` and with no such binding (a first deploy), an account with one verified address uses it, and an account with more than one returns `<N> verified destination addresses, name one with --to, nothing written` and writes nothing.

`--server` names the MCP server that runs the payload, `claude-ai` (the default) or `cloudflare-api`; the two take the upload in different shapes ([the watcher's README](../watcher/README.md#deploy-an-instance) says which). Every request after the upload has its own line in the answer: a step that fails is named in `failed` and the steps behind it still run, so the answer always says what is up. The custom domain has two such lines: `domain`, the lookup, and `domainAttach`, the attaching. An error's text comes back without the addresses it quotes.

## Tests

```text
node --test scripts/mirror/mirror.test.mjs scripts/mirror/deploy-payload.test.mjs scripts/lib/worker-payload.test.mjs
```
