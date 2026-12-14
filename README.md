# Ski Gear Price Tracker (Zero-Cost Nordic Edition)

A zero-cost personal web service that tracks ski vacation gear (sweaters, merino base layers, gloves, etc.) across **Prisjakt.nu**, **Google Shopping SE**, and **12 Nordic outdoor/ski stores**, verifies **exact size in stock**, normalizes prices to **SEK** (with shipping), and pushes 4-hour summaries + on-demand results to your iPhone via **ntfy.sh**.

## Architecture

* **Cloudflare Workers + D1 (Free Tier)** (`worker/`): Mobile-friendly dashboard, passphrase login cookie, watchlist CRUD API, price history, `Check Now` dispatcher, and `ntfy.sh` notifier.
* **GitHub Actions + Playwright (Free Tier)** (`scraper/` & `.github/workflows/price-check.yml`): Runs headless Chromium every 4 hours (`0 */4 * * *`) and on-demand (`workflow_dispatch`).

---

## Setup Guide

### 1. Set up iPhone Push Notifications (`ntfy.sh`)
1. Install the free **ntfy** app from the iOS App Store.
2. Subscribe to a private, hard-to-guess topic name (e.g., `ski-prices-8f3k29x`).

### 2. Deploy Cloudflare Worker & D1 Database
```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create ski_prices_db
```
Copy the `database_id` printed by Wrangler into `worker/wrangler.toml`, and set `GITHUB_REPO` to `<your-user>/<your-repo>`.

Apply the D1 schema and set secrets:
```bash
npx wrangler d1 migrations apply ski_prices_db --remote

npx wrangler secret put APP_PASSPHRASE       # Dashboard login passphrase
npx wrangler secret put SESSION_SECRET       # Random 32+ char string
npx wrangler secret put SCRAPER_API_SECRET   # Random 32+ char shared token
npx wrangler secret put GITHUB_TOKEN         # GitHub PAT with Actions: Read & Write
npx wrangler secret put NTFY_TOPIC           # Your private ntfy.sh topic name

npm run deploy
```

### 3. Configure GitHub Actions Secrets
Push this repository to GitHub, then in **Settings → Secrets and variables → Actions**, add:
* `WORKER_URL`: Your deployed Worker URL (e.g. `https://ski-price-tracker.<subdomain>.workers.dev`)
* `SCRAPER_API_SECRET`: The exact same shared token you set in Wrangler

Once configured, GitHub Actions will automatically run every 4 hours, and tapping **Check Now** in the web dashboard will trigger an immediate run.
