# Poll trigger (Cloudflare Worker)

GitHub's own cron is best-effort and drops most scheduled runs. This free
Cloudflare Worker starts `poll.yml` every 15 minutes. If the last run is still
going it skips that tick instead of queueing a run that would be cancelled.
It has no public URL and stores nothing but one token.

Free plan limits that matter here: 100k requests a day (this uses 96) and 5
cron triggers per account (this uses 1).

## One-time setup

### 1. Make a GitHub token that can only start workflows here

GitHub → profile picture → **Settings** → **Developer settings** →
**Personal access tokens** → **Fine-grained tokens** → **Generate new token**.

- Name: `nightjar poll trigger`
- Expiration: up to 1 year (put a reminder in your calendar to renew it)
- Repository access: **Only select repositories** → `skptre/nightjar`
- Permissions → Repository permissions → **Actions: Read and write**. Nothing else.

Copy the token. You only see it once.

### 2. Make a free Cloudflare account

Sign up at https://dash.cloudflare.com/sign-up. No domain or card is needed.

Then open **Workers & Pages** in the dashboard once. That creates the account's
`workers.dev` subdomain, which Cloudflare requires before it accepts a cron
schedule (otherwise `wrangler deploy` fails with error 10063). The Worker itself
still gets no public URL (`workers_dev = false`).

### 3. Deploy the Worker (from the repo root)

```bash
cd trigger
npx wrangler login
npx wrangler deploy
npx wrangler secret put GITHUB_TOKEN
```

`login` opens your browser to approve access. `secret put` asks you to paste the
token from step 1.

### 4. Check it

- Cloudflare dashboard → **Workers & Pages** → `nightjar-poll-trigger` →
  **Settings → Triggers** shows `*/15 * * * *`.
- Within 15 minutes, GitHub → **Actions** → **Poll ATS feeds** shows a new run
  started by `workflow_dispatch`.
- If runs don't appear: Worker → **Logs**. "HTTP 401" means the token is wrong
  or expired; "HTTP 404" means the token can't see the repository.

## Renewing the token

Make a new token the same way, then from `trigger/` run
`npx wrangler secret put GITHUB_TOKEN` again.

## Tests

```bash
node --test trigger/worker.test.mjs
```
