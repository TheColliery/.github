# Installing Coal* skills on claude.ai (web / desktop app)

claude.ai can run **custom skills**: a ZIP containing a `SKILL.md` (YAML frontmatter with `name` + `description`), uploaded in the app under **Customize > Skills** (the vendor's page, read 2026-10-02). Two limits to know up front:

- **Per-user**—an uploaded skill is yours alone (an Enterprise owner can provision org-wide; nobody else can).
- **No sync**—claude.ai skills are separate from Claude Code and the API. The same skill = separate installs per surface.

> [!IMPORTANT]
> **The install mechanics below are partly verified: one Coal* ZIP has been uploaded end-to-end on claude.ai per room that tried, CoalMine's `rot-canary.zip` and CoalLedger's `doc-rot.zip`, 2026-10-09, two accounts each (accepted, scan passed, listed under Created by you); the other ZIPs, a lower-case `skill.md` and the 201-byte description case are untested.** **Those two ZIPs held no `LICENSE` and no `NOTICE`. The canon workflow now puts both into the skill's folder. On 2026-12-25 one trial `rot-canary.zip` was uploaded in the Claude desktop app and accepted for a ZIP of this layout, packed on Windows; no upload of a ZIP that the workflow itself packed is on record yet.** The vendor's skills page, fetched as raw markdown on 2026-10-02, states three things this file now follows: the upload place is **Customize > Skills**; the ZIP must contain the skill folder itself as its top level (`<skill-name>/SKILL.md`), and a `SKILL.md` at the root of the ZIP "isn't recognized as a skill"; and the description limit is **1,024 characters**. The plan requirements and the rest of the upload flow were last checked 2026-07-16 and are version-sensitive—claude.ai moves—so follow whatever the app currently shows. The tier of a row below moves when one real upload of that tool's ZIP is on record: until then "Works" in the capability table means the skill's own text is built to work in that sandbox, not that an upload has been verified.

## Install

### Which ZIP to start with

**Start with CoalMine's `rot-canary.zip`.** Each ZIP is named after its canary (`rot-canary.zip` holds `rot-canary`), so take the ZIP for the check you want, or start with `rot-canary.zip`, the general code-health scan and the ZIP confirmed by upload. Download it from [CoalMine's Releases](https://github.com/TheColliery/CoalMine/releases) and upload it under **Customize > Skills** (the steps are below). Manual invocation only: claude.ai has no hooks, so you ask for the scan by name.

What is on record: confirmed 2026-10-09 by uploading `rot-canary.zip` (the v3.22.2 asset, one of nine ZIPs built the same way) in two accounts: accepted, security scan passed, listed under "Created by you". Not tested: a lower-case `skill.md`, the 201-byte description case (`telemetry-canary`), and the other eight ZIPs. These are CoalMine's own figures, from its README (Option A3 and its claude.ai row, read at commit `7953b7d` by REST on 2026-11-09); that README is where they are kept current, so check it when this page and a Release disagree. One more record is this page's own: on 2026-12-25 a trial `rot-canary.zip` that holds a `LICENSE` and a `NOTICE` beside its `SKILL.md`, as the canon workflow now builds them, was uploaded in the Claude desktop app: accepted for a ZIP of this layout, packed on Windows, and listed. The ZIPs that the workflow packs on its runner have not been uploaded yet.

### Two ways to get the ZIP

Two ways to get the ZIP—which one applies depends on the tool.

**Fastest, where a Release ships one (read the caveat at the end of this paragraph first):** CoalMine and CoalFace attach pre-built ZIPs to every Release (one per CoalMine canary, one for CoalFace) plus a `SHA256SUMS.txt`. Open the Release's Assets, download the skill's `.zip`, verify it against `SHA256SUMS.txt` (one ZIP: `grep " <name>.zip$" SHA256SUMS.txt | sha256sum -c -`; all of them downloaded: `sha256sum --ignore-missing -c SHA256SUMS.txt`, because the plain `sha256sum -c` reports every ZIP not in the folder as FAILED; the checksum file catches a download corrupted in transit; it sits beside the ZIP on the same host, so it cannot prove the Release itself was not tampered with. The Releases checked on 2026-11-06 (CoalMine v3.26.0, CoalFace v0.15.0) carry no build attestation, so no attestation check applies yet; where a Release carries a signed build attestation, `gh attestation verify <zip> -R TheColliery/<repo>` is the check that proves which workflow built it), then upload it. No build step. CoalLedger's version of this is in progress and has not shipped on a stable Release yet; every other tool in the table below is either excluded from claude.ai entirely or has no ZIP workflow. **Caveat (2026-10-02):** the ZIPs on the Releases published so far were built by a step that zipped each skill folder's contents, so their `SKILL.md` sits at the archive root, which the vendor says is not recognized as a skill. The canon workflow now zips the folder itself and fails the run when an archive does not hold `<name>/SKILL.md`; checked 2026-11-06, the latest Release ZIPs of CoalMine (v3.26.0) and CoalFace (v0.15.0) already hold `<skill-name>/SKILL.md`, so this caveat no longer applies to them. Older Releases may still hold the old layout: check any ZIP before uploading it (`unzip -Z1 <file>.zip`: every entry starts with `<skill-name>/`) or use the build-it-yourself way below.

**Always works, any tool:** build it yourself—every skill folder in the repos already IS the package.

1. Get the repo (green **Code** button → *Download ZIP*, or `git clone`).
2. Take one skill folder from `plugin/skills/`—e.g. `plugin/skills/rot-canary/`. Keep its `references/` subfolder inside.
3. Zip **that folder**, so the archive contains `rot-canary/SKILL.md` and not a bare `SKILL.md`.
4. In claude.ai, go to **Customize > Skills** and upload that ZIP. Repeat per skill (per-user, remember).

Use `plugin/skills/`, not `skills/`—the top-level source tree still holds unexpanded template markers, so a ZIP built from it ships broken text.

To update, rebuild the folder (or download the newer Release ZIP) and re-upload—claude.ai has no auto-update and no config file; **re-uploading is how a skill changes on this surface**.

## Which Coal* skills work here

claude.ai runs a skill's `SKILL.md` in a code-execution sandbox—**no hooks, no subagents, no worker-model pick**. That gates the series by capability:

| Tool | On claude.ai | Why |
|---|---|---|
| **CoalMine** (9 canaries) | Works—manual invocation | The canaries read + analyze; that is exactly what the sandbox does. The Claude-Code hook automation (session-end auto-scan, conductor) does not exist here—you invoke a canary by asking for it. |
| **CoalLedger** (docs canaries) | Works—manual invocation | Read+analyze like CoalMine, with one difference: `doc-structure` RUNS a bundled Node engine, so ZIP the built `plugin/skills/doc-structure/` folder (the engine rides inside it at `lib/`) and keep code execution on. |
| **CoalFace** | Works—sequential degrade | No subagents, so the contract's built-in degrade path runs: scout → units in order → QC → apply, one lane. You keep the discipline (scout, partition, QC, receipt) and none of the parallel speed. |
| **CoalWash** | Held back | Its safety property is code-enforced—the fidelity gate and snapshot/undo that make a memory rewrite reversible. On a surface where that engine cannot be relied on to run, you would get the judgment layer without the enforcement layer. Revisit when the tool reaches stable and the engine is confirmed to run here. |
| **CoalBoard** | Not ported | The board's value is **blind parallel lenses** (decorrelation). claude.ai has no subagent isolation—sequential "lenses" in one context anchor on each other, which silently destroys the one thing the board sells. An honest no-port beats a fake board, so no CoalBoard ZIP is built, ever. |
| **CoalTipple** | Not portable | Routing actuates by picking a spawned worker's model; no spawn tool exists here. |
| **CoalHearth** | Not portable | Its engine is lifecycle hooks (Claude Code + Antigravity 2.0); claude.ai has no hook engine. |

## Why there is no separate "claude.ai edition"

A ZIP you build is the shipped skill folder, unmodified. That is deliberate: **the platform difference belongs in the skill body, not in a second edition of it.** A Coal\* skill states its own capability branch once—"auto-wired where the platform has hooks, manual elsewhere", "no fan-out → degrade to a sequential pipeline"—so the same text is true on every surface and there is no adapted copy to keep in sync.

Two rules follow, and they bind the skills, not the packaging:

- **A skill folder must be self-contained.** Your upload is only that folder, so a `SKILL.md` that points outside it (a sibling `scripts/` directory, a plugin-root path) ships a dangling instruction. CI refuses to package such a skill rather than publish a broken one.
- **A platform claim is capability-keyed, never platform-hardcoded.** "Has hooks → wire hooks; no hooks → manual" survives a platform gaining hooks later; "on claude.ai, manual" does not.

## Honest frame

On claude.ai you get each skill's **manual core**—the contract text driving the model. The automation layer (hooks that trigger scans, conductors that nudge, per-worker routing) is Claude Code's, and no equivalent exists in this sandbox. Only the two ZIPs named in the box above have had a real upload end-to-end on claude.ai; every other package has not, and its tier moves to validated on its first real upload, not before. If a hookless platform later gains hooks or subagents, the capability ladder moves that platform up: the gate is capability, never a hardcoded platform list.
