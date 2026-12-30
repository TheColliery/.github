# Advisory Pattern (TheColliery)

> The shared shape for every GitHub **repository security advisory** a series room drafts: whether a finding gets one at all, the fields GitHub needs before a CVE can be requested, the body, and who does what. Sibling of [RELEASE-PATTERN.md](./RELEASE-PATTERN.md) (the shape of a Release) and companion to [DOC-PATTERN.md](./DOC-PATTERN.md), whose CHANGELOG.md section says which fix is a `### Security` entry and whose SECURITY.md row 2 says how an advisory is announced and what `SECURITY.md` keeps of it; this file restates neither.
> Born from a measured miss (2026-11-16, owner order UMB4-033, card BB-489): the CoalWash draft `GHSA-mx8v-3554-mxjj` was about a program with the user's own rights overwriting a file in the user's own folder. It failed gate one below and was closed unpublished on 2026-11-16 (no CVE). It had also reached the owner with no severity, no CVSS vector and no CWE, so GitHub's form kept its Request CVE button disabled. The second miss is why the fields are listed below; the first is why the gates come first.

<!-- coalmine: verified 2026-11-16 · exemplar GitHub Docs, repository security advisories (the six pages in "What GitHub says", each read 2026-11-16) · revalidate 90d -->
## The gates: is this finding a vulnerability, and does it also get an advisory

**Two questions, asked in this order and answered BEFORE any draft is written** (the owner, card BB-723, 2026-12-03, amending his own rule of card BB-316 (4)). Gate one decides the CHANGELOG heading. Gate two decides whether a repository security advisory is drafted as well. A finding that fails gate one has no advisory, no `SECURITY.md` write-up and no `### Security` entry: it goes to the room's triage file and to its `CHANGELOG.md` line under `### Fixed`, and nothing else.

<!-- coalmine: verified 2026-12-03 · exemplar CVE Numbering Authority Operational Rules v4.2.1 (sections 4.1 and 4.2.2) + CVSS v3.1 Specification Document (section 2.3) + Keep a Changelog 1.1.0, each read 2026-12-03 · revalidate 90d -->
### Gate one: is it a vulnerability

**A finding that passes is a `### Security` entry in the room's CHANGELOG, always, at any severity.** [DOC-PATTERN.md](./DOC-PATTERN.md), CHANGELOG.md, says what that entry names. The owner's rule (card BB-316 (4), 2026-10-28) counts a finding an outsider can really attack. On 2026-11-06 he widened it to a screen of several criteria: use the one that fits the case, and name it in the triage file. The four are below, each cited to its own public page. Criterion 3 was read again on 2026-12-03; criteria 1, 2 and 4 stand as read on 2026-11-16.

