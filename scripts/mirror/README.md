# Release mirror

A Cloudflare Worker that copies the org repositories' stable Releases from GitHub into an R2 bucket served on a forge hostname. The bucket is the second host behind the stable download link; the switch between hosts stays with `scripts/domain-failover.mjs`.

**The mirror only adds.** It deletes no file and writes over none. What would need either is told to a person by mail, by its name, and the person decides.

## When it runs

- **When GitHub tells it.** The organization's webhook posts to the Worker's `workers.dev` address. One signed `release` event of a repository in `config.mjs` names one release, and the Worker asks GitHub for that release by its name. The actions `published` and `released` copy it; `deleted` and `unpublished` are written down before the answer is given (below), and a person is told. The work goes on after the answer, for the 30 seconds Cloudflare allows. The event can come before GitHub's own answers agree with it, so the release is asked for again after 2, 5 and 10 seconds more.
- **Once a day,** over the whole list. GitHub does not send a failed delivery again by itself, so this run also finds what an event never told.

The door (`hook.mjs`) answers with a bare status and starts nothing for anything else: 405 for another method, 413 for a body over 1 MiB, 401 for a signature that does not match, 400 for a signed body that is no JSON, 204 for a signed event it has no use for (GitHub's first `ping`, and one that names no release), 500 while the webhook secret is not set, and 500 when a withdrawal could not be written down; that one is mailed at once, because GitHub does not send it again by itself. The signature is compared in constant time over the raw bytes. Of a body only the repository and the tag go into a log line, the record or a mail, and of a signature or a secret nothing; the platform's own record of each request, which would hold the headers, is switched off.

## What the daily run does

1. It reads the notes of what was withdrawn (below), before it looks at its key, and asks GitHub for each of those releases by its name: one request for each release, 22 in a run, the one longest not asked first.
2. It names each repository that is not on the list while the bucket still holds files of it.
3. For each repository it asks GitHub's REST API for the ten newest releases, and for a hundred where the ten rows hold a pre-release. A draft is none. A pre-release is not copied, and one that is held from before is left, with no word of it, also when a stable release was marked as a pre-release afterwards. A repository whose list answers 404 is named, with the number of its releases, and none of them is taken for withdrawn on that word.
4. One repository a day has its turn: the one whose last try is the oldest. Everything the bucket holds of it is compared with a hundred rows, and what they do not name is asked for by its name, 20 releases at each turn; the next turn goes on where this one stopped. The comparison is whole when every release that is held was named by the list or answered by its name. With eight repositories, a withdrawal whose event was lost is so found within eight days (later where more than 20 releases stand beyond the hundred rows).
5. Then it copies, for the ten newest stable releases of each repository by their day of publication, the newest of every repository first.
6. It writes `.mirror/last-run.json` (counts and the first ten problems, no address) and sends the mail, if there is one (below).

For one release:

- A file the bucket lacks is copied to `<repo>/<tag>/<file>`. The file is asked for at the API, which names the file's host; that host is asked without the key, and only when it is one of `githubusercontent.com`. R2 stores it only if its bytes have the SHA-256 that GitHub names and only if nothing stands at that key yet. The checksum is recorded beside it, which is how a later run compares. A file for which GitHub names no checksum is not copied and is told.
- A file that GitHub no longer names, or names with another checksum, is a withdrawal of that file. It stays, it gets a note, and nothing more is added to that release, so the bucket never mixes two sets. A held file with no recorded checksum stops the adding too, and is told once.
- One case is none: the house's own prune takes the ZIPs and `SHA256SUMS.txt` out of a stable release older than the two newest, all of them together. That is told once, in words that name the prune.

A fault at one release or one repository is told, and the rest goes on. The run stops at 45 external requests (the Free plan allows 50 per invocation). What is left waits for the next day, is counted as `deferred` and is remembered by its name: a file not copied, a release not asked for, a comparison that did not come to its end. What still waits on the third day after it was first put off is mailed.

## What was withdrawn

Each withdrawn release has a note, and so has each withdrawn file of a release that stands.

- **It is written** by the event, before GitHub gets its answer and before anything else is asked, also when the bucket holds nothing of the release yet; or by a run to which GitHub answers 404 for a release by its name. An event of a repository off the list counts while the bucket holds files of that release.
- **It is lifted** by a daily run, never before it is 24 hours old: when GitHub names the release again, or when the folder is empty. Before a release's note is lifted, each file in the folder that GitHub does not name with our checksum gets a note of its own; if one cannot be written, the release's note stands. A file's note is lifted when GitHub names that file with our checksum, or when the folder no longer holds it.
- **A note over an empty folder** holds back a release that is published after it, by a day or two, and no mail says so. That happens when a tag is used a second time before the mirror held anything of the first.
- **Nothing else changes it.** No answer, an error, a refused key or an answer about another release is no word. A note is written only over the version that the run read, so an event in the same minute wins. No note is deleted.
- **While it stands** nothing is added to that release, and each daily run mails it as long as the folder holds the file.
- Notes that cannot be listed or read are the first line of the mail, each day. A note that cannot be read stands.

The notes, like everything in the bucket, can be read by anyone who knows the address. A note holds days and no reason.

## Layout

| Key | Holds |
| --- | --- |
| `<repo>/<tag>/<file>` | a Release asset, byte for byte |
| `.mirror/last-run.json` | the last run's counts and first problems |
| `.mirror/told.json` | what was told and still holds: `{ "<repo>@<tag>": { text, since, sent } }` |
| `.mirror/gone/<repo>/<tag>.json` | the note of a withdrawn release: `{ since, how, on, asked, mailed, lifted, id }`, each a time or a day but `how` (GitHub told it, or answered 404) and `id` (no two writings are equal) |
| `.mirror/gone/<repo>/<tag>/<file>.json` | the note of a withdrawn file, the same shape |
| `.mirror/plan.json` | whose turn it was, and what was put off since which day. If it cannot be read it is told and not written over, and the turns go by the calendar |

An older version left `.mirror/<repo>/<tag>.json` and `.mirror/streak.json`; nothing reads them. If somebody deletes `.mirror/gone/`, the turns find each withdrawn release again by its 404.

## The two secrets

Both are set by hand on the Worker, and a deploy keeps them:

| Secret | What for |
| --- | --- |
| `GITHUB_PUBLIC_READ_TOKEN` | the key for GitHub's REST API; it travels in the `Authorization` header to `api.github.com` and nowhere else. Without it nothing is asked, and that is mailed |
| `GITHUB_WEBHOOK_SECRET` | the secret of the organization's webhook (events: Releases; content type `application/json`) |

## The mail

A thing is mailed ONCE, and again when it says something else or was well in between. **What was withdrawn is different: every daily run mails it until its files are gone from the bucket,** because one mail missed would leave a harmful file up for good. A run lets a warning go only for what it looked at to its end; one that could not be sent stays until it is.

The mail goes through the `send_email` binding, from `DIGEST_FROM` (the beat's antenna address) to `DIGEST_TO` (the verified destination address chosen at deploy). In this order:

1. what is not known today (notes that cannot be read);
2. one line for each repository with something withdrawn: the folder and what to do first, then the versions, each with how it is known ("GitHub answered 404 on ...", or "GitHub told us on ...; not confirmed"), the one longest not named first;
3. at most fifty lines of other matters, the longest untold first.

A line or a list that does not fit says how much is missing, and the next mail begins with what was left out. A mail that could not be sent is tried again by the next run. A Worker with no `EMAIL` binding only keeps the record.

A daily run that never starts sends no mail, and the mirror cannot see that from inside: the day in `.mirror/last-run.json` shows it to whoever looks.

## When a file must go

Nobody but a person deletes. When a release was withdrawn, or one file was taken out of a release that stands, whoever knows the address still gets the file until this is done. The event brings the mail about a withdrawn release in about a minute; if the event is lost, the repository's turn finds it within eight days. For a single file we know of no event (not checked at GitHub's own page): the daily run tells of it for the ten newest releases, and otherwise the repository's turn does. A release that is renamed, or whose tag is, leaves its old folder behind, and the turn finds that too.

1. Open the release at GitHub and see that it, or the file, is gone. If a release still stands there and is one of the ten newest, a daily run copies it back; the mail says so where it is known.
2. In Cloudflare, R2, open the bucket and delete the folder `<repo>/<tag>/`, or the one file that was withdrawn.
3. Purge those addresses from the cache of the zone.
4. Open one of the addresses and see the 404.

If a file was replaced inside a published release, see first that the new one is meant; then delete the whole folder in the same way, and a daily run copies the new set.

## Deploy

```text
node scripts/mirror/deploy-payload.mjs --bucket <name> --domain <host> --zone <zone> --from <sender> [--to <destination address>] [--name <worker>] [--cron "<5 fields>"] [--server claude-ai|cloudflare-api] [--out <file>]
```

The output is the body of a Cloudflare MCP `execute` call: modules embedded behind a git blob guard, the R2 bucket found or created, the Worker uploaded with the `BUCKET` binding (the binding is the grant: no R2 token exists) and the mail bindings `EMAIL` (restricted to the verified destination address, chosen as the next paragraph says), `DIGEST_TO` (secret) and `DIGEST_FROM` (the `--from` sender, plain text), the schedule set (default once a day, `23 3 * * *`), workers.dev switched on, the bucket's custom domain attached on the zone, and everything read back. The answer gives the address for the webhook (`url`) and the names of the secrets that are not set (`secretsNotSet`). Attaching the domain creates that hostname's own DNS record and nothing else. R2 must be enabled on the account first, which is the account owner's step.

**After the deploy, read the CPU time of the first two daily runs** in the Worker's metrics. If they come near the platform's limit for the account's plan, stop there: a run that the platform cuts sends no mail, so a withdrawal that stands is told to nobody that day.

**One call holds at most 60,000 characters.** The tool counts what it would print, and prints nothing over that: the seat that sends the call types all of it. Where the number comes from stands in [the watcher's README](../watcher/README.md#deploy-an-instance).

**Send the text as it is printed.** The payload holds a digest of everything it would do, and its first act is to compare it. One that was changed on its way answers `the payload is not the one that was made`, with the length it has and the length it should have, before it reads or writes anything. It is a guard against a slip, not against a person who changes the text and the digest together.

The destination is a verified Email Routing destination address of the Cloudflare account, read inside the sandbox (every page of the account's address list, before anything is matched or counted) and never returned. `--to` names it, matched without regard to case; if no verified address matches, the payload returns `destination <address> is not a verified Email Routing address, nothing written` and writes nothing. Without `--to` a redeploy keeps the destination in the running Worker's own `EMAIL` binding; if that address is no longer verified, or the Worker's settings cannot be read, the payload says so without naming the address and writes nothing. Without `--to` and with no such binding (a first deploy), an account with one verified address uses it, and an account with more than one returns `<N> verified destination addresses, name one with --to, nothing written` and writes nothing.

`--server` names the MCP server that runs the payload, `claude-ai` (the default) or `cloudflare-api`; the two take the upload in different shapes ([the watcher's README](../watcher/README.md#deploy-an-instance) says which). Every request after the upload has its own line in the answer: a step that fails is named in `failed` and the steps behind it still run, so the answer always says what is up. The custom domain has two such lines: `domain`, the lookup, and `domainAttach`, the attaching. An error's text comes back without the addresses it quotes.

## Tests

```text
node --test scripts/mirror/mirror.test.mjs scripts/mirror/deploy-payload.test.mjs scripts/lib/worker-payload.test.mjs
```
