// TheColliery's instance (BB-28, owner 2026-10-04: "Cron Worker สำหรับ TheColliery คือ ทุกแพลตฟอร์ม ai agents"): every AI agent platform the Coal* READMEs
// and skill files name, plus the major ones none of them names yet. DATA ONLY: no function, no credential (a source that needs one is a gap, not an entry).
// Source order is the stagger: a source with everyHours=n is due when (hour + its index) % n === 0, so adding to the END keeps every earlier slot.
// Preferred sources, in order: a releases.atom feed or an RSS feed, a raw markdown changelog, an HTML changelog by its first headings; where a repository
// buries its stable releases under alpha or nightly tags (Codex, Gemini CLI, Qwen Code), the npm registry's `latest` manifest, which only a stable publish moves. ignoreTitle drops
// pre-release noise (nightly, alpha, SDK or desktop tags that share a repository with the platform itself).
// NOT ASKED SINCE 2026-12-24, by `until: '2026-12-23'`: `github-changelog`, the one row of github.blog.
// The row stays, with its slot. It is asked again when its `until` is deleted, and that is the house's decision for each row.
// NOT ASKED SINCE 2026-12-25, by `until: '2026-12-24'`: every row of github.com, the cold ones too. Each row stays, with its slot, and comes back as a row of the REST API.
export default {
  instance: 'thecolliery',
  maxPerRun: 24,
  sources: [
    { id: 'claude-code', name: 'Claude Code', url: 'https://github.com/anthropics/claude-code/releases.atom', kind: 'atom', everyHours: 1, tier: 'cold', until: '2026-12-24' },
    { id: 'codex', name: 'OpenAI Codex CLI', url: 'https://registry.npmjs.org/@openai/codex/latest', kind: 'raw', everyHours: 2, tier: 'cold' },
    { id: 'gemini-cli', name: 'Gemini CLI', url: 'https://registry.npmjs.org/@google/gemini-cli/latest', kind: 'raw', everyHours: 2 },
    { id: 'antigravity', name: 'Google Antigravity', url: 'https://antigravity.google/changelog.md', kind: 'raw', everyHours: 24 },
    { id: 'copilot-cli', name: 'GitHub Copilot CLI', url: 'https://github.com/github/copilot-cli/releases.atom', kind: 'atom', everyHours: 2, ignoreTitle: '-\\d+\\s*$', tier: 'cold', until: '2026-12-24' },
    { id: 'cursor', name: 'Cursor', url: 'https://cursor.com/changelog/rss.xml', kind: 'rss', everyHours: 24 },
    { id: 'cline', name: 'Cline', url: 'https://github.com/cline/cline/releases.atom', kind: 'atom', everyHours: 2, ignoreTitle: '^sdk/|^SDK|^Desktop|^CLI|^archive/', until: '2026-12-24' },
    { id: 'windsurf', name: 'Windsurf (Devin Desktop)', url: 'https://docs.devin.ai/desktop/changelog.md', kind: 'raw', keyPattern: '\\*\\*v\\d+\\.\\d+\\.\\d+\\*\\*', everyHours: 6 },
    { id: 'devin', name: 'Devin', url: 'https://docs.devin.ai/release-notes/overview.md', kind: 'raw', everyHours: 6 },
    { id: 'kiro', name: 'Kiro', url: 'https://kiro.dev/changelog/', kind: 'headings', everyHours: 6 },
    { id: 'augment', name: 'Augment Code', url: 'https://www.augmentcode.com/changelog', kind: 'headings', everyHours: 6 },
    { id: 'goose', name: 'Goose', url: 'https://github.com/aaif-goose/goose/releases.atom', kind: 'atom', everyHours: 6, ignoreTitle: '^gdk-|^windows-installer-test', until: '2026-12-24' },
    { id: 'amp', name: 'Amp', url: 'https://ampcode.com/news.rss', kind: 'rss', everyHours: 6 },
    { id: 'opencode', name: 'OpenCode', url: 'https://github.com/anomalyco/opencode/releases.atom', kind: 'atom', everyHours: 2, ignoreTitle: '^vscode-|^github-v|^process-daemon', until: '2026-12-24' },
    { id: 'roo-code', name: 'Roo Code', url: 'https://github.com/RooCodeInc/Roo-Code/releases.atom', kind: 'atom', everyHours: 6, until: '2026-12-24' },
    { id: 'kilo-code', name: 'Kilo Code', url: 'https://github.com/Kilo-Org/kilocode/releases.atom', kind: 'atom', everyHours: 6, ignoreTitle: '^kilo-v2-checkpoints|^jetbrains\\b', until: '2026-12-24' },
    { id: 'continue', name: 'Continue', url: 'https://github.com/continuedev/continue/releases.atom', kind: 'atom', everyHours: 12, until: '2026-12-24' },
    { id: 'aider', name: 'Aider', url: 'https://github.com/Aider-AI/aider/releases.atom', kind: 'atom', everyHours: 12, ignoreTitle: 'dev', until: '2026-12-24' },
    { id: 'qwen-code', name: 'Qwen Code', url: 'https://registry.npmjs.org/@qwen-code/qwen-code/latest', kind: 'raw', everyHours: 6 },
    { id: 'openhands', name: 'OpenHands', url: 'https://github.com/OpenHands/OpenHands/releases.atom', kind: 'atom', everyHours: 6, ignoreTitle: '-r[0-9]+$', until: '2026-12-24' },
    { id: 'mistral-vibe', name: 'Mistral Vibe', url: 'https://github.com/mistralai/mistral-vibe/releases.atom', kind: 'atom', everyHours: 6, tier: 'cold', until: '2026-12-24' },
    // crush, skillevaluator and scubagear read to 192 KB: their first kept entry ended at 84,287, 91,319 and 95,627 bytes on 2026-12-21, past the 64 KB default (UMB4-388)
    { id: 'crush', name: 'Crush', url: 'https://github.com/charmbracelet/crush/releases.atom', kind: 'atom', everyHours: 12, ignoreTitle: 'nightly', bodyCap: 196608, until: '2026-12-24' },
    { id: 'zed', name: 'Zed', url: 'https://github.com/zed-industries/zed/releases.atom', kind: 'atom', everyHours: 12, ignoreTitle: 'nightly|staging|-pre|^[a-z]+-v', until: '2026-12-24' },
    // the Coal* editor's survey (2026-11-19a): Jules leaves after 2026-12-31, a dated drop (the cron stops reading it on 2027-01-01; the row is deleted later)
    { id: 'jules', name: 'Google Jules', url: 'https://jules.google/docs/changelog.md', kind: 'raw', everyHours: 12, until: '2026-12-31' },
    // UMB4-230: GitHub's six label feeds (UMB2-014; copilot, Actions, application security, supply chain security, platform governance, account management) are cut: on 2026-12-06 each URL answered 301 to the unfiltered changelog feed at blog.github.com/changelog/feed/, and the big row's own URL answers the same 301, so the `github-changelog` row below reads the same body. A restored filtered feed needs the depth-and-cadence comparison again (ANTENNA.md section 5).
    // BB-112 / Issues 39-42, main's ruling 2026-10-09: the Cloudflare surfaces THIS account runs (the watcher, the release mirror and the inbox Workers, KV, R2, Email Routing, Registrar, DNS), appended at the END so no earlier slot moves.
    // The status HISTORY by id (an incident that opened and closed between two hourly reads still shows), the per-product changelog feeds of the six products, and the four pages that size the Workers (Free plan limits and pricing, hashed from their .md form).
    // Not here, by the same ruling: the GitHub release feeds, the One Client feed and Workers AI belong to the commercial hub's list (kolwen.mjs).
    { id: 'github-changelog', name: 'GitHub changelog', url: 'https://github.blog/changelog/feed/', kind: 'rss', everyHours: 2, until: '2026-12-23' },
    { id: 'coderabbit-changelog', name: 'CodeRabbit changelog', url: 'https://docs.coderabbit.ai/changelog.md', kind: 'raw', everyHours: 6 },
    { id: 'skillspector', name: 'NVIDIA SkillSpector releases', url: 'https://github.com/NVIDIA/SkillSpector/releases.atom', kind: 'atom', everyHours: 24, tier: 'cold', until: '2026-12-24' },
    { id: 'git-for-windows', name: 'Git for Windows releases', url: 'https://github.com/git-for-windows/git/releases.atom', kind: 'atom', everyHours: 24, tier: 'cold', until: '2026-12-24' },
    { id: 'mcp-spec', name: 'Model Context Protocol specification releases', url: 'https://github.com/modelcontextprotocol/modelcontextprotocol/releases.atom', kind: 'atom', everyHours: 24, tier: 'cold', until: '2026-12-24' },
    { id: 'nodejs-security', name: 'Node.js security releases', url: 'https://nodejs.org/en/feed/vulnerability.xml', kind: 'rss', everyHours: 24, tier: 'cold' },
    { id: 'gitbook-changelog', name: 'GitBook changelog', url: 'https://gitbook.com/docs/changelog/rss.xml', kind: 'rss', everyHours: 24, tier: 'cold' },
    // the Coal* editor's survey (2026-11-19a): the releases feed (claude-code, cold) omits the hook and -p lines that CHANGELOG.md carries; keyed on its newest version heading, so an edit inside an entry is no news
    { id: 'claude-code-changelog', name: 'Claude Code (CHANGELOG.md)', url: 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md', kind: 'raw', keyPattern: '## \\d+\\.\\d+\\.\\d+', everyHours: 24 },
    // CWK3-020 (a), main's ruling 2026-11-27 (order 27e): the detector for the SkillEvaluator mover row; only a release title is news, a `stable:` channel commit and a bare tag are not
    { id: 'skillevaluator', name: 'NVIDIA SkillEvaluator', url: 'https://github.com/NVIDIA/SkillEvaluator/releases.atom', kind: 'atom', everyHours: 24, ignoreTitle: '^(?!SkillEvaluator v\\d)', bodyCap: 196608, until: '2026-12-24' },
    // UMB4-120 (the owner's BB-640, 2026-11-28): a new IANA tz release, the day it is published, because a refund window ends in the customer's own zone and a rule change inside an open window moves its end.
    // The maintainer's tags feed (public, no token, read 2026-11-28: HTTP 200, ten entries, every title a bare tag of four digits and a letter); only such a tag is news, a release candidate or any other tag is not.
    { id: 'iana-tz', name: 'IANA tz database releases', url: 'https://github.com/eggert/tz/tags.atom', kind: 'atom', everyHours: 24, ignoreTitle: '^(?!\\d{4}[a-z]{1,2}$)', until: '2026-12-24' },
    // UMB4-122 (a) (the owner 2026-11-28): a new release of CISA's ScubaGear, the week it is published. The SCuBA Microsoft 365 baselines live in the same repository as the tool and change with its releases (v2.0.0, 2026-10-22,
    // retired the Defender baseline into the Security Suite baseline), and the Kolwen tenant checklist is a snapshot of one baseline version. The releases feed is public, no token (read 2026-11-29: HTTP 200, ten entries, every title a bare tag).
    { id: 'scubagear', name: 'CISA ScubaGear releases (the SCuBA Microsoft 365 baselines)', url: 'https://github.com/cisagov/ScubaGear/releases.atom', kind: 'atom', everyHours: 24, bodyCap: 196608, until: '2026-12-24' },
    // UMB4-230 (the owner 2026-12-06 11:2x): Claude's product-wide changelog, "New features and improvements across Claude" (20 entries on its first page, each at /changelog/<slug>; no feed: /changelog/rss.xml, /feed,
    // .md and /rss each 404, read 2026-12-06). One HTML page of ~700 KB whose first entry link stands at ~78 KB, so the row reads further than the default 64 KB (bodyCap) and keys on the newest entry's OWN slug
    // (an entry is news once while it is among the source's last eight keys, whatever its heading says; the watcher keeps eight, so a slug that falls out of them and becomes newest again is reported again); a page whose first link leaves the cap is a loud "no entry found". The page lists newest first (read 2026-12-06: Dec 4, 2026 first). Every 6 hours, like the platform changelogs.
    { id: 'claude-changelog', name: 'Claude changelog (all products)', url: 'https://claude.com/changelog', kind: 'raw', keyPattern: '(?<=href="/changelog/)[a-z0-9][a-z0-9-]*(?=")', bodyCap: 163840, everyHours: 6 },
  ],
};
