// Starts Nightjar's poll workflow on a schedule GitHub can't drop.
//
// GitHub's own cron is best-effort and skipped most of our runs. A Cloudflare
// Worker cron fires reliably and only has to make one API call: "run poll.yml".
// The Worker has no public URL; it only runs on its schedule (wrangler.toml).

export async function dispatchPoll(env, fetchImpl = fetch) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW}/dispatches`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'nightjar-poll-trigger',
    },
    body: JSON.stringify({ ref: env.GITHUB_REF || 'main' }),
  });
  // GitHub answers 204 No Content when the run is queued.
  if (response.status !== 204) {
    throw new Error(`GitHub dispatch failed: HTTP ${response.status} ${await response.text()}`);
  }
}

export default {
  async scheduled(_event, env, ctx) {
    if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN secret is not set');
    ctx.waitUntil(dispatchPoll(env));
  },
};
