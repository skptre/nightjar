// Starts Nightjar's poll workflow on a schedule GitHub can't drop.
//
// GitHub's own cron is best-effort and skipped most of our runs. A Cloudflare
// Worker cron fires reliably and makes at most two API calls: "is a poll
// already running or waiting?" and, if not, "run poll.yml". Skipping while one
// is active means no run is ever queued only to be cancelled.
// The Worker has no public URL; it only runs on its schedule (wrangler.toml).

const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);

function github(env, path, init = {}) {
  return {
    url: `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW}/${path}`,
    init: {
      ...init,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'nightjar-poll-trigger',
      },
    },
  };
}

export async function pollIsActive(env, fetchImpl = fetch) {
  const { url, init } = github(env, 'runs?per_page=5');
  const response = await fetchImpl(url, init);
  if (response.status !== 200) {
    throw new Error(`GitHub run list failed: HTTP ${response.status} ${await response.text()}`);
  }
  const { workflow_runs: runs = [] } = await response.json();
  return runs.some((run) => ACTIVE.has(run.status));
}

export async function dispatchPoll(env, fetchImpl = fetch) {
  const { url, init } = github(env, 'dispatches', {
    method: 'POST',
    body: JSON.stringify({ ref: env.GITHUB_REF || 'main' }),
  });
  const response = await fetchImpl(url, init);
  // GitHub answers 204 No Content when the run is queued.
  if (response.status !== 204) {
    throw new Error(`GitHub dispatch failed: HTTP ${response.status} ${await response.text()}`);
  }
}

export async function trigger(env, fetchImpl = fetch) {
  if (await pollIsActive(env, fetchImpl)) {
    console.log('A poll is already running or waiting; not starting another.');
    return 'skipped';
  }
  await dispatchPoll(env, fetchImpl);
  return 'dispatched';
}

export default {
  async scheduled(_event, env, ctx) {
    if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN secret is not set');
    ctx.waitUntil(trigger(env));
  },
};
