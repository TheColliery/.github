# Security policy for {{REPO_NAME}}

{{REPO_NAME}} is a standard, a document, and not an application. Its readers act on what it says, so the faults that matter most are a wrong figure, a claim that no longer holds at its source, and a fault in the small scripts that check or publish it.

## Reporting a vulnerability

Report a security fault in this repository's scripts or workflows through GitHub's private vulnerability reporting: [Security, then Report a vulnerability](https://github.com/{{ORG}}/{{REPO_NAME}}/security/advisories/new). Never open a public issue for it. This works only where the repository's owner has switched private vulnerability reporting on, so if the link answers with an error, open an issue that says only that you have a security report and ask for a private channel; put no detail in it. Expect an answer within 7 days.

## Reporting an error in the standard

A wrong figure, a claim that a source no longer supports, or a rule that a reader following it would get wrong is not a vulnerability, and it goes in public: open an issue with the passage, what you found at the source, and where you read it. [CONTRIBUTING.md](CONTRIBUTING.md) says what is wanted. A correction that changes a published figure is recorded in `ERRATA.md`.

## What counts as a security fault

- The scripts under `scripts/`, the workflows under `.github/`, and any other code folder this repository ships, such as `tools/` or `.githooks/`: a path escape, a command built from untrusted text, a secret written to a file or a log, a workflow that gives a token more than it needs.
- The published text carrying something it must not: a credential, a private address or personal data.

A mistake of fact, wording or format in the document itself is an error in the standard, reported as above.

## Supported versions

The current published version is the one that is supported. A fix lands on the default branch and is announced in `CHANGELOG.md`.
