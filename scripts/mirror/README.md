# Release mirror

A Cloudflare Worker that copies the org repositories' stable Releases from GitHub into an R2 bucket served on a forge hostname. The bucket is the second host behind the stable download link.

**The mirror only adds.** It deletes no file and writes over none. What a run finds that would need either is told to a person by mail, by its name, and the person decides.

## When it runs

- **When GitHub tells it.** The organization's webhook posts to the Worker's `workers.dev` address. One signed `release` event of a repository in `config.mjs` names one release, and the work goes on after the answer, for the 30 seconds Cloudflare allows.
  - The actions `published` and `released`: the Worker asks GitHub for that release by its name and copies it. The event can come before GitHub's own answers agree with it, so it asks again after 2, 5 and 10 seconds more.
  - The actions `deleted` and `unpublished` are written down before the answer is given (below). GitHub is asked nothing. If the folder holds a file, the mail goes at once and says "not confirmed"; if it is empty, the Worker looks once more after 17 seconds.
- **Once a day,** over the whole list. GitHub does not send a failed delivery again by itself, so the daily runs look for what an event never told: a new release and a changed file among the ten newest at each run, everything else that the mirror holds at the repository's turn (below). A release that the mirror does not hold and that is not among the ten newest is not looked for.

The door (`hook.mjs`) answers with a bare status and starts nothing for anything else: 405 for another method, 413 for a body over 1 MiB, 401 for a signature that does not match, 400 for a signed body that is no JSON, 204 for a signed event it has no use for (GitHub's first `ping`, and one that names no release), 500 while the webhook secret is not set, and 500 when a withdrawal could not be written down; that one is mailed at once, because GitHub does not send it again by itself. The signature is compared in constant time over the raw bytes. Of a body only the repository and the tag go into a log line, the record or a mail, and of a signature or a secret nothing; the platform's own record of each request, which would hold the headers, is switched off.

## What the daily run does

1. It reads the notes of what was withdrawn (below), before it looks at its key, and asks GitHub for each of those releases by its name: one request for each release, 22 in a run, the one longest not asked first. A release with a note that is not among the 22 of the day is told all the same, and is not counted or remembered as put off: the one longest not asked goes first tomorrow. One for which GitHub gives no answer keeps its place, because no answer changes no note: where 22 such releases stand first, no other is asked for as long as that lasts, and one that came back meanwhile is still mailed and gets no new file.
2. It names each folder at the top of the bucket that is no repository on the list: once, and again when the number of its releases changes. A folder `withdrawn/` is passed over with no word, and users get what lies in it. Nobody looks at such a folder again, so a withdrawal there whose event is lost is found by nobody.
3. For each repository it asks GitHub's REST API for the ten newest releases, and for a hundred where the ten rows hold a pre-release. A draft is none. A pre-release is not copied, and one that is held from before is left, with no word of it, also when a stable release was marked as a pre-release afterwards. A repository whose list answers 404 is named each day, with the number of its releases, until its look file is deleted (below), and none of them is taken for withdrawn on that word. **But a release that has a note is asked for by its name before that,** and GitHub answers 404 for it too on such a day: it is noted and mailed as a withdrawn release. When the repository is back, that note ends like any other, and the mail about each file of it that GitHub does not name with our checksum begins anew, also where you had ended it. Its turn is then not whole, and nothing more is said of that.
4. One repository a day has its turn: the one whose last try is the oldest. Everything the bucket holds of it is compared with a hundred rows, and what they do not name is asked for by its name, 20 releases at each turn; the next turn goes on where this one stopped. The comparison is whole when every file of every held release was compared in it with what GitHub names, also where GitHub had been asked for the release because of an older note. Four things count without that: a release that GitHub no longer names, one whose own note stands, a pre-release, and a file whose checksum is missing, here or at GitHub (it is told by itself, below). A day on which the store does not give what `.mirror/told.json` holds makes no comparison whole. A `.mirror/told.json` that is no JSON is taken as empty: what it held is told again, and the comparison goes on. A withdrawal whose event was lost is so found at the repository's next whole comparison, but for the cases under "What was withdrawn": with eight repositories eight days, and eight more for each try that fails (later where more than 20 releases stand beyond the hundred rows).
5. Then it copies, for the ten newest stable releases of each repository by their day of publication, the newest of every repository first.
6. It writes `.mirror/last-run.json` (counts, the first ten problems and the first lines of the mail, whole; no address) and sends the mail, if there is one (below).

For one release:

- A file the bucket lacks is copied to `<repo>/<tag>/<file>`. The file is asked for at the API, which names the file's host; that host is asked without the key, and only when it is one of `githubusercontent.com`. R2 stores it only if its bytes have the SHA-256 that GitHub names and only if nothing stands at that key yet. The checksum is recorded beside it, which is how a later run compares. A file for which GitHub names no checksum is not copied and is told.
- A file that GitHub no longer names, or names with another checksum, is a withdrawal of that file. It stays, and it gets a note. A run adds nothing to a folder in which it finds a file that GitHub does not name with our checksum. Two runs in one minute can leave two sets. A held file with no recorded checksum, or one for which GitHub names none, shuts its folder too: that is told once, with the first 12 characters of GitHub's checksum where there is one, and again when that is another. The folder stays shut for as long as a checksum is missing. If such a file is replaced by another without a checksum, nobody is told, unless a note for that file stood already.
- One case is none: the house's own prune takes the ZIPs and `SHA256SUMS.txt` out of a stable release older than the two newest, all of them together. The run knows it by that pattern and tells it once, in words that name the prune. Seen half done, what is missing gets notes; when the pattern is whole, the notes under two days old are lifted, and an older one stands and is told each day until its look file is deleted.
- A note is marked when it was written because a release came back, or about a file that GitHub had replaced, or that had a second act (below). The mark stays until GitHub names the file with our checksum again. While one mark stands, no note of that release is lifted because of a prune, and nothing of it is told as one. Where a release has or had any note, the mail about a prune says "look whether these files were taken for harm".
- **The pattern is no proof.** Archives that were taken for harm, all of them together, look the same to a run and are told once, in the words of the prune. Known cases are a release that came back with the same archives and later loses them all, one that came back before any run had seen that it was gone, and one archive taken for harm while the prune takes the rest within two days.

A fault at one release or one repository is told, and the rest goes on. The run stops at 45 external requests (the Free plan allows 50 per invocation). What a daily run leaves waits for the next day, is counted as `deferred` and is remembered by its name: a file not copied, a release whose turn it was and that was not asked for, a comparison that did not come to its end. What still waits on the third day after it was first put off is mailed. If it left the ten newest meanwhile and its folder is empty, it is dropped without a word.

Nobody remembers what an event's run leaves: the next daily run finishes it for the ten newest, and the repository's turn for the others.

## What was withdrawn

Each withdrawn release has a note, and so has each withdrawn file of a release that stands.

- **It is written** by the event, before GitHub gets its answer and before anything else is asked, also when the bucket holds nothing of the release yet; or by a run to which GitHub answers 404 for a release by its name. An event of a repository off the list counts while the bucket holds files of that release.
- **It is lifted** by a daily run, never before it is 24 hours old: when GitHub names the release again, or when the folder is empty. One case does not wait: the note of a file that turns out to be part of the house's own prune (above). Before a release's note is lifted, each file in the folder that GitHub does not name with our checksum gets a note of its own; if one cannot be written, the release's note stands. The mail of each such file begins anew. A file's note is lifted when GitHub names that file with our checksum, or when the folder no longer holds it.
- **A note over an empty folder** holds back a release that is published after it, by a day or two, and no mail says so. That happens when a tag is used a second time before the mirror held anything of the first.
- **Nothing else changes it.** No answer, an error, a refused key or an answer about another release is no word. A note is written only over the version that the run read, so an event in the same minute wins. No note is deleted.
- **While it stands,** no run that begins after the note adds anything to that release. A run at work can finish what it is copying; the folder is then mailed by the event's run or the next daily run. Each daily run that comes to its end and can send names it, or counts it where the line is full, until the folder no longer holds the file or its look file is deleted.
- Notes that cannot be listed or read are the first line of the mail, each day. When the notes cannot be listed, that run copies nothing at all. When one folder cannot be listed, that folder gets nothing. A note that cannot be read stands.

The notes, like everything in the bucket, can be read by anyone who knows the address. A note holds days and no reason.

**The look file ends the daily mail where a person found no harm.** With the first mail about a withdrawal the run writes one small file, `.mirror/look/<repo>/<tag>.json`, and the mail prints its whole key. The mail goes each day while that file stands. Whoever looked and found no harm deletes it, and the mail ends for what GitHub had shown until then.

- The note stays, so nothing is added to the folder, and users still get the old file.
- The note says that the look file was written, and says it only after the file stands. If the file could not be written or cannot be looked for, the mail goes.
- **The mail begins anew** when GitHub tells of the release's withdrawal again, when another file of it is withdrawn, or when GitHub shows something else by the name of the same file: nothing, or another upload. The mail names the day on which that began ("since"). GitHub's 404 for a withdrawal it told of before does not begin it, and neither does the same sight seen again.
- **Some acts are told to nobody.** Known so far:
  - what went and came back between two looks;
  - our own file that came back and went again, when no daily run saw it there;
  - a second file without a checksum in the place of the first, where no note stood before;
  - a release whose mail you ended, that came back within a day and was taken away again, when that event was lost.
- One release has one look file. Whoever deletes it on the word of an older mail ends the newer act with it.
- If the look file was deleted by mistake, put a file of that name back by hand: the mail goes while one stands. A look file with no standing note says nothing.
- Its neighbour `.mirror/gone/<repo>/<tag>.json` is the guard itself. Whoever deletes that one opens the folder again, and a withdrawn release, a new one too, is then found only at its repository's turn.
- A repository whose list answers 404 has one look file, `.mirror/look/<repo>.json`. One day with another fault, or another number of releases, begins its mail anew.

## What it does not do for you

- A withdrawn release stays until a person deletes it.
- A file that was replaced inside a release stays the old one here for good. So does a file of a release that was deleted and made again under the same version, where the new one is another file. Nothing new is copied into that folder while a note of it stands, or while it holds a file that GitHub does not name with our checksum.
- No new pre-release of any repository is copied, and no word is said of a fault in one that is held.
- A file for which GitHub names no checksum is not copied. It is told once.
- A version that is used again before the mirror held it is missing for a day or two, and no mail says so.
- A run that cannot list the notes copies nothing.
- A withdrawal whose event was lost is found at the repository's next whole comparison, not on the next good day.
- Nothing is said of a file's length: files are compared by SHA-256.

## Layout

| Key | Holds |
| --- | --- |
| `<repo>/<tag>/<file>` | a Release asset, byte for byte |
| `.mirror/last-run.json` | the counts and first problems of the last run, an event's run too, and the first lines of its mail, whole |
| `.mirror/told.json` | what was told and still holds, and what is not told yet: `{ "<repo>@<tag>": { text, since, sent, look } }` |
| `.mirror/gone/<repo>/<tag>.json` | the note of a withdrawn release: `{ since, how, on, asked, mailed, look, mark, saw, lifted, id }`, each a time or a day (`since`: when this act began) but `how` (GitHub told it, or answered 404), `look` (its look file was written), `mark` (above), `saw` (of a file: what GitHub last showed by its name) and `id` (no two writings are equal) |
| `.mirror/gone/<repo>/<tag>/<file>.json` | the note of a withdrawn file, the same shape |
| `.mirror/look/<repo>/<tag>.json`, `.mirror/look/<repo>.json` | the look file of a withdrawn release or file, or of a repository whose list answers 404: while it stands the daily mail goes |
| `.mirror/plan.json` | whose turn it was, and what was put off since which day. If it cannot be read it is told and not written over, and the turns go by the calendar |

An older version left `.mirror/<repo>/<tag>.json` and `.mirror/streak.json`; nothing reads them. If somebody deletes `.mirror/gone/`, the turns find each withdrawn release whose folder holds a file again by its 404.

## The two secrets

Both are set by hand on the Worker, and a deploy keeps them:

| Secret | What for |
| --- | --- |
| `GITHUB_PUBLIC_READ_TOKEN` | the key for GitHub's REST API; it travels in the `Authorization` header to `api.github.com` and nowhere else. Without it nothing is asked, and that is mailed |
| `GITHUB_WEBHOOK_SECRET` | the secret of the organization's webhook (events: Releases; content type `application/json`) |

## The mail

A thing is meant to be mailed once, and again when it says something else or was well in between. Two runs at once can each mail it, and so does the next run when the record of the mail could not be written. **What has a note is different: each daily run that comes to its end and can send names it, or counts it where the line is full, until its files are gone from the bucket or its look file is deleted,** because one mail missed would leave a harmful file up for good. Where the note itself could not be written, each daily run that finds the withdrawal, or a new act on a file that had a note, tells it, until one of them writes the note. The mail says what GitHub answered, on which day, since which day, and of a withdrawn release what the folder holds: the names of its files, the first 200 characters of them, where the folder could be listed. It does not say what a later run will copy. A run lets a warning go only for what it looked at to its end. A warning that could not be sent is kept for the next run. That is a help and no promise. Known so far, it is lost when the matter is over by then, when an older run that ends later takes it out, and when `.mirror/told.json` cannot be read or written.

The mail goes through the `send_email` binding, from `DIGEST_FROM` (the beat's antenna address) to `DIGEST_TO` (the verified destination address chosen at deploy). In this order:

1. what is not known today (notes that cannot be read);
2. one line for each repository with something withdrawn: what may be deleted first, then the versions, each with how it is known ("GitHub answered 404 on ...", or "GitHub told us on ...; not confirmed"), the one longest not named first;
3. at most fifty lines of other matters, the longest untold first;
4. the whole key of the look file of each thing named in this mail, where that file stands or could not be looked for, one to a line.

A list that does not fit says how much is missing, and the next mail begins with what was left out. A cut line of the third kind ends with "more in `.mirror/told.json`"; past 2,000 characters, where the texts of two runs were joined, that file is cut too. A cut line of the first kind is whole in `.mirror/last-run.json`, if that file could be written, until the next run writes it, an event's run too. A Worker with no `EMAIL` binding only keeps the record, and tells nobody.

A daily run that never starts sends no mail, and the mirror cannot see that from inside: the newest `tried` in `.mirror/plan.json` shows it to whoever looks, while the key is set and the plan can be read. An event's run writes `.mirror/last-run.json` as well, so its day proves nothing.

## When a file must go

Nobody but a person deletes. When a release was withdrawn, or one file was taken out of a release that stands, whoever knows the address still gets the file until this is done. The event brings the mail about a withdrawn release in about a minute, if the platform runs it; if the event is lost, it is found at the repository's next whole comparison: with eight repositories eight days, and eight more for each try that fails. For a single file we know of no event (not checked at GitHub's own page): the daily run tells of it for the ten newest releases, and otherwise the repository's turn does, but for a pre-release and the cases under "What was withdrawn". A release whose tag is changed leaves its old folder behind, and the turn finds that too.

Delete only what the mail names, and only for harm: the mirror may hold the last copy. Of the mirror's own files, under `.mirror/`, delete only the one that a mail names.

1. Open the release at GitHub and see that it, or the file, is gone.
2. In Cloudflare, R2, open the bucket and delete the file the mail names. Write the names down first: the next step needs them. Delete the folder `<repo>/<tag>/` only where the release itself was withdrawn.
3. Purge those addresses from the cache of the zone.
4. Open one of the addresses and see the 404.

If you looked and there is no harm, delete the look file that the mail names, and the daily mail ends for what GitHub shows today. If a file was replaced inside a published release, the mirror keeps the old one, users still get it from here, and the new one is at GitHub. The same holds for each file that is another one in a release that was deleted and made again under the same version.

## Deploy

```text
node scripts/mirror/deploy-payload.mjs --bucket <name> --domain <host> --zone <zone> --from <sender> [--to <destination address>] [--name <worker>] [--cron "<5 fields>"] [--server claude-ai|cloudflare-api] [--out <file>]
```

The output is the body of a Cloudflare MCP `execute` call: modules embedded behind a git blob guard, the R2 bucket found or created, the Worker uploaded with the `BUCKET` binding (the binding is the grant: no R2 token exists) and the mail bindings `EMAIL` (restricted to the verified destination address, chosen as the next paragraph says), `DIGEST_TO` (secret) and `DIGEST_FROM` (the `--from` sender, plain text), the schedule set (default once a day, `23 3 * * *`), workers.dev switched on, the bucket's custom domain attached on the zone, and everything read back. The answer gives the address for the webhook (`url`) and the names of the secrets that are not set (`secretsNotSet`). Attaching the domain creates that hostname's own DNS record and nothing else. R2 must be enabled on the account first, which is the account owner's step.

**After the deploy, read the CPU time of the first two daily runs** in the Worker's metrics. If they come near the platform's limit for the account's plan, stop there: a run that the platform cuts before its mail sends none, so a withdrawal that stands is told to nobody that day.

**One call holds at most 60,000 characters.** The tool counts what it would print, and prints nothing over that: the seat that sends the call types all of it. Where the number comes from stands in [the watcher's README](../watcher/README.md#deploy-an-instance).

**Send the text as it is printed.** The payload holds a digest of everything it would do, and its first act is to compare it. One that was changed on its way answers `the payload is not the one that was made`, with the length it has and the length it should have, before it reads or writes anything. It is a guard against a slip, not against a person who changes the text and the digest together.

The destination is a verified Email Routing destination address of the Cloudflare account, read inside the sandbox (every page of the account's address list, before anything is matched or counted) and never returned. `--to` names it, matched without regard to case; if no verified address matches, the payload returns `destination <address> is not a verified Email Routing address, nothing written` and writes nothing. Without `--to` a redeploy keeps the destination in the running Worker's own `EMAIL` binding; if that address is no longer verified, or the Worker's settings cannot be read, the payload says so without naming the address and writes nothing. Without `--to` and with no such binding (a first deploy), an account with one verified address uses it, and an account with more than one returns `<N> verified destination addresses, name one with --to, nothing written` and writes nothing.

`--server` names the MCP server that runs the payload, `claude-ai` (the default) or `cloudflare-api`; the two take the upload in different shapes ([the watcher's README](../watcher/README.md#deploy-an-instance) says which). Every request after the upload has its own line in the answer: a step that fails is named in `failed` and the steps behind it still run, so the answer always says what is up. The custom domain has two such lines: `domain`, the lookup, and `domainAttach`, the attaching. An error's text comes back without the addresses it quotes.

## Tests

```text
node --test scripts/mirror/mirror.test.mjs scripts/mirror/deploy-payload.test.mjs scripts/lib/worker-payload.test.mjs
```
