// Kolwen's instance (BB-28, owner 2026-10-04: "Cron Worker สำหรับ Kolwen คือ Cloudflare GitHub CodeRabbit Claude Code"): the four things the commercial hub
// builds on. DATA ONLY: no function, no credential. The same watcher code as TheColliery's instance; only this list differs. Deployed on the Kolwen account
// by the LLM chief with `node scripts/watcher/deploy-payload.mjs kolwen --from <sender>` (see README.md).
// Order is the stagger: a source with everyHours=n is due when (hour + its index) % n === 0, so adding to the END keeps every earlier slot.
// The busiest hour of the week asks for the number the test prints in its failure message, against maxPerRun and the Free plan's 50 subrequests. No source count is written here: a test refuses one.
// NOT ASKED SINCE 2026-12-24, by `until: '2026-12-23'`: every row of a host under cloudflare.com, and the rows `openai-news`, `openai-status`, `openrouter-blog` and `xai-news`.
// Each row stays, with its slot. It is asked again when its `until` is deleted, and that is the house's decision for each row. cloudflarestatus.com is another host.
// NOT ASKED SINCE 2026-12-25, by `until: '2026-12-24'`: the row `terms-thaillm`. It stays, with its slot.
// NOT ASKED SINCE 2026-12-30, by `until: '2026-12-29'`: `nvidia-dev-blog`, `deepseek-status`, `perplexity-changelog`, `sarvam-blog`, `colab-blog` and `terms-nvidia-api-trial`.
// Each stays, with its slot. It is asked again when its `until` is deleted, and that is the house's decision for each row.
// ONCE A DAY, since 2026-12-30: every row of aistudio.google.com, console.groq.com and docs.mistral.ai, and the .md pages of platform.claude.com.
// GITHUB, since 2026-12-25 (card BB-947): the rows that read feeds of github.com read GitHub's REST API, kind `github`, with the Worker secret GITHUB_PUBLIC_READ_TOKEN.
// ASKED BY A CARD, each the owner's named exception, not a passed check. BB-915 (2026-12-24): `openrouter-models` and the terms pages of OpenRouter, OpenAI, Anthropic, CodeRabbit, MEGA, RunPod and FourCorners that carry it.
// BB-968 (2026-12-25): `anthropic-api-notes`, `anthropic-status`, `deepseek-updates`, `groq-status` and `claude-dev-blog`, of which only headings or the titles of entries are kept.
// BB-963 (2026-12-25): `anthropic-news` and `anthropic-engineering`, of which only headings are kept (`keep`). The terms pages are asked once a week, but those of MEGA, RunPod and FourCorners once a day, as every other card row,
// one request each and no redirect followed. A terms page is read to the ceiling (`bodyCap`), because its paragraphs decide whether it changed (card BB-962).
// A row that is refused, challenged or redirected is asked no more until its `cleared` names the day it was held, which main writes after the owner has answered. watcher.mjs holds these bounds
// (its note on a card row); a test holds the pace.
export default {
  instance: 'kolwen',
  maxPerRun: 24,
  sources: [
    { id: 'cloudflare-changelog', name: 'Cloudflare changelog', url: 'https://developers.cloudflare.com/changelog/rss/index.xml', kind: 'rss', everyHours: 2, until: '2026-12-23' },
    { id: 'cloudflare-blog', name: 'Cloudflare blog', url: 'https://blog.cloudflare.com/rss/', kind: 'rss', everyHours: 6, until: '2026-12-23' },
    // UMB-460 (1): the beat's rows, in the order of LLMWorks/warehouse/antenna-beat-2026-10.md section 2 (row 1 first), each read once on 2026-10-05.
    { id: 'anthropic-api-notes', name: 'Anthropic · Claude Platform release notes', url: 'https://platform.claude.com/docs/en/release-notes/feed.xml', kind: 'rss', bodyCap: 262144, everyHours: 24, card: 'BB-968', keep: 'headings' },
    { id: 'anthropic-deprecations', name: 'Anthropic · model deprecations', url: 'https://platform.claude.com/docs/en/about-claude/model-deprecations.md', kind: 'raw', everyHours: 24 },
    { id: 'anthropic-pricing', name: 'Anthropic · API pricing', url: 'https://platform.claude.com/docs/en/about-claude/pricing.md', kind: 'raw', everyHours: 24 },
    { id: 'anthropic-models', name: 'Anthropic · models overview', url: 'https://platform.claude.com/docs/en/models/overview.md', kind: 'raw', everyHours: 24 },
    { id: 'anthropic-news', name: 'Anthropic · newsroom', url: 'https://www.anthropic.com/news', kind: 'headings', everyHours: 24, card: 'BB-963', keep: 'headings' },
    { id: 'anthropic-status', name: 'Anthropic · Claude status', url: 'https://status.claude.com/history.atom', kind: 'atom', bodyCap: 262144, everyHours: 24, card: 'BB-968', keep: 'headings' },
    { id: 'openai-news', name: 'OpenAI · news', url: 'https://openai.com/news/rss.xml', kind: 'rss', everyHours: 2, until: '2026-12-23' },
    { id: 'openai-status', name: 'OpenAI · status', url: 'https://status.openai.com/history.atom', kind: 'atom', everyHours: 2, until: '2026-12-23' },
    { id: 'gemini-api-changelog', name: 'Google · Gemini API changelog', url: 'https://aistudio.google.com/docs/changelog.md', kind: 'raw', everyHours: 24 },
    { id: 'google-ai-blog', name: 'Google · AI blog', url: 'https://blog.google/innovation-and-ai/technology/ai/rss/', kind: 'rss', everyHours: 6 },
    // robots: the address of developers.googleblog.com answers a 301 to /robots.txt/, and the file there (68 bytes, read 2026-12-30) holds no rule.
    // A seat read it by eye, so the reading stands for that file alone.
    // `robots` holds that hash: the watcher compares the file with it before each read, and stops the row when the file is another
    { id: 'google-developers-blog', name: 'Google · developers blog', url: 'https://developers.googleblog.com/feeds/posts/default/', kind: 'rss', everyHours: 24, robots: 'd76c61a8ca0429ff273845bdf8ae8ed5b4bc953e0a0b7d92d993ee04dacd3b90' },
    { id: 'mistral-news', name: 'Mistral · news', url: 'https://mistral.ai/news/rss', kind: 'rss', everyHours: 6 },
    { id: 'mistral-changelog', name: 'Mistral · docs changelog', url: 'https://docs.mistral.ai/resources/changelogs', kind: 'headings', everyHours: 24 },
    { id: 'groq-changelog', name: 'Groq · API changelog', url: 'https://console.groq.com/docs/changelog.md', kind: 'raw', everyHours: 24 },
    { id: 'nvidia-dev-blog', name: 'NVIDIA · developer technical blog', url: 'https://developer.nvidia.com/blog/feed/', kind: 'atom', everyHours: 12, until: '2026-12-29' },
    { id: 'openrouter-blog', name: 'OpenRouter · blog', url: 'https://openrouter.ai/blog/feed.xml', kind: 'rss', everyHours: 6, until: '2026-12-23' },
    { id: 'openrouter-models', name: 'OpenRouter · public model list', url: 'https://openrouter.ai/api/v1/models', kind: 'raw', everyHours: 24, card: 'BB-915' },
    { id: 'hf-blog', name: 'Hugging Face · blog', url: 'https://huggingface.co/blog/feed.xml', kind: 'rss', everyHours: 6 },
    { id: 'hfapi-qwen', name: 'Alibaba Qwen · newest model on the Hub', url: 'https://huggingface.co/api/models?author=Qwen&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-deepseek', name: 'DeepSeek · newest model on the Hub', url: 'https://huggingface.co/api/models?author=deepseek-ai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-moonshot', name: 'Moonshot · newest model on the Hub', url: 'https://huggingface.co/api/models?author=moonshotai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-zai', name: 'Z.ai · newest model on the Hub', url: 'https://huggingface.co/api/models?author=zai-org&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-google', name: 'Google · newest model on the Hub', url: 'https://huggingface.co/api/models?author=google&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-mistral', name: 'Mistral · newest model on the Hub', url: 'https://huggingface.co/api/models?author=mistralai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-aisingapore', name: 'AI Singapore · newest model on the Hub', url: 'https://huggingface.co/api/models?author=aisingapore&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-nvidia', name: 'NVIDIA · newest model on the Hub', url: 'https://huggingface.co/api/models?author=nvidia&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-swiss-ai', name: 'Swiss AI · newest model on the Hub', url: 'https://huggingface.co/api/models?author=swiss-ai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-allenai', name: 'Ai2 · newest model on the Hub', url: 'https://huggingface.co/api/models?author=allenai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-openthaigpt', name: 'OpenThaiGPT · newest model on the Hub', url: 'https://huggingface.co/api/models?author=openthaigpt&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-sarvamai', name: 'Sarvam · newest model on the Hub', url: 'https://huggingface.co/api/models?author=sarvamai&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'hfapi-minimax', name: 'MiniMax · newest model on the Hub', url: 'https://huggingface.co/api/models?author=MiniMaxAI&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 12 },
    { id: 'cloudflare-workers-ai', name: 'Cloudflare · Workers AI changelog', url: 'https://developers.cloudflare.com/changelog/rss/workers-ai.xml', kind: 'rss', everyHours: 2, until: '2026-12-23' },
    { id: 'sealion-blog', name: 'AI Singapore · SEA-LION blog', url: 'https://sea-lion.ai/feed/', kind: 'rss', everyHours: 12 },
    { id: 'deepseek-updates', name: 'DeepSeek · API change log', url: 'https://api-docs.deepseek.com/updates/', kind: 'headings', everyHours: 24, card: 'BB-968', keep: 'headings' },
    { id: 'deepseek-status', name: 'DeepSeek · status', url: 'https://status.deepseek.com/history.atom', kind: 'atom', everyHours: 6, until: '2026-12-29' },
    { id: 'xai-news', name: 'xAI · news', url: 'https://x.ai/news', kind: 'headings', everyHours: 6, until: '2026-12-23' },
    { id: 'perplexity-changelog', name: 'Perplexity · API changelog', url: 'https://docs.perplexity.ai/docs/resources/changelog/rss.xml', kind: 'rss', everyHours: 6, until: '2026-12-29' },
    { id: 'allenai-blog', name: 'Ai2 · research and news', url: 'https://allenai.org/rss.xml', kind: 'rss', everyHours: 12 },
    { id: 'sarvam-blog', name: 'Sarvam · blog', url: 'https://www.sarvam.ai/rss.xml', kind: 'rss', everyHours: 12, until: '2026-12-29' },
    { id: 'paddle-changelog', name: 'Paddle · developer changelog', url: 'https://developer.paddle.com/changelog.xml', kind: 'rss', everyHours: 6 },
    // antenna-beat-2026-10.md row 45 (8c7c51ce, 17c): the Baseline monthly digest, the Kolwen head's web-feature news (LWK2-064, UMB3-049)
    { id: 'webdev-baseline-digest', name: 'web.dev · blog feed (Baseline monthly digest)', url: 'https://web.dev/blog/feed.xml', kind: 'rss', everyHours: 12 },
    // BB-56 (owner 2026-10-06): two status watches beside the e-mail subscription; the owner keeps one channel once both have carried the same events.
    // The incident HISTORY, read by id (kind incidents): an incident that opens and closes between two hourly reads still moves the key, which the unresolved list (this row's
    // first version) never saw: an 11-minute CDN incident of 2026-10-02 fell through it (Issue 39). Not history.atom: Cloudflare's history feed holds scheduled maintenance dated in the future.
    { id: 'cloudflare-status', name: 'Cloudflare status (incident history)', url: 'https://www.cloudflarestatus.com/api/v2/incidents.json', kind: 'incidents', everyHours: 1 },
    // incidents.json, not summary.json: the history keeps an incident that opened and closed between two reads, the summary forgets it.
    { id: 'groq-status', name: 'Groq status (incidents)', url: 'https://groqstatus.com/api/v2/incidents.json', kind: 'incidents', everyHours: 24, card: 'BB-968', keep: 'headings' },
    // BB-112 sweep gaps (Issues 39, 41, 42 of the .github repo, read 2026-10-08): the Cloudflare beat's holes, appended at the END so every earlier slot keeps its hour.
    // The One Client (WARP) release notes arrive only through the changelog's per-product feed; the four GitHub feeds carry the releases that never reach the
    // changelog (a monorepo's tags are filtered to the package the commercial hub runs: Wrangler, the Agents SDK); the seven pages are the Free-plan facts the
    // deployed Workers are sized on, hashed from their .md form (a change to a number, a date or a sentence moves the hash; the title is the page's first heading).
    { id: 'cloudflare-one-client', name: 'Cloudflare · One Client (WARP) changelog', url: 'https://developers.cloudflare.com/changelog/rss/cloudflare-one-client.xml', kind: 'rss', everyHours: 6, until: '2026-12-23' },
    { id: 'cloudflare-wrangler', name: 'Cloudflare · Wrangler releases (workers-sdk)', url: 'https://api.github.com/repos/cloudflare/workers-sdk/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '^(?!wrangler@)|-(?:alpha|beta|rc)' },
    { id: 'cloudflare-mcp-servers', name: 'Cloudflare · MCP servers releases', url: 'https://api.github.com/repos/cloudflare/mcp-server-cloudflare/releases?per_page=10', kind: 'github', everyHours: 6 },
    { id: 'cloudflare-agents-sdk', name: 'Cloudflare · Agents SDK releases', url: 'https://api.github.com/repos/cloudflare/agents/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '^(?!agents@)|-(?:alpha|beta|rc)' },
    { id: 'cloudflare-sandbox-sdk', name: 'Cloudflare · Sandbox SDK releases', url: 'https://api.github.com/repos/cloudflare/sandbox-sdk/releases?per_page=10', kind: 'github', everyHours: 6, ignoreTitle: '-(?:alpha|beta|rc)' },
    { id: 'cloudflare-doc-workers-limits', name: 'Cloudflare docs · Workers limits', url: 'https://developers.cloudflare.com/workers/platform/limits/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-workers-pricing', name: 'Cloudflare docs · Workers pricing', url: 'https://developers.cloudflare.com/workers/platform/pricing/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-kv-limits', name: 'Cloudflare docs · KV limits', url: 'https://developers.cloudflare.com/kv/platform/limits/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-kv-pricing', name: 'Cloudflare docs · KV pricing', url: 'https://developers.cloudflare.com/kv/platform/pricing/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-observability-pricing', name: 'Cloudflare docs · Observability pricing', url: 'https://developers.cloudflare.com/observability/pricing/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-r2-pricing', name: 'Cloudflare docs · R2 pricing', url: 'https://developers.cloudflare.com/r2/pricing/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    { id: 'cloudflare-doc-email-service-limits', name: 'Cloudflare docs · Email Service limits', url: 'https://developers.cloudflare.com/email-service/platform/limits/index.md', kind: 'raw', everyHours: 24, until: '2026-12-23' },
    // UMB3-155, the Article 50 interop beat (the owner 2026-11-02: "เพิ่มเข้า watcher ได้เลย"): the EU Code of Practice on Transparency of AI-Generated Content asks its
    // signatories for interoperable detection by 2 February 2027, and Kolwen's detector (UMB3-156) must plug into what follows. Read at source 2026-11-02, each its most stable
    // signal, every 24 hours. The Commission's page has no feed: its HTML is hashed (the timeline and its "Last update" line sit inside the first 64 KB, two reads gave the same
    // bytes). The C2PA specification and its reference implementation publish GitHub releases; c2pa-rs tags each crate, so only the main crate's (c2pa-v...) count.
    { id: 'eu-code-ai-generated-content', name: 'European Commission · Code of Practice on Transparency of AI-generated Content', url: 'https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content', kind: 'raw', everyHours: 24 },
    { id: 'c2pa-specification', name: 'C2PA · specification releases', url: 'https://api.github.com/repos/c2pa-org/specifications/releases?per_page=10', kind: 'github', everyHours: 24 },
    { id: 'c2pa-rs', name: 'C2PA · c2pa-rs reference implementation releases', url: 'https://api.github.com/repos/contentauth/c2pa-rs/releases?per_page=10', kind: 'github', everyHours: 24, ignoreTitle: '^(?!c2pa-v)', bodyCap: 196608 },
    { id: 'synthid-text', name: 'Google DeepMind · SynthID Text releases', url: 'https://api.github.com/repos/google-deepmind/synthid-text/releases?per_page=10', kind: 'github', everyHours: 24 },
    { id: 'claude-dev-blog', name: 'Claude builder blog (claude.dev)', url: 'https://claude.dev/rss.xml', kind: 'rss', bodyCap: 262144, everyHours: 24, card: 'BB-968', keep: 'headings' },
    { id: 'supabase-changelog', name: 'Supabase changelog', url: 'https://supabase.com/changelog-rss.xml', kind: 'rss', everyHours: 12 },
    { id: 'anthropic-engineering', name: 'Anthropic engineering', url: 'https://www.anthropic.com/engineering', kind: 'headings', everyHours: 24, card: 'BB-963', keep: 'headings' },
    // The house's new ground (the owner 2026-11-23: "ดูเรื่องข่าวสารด้วยนะ (Cloudflare cron) เพิ่มสถานที่ใหม่ที่ตอบโจทย์เรา"): Google Cloud (Compute Engine, Cloud Run, BigQuery),
    // Colab, the paid Gemini API's prices, and the fully open model makers a Kolwen base must come from (training data published), plus the Open Source Initiative.
    // Each URL read by main on 2026-11-23 (HTTP 200); the GCP feeds and the pricing page are written at the address they redirect to (one fetch, no hop). The Hub lists follow the rows above (newest 2, by creation); swiss-ai and allenai are already listed above.
    // Not added: the all-products GCP feed (942 KB); EleutherAI, LLM360, Marin and Pleias site feeds (404).
    { id: 'gcp-compute-notes', name: 'Google Cloud · Compute Engine release notes', url: 'https://docs.cloud.google.com/feeds/compute-release-notes.xml', kind: 'atom', everyHours: 12 },
    { id: 'gcp-run-notes', name: 'Google Cloud · Cloud Run release notes', url: 'https://docs.cloud.google.com/feeds/run-release-notes.xml', kind: 'atom', everyHours: 12 },
    { id: 'gcp-bigquery-notes', name: 'Google Cloud · BigQuery release notes', url: 'https://docs.cloud.google.com/feeds/bigquery-release-notes.xml', kind: 'atom', everyHours: 12 },
    { id: 'colab-blog', name: 'Google Colab · blog', url: 'https://medium.com/feed/google-colab', kind: 'rss', everyHours: 24, until: '2026-12-29' },
    // read to 192 KB: the price list was 123,690 bytes on 2026-12-21, and half its prices stood past the 64 KB default.
    // The first read at a new cap reports the page as changed once: its key covers more of the page
    { id: 'gemini-api-pricing', name: 'Google · Gemini API pricing', url: 'https://aistudio.google.com/docs/pricing.md', kind: 'raw', everyHours: 24, bodyCap: 196608 },
    { id: 'osi-news', name: 'Open Source Initiative · news', url: 'https://opensource.org/feed', kind: 'rss', everyHours: 24 },
    { id: 'hfapi-common-pile', name: 'Common Pile · newest model on the Hub', url: 'https://huggingface.co/api/models?author=common-pile&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 24 },
    { id: 'hfapi-pleias', name: 'Pleias · newest model on the Hub', url: 'https://huggingface.co/api/models?author=PleIAs&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 24 },
    { id: 'hfapi-huggingfacetb', name: 'Hugging Face TB (SmolLM) · newest model on the Hub', url: 'https://huggingface.co/api/models?author=HuggingFaceTB&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 24 },
    { id: 'hfapi-eleutherai', name: 'EleutherAI · newest model on the Hub', url: 'https://huggingface.co/api/models?author=EleutherAI&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 24 },
    { id: 'hfapi-marin', name: 'Marin · newest model on the Hub', url: 'https://huggingface.co/api/models?author=marin-community&sort=createdAt&direction=-1&limit=2&expand[]=createdAt', kind: 'raw', everyHours: 24 },
    { id: 'marin-releases', name: 'Marin · releases', url: 'https://api.github.com/repos/marin-community/marin/releases?per_page=10', kind: 'github', everyHours: 24 },
    // UMB4-383 (the owner 2026-12-20: "ทำเลย"): provider legal pages, each read on 2026-12-20, so a change to a provider's terms
    // reaches the digest as an event. A row keys on the page's own date where the raw HTML carries one (a bodyCap where it stands past 64 KB, with
    // about 32 KB to spare); a page with no date is a plain hash only where two reads minutes apart were byte-equal (Cloudflare's Terms, the Antigravity terms, NVIDIA's PDF).
    // Left out: Google's Terms of Service and its Generative AI Prohibited Use Policy (the date stands
    // past the 256 KB ceiling and the first bytes differ between reads), Meta's Llama 3.3 use policy (no date, first bytes differ), and OpenAI's Business Terms (the
    // URL redirects to the Services Agreement, which has its own row). Anthropic's /legal/terms, Paddle's checkout-buyer-terms and Antigravity's terms are written
    // at the address they redirect to.
    { id: 'terms-anthropic-consumer', name: 'Anthropic · Consumer Terms', url: 'https://www.anthropic.com/legal/consumer-terms', kind: 'raw', keyPattern: '(?<=Effective</dt><dd[^>]*><time dateTime=")[^"]+', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-anthropic-commercial', name: 'Anthropic · Commercial Terms', url: 'https://www.anthropic.com/legal/commercial-terms', kind: 'raw', keyPattern: '(?<=Effective</dt><dd[^>]*><time dateTime=")[^"]+', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-anthropic-aup', name: 'Anthropic · Usage Policy', url: 'https://www.anthropic.com/legal/aup', kind: 'raw', keyPattern: '(?<=Effective</dt><dd[^>]*><time dateTime=")[^"]+', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-anthropic-credit', name: 'Anthropic · Credit Terms', url: 'https://www.anthropic.com/legal/credit-terms', kind: 'raw', keyPattern: '(?<=Effective</dt><dd[^>]*><time dateTime=")[^"]+', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-anthropic-directory-terms', name: 'Anthropic · Software Directory Terms', url: 'https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms', kind: 'raw', keyPattern: '(?<=dateTime=")[^"]+(?=" title="Updated)', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-anthropic-directory-policy', name: 'Anthropic · Software Directory Policy', url: 'https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy', kind: 'raw', keyPattern: '(?<=dateTime=")[^"]+(?=" title="Updated)', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-claude-code-legal', name: 'Anthropic · Claude Code legal and compliance', url: 'https://code.claude.com/docs/en/legal-and-compliance', kind: 'raw', keyPattern: '(?<="dateModified":")[^"]+', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-resend-aup', name: 'Resend · Acceptable Use', url: 'https://resend.com/legal/acceptable-use', kind: 'raw', keyPattern: '(?<=updated_at[^0-9]{1,12})\\d{4}-\\d{2}-\\d{2}', bodyCap: 163840, everyHours: 24 },
    { id: 'terms-cloudflare', name: 'Cloudflare · Terms', url: 'https://www.cloudflare.com/terms/', kind: 'raw', bodyCap: 229376, everyHours: 24, until: '2026-12-23' },
    { id: 'terms-cloudflare-devplatform', name: 'Cloudflare · Developer Platform service-specific terms', url: 'https://www.cloudflare.com/service-specific-terms-developer-platform/', kind: 'raw', keyPattern: 'Last updated: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 131072, everyHours: 24, until: '2026-12-23' },
    { id: 'terms-mega', name: 'MEGA · Terms', url: 'https://mega.io/terms', kind: 'raw', keyPattern: 'come into force on \\d{1,2}(?:st|nd|rd|th)? [A-Z][a-z]+ \\d{4}', bodyCap: 262144, everyHours: 24, card: 'BB-915' },
    { id: 'terms-coderabbit', name: 'CodeRabbit · Terms', url: 'https://tos.coderabbit.ai/', kind: 'raw', keyPattern: 'Effective Date: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-paddle-seller', name: 'Paddle · Seller Terms', url: 'https://www.paddle.com/legal/terms', kind: 'raw', keyPattern: 'Last updated: \\d{1,2} [A-Z][a-z]+ \\d{4}', bodyCap: 131072, everyHours: 24 },
    // The two Paddle rows below key on the date that closes the article (its last bold text, right before the page's </main>), not the first bold date on the page.
    { id: 'terms-paddle-refund', name: 'Paddle · Refund Policy', url: 'https://www.paddle.com/legal/refund-policy', kind: 'raw', keyPattern: '\\d{1,2} [A-Z][a-z]+ \\d{4}(?=</strong></p></div></div></div></main>)', bodyCap: 147456, everyHours: 24 },
    { id: 'terms-paddle-buyer', name: 'Paddle · Checkout Buyer Terms', url: 'https://www.paddle.com/legal/buyer-terms', kind: 'raw', keyPattern: '\\d{1,2} [A-Z][a-z]+ \\d{4}(?=</strong></p></div></div></div></main>)', bodyCap: 147456, everyHours: 24 },
    { id: 'terms-paddle-prohibited', name: 'Paddle · What you cannot sell', url: 'https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle', kind: 'raw', keyPattern: 'Last Updated \\d{1,2} [A-Z][a-z]+ \\d{4}', bodyCap: 163840, everyHours: 24 },
    { id: 'terms-runpod', name: 'RunPod · Terms of Service', url: 'https://www.runpod.io/legal/terms-of-service', kind: 'raw', keyPattern: 'Last Updated: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 24, card: 'BB-915' },
    // `keep: 'hash'`: of this page the watcher keeps one hash and the day, and it mails that the page changed and no word of it
    { id: 'terms-fourcorners', name: 'FourCorners (T-LEX) · Terms', url: 'https://fourcorners.law/terms', kind: 'raw', keyPattern: '(?<=มีผลบังคับใช้<!-- --> <!-- -->)\\d{1,2} \\S+ \\d{4}', bodyCap: 262144, everyHours: 24, card: 'BB-915', keep: 'hash' },
    { id: 'terms-google-apis', name: 'Google · APIs Terms', url: 'https://developers.google.com/terms', kind: 'raw', keyPattern: 'Last modified: [A-Z][a-z]+ \\d{1,2}, \\d{4}', everyHours: 24 },
    { id: 'terms-google-antigravity', name: 'Google · Antigravity Terms', url: 'https://antigravity.google/terms/', kind: 'raw', bodyCap: 180224, everyHours: 24 },
    { id: 'terms-gemini-api', name: 'Google · Gemini API Additional Terms', url: 'https://aistudio.google.com/docs/terms', kind: 'raw', keyPattern: 'Effective [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 81920, everyHours: 24 },
    { id: 'terms-google-one', name: 'Google · Google One Terms', url: 'https://one.google.com/terms-of-service', kind: 'raw', keyPattern: 'Last Modified: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 24 },
    { id: 'terms-cursor-aup', name: 'Cursor · Acceptable Use', url: 'https://cursor.com/acceptable-use-policy', kind: 'raw', keyPattern: '(?<=Last updated<!-- --> <time dateTime=")[^"]+', everyHours: 24 },
    { id: 'terms-groq', name: 'Groq · Services Agreement', url: 'https://console.groq.com/docs/legal/services-agreement', kind: 'raw', keyPattern: 'Last Modified: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 114688, everyHours: 24 },
    { id: 'terms-nvidia-api-trial', name: 'NVIDIA · API Trial Terms (PDF)', url: 'https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf', kind: 'raw', bodyCap: 262144, everyHours: 24, until: '2026-12-29' },
    { id: 'terms-openrouter', name: 'OpenRouter · Terms', url: 'https://openrouter.ai/terms', kind: 'raw', keyPattern: 'Last Updated: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-openrouter-privacy', name: 'OpenRouter · Privacy', url: 'https://openrouter.ai/privacy', kind: 'raw', keyPattern: 'Last Updated: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-openrouter-dpa', name: 'OpenRouter · Data Processing Agreement', url: 'https://openrouter.ai/data-processing-agreement', kind: 'raw', keyPattern: 'Last Updated: [A-Z][a-z]+ \\d{1,2}, \\d{4}(?: \\(effective [A-Z][a-z]+ \\d{1,2}, \\d{4}\\))?', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-sealion', name: 'AI Singapore · SEA-LION Terms of Use', url: 'https://sea-lion.ai/terms-of-use/', kind: 'raw', keyPattern: 'Last updated on \\d{1,2}(?:st|nd|rd|th)? [A-Z][a-z]+ \\d{4}', bodyCap: 180224, everyHours: 24 },
    { id: 'terms-gemma', name: 'Google · Gemma Terms', url: 'https://gemma.ai/resources/terms/', kind: 'raw', keyPattern: 'Last modified: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 131072, everyHours: 24 },
    { id: 'terms-openai-usage', name: 'OpenAI · Usage Policies', url: 'https://openai.com/policies/usage-policies/', kind: 'raw', keyPattern: 'Effective: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-openai-services', name: 'OpenAI · Services Agreement (Business Terms redirect here)', url: 'https://openai.com/policies/services-agreement/', kind: 'raw', keyPattern: 'Effective: [A-Z][a-z]+ \\d{1,2}, \\d{4}', bodyCap: 262144, everyHours: 168, card: 'BB-915' },
    { id: 'terms-thaillm', name: 'ThaiLLM · Terms', url: 'https://playground.thaillm.or.th/terms/', kind: 'raw', keyPattern: '(?<=วันที่แก้ไขล่าสุด )\\d{1,2} \\S+ \\S+ \\d{4}', everyHours: 24, until: '2026-12-24' },
    { id: 'terms-github-site-policy', name: 'GitHub · Site policy (commits)', url: 'https://api.github.com/repos/github/site-policy/commits?sha=main&per_page=1', kind: 'github', everyHours: 24 },
    // 2026-12-30: where these vendors tell first, by the news desk's comparison of that day. Each page was read once (200) and its key found in what was read: Google's blog at 146 KB of its front page, with its newest post first,
    // the Gmail help page (the one place that told of the "Send as" and POP changes) by its own date line, Hugging Face's list at 64 KB.
    { id: 'google-workspace-updates', name: 'Google Workspace · Updates blog', url: 'https://workspaceupdates.googleblog.com/', kind: 'raw', keyPattern: '(?<=workspaceupdates\\.googleblog\\.com/)\\d{4}/\\d{2}/[A-Za-z0-9_-]+(?=\\.html)', bodyCap: 196608, everyHours: 12 },
    { id: 'google-gmail-help-17101213', name: 'Gmail help · Send as and POP changes', url: 'https://support.google.com/mail/answer/17101213', kind: 'raw', keyPattern: 'Last updated: [A-Z][a-z]+\\.? \\d{1,2}, \\d{4}', everyHours: 24 },
    { id: 'resend-changelog', name: 'Resend · changelog', url: 'https://resend.com/changelog/rss.xml', kind: 'rss', everyHours: 12 },
    { id: 'hf-changelog', name: 'Hugging Face · changelog', url: 'https://huggingface.co/changelog', kind: 'raw', keyPattern: '(?<=href="/changelog/)[a-z0-9][a-z0-9-]*(?=")', bodyCap: 131072, everyHours: 12 },
    // The changelog of Cloudflare's products as its public repository keeps it: the newest commit that touched the folder of entries, an edit of an old entry too. The repository is CC BY 4.0: what leaves the house names Cloudflare and the licence.
    { id: 'cloudflare-docs-changelog', name: 'Cloudflare · changelog entries (docs repository)', url: 'https://api.github.com/repos/cloudflare/cloudflare-docs/commits?path=src/content/changelog&per_page=10', kind: 'github', everyHours: 6 },
  ],
};
