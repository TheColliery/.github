// The Worker entry (README.md). The bucket has its own domain, not here.
import config from './config.mjs';
import { accept } from './hook.mjs';
import { remember, runOnce, settle, validateConfig } from './mirror.mjs';

async function tick(now, env, { repo, tag, gone, lost } = {}) {
  const fault = validateConfig(config);
  if (fault) { console.error(JSON.stringify({ mirror: config?.org, configFault: fault })); return; }
  try {
    const run = await runOnce({ config: repo ? { ...config, repos: [repo] } : config, bucket: env.BUCKET, fetchFn: (url, init) => fetch(url, init), now, token: env.GITHUB_PUBLIC_READ_TOKEN, tag, gone, lost });
    const { said, over, notes, first, ...summary } = run;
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
    if (seen.gone) try { if (!(await remember({ bucket: env.BUCKET, repo: seen.repo, tag: seen.tag, now: Date.now(), listed: seen.listed }))) seen = { status: 204 }; } catch { seen = { ...seen, status: 500, lost: true }; }
    console.log(JSON.stringify({ mirror: config.org, hook: seen.status }));
    if (seen.repo) ctx.waitUntil(tick(Date.now(), env, seen));
    return new Response(null, { status: seen.status });
  },
  async scheduled(event, env) { await tick(event.scheduledTime, env); }, // the platform's time is promised to the promise that is returned
};
