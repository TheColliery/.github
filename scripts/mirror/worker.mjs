// The Worker entry for the Release mirror. `fetch` is the payload URL of the organization's webhook: a release of a listed repository that is published is copied, one that is taken away is told
// (hook.mjs decides, and every answer is a bare status). `scheduled` is the daily run over the whole list. The bucket is served by its own custom domain, not here.
// Bindings: BUCKET (r2_bucket); GITHUB_PUBLIC_READ_TOKEN and GITHUB_WEBHOOK_SECRET (secrets set by hand); EMAIL (send_email), DIGEST_TO (secret) and DIGEST_FROM (plain text)
// for the mail, which is skipped when EMAIL is not bound.
import config from './config.mjs';
import { accept } from './hook.mjs';
import { remember, runOnce, settle, validateConfig } from './mirror.mjs';

async function tick(now, env, { repo, tag, gone, lost } = {}) {
  const fault = validateConfig(config);
  if (fault) { console.error(JSON.stringify({ mirror: config?.org, configFault: fault })); return; }
  try {
    const run = await runOnce({ config: repo ? { ...config, repos: [repo] } : config, bucket: env.BUCKET, fetchFn: (url, init) => fetch(url, init), now, token: env.GITHUB_PUBLIC_READ_TOKEN, tag, gone, lost });
    const { said, over, notes, first, again, listed, ...summary } = run;
    const mail = await settle({ bucket: env.BUCKET, run, send: env.EMAIL ? (m) => env.EMAIL.send(m) : undefined, to: env.DIGEST_TO, from: env.DIGEST_FROM, org: config.org });
    console.log(JSON.stringify({ mirror: config.org, ...(repo ? { event: `${repo}@${tag}` } : {}), ...summary, ...mail }));
  } catch (e) {
    console.error(JSON.stringify({ mirror: config.org, error: String(e?.message ?? e).slice(0, 200) }));
  }
}

export default {
  async fetch(request, env, ctx) {
    let seen;
    try { seen = await accept(request, { secret: env.GITHUB_WEBHOOK_SECRET, config }); } catch { seen = { status: 500 }; }
    // a withdrawal is written down before the answer: GitHub is told 202 only where the note stands. If the store refuses it the answer is 500, and the run mails that at once
    if (seen.gone) try { if (!(await remember({ bucket: env.BUCKET, repo: seen.repo, tag: seen.tag, now: Date.now(), listed: seen.listed }))) seen = { status: 204 }; } catch { seen = { ...seen, status: 500, lost: true }; }
    console.log(JSON.stringify({ mirror: config.org, hook: seen.status }));
    // the copy goes on after the answer, for at most 30 seconds (Cloudflare, workers/runtime-apis/context); what it does not finish is the daily run's
    if (seen.repo) ctx.waitUntil(tick(Date.now(), env, seen));
    return new Response(null, { status: seen.status });
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(tick(event.scheduledTime, env)); },
};