| # | Criterion | The question it asks | Source |
|---|---|---|---|
| 1 | The house's own: an outsider triggers it | Can an OUTSIDER make it happen, through data they control: a repository the user clones, a file the user is sent, a network answer? A path where only the user supplies the data (their own configuration, a command they type) does not count. | The house rule, card BB-316 (4). |
| 2 | A security boundary is crossed | Does it violate the goal or intent of a security boundary: network to machine, one user to another? "By default, components are not considered boundaries unless explicitly named as such." | [Microsoft Security Servicing Criteria for Windows](https://www.microsoft.com/en-us/msrc/windows-security-servicing-criteria) |
| 3 | It is a vulnerability by the CVE program's definition | "An instance of one or more weaknesses in a Product that can be exploited, causing a negative impact to confidentiality, integrity, or availability; a set of conditions or behaviors that allows the violation of an explicit or implicit security policy." The house leaves out three things, each taken from a rule the program words to CNAs as SHOULD NOT ("Not recommended", its section 1.4); that they are flat exclusions here is the house's choice, not the program's. "Conditions or behaviors that do not lead to a security impact SHOULD NOT be determined to be Vulnerabilities" (4.1.2). "CNAs SHOULD NOT determine well-documented or commonly-understood non-default configuration or runtime changes made by an authorized user to be Vulnerabilities" (4.1.3.5). "Brute-force denial-of-service and brute-force resource exhaustion attacks, for example, high-rate or high-bandwidth denial-of-service attacks or jamming radio frequency spectrum, SHOULD NOT be determined to be Vulnerabilities", so a brute-force cost in time or resources is not one by itself; the same rule adds that "Failure to implement common defenses against such attacks MAY be determined to be a Vulnerability (for example, an instance of CWE-770)", a MAY ("Discretionary") from which the house has made no rule (4.1.5). | [CVE Numbering Authority Operational Rules, version 4.2.1](https://www.cve.org/resourcessupport/allresources/cnarules), approved by the CVE Board 2026-10-14, effective 2026-10-20 (read 2026-12-03 from the page's own source; the definition is the program Glossary's, and section 4.1 opens with it) |
| 4 | The attacker already has what it would gain | An attacker who already controls the machine or already runs as the user gains nothing, so it does not count: "The attacker's code, when it runs as your user account on your machine, can do anything you can do." | [Chromium security FAQ, "Why aren't compromised/infected machines in Chrome's threat model?"](https://chromium.googlesource.com/chromium/src/+/main/docs/security/faq.md) |

How the four are used:

- **The reviewer names the criterion that decided each finding, and why, in the triage file, for every finding** (the attack route if it passes, the reason it fails if it does not). A finding with no such line behind it has not passed. Criterion 3 is the definition, and a finding counts only when it meets it; criteria 1 and 2 are the two usual ways to show that it does (who can exploit the defect, and which boundary it crosses). Criterion 1 never decides alone: a defect an outsider can trigger that has no security outcome (no loss of confidentiality, integrity or availability, and no security promise made untrue) is not a vulnerability: the house applies the program's rule 4.1.2, a SHOULD NOT, as a flat exclusion. A wrong word in a report, caused by a stranger's file, is a `### Fixed` entry. Criterion 4 says what does not count.
- **An unclear case counts as attackable** and goes to CoalBoard to rule. It is never dropped on a guess.
- **Severity decides neither gate.** A LOW vulnerability is a `### Security` entry; a HIGH finding that only a program already running as the user can trigger is not. Gate two reads the promise and the impact, never the severity word or the score.

### Gate two: does the entry also get an advisory

**The question: does this vulnerability make untrue a security promise the product states or plainly implies, AND is its impact not limited?** Both yes, and more than a niche configuration reached: an advisory is drafted too. Either no, or a niche configuration only: it stops at its `### Security` entry, which is then the whole disclosure.

The line is the owner's (card BB-723). It follows a pattern he chose from one seller's policy, the Go project's, and is named as that, not as a standard: Go sorts a security issue by what it breaks and how far it reaches, not by a severity label ("violations of committed security properties" on one side; issues that "affect niche configurations, have very limited impact, or are already widely known" on the other; [Go Security Policy](https://go.dev/doc/security/policy), read 2026-12-03).

**What a promise is read FROM: the product's own shipped words at the affected version, and nothing else.**

- `README.md` (what the tool does, what it never does, its permissions row), `SECURITY.md` (its scope), the text a user or an agent reads to run it (`SKILL.md`, the command files, the documented config keys and what each may change), the product's row in [PERMISSION-MATRIX.md](./PERMISSION-MATRIX.md), and the CHANGELOG and Release lines that still stand.
- **Plainly implied** means the product ships a control whose only job is security: a question before an action implies that nothing is done before it is answered; a guard on depth, size or path implies that no input passes it; a setting a project "may only lower" implies that a cloned repository cannot raise it. The definition gate one takes says the same in its own words: "an explicit or implicit security policy".
- **Not a source:** the house's working files (a blueprint, a triage or memory file, a rule a user never sees), an intention that was never shipped, and another product's text.
- The triage line QUOTES the promise and names the file and line it stands in, or names the control that implies it. A promise nobody can point to is not one.

**What "limited" is read FROM: the worst outcome the triage line states, in the words the scoring standard already uses.** The house scores every advisory by CVSS 3.1, and that standard's impact metrics draw this line ([CVSS v3.1 Specification Document](https://www.first.org/cvss/v3-1/specification-document), section 2.3, read 2026-12-03):

| | Limited (the standard's Low, or None) | Not limited (the standard's High) |
|---|---|---|
| Confidentiality | "the attacker does not have control over what information is obtained, or the amount or kind of loss is limited" | "a total loss of confidentiality", or what is disclosed "presents a direct, serious impact" |
| Integrity | "the attacker does not have control over the consequence of a modification, or the amount of modification is limited", and the change "does not have a direct, serious impact" | "a total loss of integrity, or a complete loss of protection", or a change to some files that "would present a direct, serious consequence" |
| Availability | "Performance is reduced or there are interruptions in resource availability" | "a total loss of availability", or a loss with "a direct, serious consequence" |

- The impact is limited when all three read limited and the effect stays inside the product (the standard's Scope unchanged). One reading of not limited is enough for an advisory.
- Only the impact half is read. How hard the attack is (the standard's exploitability metrics), the score and the severity word do not enter: gate one already found that an outsider can do it.
- **A niche configuration** is one the product's own documents name as not the default, or a platform its support table does not list as validated. The CVE program's rules turn on the same split, at their own levels and for gate one's question: "CNAs SHOULD determine insecure default configuration settings to be vulnerabilities" (4.1.3), and "CNAs SHOULD NOT determine well-documented or commonly-understood non-default configuration or runtime changes made by an authorized user to be Vulnerabilities" (4.1.3.5).
- The triage line states the worst outcome, which of the three it touches, the reading of each, and whether the defect reaches more than a niche configuration. An unclear reading counts as not limited and goes to CoalBoard, as at gate one.

**What the multi-party rule nearest this question says, and where this gate is narrower.** The CVE program's rule 4.2.2.2: "CNAs SHOULD Publicly Disclose and assign a CVE ID if the Vulnerability: has the potential to cause significant harm, or requires action or risk assessment by parties other than the CNA or Supplier." It is addressed to a CNA, which for these repositories is GitHub, not the room. A `### Security` entry already makes a vulnerability Publicly Disclosed in that program's sense (its Glossary: "The publication of most vulnerability advisories, software updates, proof-of-concept exploit code, or other detailed information"). What gate two withholds for a limited finding is the advisory, and with it the route to a CVE number. That difference is the owner's choice and is named here, not hidden.

**The five rulings under this gate** (labelled illustrations; the question above decides a new case, never a likeness to one of these):

| Case | The promise, and where it stands | The worst outcome, as the card or the advisory states it | Ruling |
|---|---|---|---|
| CoalMine, card BB-708 (2026-12-03) | a cloned repository cannot force a full scan (`README.md`) | more tokens spent on the end-of-session scan; no other file read, nothing written, no network | promise untrue, impact limited: `### Security`, no advisory |
| CoalWash, card BB-718 (2026-12-03), two config keys | the user's own `localOnly` setting; the size of a re-tier run | memory text shown to a helper agent of the user's own session; a wider run that still waits for the user's press, prints its scope and has a snapshot | impact limited: `### Security`, no advisory |
| CoalBoard, card BB-717, re-opened by card BB-723 | the last question before an apply, the product's main promise | a staged fix applied with that question skipped; nothing read out or sent | promise untrue, impact not limited (the protection is lost whole): an advisory after the fact, written from what the re-measurement of the fixed text shows (run T-35a-10); no draft before that run ends |
| CoalLedger, card BB-684 (signed 2026-12-01, read again 2026-12-03) | the `doc-too-nested` depth guard | a stranger's document passes the guard three ways and runs the quadratic parse: processor time on the user's machine | first signed for an advisory under the earlier one-gate rule. Read again under this gate before anything was published: promise untrue, impact limited. The owner closed the draft unpublished: `### Security` (in `0.17.0-beta.27`), no advisory |
| CoalLedger, `GHSA-gmqp-9mmj-9grj` (T-33, published 2026-11-03) | the nesting guard | "The only effect is CPU time on the victim's machine"; nothing disclosed or changed (Availability Low) | published under the earlier one-gate rule. By this gate it reads limited. It stays: a published advisory is not withdrawn |

**The publish click is the owner's on every advisory**, by a card when a draft is ready (The seats, below). No room seat publishes one or requests a CVE.

The gates apply to every finding from a Deep Scan in every repo of both organizations (TheColliery and Kolwen-AI), and to any other vulnerability a room would announce, fixed or still unfixed at 90 days.

FORCE: MUST for both gates, in this order, and for what each triage line names; gate one's definition is the CVE program's and gate two's impact words are CVSS 3.1's, each conformed to and never re-derived. FOURTH TENSE: prose. Nothing reads a triage file for either line, nothing compares a `### Security` entry with the advisories a room holds, and nothing checks that a promise the triage line quotes still stands in the file it names.

## What GitHub says (read 2026-11-16)

Every rule below is cited to the page it comes from, read on 2026-11-16; none is from memory. GitHub's pages carry no last-updated date, so the date a seat read them is the only date there is; re-read before relying on a rule after the stamp above expires.

| Rule | Page |
|---|---|
| The form asks a title, a CVE identifier choice, a description ("including its impact"), affected products (ecosystem, package name, affected and patched versions, vulnerable functions), a severity, weaknesses (CWE), and optional credits. The page says "the fields marked with an asterisk are required" and does not say which they are. | [Creating a repository security advisory](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/fix-reported-vulnerabilities/create-repository-advisory) |
| Severity is a dropdown, or "Assess severity using CVSS" with GitHub's calculator ("GitHub calculates the score according to the Common Vulnerability Scoring System Calculator"). Credit types are Finder, Reporter, Analyst, Coordinator, Remediation developer, Remediation reviewer, Remediation verifier, Tool and Sponsor; a credited person gets a notification, and their username is public once they accept and the advisory is published. | the same page |
| Over REST, a create call requires `summary`, `description` (the response schema lists 65,535 characters as its length limit) and `vulnerabilities[]` with `package.ecosystem`; `cwe_ids`, `credits`, `vulnerable_version_range` and `patched_versions` are optional. Severity is set one of two ways: "You must choose between setting this field or cvss_vector_string", that is, one or the other, not both; `cvss_vector_string` is "The CVSS vector that calculates the severity of the advisory". The ecosystems include `other`. | [REST API endpoints for repository security advisories](https://docs.github.com/en/rest/security-advisories/repository-advisories) |
| A CVE is requested by `POST .../security-advisories/{ghsa_id}/cve`, for a public repository only, by a security manager or administrator of it. | the same page |
| "GitHub is a CVE Numbering Authority (CNA) and is authorized to assign CVE identification numbers." "GitHub usually reviews the request within 72 hours." "If your security advisory is eligible for a CVE, GitHub will reserve a CVE identification number." Requesting one "doesn't make your security advisory public"; GitHub publishes the CVE details after the advisory is public. It cannot assign one where another CNA covers the project. | [Repository security advisories (concepts), CVE identification numbers](https://docs.github.com/en/code-security/concepts/vulnerability-reporting-and-management/repository-security-advisories) |
| "Before you can publish a security advisory or request a CVE identification number, you must create a draft security advisory and provide information about the versions of your project affected by the security vulnerability." The page's two screenshots show a "Required advisory information has been provided" area of the form beside the Publish advisory and the Request CVE buttons. It also says to "add a fix version ... prior to publishing", or Dependabot alerts users "without offering any safe version to update to". Publishing deletes the temporary private fork. | [Publishing a repository security advisory](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/fix-reported-vulnerabilities/publish-repository-advisory) |
| A range is written as an operator, one space and a version (`>=`, `>`, `=`, `<=`, `<`); a lower bound first, then a comma and one space, then the upper bound; one product section per range. A patched version "cannot be smaller than the largest number in the" range, and `< n` is only for an `n` that is not vulnerable. A bare lower bound is not recommended (the implicit upper bound is infinity). A version with letters counts the letters as a pre-release marker. | [Best practices for writing repository security advisories](https://docs.github.com/en/code-security/tutorials/fix-reported-vulnerabilities/write-security-advisories) |
| The Advisory Database "supports both CVSS version 3.1 and CVSS version 4.0" (and 3.0 for an imported CVE); a maintainer's CVE uses "the CVSS version assigned by the maintainer, which can be version 3.1 or 4.0". | [About the GitHub Advisory Database](https://docs.github.com/en/code-security/security-advisories/working-with-global-security-advisories-from-the-github-advisory-database/about-the-github-advisory-database) |

**What is GitHub's requirement and what is the house's bar.** GitHub's form will not let a CVE be requested until its required advisory information is complete. The pages do not list the items, but they name the check (the form area above) and name the affected versions as a precondition of both publishing and a CVE request. On 2026-11-16 the draft `GHSA-mx8v-3554-mxjj` had no severity set and its Request CVE button was disabled. A CVSS vector sets the severity (REST page above). So **severity, set by a CVSS 3.1 vector, and the affected versions are GitHub's requirements** before a CVE request; **at least one CWE is the house's own bar**, which no page above requires.

## The fields (all of them set on the draft, before the CVE request)

| Field | The rule | Why / where it came from |
|---|---|---|
| Title (`summary`) | One plain sentence saying what an outsider could make happen, as the Summary section does. | Every house advisory has one. |
| Severity and CVSS | GitHub's requirement. Set the CVSS **vector**, `cvss_vector_string`, never the severity dropdown alone; GitHub derives the severity from the vector. **CVSS 3.1.** | All 65 house advisories that have a vector use 3.1, none 4.0 (read 2026-11-16, measured below). A mixed series would make its scores incomparable. FIRST calls 4.0 "the next generation of the Common Vulnerability Scoring System standard" ([first.org/cvss/v4-0](https://www.first.org/cvss/v4-0/), read 2026-11-16) and GitHub supports it (page above), so moving is possible, but as one series-wide decision for all rooms and a rescore of the published ones, never one room at a time. Score each metric from the finding's own trigger, and say why in the body in a `CVSS reasoning` line (eight house advisories already do). |
| CWE (`cwe_ids`) | The house's own bar: at least one. Choose the weakness the FIX removes, from the [CWE list](https://cwe.mitre.org/index.html); several only when the finding really is several. | 11 of the 64 published advisories have none (read 2026-11-16, below). |
| Ecosystem and package | Ecosystem `other`; package name the room's lower-case repository name. | 66 of 66 use `other` and the repository name. The rooms ship through plugin marketplaces and file copies (the README install rows), not a package registry, so no registry ecosystem fits. |
| Affected range (`vulnerable_version_range`) | GitHub's requirement. The first version that carries the defect, up to the last version before the fix, in GitHub's syntax: `>= first, < fixed` (or `<= last` when the fix is the next version after it). A single version is `= n`. When the first affected tag was not found by reading each tag, the body says how the range was derived. | The publishing and best-practices pages above; the house practice in `GHSA-x5wj-m7xx-8895`, whose body says "the tags between were not each read". |
| Patched version (`patched_versions`) | The one version that carries the fix, as its release tag names it. Never empty for a fixed vulnerability. For one still unfixed at 90 days it stays empty, the body says that no fix exists yet, and it is set the day a fix ships. | The publish page above (Dependabot offers a safe version only if one is set). |
| Credits (`credits`) | A person or tool account that found, reported or fixed it, with its credit type, gets the field; the person is notified and is public only when they accept. The maintainer's own review, or a scanner with no account, is a `**Credit:**` line in the body. Either way the advisory says who found it. | 0 of 66 use the field; 31 bodies say who found it (24 as a `**Credit:**` line, 7 in a sentence) and 35 say nothing (read 2026-11-16, the counting rule below). |
| CVE (`cve_id`) | Leave it empty: the CVE is requested after the draft is signed (the seats below), and GitHub fills the number itself. | DOC-PATTERN SECURITY.md row 2; 0 of 66 carry a number today. |
| Description | The body below, at most 65,535 characters. | The REST page above. |

## The body

Headings are `###`, in this order. The first four are in all 66 house advisories. `What is not known`, `Patches` and `Workarounds` are in some (8, 9 and 9 of 66) and become one shape here; `Who is affected` and `References` are in none and are new in this pattern.

| # | Heading | What it holds |
|---|---|---|
| 1 | `### Summary` | One short paragraph in plain words: what could happen, to whom, because of what, in which versions. No jargon an affected user would have to look up. |
| 2 | `### Details` | The mechanism: the code path, the file and function, what the outsider's data does there, and what the fix changes (the commits, by short hash). Data verbatim from the CHANGELOG entry and the fix commit; never a number nobody re-ran. |
| 3 | `### Proof of concept` | What was run or read to show it, and where the test lives. A finding that was only read says so in a sentence ("found by reading ... at the tags; not run as a witness"). Never a working exploit for a finding that is still unpatched. |
| 4 | `### Impact` | What is lost or exposed, and what is NOT, as two plain lists when both are true. A **limit no version closes** stays here when there is one. The `**CVSS reasoning:**` line and the CWE name (for example "CWE-78, OS Command Injection") sit at the end. |
| 5 | `### Who is affected` | New. The trigger in one line (`**Triggered by:**` what the outsider controls and what the user does), the platform or setting it needs, then `**Affected versions:**` and `**Patched version:**` copied from the fields, so the text and the fields cannot differ (the checker compares them). Today 28 of 66 bodies carry a labelled affected-versions line and 20 a labelled patched-version line; 9 carry a `**Triggered by:**` line. |
| 6 | `### Patches` | The fixed version and what it does differently, in the reader's words. |
| 7 | `### Workarounds` | What a user who cannot update can do, or "None. Upgrade." in those words. Never left out: GitHub's own page lists it. |
| 8 | `### What is not known` | Only when something is unproven (a step no test showed, a platform not tried). Named, never papered over. |
| 9 | `### References` | New. The `CHANGELOG.md` entry, the release tag, the fix commit, each as a link. GitHub's description rule names references (creating page above). |
| - | `**Credit:**` | One closing line when the credit is not in the field. |

Write in the house's plain style ([DOC-PATTERN.md](./DOC-PATTERN.md)): short sentences, no marketing word, no "we are pleased", no alarm. A reader who is a user of the tool must be able to answer three questions from the first screen: am I affected, what do I do, and how bad is it.

## The seats

The same roles the house gives a Release (a drafter, a checker, a signer, then the one who presses publish), so a room learns one shape; a gate seat comes first for an advisory:

| Seat | Who | Does |
|---|---|---|
| Gate | the room's reviewer | Writes the triage line for each finding before anyone drafts: for gate one, the criterion that decided it and why; for a finding that passed, gate two's answers (the promise quoted with the file it stands in, the worst outcome with its reading as limited or not, and whether it reaches more than a niche configuration). |
| Drafter | the room's doc-writer | Writes the body and fills every field above, from the CHANGELOG entry and the fix commit. |
| Checker | the room's reviewer | Reads the draft against this pattern, not against its author's account: both gates answered in the triage file (gate two as yes on both halves, with more than a niche configuration reached), every field set (the patched version is empty only for a vulnerability still unfixed at 90 days, and the body then says that no fix exists yet), the vector scored from the stated trigger, a CWE chosen, the range and patched version equal in the fields and the body, a credit named, a References section. A draft that fails one is bounced to the drafter with the failing row, never patched by the checker. |
| Signer | the room's department head | Creates the draft through REST (DOC-PATTERN SECURITY.md row 2) only after the checker passes, and states in its return which fields were set and who checked. |
| Publisher | the owner | Publishing the advisory and requesting its CVE are the owner's. He presses them, or main does on the owner's go for the batch, through REST, reading each back; this is the practice DOC-PATTERN SECURITY.md row 2 states. No room seat publishes or requests a CVE on its own. The CVE is requested before the advisory is published: the request does not make the advisory public (concepts page above), and GitHub adds the number after publication. |

## What the house's own advisories show (read 2026-11-16)

Read through REST with the read-only token (never printed) over the seven rooms that hold advisories: 66 advisories, 64 published (2026-11-02 to 2026-11-08), 2 closed, none a draft (`GHSA-68r3-r494-2rfg` closed 2026-11-06, `GHSA-mx8v-3554-mxjj` closed 2026-11-16). Re-derive with `GET /repos/TheColliery/<room>/security-advisories?per_page=100` for CoalMine, CoalTipple, CoalFace, CoalHearth, CoalLedger, CoalWash and CoalBoard.

**Counting rule: every count is of a field's value or a heading in the body, never of a phrase.** The patched version is counted by its own string from `patched_versions`; the range by each version number in `vulnerable_version_range`; a heading by a line that starts with it; a credit by a `**Credit:**` line, or else a sentence naming who found it (`credit`, `found by`, `reported by`, `discovered by` or `finder`, any case).

| Shared by | Measured |
|---|---|
| Body shape | `Summary`, `Details`, `Proof of concept` and `Impact` as `###` headings: 66 of 66. |
| Package | Ecosystem `other`, name the repository's lower-case name: 66 of 66. |
| Scoring | A CVSS 3.1 vector: 65 of 66 (none 4.0); AV:L (local) on 64 of the 65, the one AV:N being `GHSA-254w-jjf2-hpmc`. The one without a vector is the closed draft. |
| Range | `vulnerable_version_range` and `patched_versions` both set: 66 of 66, a single patched version each; the patched version's own string is in the body of 66, and every version number of the range in the body of 62 (at least one in 64). |

| Missed by | Measured |
|---|---|
| Severity, CVSS and CWE | The closed draft `GHSA-mx8v-3554-mxjj`: none of the three. |
| CWE | 11 of the 64 published: all 9 of CoalBoard's and 2 of CoalHearth's (`GHSA-73ff-9jwm-5675`, `GHSA-f9pv-2vp5-9rch`). |
| Credits field | 0 of 66. |
| Who found it, stated anywhere in the body | 31 of 66 do (24 a `**Credit:**` line such as "the maintainer's own review", 7 a sentence); 35 say nothing. |
| A `Who is affected` section | 0 of 66. Labelled lines in the body: `**Affected versions:**` 28, `**Patched version:**` 20, `**Triggered by:**` 9. |
| A `References` heading | 0 of 66. (3 bodies carry a link anywhere; 54 name a commit.) |
| `Patches` and `Workarounds` as headings | 9 of 66 each; the rest use bold lines or prose. |
| CVE number | 0 of 66 have one yet; GitHub adds it after a request. |

Published advisories are not rewritten to this pattern by this file. Editing one is the owner's decision, and a missing CWE or credit on a published advisory is added by a PATCH only on his word; the pattern binds drafts from now on.

## What checks this today

FOURTH TENSE: nothing mechanical. No script or gate refuses a draft without a severity, a vector, a CWE or a triage line; the only check that has fired is GitHub's own form, which disabled the Request CVE button on `GHSA-mx8v-3554-mxjj`, the latest and most public point to learn that a field is missing. The checker seat above is prose, applied by the room's reviewer. A later unit can read a draft through REST and print the missing fields; none is built.

FORCE: MUST for the two gates and what each triage line names, for severity (a CVSS 3.1 vector) and the affected range (GitHub's requirements, above), for the patched version of a fixed vulnerability, for at least one CWE (the house's own bar; GitHub's publishing page warns without a fix version but lets the advisory out), for a stated credit before a draft is signed, and for the seats; prefer for the body's heading order and wording.
