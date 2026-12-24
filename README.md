# Ski Price Checker

A personal price tracker for delivery to Sweden. Cloudflare hosts the watchlist and dashboard. GitHub Actions checks prices with Playwright, every four hours and on demand. Prices are compared in SEK.

## What runs where

* **Cloudflare Worker and D1** serve the passphrase-protected dashboard, manage products and variant requirements, and dispatch **Check Now** to `price-check.yml`. The Worker stores run diagnostics and offer evaluations, records the best verified price per product and sends summaries through ntfy.
* **GitHub Actions** reads `/api/scraper/watchlist`, searches for products, verifies retailer pages and posts to `/api/scraper/results`. These requests use the shared bearer token. No Cloudflare deployment credentials are used by the scraper.
* **Deployment** runs separately in [deploy.yml](.github/workflows/deploy.yml). PRs run validation only. A push to `main` or a manual dispatch from `main` can apply pending D1 migrations and publish the Worker after validation. Deployments run one at a time and check the current branch tip before publishing.

## How discovery survives an access block

A browser session and a GitHub runner can receive different responses for the same URL. A 403 alone doesn't identify the cause. The checker treats 401, 403, 429 and recognized challenge pages, including HTTP 200 challenges, as restrictions. A blocked discovery source is skipped for the rest of the run. The next run tries it again. Other sources and known direct product pages continue independently.

1. **Recent offers.** The Worker returns up to five distinct retailer links per product verified available or unavailable within the past 30 days. The scraper checks them again, including for restocks. Stored prices and stock do not count as fresh evidence.
2. **Direct searches.** Each four-hour slot searches four Swedish storefronts, one Norwegian shop and one other European shop from the [store catalogue](scraper/src/discovery/nordic-stores.ts). Three consecutive slots cover all 16 configurations. The rotation keeps browser work bounded. Search paths and page layouts can change.
3. **Prisjakt.** The scraper reads search cards and listings. It uses merchant names to search up to two additional configured stores directly. It never requests opaque `/go-to-shop/` affiliate links. Prices without retailer confirmation appear under **Unverified Candidates** with links to the Prisjakt listing or search. If a listing is blocked, earlier results are retained. Earlier Prisjakt-only rows are excluded from verified comparisons without deleting history.
4. **Optional Google search.** Set the GitHub Actions secret `SERPER_API_KEY` to enable [Serper](https://serper.dev/) organic results. The scraper sends at most one product search per active item per run, alternating Swedish buying queries and English European queries localized to Sweden. Queries include the product name or model. The provider may charge for usage. Six scheduled runs per day means up to 180 searches per product per 30 days, plus manual runs. No key means this source is omitted. No Google HTML scraping or search result price is used for verification.

After deduplicating URLs and retaining variant parameters, the checker prioritizes recent links and interleaves new sources. It checks up to 14 candidate pages per product with at most one relevant sibling page each. It stops starting new work after 17 minutes to leave time for posting results within the 25-minute job. A failed or partial run preserves unrefreshed verified offers as stale. Check the Actions logs for source errors, candidate counts and retailer outcomes. Complete discovery failure without a successful refresh is also reported as a failed Actions job.

## What qualifies for an alert

A retailer page must match the product and required variant attributes, show a supported price and confirm availability. The checker uses storefront JSON, embedded state, JSON-LD, HTML and interactive controls. Independent JSON-LD products such as recommendations cannot supply a cheaper variant price.

* Foreign storefronts need explicit evidence of delivery to Sweden, such as a matching shipping destination in structured data or a clear delivery statement. Generic free shipping is insufficient. A Swedish storefront priced in SEK can qualify with unconfirmed delivery. Explicit exclusions disqualify an offer.
* Confirmed shipping is added to the item price. Unknown shipping stays unknown and the displayed item price is used for comparisons and target alerts. Checkout-only fees, duties and postcode restrictions may change the final cost. NOK, DKK and EUR conversions use Frankfurter rates with static fallback rates if unavailable.
* Only `verified_available` offers enter deal alerts and new price history. The dashboard also distinguishes `verified_unavailable`, `unverified`, `verification_failed` and `stale`. The search cannot guarantee complete coverage or access to any specific site.

## Setup

Use Node.js 24 and run these commands from the repository root.

```sh
npm ci --prefix worker
npm ci --prefix scraper
```

For an existing installation, keep the current Worker runtime secrets and D1 binding. Set these **GitHub Actions repository secrets** in Settings → Secrets and variables → Actions.

| Secret | Purpose |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Account owning the Worker and D1 database |
| `CLOUDFLARE_API_TOKEN` | Account-scoped token with Workers Scripts Edit and D1 Edit for deployment |
| `WORKER_URL` | Deployed Worker origin, e.g. `https://ski-price-tracker.example.workers.dev` |
| `SCRAPER_API_SECRET` | Same random token as the Worker runtime secret |
| `SERPER_API_KEY` | Optional Google discovery |

Without both Cloudflare secrets the deploy step prints a warning and skips production changes. After adding them, run **Validate and deploy Cloudflare Worker** on `main` or push to `main`. Remote migrations run before deployment, so keep migrations compatible with the previous Worker until publication succeeds.

### First installation

Subscribe to a private, hard-to-guess ntfy topic. From `worker/`, log in with `npx wrangler login`. For a new installation create a database with `npx wrangler d1 create ski_prices_db` and update `database_id` and the GitHub repository settings in `wrangler.toml`. Verify the account and database before running remote migrations. Configure runtime secrets separately from the Actions deployment token.

```sh
cd worker
npm run db:migrate:remote
npx wrangler secret put APP_PASSPHRASE
npx wrangler secret put SESSION_SECRET      # random, at least 32 characters
npx wrangler secret put SCRAPER_API_SECRET  # separate random shared token
npx wrangler secret put GITHUB_TOKEN        # fine-grained PAT with Actions write on this repo
npx wrangler secret put NTFY_TOPIC
npm run deploy
```

## Validation

```sh
npm run typecheck
npm test
npm --prefix scraper exec -- playwright install chromium
npm --prefix scraper run test:browser
npm --prefix worker run db:migrate:local -- --force --persist-to ../.local-d1
npm --prefix worker run deploy -- --dry-run
```

The regression suite includes in-memory SQLite tests of Worker API routes. Browser tests intercept requests with local fixtures. To use an installed Chromium set `PLAYWRIGHT_EXECUTABLE_PATH`. The optional `npm run test:scraper:live` probes public sites for a sample product and fails if it cannot check a retailer page. Same-repository PRs run this diagnostic without secrets. External availability does not gate deployment.
