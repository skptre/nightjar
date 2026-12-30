# Workday relay (Cloudflare Worker)

Workday's job boards sit behind Cloudflare, and they show GitHub's addresses a
bot check on nearly every board, so the hourly run can't read Workday itself.
This free Worker makes the hourly run's Workday requests from Cloudflare's
network instead.

Nothing is disguised. Each request keeps Nightjar's own User-Agent, Cloudflare
marks it as coming from a Worker, and a board that shows the Worker a bot check
gets that check passed straight back, so the run leaves that board alone until
the next run. It only takes Workday's public job API (`/wday/cxs/` on a
`myworkdayjobs.com` host), only GET and POST, and only with the key the hourly
run holds.

Measured Dec 29 from Cloudflare's network: about 60% of the 106 Workday boards
answer on any one try, and which ones varies from hour to hour (85 answered at
least once in two tries an hour apart). Some, like Boeing, GE Aerospace, HP,
Micron and Target, refused every time; the Mac collector (mac-collector/) and
the app's own hot watch cover those.

Free plan: 100k requests a day. One hourly run uses about 1,000–1,500.

## One-time setup (about 5 minutes)

From the repo root, with the same Cloudflare login as the poll trigger:

```bash
cd relay
npx wrangler deploy
```

It prints the Worker's address, like
`https://nightjar-workday-relay.<your-subdomain>.workers.dev`.

Make a key and give it to the Worker (paste it when asked):

```bash
openssl rand -hex 32
npx wrangler secret put RELAY_KEY
```

Give the same address and key to GitHub:

```bash
gh variable set NIGHTJAR_WORKDAY_RELAY --body "https://nightjar-workday-relay.<your-subdomain>.workers.dev/"
gh secret set NIGHTJAR_WORKDAY_RELAY_KEY
```

That's all. The next hourly run reads Workday again (poll.yml turns the
Workday collector on as soon as `NIGHTJAR_WORKDAY_RELAY` is set). To turn it
off, delete the variable: Workday goes back to paused.

## Check it

```bash
node --test relay/worker.test.mjs
```

A run's summary lists each Workday board under Collection health; boards that
showed a bot check are marked rate-limited and tried again next run.
