# GitHub event inbox

A Cloudflare Worker that receives the TheColliery org's webhook deliveries and keeps only the events it is subscribed to: the org changes GitHub's own notifications do not cover (owner ruling, UMB-445 (2)), and eight security and access events (the owner, 2026-12-20). It is the machine feed for the config-audit program (UMB-214), because the org audit log's REST endpoint is Enterprise Cloud only.

## What it does

- `fetch` is the webhook's payload URL. It takes POST only, reads at most 1 MiB, checks the `X-Hub-Signature-256` MAC with the webhook secret in constant time before parsing anything, and refuses a bad MAC with 401. A `ping` is answered 200.
- A kept event becomes one KV key, `ev:<delivery id>`, whose metadata is the whole compact record (event, action, repository or org, sender login, one detail, time). A redelivery is the same key; while the record waits it stays as it first came; where the store cannot be asked at that moment, it is written again and its 30 days start anew.
- A delivery whose `X-GitHub-Event` name is not one of the events below is answered 202 and counted, not kept: one KV key, `ig:<delivery id>`, holding the event name (GitHub's names are letters, digits and `_`; any other character is written `?`) and the time only, and expiring on its own after seven days. A known event's own filter (a repository edit) is not counted.
- `scheduled` (hourly, minute 41) reads the keys in two passes, `ev:` for the kept records and `ig:` for the ignored names, each of at most five list pages; it sends ONE digest email for the batch (at most 50 records; the rest wait for the next tick), then deletes those keys. When a digest with events is refused, the tick goes on as "A refused digest" below says. The last digest is written to KV as well (`digest:last`), where it can be read for 30 days at most. The digest carries one line, `ignored events: <name> ×<n>, ...`, whenever the tick read any `ig:` key (at most 50 a tick), so a name GitHub renamed or one this Worker spells wrong shows in a digest; a tick with only ignored deliveries still sends one. When those names cannot be read, the events are told all the same and the digest says so; a tick that read neither an event nor a name sends nothing then and leaves the fault in its log line.

No address field of a payload is read, and people are named by their GitHub login. A name or a title that somebody typed (a ruleset's, a deploy key's) is free text: control characters and runs of blanks become one blank, and it is cut at 100 characters. The rest is kept, so an address typed there is stored and mailed.

**What is kept, and how long:** no record outlives the 30th day after its event arrived, whatever the mails do, but for these cases. Workers KV takes no end nearer than a minute, so a record written again at its end stands a minute from that write. A redelivery that is written again has 30 days of its own; so has one that comes after its record was mailed or had ended. What an earlier version wrote is named under "Deploy".

- An event's record (`ev:`) is deleted after a mail that tells it has gone. Where no such mail goes, it ends after its 30 days.
- The record of an event that was refused alone (`rf:`) stays for what is left of its 30 days.
- The last digest holds its records a second time (`digest:last`). It ends 30 days after it was made or 30 days after its oldest record arrived, whichever comes first, or when the next one takes its place.
- The name of an ignored event (`ig:`) ends seven days after it was written, and a redelivery writes it again. The last digest can hold it for longer ("Limits").

The mails themselves lie in the mailbox they went to.

**When no mail goes for a month,** records end that nobody has read. The first mail that goes again says in one line that this may have happened, whenever the oldest event that no mail has told arrived 29 days ago or more. One key (`since`) holds the hour of that event's arrival and nothing else. It outlives the record, so the line can be said also when the old records have ended before that mail, or when no run looked at them in time. The line is a help and no guarantee. It can be missing, for example when the store fails as the hour is read or written, and when an event arrives while a run is sending and no later run lists it before its record ends.

The Worker writes its own short log lines; the platform's record of each request is switched off by the deploy.

### A refused digest

One event whose mail is refused must not hold back every event behind it. So in the tick in which a digest with events is refused:

1. **One mail in the Worker's own words** says that a digest was refused, how many waiting events the tick has read, since when they wait, and of which kinds. If this mail is refused too, the tick stops there: every key stays until its own end, and the next tick tries again.
2. **The batch is sent in halves,** down to single events. Both halves are tried before a refused one is halved again. A part that goes is deleted at once. A tick sends at most 30 such mails; what is left waits for the next tick. A refusal by a rate limit or a day's limit says nothing of a text, so the parts end there. A fault of the mail service itself (`E_INTERNAL_SERVER_ERROR`) says nothing of a text either; the halves are tried all the same, because that is how the tick finds out.
3. **An event that is refused alone** is told in one more mail by its kind, its time and its delivery id. The mail gives no reason: no code of the service is known to speak of a text. Only when that mail went does the event leave the queue; its record stays readable under `rf:<delivery id>` until 30 days after the event arrived.

The `ignored events` line goes with the first of these mails. A sender that refuses at random can have an event told this way whose text was good; its record is there to read.

## Events

Subscribe the org webhook to exactly these eighteen events (a GitHub webhook's event list, the "Let me select individual events" choice), with the content type `application/json`; a delivery of one of them in the form encoding is answered 400:

| Event | Kept actions |
| --- | --- |
| `repository` | created, deleted, renamed, transferred, publicized, privatized, archived, unarchived |
| `repository_ruleset` | all |
| `branch_protection_rule` | all |
| `branch_protection_configuration` | all |
| `deploy_key` | all |
| `member` | all |
| `membership` | all |
| `organization` | all |
| `team` | all |
| `security_and_analysis` | all |
| `repository_advisory` | all |
| `secret_scanning_alert` | all |
| `exemption_request_push_ruleset` | all |
| `exemption_request_secret_scanning` | all (the subscription name; deliveries carry the header `bypass_request_secret_scanning`, see below) |
| `dependabot_alert` | all |
| `org_block` | all |
| `personal_access_token_request` | all |
| `meta` | all (the hook itself was deleted) |

For the eight security and access events (from `repository_advisory` on) the digest line carries the event, its action, the repository or org, the actor, and identifiers only: an advisory's GHSA id, severity and state; an alert's number, plus a secret scanning alert's secret type or a Dependabot alert's severity and GHSA id; a bypass request's number and status; the blocked user's login; a token request's id and owner login; the deleted hook's id. Beside that and the mark of a private repository, nothing of those payloads is kept: never an alert's secret, an advisory's summary or description, a free-text comment, a token's name or permissions, or the hook's configuration (which holds the hook's secret). The secret scanning bypass event has two spellings, and the Worker reads both: the hook form and the hook's event list in GitHub's API name the subscription `exemption_request_secret_scanning`, while a delivery carries the header `bypass_request_secret_scanning`, the name the Enterprise Cloud version of GitHub's "Webhook events and payloads" page and GitHub's REST description give it. That page also documents `exemption_request_push_ruleset`, under the same name as its subscription. A `meta` delivery goes through the same signature check as every other delivery, before its event name is read.

GitHub documents `installation` and `installation_repositories` (app installations and their repository selection) as GitHub-App-only: an organization webhook is never sent them, so this inbox cannot see those changes. Reading them needs `GET /orgs/{org}/installations`, which needs a credential, and no credential rides this Worker.

## Deploy

```text
node scripts/inbox/deploy-payload.mjs --from <sender address> --org <github org> [--to <destination address>] [--name <worker>] [--cron "<5 fields>"] [--rotate] [--server claude-ai|cloudflare-api] [--out <file>]
```

The output is the body of a Cloudflare MCP `execute` call: the modules embedded (the MCP sandbox cannot fetch from GitHub) behind a git blob guard, the KV namespace `<name>-state` found or created, the Worker uploaded, the schedule set, workers.dev switched on (the Worker has a `fetch` handler), and the bindings, schedule and two probes read back. Bindings: `STATE` (KV), `EMAIL` (`send_email`, restricted to the verified destination address), `DIGEST_TO` (secret), `DIGEST_FROM` and `ORG` (plain text), `WEBHOOK_SECRET` (secret).

**One call holds at most 60,000 characters.** The tool counts what it would print, and prints nothing over that: the seat that sends the call types all of it. Where the number comes from stands in [the watcher's README](../watcher/README.md#deploy-an-instance).

**Send the text as it is printed.** The payload holds a digest of everything it would do, and its first act is to compare it. One that was changed on its way answers `the payload is not the one that was made`, with the length it has and the length it should have, before it reads or writes anything. It is a guard against a slip, not against a person who changes the text and the digest together.

**Ask the Worker twice yourself, from your own machine.** The two probes in the answer do not reach it: the sandbox that runs the payload sends nothing to another host and answers them itself with 403, so `getStatus` and `unsignedPostStatus` say nothing about the Worker there. With the `url` of the answer:

```text
curl -s -o /dev/null -w "%{http_code}\n" <url>
curl -s -o /dev/null -w "%{http_code}\n" -X POST <url>
```

The first (a GET) answers 405 and the second (a POST with no signature) 401. Any other answer means that the deploy is not finished: look before you turn the webhook on. On a redeploy the Worker that stood before gives the same two answers: they show that the address is reached, and the payload's own answer shows whether the new code went up.

**After a deploy, look at the store once:** a record that an earlier version kept has no end until one healthy run has mailed it, so the `<name>-state` namespace should list no `ev:` key from before the deploy after the next scheduled runs. The `digest:last` of an earlier version has no end either: it goes when the next digest takes its place, and in a quiet inbox it is deleted by hand. An `rf:` record that an earlier version wrote ends 30 days after its refusal, not 30 days after its event arrived, so it is deleted by hand at the deploy too.

The digest goes to a verified Email Routing destination address of the Cloudflare account, read inside the sandbox (every page of the account's address list, before anything is matched or counted) and never returned. `--to` names it, matched without regard to case; if no verified address matches, the payload returns `destination <address> is not a verified Email Routing address, nothing written` and writes nothing. Without `--to` a redeploy keeps the destination in the running Worker's own `EMAIL` binding; if that address is no longer verified, or the Worker's settings cannot be read, the payload says so without naming the address and writes nothing. Without `--to` and with no such binding (a first deploy), an account with one verified address uses it, and an account with more than one returns `<N> verified destination addresses, name one with --to, nothing written` and writes nothing. The inbox reads those settings with `--to` as well, because they also say whether a webhook secret is in use.

`--server` names the MCP server that runs the payload, `claude-ai` (the default) or `cloudflare-api`; the two take the upload in different shapes ([the watcher's README](../watcher/README.md#deploy-an-instance) says which). Every request after the upload has its own line in the answer: a step that fails is named in `failed` and the steps behind it still run, so an answer that comes back says which steps went through. An error's text comes back without the addresses it quotes.

Going back to an older payload (one without `--to`) needs the queue sent first. The records the current Worker has kept wait in KV as `ev:` keys, and the next scheduled run of whichever Worker is deployed mails them and deletes them. An older payload sends to the first verified destination address of the account, not the one chosen with `--to`, and its digest does not check an event against its own, shorter list. The webhook keeps delivering while you work, and any event it delivers, of any of the subscribed types, is a record the older Worker would mail to that first address. So the procedure is:

1. Disable the org webhook (untick Active in its settings), so no event is delivered at all; unticking only some events leaves the others arriving. In its Recent Deliveries, check that the last delivery has its response: the Worker writes a record before it answers, so a delivery with a response is a record already written.
2. Let the current Worker send the queue: wait for its scheduled run (by default minute 41 of each hour, or the schedule set with `--cron`). A run sends at most 50 records, so wait for further runs until the `<name>-state` namespace lists no `ev:` key.
3. Read the namespace again a few minutes later, and again after the next scheduled run, before you restore. Workers KV is eventually consistent: Cloudflare states that a change "may take up to 60 seconds or more to be visible in other global network locations" ([How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/)), and that a key list may take "up to 60 seconds (or the value set with `cacheTtl`...)" to reflect a change ([List keys](https://developers.cloudflare.com/kv/api/list-keys/)). A first empty read can miss a record written just before it.
4. Restore the old payload only when those later reads are empty too, and enable the webhook again only after the old payload is up. While the webhook is disabled GitHub sends nothing (its `active` setting "determines if notifications are sent when the webhook is triggered", [REST API, organization webhooks](https://docs.github.com/en/rest/orgs/webhooks)), so events raised in that window do not reach the inbox.

## The webhook secret never passes through chat

On a first deploy the sandbox draws the secret (32 random bytes), writes it to a pending KV key of that run's own, `setup:webhook-secret-pending-<id>`, and only then uploads the Worker that is bound to it. Once that upload is confirmed, the value moves to the key the owner reads, `setup:webhook-secret`, and the run deletes its own pending key. The id is drawn apart from the secret, and a run touches no other run's key. Every key lives three days. The payload returns the mode and the lifetime, never the value. The owner copies the value from the Cloudflare dashboard (Storage & databases > KV > the namespace) into the GitHub webhook form's Secret field; the key expires on its own. A redeploy keeps the secret; `--rotate` draws a new one.

So `setup:webhook-secret` only ever holds a value that a Worker was confirmed to hold, and a rotation that stops half way leaves it as it was, or already holding the new value where only the answer to that last write was lost:

- **The pending key cannot be written:** no Worker is uploaded. Run the same command again.
- **The upload is refused, is cut, or the run ends with no answer:** the Worker may hold either value. Copy neither, and run again with `--rotate`.
- **The value cannot be moved after a confirmed upload:** `failed` names `secretKey`, and `secret.next` names the pending key to copy the value from. A later run that fails does not touch that key.

**One rotation at a time.** Two runs at once are not held apart: the owner's key can end with one run's value while the Worker holds the other's. If two ran together, run once more with `--rotate`.

Settings that could not be read stop the deploy; they are never taken for "no secret yet", which would replace the one GitHub signs with.

### The window, and who can read the key in it

For those three days the value sits in KV in the clear. Anyone who holds a read token for the account's KV, an all-accounts read token included, can read it, and nothing deletes it once the owner has copied it: it expires on its own at the end of the three days (a redeploy that keeps the secret writes no key at all). The owner's trade is therefore to copy the value into the GitHub webhook form soon after a first deploy or a `--rotate`. To end the window early, delete `setup:webhook-secret` from the namespace in the dashboard, and any `setup:webhook-secret-pending-<id>` a run left there; nothing else reads them. (Auditor's pass 18, B-4.)

## Limits

- A tick reads at most five KV list pages of `ev:` keys (5,000 pending records) and mails the 50 oldest of those it read; the rest wait for the next tick. It also reads at most five pages of `ig:` keys, and stops at 50 live ones. KV allows 1,000 list calls a day on the Free plan, and one tick is two to ten.
- Each delivery whose event name is outside the list costs one KV write, from the same Free-plan budget of 1,000 writes a day that kept events use; its key expires after seven days, and a tick that mails deletes the 50 it read. A name is therefore lost when no tick composes a digest for seven days after its delivery (the counts expire before a mail can carry them); one whose mail failed still leaves the name in `digest:last`, when that write succeeds and until a later digest replaces it or its time ends, which can be after the key is gone. A hook ticked wider than the eighteen events above would spend that budget, and a refused write answers the delivery 500.
- A private repository's line carries `[private]`; for an event the digest names the time, the event, its action, the repository or org, the sender's login and one detail, nothing else.
- The MAC is checked over the raw bytes GitHub sent, before anything is decoded.

## Tests

```text
node --test scripts/inbox/inbox.test.mjs scripts/inbox/deploy-payload.test.mjs scripts/lib/worker-payload.test.mjs
```
