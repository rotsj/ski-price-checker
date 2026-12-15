# Ski Price Checker (Nordic Discovery & Verification Edition)

A zero-cost personal web service that discovers and **verifies** the lowest available price for exact product variants across **Prisjakt.nu**, **Google Shopping SE**, and **Nordic outdoor/ski retailers**, normalizes prices to **SEK**, and sends verified deal alerts via **ntfy.sh**.

## Architecture

The scraper separates **high-recall discovery** from **strict retailer-level variant verification**:

```text
Watchlist Specification (brand, model, productType, required/anyOf, preferred, excluded, identifiers)
        │
        ▼
Broad Product Discovery (Prisjakt.nu, Google Shopping SE, 13 Nordic stores)
        │
        ▼
Candidate Resolution & Provenance-Preserving Deduplication
        │
        ▼
Multi-Mechanism Retailer Extraction (Storefront API → Embedded State → JSON-LD → HTML → Playwright)
        │
        ▼
Strict Category-Agnostic Product & Variant Matching
        │
        ▼
Price & Availability Verification (verified_available | verified_unavailable | unverified | verification_failed | stale)
        │
        ▼
Ranking, D1 Persistence, Dashboard & Verified-Only ntfy.sh Notifications
```

* **Cloudflare Workers + D1 (Free Tier)** (`worker/`): Passphrase-authenticated mobile dashboard, structured watchlist CRUD API, `offer_evaluations` verification ledger, staleness preservation, `Check Now` dispatcher, and verified-only `ntfy.sh` notifier.
* **GitHub Actions + Playwright (Free Tier)** (`scraper/` & `.github/workflows/price-check.yml`): Runs headless Chromium every 4 hours (`0 */4 * * *`) and on-demand (`workflow_dispatch`).
* **Design Docs**: See `docs/redesign-analysis.md` and `docs/redesign-plan.md` for full architectural details and Prisjakt discovery design decisions.

---

## Verification States & Pricing Semantics

Every discovered candidate is explicitly classified rather than silently dropped or assumed in stock:

| Status | Meaning |
|---|---|
| `verified_available` | Retailer page confirmed all required attributes, variant-specific price, and in-stock availability. Eligible for ranking, price history, and deal alerts. |
| `stale` | Previously `verified_available` offer that could not be refreshed due to a transient failure; original timestamp and price preserved. |
| `unverified` | Candidate missing a required attribute, price, or stock confirmation on the retailer page; never outranks verified offers or triggers deal alerts. |
| `verified_unavailable` | Retailer explicitly reported the requested variant out of stock (overrides any aggregator in-stock hint). |
| `verification_failed` | Retailer extraction failed (network error, HTTP 403/503, bot block); price and stock are never fabricated. |

Shipping costs are extracted from retailer evidence only. Unknown shipping is stored as `null` (displayed as `+ shipping unknown`), never fabricated as `0` or guessed.

---

## Development & Testing

```bash
# Typecheck both worker and scraper
npm run typecheck

# Run all deterministic regression tests (45 tests: matcher, extraction, Prisjakt parser, 15 pipeline scenarios, worker persistence/ntfy)
npm test

# Run opt-in live retailer integration test (requires internet + Playwright Chromium)
npm run test:scraper:live
```

---

## Setup & Migration Guide

### 1. Set up iPhone Push Notifications (`ntfy.sh`)
1. Install the free **ntfy** app from the iOS App Store.
2. Subscribe to a private, hard-to-guess topic name (e.g., `ski-prices-8f3k29x`).

### 2. Deploy Cloudflare Worker & Apply D1 Migrations
For a **fresh installation** or **upgrading from v1**:

```bash
cd worker
npm install
npx wrangler login
```

If creating a new D1 database, run `npx wrangler d1 create ski_prices_db` and update `database_id` in `worker/wrangler.toml`.

Apply D1 migrations (`0001_init.sql` + additive `0002_redesign_schema.sql` — safe on existing data; preserves existing `products`, `offers`, `scrape_runs`, and `price_history`):

```bash
# Test locally first
npm run db:migrate:local

# Apply to production D1 when ready
npm run db:migrate:remote
```

Set secrets (first-time setup):
```bash
npx wrangler secret put APP_PASSPHRASE       # Dashboard login passphrase
npx wrangler secret put SESSION_SECRET       # Random 32+ char string
npx wrangler secret put SCRAPER_API_SECRET   # Random 32+ char shared token
npx wrangler secret put GITHUB_TOKEN         # GitHub PAT with Actions: Read & Write
npx wrangler secret put NTFY_TOPIC           # Your private ntfy.sh topic name

npm run deploy
```

### 3. Configure GitHub Actions Secrets
In **Settings → Secrets and variables → Actions**, add:
* `WORKER_URL`: Your deployed Worker URL (e.g. `https://ski-price-tracker.<subdomain>.workers.dev`)
* `SCRAPER_API_SECRET`: The exact same shared token you set in Wrangler

---

## Known Limitations

- **Anti-bot / WAF walls**: Retailers behind aggressive Cloudflare/Akamai challenges may block headless Chromium on GitHub Actions; these are explicitly recorded as `verification_failed` (and existing verified offers preserved as `stale`) rather than fabricated.
- **Unstructured SPA variant selectors**: Retailers that render variant prices exclusively via non-standard canvas/custom widgets without JSON-LD, embedded JSON, or standard ARIA/button/select controls may fall back to `unverified` until a retailer-specific adapter override is added in `scraper/src/extraction/extractor.ts`.
- **Checkout-only shipping calculation**: Retailers that only calculate shipping after entering a postal code in checkout will report `shippingStatus: 'unknown'` and display product price separately from confirmed total cost.
- **Live integration validation**: Live scraping against `prisjakt.nu` and external Nordic storefronts depends on current site DOM and network reachability; run `npm run test:scraper:live` in an internet-enabled environment to verify live selector compatibility after storefront updates.
