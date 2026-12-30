// TheColliery's instance (BB-28, owner 2026-10-04: "Cron Worker สำหรับ TheColliery คือ ทุกแพลตฟอร์ม ai agents"): every AI agent platform the Coal* READMEs
// and skill files name, plus the major ones none of them names yet. DATA ONLY: no function, no credential.
// Source order is the stagger: a source with everyHours=n is due when (hour + its index) % n === 0, so adding to the END keeps every earlier slot.
// Preferred sources, in order: a list of GitHub's REST API (kind `github`) or an RSS feed, a raw markdown changelog, an HTML changelog by its first headings; where a repository
// buries its stable releases under alpha or nightly tags (Codex, Gemini CLI, Qwen Code), the npm registry's `latest` manifest, which only a stable publish moves. ignoreTitle drops
// pre-release noise (nightly, alpha, SDK or desktop tags that share a repository with the platform itself).
// NOT ASKED SINCE 2026-12-24, by `until: '2026-12-23'`: `github-changelog`, the one row of github.blog.
// It stays, with its slot. It is asked again when its `until` is deleted, and that is the house's decision.
// NOT ASKED SINCE 2026-12-30, by `until: '2026-12-29'`: `gitbook-changelog`. It stays, with its slot. It is asked again when its `until` is deleted, and that is the house's decision.
// GITHUB, since 2026-12-25 (card BB-947): the rows that read feeds of github.com, the cold ones too, read GitHub's REST API, kind `github`, with the Worker secret GITHUB_PUBLIC_READ_TOKEN.
// ASKED BY CARD BB-963 (2026-12-25), the owner's named exception, not a passed check: `windsurf`, `devin`, `coderabbit-changelog` and `claude-changelog`, once a day each; only headings are kept (`keep`). By card BB-968, in the same way: `kiro`.
export default {
  instance: 'thecolliery',
  maxPerRun: 24,
  sources: [
    { id: 'claude-code', name: 'Claude Code', url: 'https://api.github.com/repos/anthropics/claude-code/releases?per_page=10', kind: 'github', everyHours: 1, tier: 'cold' },
    { id: 'codex', name: 'OpenAI Codex CLI', url: 'https://registry.npmjs.org/@openai/codex/latest', kind: 'raw', everyHours: 2, tier: 'cold' },
    { id: 'gemini-cli', name: 'Gemini CLI', url: 'https://registry.npmjs.org/@google/gemini-cli/latest', kind: 'raw', everyHours: 2 },
    { id: 'antigravity', name: 'Google Antigravity', url: 'https://antigravity.google/changelog.md', kind: 'raw', everyHours: 24 },
    { id: 'copilot-cli', name: 'GitHub Copilot CLI', url: 'https://api.github.com/repos/github/copilot-cli/releases/latest', kind: 'github', everyHours: 2, tier: 'cold' },
    { id: 'cursor', name: 'Cursor', url: 'https://cursor.com/changelog/rss.xml', kind: 'rss', everyHours: 24 },
    { id: 'cline', name: 'Cline', url: 'https://api.github.com/repos/cline/cline/releases?per_page=10', kind: 'github', everyHours: 2, ignoreTitle: '^sdk/|^SDK|^Desktop|^CLI|^archive/' },
    { id: 'windsurf', name: 'Windsurf (Devin Desktop)', url: 'https://docs.devin.ai/desktop/changelog.md', kind: 'raw', keyPattern: '\\*\\*v\\d+\\.\\d+\\.\\d+\\*\\*', everyHours: 24, card: 'BB-963', keep: 'headings' },
    { id: 'devin', name: 'Devin', url: 'https://docs.devin.ai/release-notes/overview.md', kind: 'raw', everyHours: 24, card: 'BB-963', keep: 'headings' },
    { id: 'kiro', name: 'Kiro', url: 'https://kiro.dev/changelog/', kind: 'headings', everyHours: 24, card: 'BB-968', keep: 'headings' },
    { id: 'augment', name: 'Augment Code', url: 'https://www.augmentcode.com/changelog', kind: 'headings', everyHours: 24 },
    { id: 'goose', name: 'Goose', url: 'https://api.github.com/repos/aaif-goose/goose/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '^gdk-|^windows-installer-test', bodyCap: 196608 },
    { id: 'amp', name: 'Amp', url: 'https://ampcode.com/news.rss', kind: 'rss', everyHours: 6 },
    { id: 'opencode', name: 'OpenCode', url: 'https://api.github.com/repos/anomalyco/opencode/releases?per_page=10', kind: 'github', everyHours: 2, ignoreTitle: '^vscode-|^github-v|^process-daemon', bodyCap: 196608 },
    { id: 'roo-code', name: 'Roo Code', url: 'https://api.github.com/repos/RooCodeInc/Roo-Code/releases?per_page=10', kind: 'github', everyHours: 6 },
    { id: 'kilo-code', name: 'Kilo Code', url: 'https://api.github.com/repos/Kilo-Org/kilocode/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '^kilo-v2-checkpoints|^jetbrains\\b', bodyCap: 196608 },
    { id: 'continue', name: 'Continue', url: 'https://api.github.com/repos/continuedev/continue/releases?per_page=10', kind: 'github', everyHours: 12 },
    { id: 'aider', name: 'Aider', url: 'https://api.github.com/repos/Aider-AI/aider/releases?per_page=10', kind: 'github', everyHours: 12, ignoreTitle: 'dev' },
    { id: 'qwen-code', name: 'Qwen Code', url: 'https://registry.npmjs.org/@qwen-code/qwen-code/latest', kind: 'raw', everyHours: 6 },
    { id: 'openhands', name: 'OpenHands', url: 'https://api.github.com/repos/OpenHands/OpenHands/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '-r[0-9]+$', bodyCap: 196608 },
    { id: 'mistral-vibe', name: 'Mistral Vibe', url: 'https://api.github.com/repos/mistralai/mistral-vibe/releases?per_page=10', kind: 'github', everyHours: 6, tier: 'cold' },
    // rows that read to 192 KB: their lists hold long entries, and a kept one can stand behind several ignored ones (UMB4-388)
    { id: 'crush', name: 'Crush', url: 'https://api.github.com/repos/charmbracelet/crush/releases?per_page=10', kind: 'github', everyHours: 12, ignoreTitle: 'nightly', bodyCap: 196608 },
    { id: 'zed', name: 'Zed', url: 'https://api.github.com/repos/zed-industries/zed/releases?per_page=10', kind: 'github', everyHours: 12, ignoreTitle: 'nightly|staging|-pre|^[a-z]+-v', bodyCap: 196608 },
    // the Coal* editor's survey (2026-11-19a): Jules leaves after 2026-12-31, a dated drop (the cron stops reading it on 2027-01-01; the row is deleted later)
    { id: 'jules', name: 'Google Jules', url: 'https://jules.google/docs/changelog.md', kind: 'raw', everyHours: 12, until: '2026-12-31' },
    // UMB4-230: GitHub's six label feeds (UMB2-014; copilot, Actions, application security, supply chain security, platform governance, account management) are cut: on 2026-12-06 each URL answered 301 to the unfiltered changelog feed at blog.github.com/changelog/feed/, and the big row's own URL answers the same 301, so the `github-changelog` row below reads the same body. A restored filtered feed needs the depth-and-cadence comparison again (ANTENNA.md section 5).
    // BB-112 / Issues 39-42, main's ruling 2026-10-09: the Cloudflare surfaces THIS account runs (the watcher, the release mirror and the inbox Workers, KV, R2, Email Routing, Registrar, DNS), appended at the END so no earlier slot moves.
    // The status HISTORY by id (an incident that opened and closed between two hourly reads still shows), the per-product changelog feeds of the six products, and the four pages that size the Workers (Free plan limits and pricing, hashed from their .md form).
    // Not here, by the same ruling: the GitHub release feeds, the One Client feed and Workers AI belong to the commercial hub's list (kolwen.mjs).
    { id: 'github-changelog', name: 'GitHub changelog', url: 'https://github.blog/changelog/feed/', kind: 'rss', everyHours: 2, until: '2026-12-23' },
    { id: 'coderabbit-changelog', name: 'CodeRabbit changelog', url: 'https://docs.coderabbit.ai/changelog.md', kind: 'raw', everyHours: 24, card: 'BB-963', keep: 'headings' },
    { id: 'skillspector', name: 'NVIDIA SkillSpector releases', url: 'https://api.github.com/repos/NVIDIA/SkillSpector/releases?per_page=10', kind: 'github', everyHours: 24, tier: 'cold' },
    { id: 'git-for-windows', name: 'Git for Windows releases', url: 'https://api.github.com/repos/git-for-windows/git/releases?per_page=10', kind: 'github', everyHours: 24, tier: 'cold' },
    { id: 'mcp-spec', name: 'Model Context Protocol specification releases', url: 'https://api.github.com/repos/modelcontextprotocol/modelcontextprotocol/releases?per_page=10', kind: 'github', everyHours: 24, tier: 'cold' },
    { id: 'nodejs-security', name: 'Node.js security releases', url: 'https://nodejs.org/en/feed/vulnerability.xml', kind: 'rss', everyHours: 24, tier: 'cold' },
    { id: 'gitbook-changelog', name: 'GitBook changelog', url: 'https://gitbook.com/docs/changelog/rss.xml', kind: 'rss', everyHours: 24, tier: 'cold', until: '2026-12-29' },
    // the Coal* editor's survey (2026-11-19a): the releases feed (claude-code, cold) omits the hook and -p lines that CHANGELOG.md carries; keyed on its newest version heading, so an edit inside an entry is no news
    { id: 'claude-code-changelog', name: 'Claude Code (CHANGELOG.md)', url: 'https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md', kind: 'raw', keyPattern: '## \\d+\\.\\d+\\.\\d+', everyHours: 24 },
    // CWK3-020 (a), main's ruling 2026-11-27 (order 27e): the detector for the SkillEvaluator mover row; only a release title is news, a `stable:` channel commit and a bare tag are not
    { id: 'skillevaluator', name: 'NVIDIA SkillEvaluator', url: 'https://api.github.com/repos/NVIDIA/SkillEvaluator/releases?per_page=10', kind: 'github', everyHours: 24, ignoreTitle: '^(?!SkillEvaluator v\\d)', bodyCap: 196608 },
    // UMB4-120 (the owner's BB-640, 2026-11-28): a new IANA tz release, the day it is published, because a refund window ends in the customer's own zone and a rule change inside an open window moves its end.
    // The maintainer's tags feed (public, no token, read 2026-11-28: HTTP 200, ten entries, every title a bare tag of four digits and a letter); only such a tag is news, a release candidate or any other tag is not.
    { id: 'iana-tz', name: 'IANA tz database releases', url: 'https://api.github.com/repos/eggert/tz/tags?per_page=10', kind: 'github', everyHours: 24, ignoreTitle: '^(?!\\d{4}[a-z]{1,2}$)' },
    // UMB4-122 (a) (the owner 2026-11-28): a new release of CISA's ScubaGear, the week it is published. The SCuBA Microsoft 365 baselines live in the same repository as the tool and change with its releases (v2.0.0, 2026-10-22,
    // retired the Defender baseline into the Security Suite baseline), and the Kolwen tenant checklist is a snapshot of one baseline version. The releases feed is public, no token (read 2026-11-29: HTTP 200, ten entries, every title a bare tag).
    { id: 'scubagear', name: 'CISA ScubaGear releases (the SCuBA Microsoft 365 baselines)', url: 'https://api.github.com/repos/cisagov/ScubaGear/releases?per_page=10', kind: 'github', everyHours: 24, bodyCap: 196608 },
    // UMB4-230 (the owner 2026-12-06 11:2x): Claude's product-wide changelog, "New features and improvements across Claude" (20 entries on its first page, each at /changelog/<slug>; no feed: /changelog/rss.xml, /feed,
    // .md and /rss each 404, read 2026-12-06). One HTML page of ~700 KB whose first entry link stands at ~78 KB, so the row reads further than the default 64 KB (bodyCap) and keys on the newest entry's OWN slug
    // (an entry is news once while it is among the source's last eight keys, whatever its heading says; the watcher keeps eight, so a slug that falls out of them and becomes newest again is reported again; since 2026-12-25 it is a card row, compared with its last read alone, on every slug and heading it reads: `keep: 'headings'` in the README); a page whose first link leaves the cap is a loud "no entry found". The page lists newest first (read 2026-12-06: Dec 4, 2026 first). Once a day, as its card allows.
    { id: 'claude-changelog', name: 'Claude changelog (all products)', url: 'https://claude.com/changelog', kind: 'raw', keyPattern: '(?<=href="/changelog/)[a-z0-9][a-z0-9-]*(?=")', bodyCap: 163840, everyHours: 24, card: 'BB-963', keep: 'headings' },
    // 2026-12-30: what will change on GitHub's hosted runners (a shell, a tool's version, an image's end), told in issues with this label weeks ahead and in no release. Newest first, open and closed ones alike.
    { id: 'runner-images-announcements', name: 'GitHub Actions runner images (announcements)', url: 'https://api.github.com/repos/actions/runner-images/issues?labels=Announcement&state=all&per_page=10', kind: 'github', everyHours: 12 },
  ],
};
