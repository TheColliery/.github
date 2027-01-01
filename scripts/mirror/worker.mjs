// The Worker entry for the Release mirror. `fetch` is the payload URL of the organization's webhook: a published release of a listed repository copies that repository
// (hook.mjs decides, and every answer is a bare status) and takes nothing away. `scheduled` is the daily run over the whole list, the only one that deletes. The bucket is served by its own custom domain, not here.
// Bindings: BUCKET (r2_bucket); GITHUB_PUBLIC_READ_TOKEN and GITHUB_WEBHOOK_SECRET (secrets set by hand); EMAIL (send_email), DIGEST_TO (secret) and DIGEST_FROM (plain text)
// for the two mails, which are skipped when EMAIL is not bound; DOMAIN (plain text), the bucket's own hostname, for the addresses in the daily mail.
import config from './config.mjs';
import { accept } from './hook.mjs';
import { runOnce, settle, validateConfig } from './mirror.mjs';

async function tick(now, env, repo) {
  const fault = validateConfig(config);
  if (fault) { console.error(JSON.stringify({ mirror: config?.org, configFault: fault })); return; }
  try {
    const run = await runOnce({ config: repo ? { ...config, repos: [repo] } : config, adds: !!repo, bucket: env.BUCKET, fetchFn: (url, init) => fetch(url, init), now, token: env.GITHUB_PUBLIC_READ_TOKEN });
    const { problems, daily, ...summary } = run;
    // a clean copy of one repository says nothing about the others, so only a whole run ends a trouble spell
    const mail = repo && !run.errors ? { mailed: false } : await settle({ bucket: env.BUCKET, run, send: env.EMAIL ? (m) => env.EMAIL.send(m) : undefined, to: env.DIGEST_TO, from: env.DIGEST_FROM, site: env.DOMAIN, org: config.org });
    console.log(JSON.stringify({ mirror: config.org, ...(repo ? { released: repo } : {}), ...summary, firstProblem: problems[0] ?? '', streak: mail.fails, mailed: mail.mailed, ...(daily ? { told: mail.told, tellError: mail.tellError } : {}) }));
  } catch (e) {
    console.error(JSON.stringify({ mirror: config.org, error: String(e?.message ?? e).slice(0, 200) }));
  }
}

export default {
  async fetch(request, env, ctx) {
    let seen;
    try { seen = await accept(request, { secret: env.GITHUB_WEBHOOK_SECRET, config }); } catch { seen = { status: 500 }; }
    console.log(JSON.stringify({ mirror: config.org, hook: seen.status }));
    // the copy goes on after the answer, for at most 30 seconds (Cloudflare, workers/runtime-apis/context); what it does not finish has no marker and is the next run's
    if (seen.repo) ctx.waitUntil(tick(Date.now(), env, seen.repo));
    return new Response(null, { status: seen.status });
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(event.scheduledTime, env)); },
};
