# Profile sync server

Lets people keep the same progress on all their devices. The website itself can't do this: GitHub Pages only hands
out files and can't save anything. So this small Cloudflare Worker, with a D1 database, keeps the synced progress.
The code lives here and GitHub Actions deploys it; Cloudflare only runs it.

## Setting it up (once, about 10 minutes)

1. Make a free account at https://dash.cloudflare.com and open **Workers & Pages** once, so you get a `workers.dev` address.
2. Copy your **Account ID** (shown on the Workers & Pages page).
3. Go to **My Profile → API Tokens → Create Token**, pick the **Edit Cloudflare Workers** template, add the permission
   **Account → D1 → Edit**, and create it.
4. On GitHub, in this repo: **Settings → Secrets and variables → Actions**, add two repository secrets:
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
5. **Actions → Deploy sync server → Run workflow**. The end of its log shows the address, like
   `https://quizki-sync.yourname.workers.dev`.
6. Put that address in `static/sync-config.js` and push. Profiles now show up in Settings.
   Desktop apps need to be rebuilt to get it.

## What it stores

For each profile: the name, a SHA-256 of the sync code, and progress (Learn levels, review schedules and history,
cards studied per day, landscape rewards and layout). That includes deck names, but no card text, images, emails or
passwords. **Settings → Delete profile** erases it.

There is no way to recover a lost code, by design: any device that's still signed in can show it.

## Limits

* Cloudflare's free plan limits how much can be written per day. Normal studying uses very little; the first sync of a
  big collection uses the most. If the limit is hit, syncing stops with an error and carries on the next day.
* A profile can hold 10 MB, and 300 new profiles can be made per day (both at the top of `worker.js`).

## Trying it locally

`npx wrangler@4 dev --port 8787` in this folder, then set `static/sync-config.js` to `http://127.0.0.1:8787` (don't commit that).
`node tests/sync_test.mjs` in the repo folder tests the server and both apps' sync code together.
