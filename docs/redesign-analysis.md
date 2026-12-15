# Ski Price Checker — Existing Implementation Analysis

## 1. Current Architecture & Component Responsibilities

The repository is a two-package TypeScript monorepo running on zero-cost infrastructure:

| Package / Path | Runtime | Responsibilities |
|---|---|---|
| `worker/` (`worker/src/index.ts`, `auth.ts`, `ntfy.ts`, `ui.ts`, `types.ts`) | Cloudflare Workers + D1 SQLite (`worker/migrations/0001_init.sql`) | Passphrase session auth (`auth.ts`), server-rendered HTML/JS mobile dashboard (`ui.ts`), watchlist CRUD API (`/api/products`), manual run dispatch via GitHub Actions `workflow_dispatch` (`/api/check-now`), scraper watchlist feed (`/api/scraper/watchlist`), result ingestion & persistence (`/api/scraper/results`), and `ntfy.sh` push summaries (`ntfy.ts`). |
| `scraper/` (`scraper/src/index.ts`, `matcher.ts`, `currency.ts`, `types.ts`, `stores/*.ts`) | GitHub Actions (`ubuntu-latest`, Node 22) + Playwright Chromium (`.github/workflows/price-check.yml`) | Fetches active watchlist from Worker, fetches FX rates (`currency.ts`), runs 15 `StoreAdapter` instances concurrently (limit 4) via Playwright, filters/matches/extracts offers inline inside each adapter, and POSTs a flat `ScrapedOffer[]` array back to `/api/scraper/results`. |

### Existing Source & Retailer Adapters

Defined in `scraper/src/index.ts` lines 89–93:

1. **Prisjakt aggregator** (`scraper/src/stores/prisjakt.ts`, `prisjaktAdapter`): Searches `prisjakt.nu`, picks a single `produkt.php` link, scrapes up to 15 `/go-to-shop/` links, and calls `verifyAndBuildOffer()` on each merchant link (falling back to Prisjakt's inline text on failure).
2. **Google Shopping SE** (`scraper/src/stores/google-shopping.ts`, `googleShoppingAdapter`): Searches `google.se/search?tbm=shop`, parses up to 6 result cards, filters to 3, and calls `verifyAndBuildOffer()`.
3. **13 Direct Nordic Stores** (`scraper/src/stores/nordic-stores.ts`, `NORDIC_STORES`): Intersport, Outnorth, Naturkompaniet, XXL, Addnature, Skistore, Bergfreunde, Stadium, Boozt, Zalando, RevolutionRace (all SE/SEK), plus Fjellsport and Anton Sport (NO/NOK). Each adapter runs a generic link-pattern scraper taking up to 25 `<a>` elements, filtering via `matchesProductQuery()`, and visiting at most 2 URLs via `verifyAndBuildOffer()`.
4. **Shared Page Extractor** (`scraper/src/stores/base.ts`): `dismissCookieBanner()`, `extractProductPageDetails()`, and `verifyAndBuildOffer()`.

---

## 2. End-to-End Flows

### Discovery → Matching → Verification
All three responsibilities are tightly coupled inside each `StoreAdapter.search()` method:
1. `buildSearchQuery(product)` (`scraper/src/matcher.ts:21-29`) generates a **single** query string (`brand + modelKeywords`).
2. Each adapter navigates to its search page and filters search-result links using `matchesProductQuery(text, product)` (`matcher.ts:65-101`).
3. Filtered links are visited by `verifyAndBuildOffer()` (`stores/base.ts:219-276`), which loads the page, runs `extractProductPageDetails()`, re-checks `matchesProductQuery(details.title, product)`, checks `matchAvailableSize(details.inStockSizes, product.sizes)`, invents a shipping cost (`priceSek >= 999 ? 0 : defaultShippingSek`), and returns a `ScrapedOffer` with `inStock: true` or `null`.
4. No structured rejection reason, variant metadata, confidence level, or unverified candidate is preserved.

### Persistence & Dashboard
1. `POST /api/scraper/results` (`worker/src/index.ts:100-219`) accepts `{ runId, triggerSource, status: 'completed' | 'failed', errorMessage, offers }`.
2. On `status === 'completed'`, it keeps up to 15 offers per product sorted by `totalSek`, inserts them into `offers` (all hardcoded `in_stock = 1`), and inserts the single cheapest into `price_history`.
3. `GET /api/products` (`worker/src/index.ts:257-321`) fetches offers using `MAX(run_id) FROM offers GROUP BY product_id`. If a subsequent run finds no offers or fails, the dashboard silently continues showing offers from an older run with no staleness or failure indicator.

### Notifications
`sendNtfyNotification()` (`worker/src/ntfy.ts:78-123`) sends a summary on every completed or failed run. Because `offers` contains unverified Prisjakt fallbacks and lacks verification state, notifications can trigger on unverified aggregator data or falsely report `"No in-stock match found"` when scrapers actually crashed or were blocked.

---

## 3. Where Potentially Valid Candidates Are Discarded

| Location | File & Lines | Mechanism | Impact |
|---|---|---|---|
| Prisjakt search URL & scroll | `scraper/src/stores/prisjakt.ts:34-56` | Uses `?search=` without scrolling lazy-loaded results; takes only `.slice(0, 10)` of `produkt.php` links; ignores direct `go-to-shop` store-only search cards. | Misses deeper results and direct merchant cards on Prisjakt. |
| Single Prisjakt product selection | `scraper/src/stores/prisjakt.ts:58` | `productLinks.find((l) => matchesProductQuery(l.text, product))` stops at the **first** match. | Discards all other Prisjakt product listings (e.g., separate size/colour/lens listings or sibling entries where cheaper retailers appear). |
| Prisjakt offer cap | `scraper/src/stores/prisjakt.ts:81` | Caps `/go-to-shop/` links at 15 without structured `[data-test="PriceRow"]` parsing. | May miss offers or misparse store names/prices. |
| Single search query | `scraper/src/matcher.ts:21-29` | Only queries `brand + modelKeywords`. | If `modelKeywords` includes a variant token (e.g. `L`, `Torch`), aggregators hide listings filed under another default size/variant (e.g. `M`). |
| Aggressive pre-visit filtering | `matcher.ts:65-101`, `nordic-stores.ts:172-174`, `google-shopping.ts:37` | Filters search cards with `matchesProductQuery()` before visiting retailer pages; caps direct stores at 2 URLs and Google Shopping at 3 URLs. | Discards valid multi-variant product pages whose search card title omits keywords or includes a different default size/colour. |
| Substring negative keywords | `scraper/src/matcher.ts:78-82` | `normTitle.includes(neg)` checks unanchored substrings. | Adding short negative tokens like `m` rejects every title containing the letter `m` (e.g., `Prizm`, `Merino`). |
| Retailer `<h1>` brand check | `scraper/src/stores/base.ts:55-58, 242` | Requires `details.title` (`<h1>`) to pass `matchesProductQuery()`, including `brand`. | Discards valid retailer pages where the brand is rendered in a logo or eyebrow element outside `<h1>`. |
| Static DOM size extraction | `scraper/src/stores/base.ts:139-183` | Breaks after the first matching CSS selector; does not parse embedded app state (`__NEXT_DATA__`, Shopify JSON, etc.), does not click Playwright variant selectors, and does not follow separate-URL variant links. | Misses sizes rendered via JS state, dropdowns/accordions, or sibling variant URLs. |

---

## 4. Product Identity, Variants, Prices, and Availability — Current Flaws

1. **No Variant-Level Association (`scraper/src/stores/base.ts:60-216`):**
   - `extractProductPageDetails()` extracts a **single** price (the first in-stock JSON-LD `Offer` at line 96, or the first DOM price element at lines 123–137) and a **flat set** of `inStockSizes` (`[...ldSizes, ...domSizes]`).
   - It never links a specific variant (size, lens, colour, SKU) to its own price and availability. If the default variant is cheaper or in stock while the requested variant is more expensive or out of stock, the scraper reports the wrong price or false availability.
2. **False-Positive Availability Bugs (`scraper/src/stores/base.ts`):**
   - Line 90 & 110: Missing JSON-LD `availability` (`!avail`) is treated as `inStock = true`.
   - Line 172: Strips `(slutsåld)` and `(out of stock)` from button text **without skipping the element**, actively converting out-of-stock buttons into `inStockSizes`!
3. **Aggregator In-Stock Fabrication (`scraper/src/stores/prisjakt.ts:114-132`):**
   - When `verifyAndBuildOffer()` returns `null` (whether due to bot-blocking, size mismatch, or out-of-stock!), `prisjakt.ts` falls back to emitting `inStock: true` using Prisjakt's inline text if `extractSizeTokensFromText(m.text)` happens to match.
   - `extractSizeTokensFromText()` matches any standalone `S`, `M`, `L` token anywhere in the text, causing false matches on unrelated words/model letters.
   - Even worse, if the retailer page explicitly showed size L was **out of stock**, `verifyAndBuildOffer()` returns `null`, and the fallback can STILL emit a fake `inStock: true` offer from Prisjakt!
4. **Single-Character Attribute Loss & Weak Model Matching (`scraper/src/matcher.ts:84-100`):**
   - Tokens shorter than 2 characters are stripped (`k.length >= 2`), dropping meaningful single-character attributes (`S`, `M`, `L`).
   - No distinction between product types (e.g., complete goggles vs replacement lens share brand `"Oakley"` and model `"Flight Deck"` and lens `"Prizm Snow Torch Iridium"`, passing the 65% keyword threshold!).
   - No support for mandatory vs optional attributes or `anyOf` acceptable alternatives (e.g., two acceptable lens colours).
5. **Fabricated Shipping Costs (`scraper/src/stores/base.ts:256`, `prisjakt.ts:117`):**
   - `const shippingSek = priceSek >= 999 ? 0 : meta.defaultShippingSek;` invents shipping costs with a hardcoded 999 SEK free-shipping assumption rather than extracting actual shipping or marking unknown shipping as `null`.
6. **No Deduplication:**
   - Multiple adapters (Prisjakt, Google Shopping, direct Nordic stores) can scrape and submit the exact same retailer URL and variant in the same run, producing duplicate rows in `offers`.

---

## 5. Failure Handling & Observability Gaps

1. **Silent All-Source Failure Masking (`scraper/src/index.ts:112-132`):**
   - Every adapter error is caught and returns `[]`. Even if all 15 adapters fail, `scraper/src/index.ts` reports `status: 'completed'` with `offers: []`.
   - `scrape_runs.status` (`0001_init.sql:19`) only has `'running' | 'completed' | 'failed'` — no partial failure representation.
2. **Stale Offer Concealment (`worker/src/index.ts:262-271`):**
   - Dashboard queries `MAX(run_id) FROM offers` per product, silently displaying arbitrarily old offers as if current when recent runs found nothing or failed.
3. **Unstructured Console Logging:**
   - Logs consist of ad-hoc `console.log`/`console.warn` strings with no structured pipeline metrics (queries run, candidates discovered, rejection reasons, extraction mechanism used, variants discovered, failure breakdown, duration).

---

## 6. Tracing the Reported Real-World Failure

**Scenario:**
- Watchlist targets a product in **size L** (e.g., Oakley Flight Deck L).
- Prisjakt lists a product entry as **size M** (e.g., `"Oakley Flight Deck M"`).
- A retailer listed under that Prisjakt entry actually offers **both size M and size L** on its product page at the same cheaper price, and size L is in stock.

### Exact Trace Through Existing Code

1. **Confirmed Defect #1 — Single-query & variant-coupled search (`matcher.ts:21-29`, `prisjakt.ts:33-34`):**
   - If the user includes `L` in `modelKeywords` (or `M` in `negativeKeywords` to avoid wrong-size results), `buildSearchQuery()` searches Prisjakt specifically for the `L` string, or `matchesProductQuery()` rejects the Prisjakt card titled `... M ...`. The cheaper Prisjakt listing titled as size M is either never returned or immediately discarded at `prisjakt.ts:58`.
2. **Confirmed Defect #2 — First-match truncation (`prisjakt.ts:58`):**
   - Even if the search query is broad (`"Oakley Flight Deck"`), Prisjakt returns multiple product entries (e.g., `Flight Deck L`, `Flight Deck M`, different lens/colour SKUs). `productLinks.find((l) => matchesProductQuery(l.text, product))` stops at the **single first** matching `produkt.php` URL. If `Flight Deck L` appears first (with higher-priced merchants) and `Flight Deck M` appears second (containing the cheaper merchant that also stocks size L), the second listing is **never visited**.
3. **Confirmed Defect #3 — Search pagination/lazy loading & direct store cards (`prisjakt.ts:34-56`):**
   - `prisjakt.ts` uses `?search=` instead of `?availability=any&query=`, does not scroll to load lazy results, caps links at 10, and completely ignores direct `go-to-shop` store-only search cards.
4. **Confirmed Defect #4 — Retailer variant extraction gaps (`stores/base.ts:54-192`):**
   - Even if the scraper reaches the retailer page via a size-M link, if size L is selectable only via an interactive selector, embedded JS state (`__NEXT_DATA__`, Shopify variants JSON), or a sibling variant URL (e.g. clicking size L switches URL/SKU or updates DOM price/stock), `extractProductPageDetails()` does not inspect embedded state, does not interact with selectors, and does not follow sibling variant links.
   - Furthermore, if the retailer's `<h1>` omits the brand name (displayed as an image/eyebrow) or describes the variant outside `<h1>`, `verifyAndBuildOffer()` rejects it at `base.ts:242`.
5. **Suspected Contributing Cause — Aggregator redirect / bot blocking / selector drift:**
   - Prisjakt `/go-to-shop/` redirects may pass through tracking/consent interstitials or fail within the 15s `domcontentloaded` + 1000ms wait, causing `verifyAndBuildOffer()` to return `null`. In that case, `prisjakt.ts:114` only falls back if Prisjakt's own row text contains `L` — which it does NOT (because Prisjakt labeled the listing `M`).

---

## 7. Existing Test Coverage

Only one test file exists: `scraper/src/__tests__/matcher.test.ts` (59 lines, 6 unit tests):
- 3 tests for `matchesProductQuery` (positive match, negative keyword, wrong brand).
- 1 test for `matchAvailableSize` (aliases & slash-separated sizes).
- 1 test for `parsePriceText` (SEK/NOK/EUR).
- 1 test for `toSek`.

**Missing coverage:** Discovery, query generation, deduplication, candidate resolution, JSON-LD / embedded state / HTML / Playwright variant extraction, variant-specific pricing/stock, product-type differentiation, single-character attributes, verification outcomes, partial/total run failures, staleness handling, Worker persistence, and notification gating.

---

## 8. Evaluation of Reference Python Prisjakt Scraper

| Technique in Reference Scraper | Decision | Rationale |
|---|---|---|
| Search URL `https://www.prisjakt.nu/search?availability=any&query=...` | **Adopt** | Avoids Prisjakt's default availability filter hiding store-only or inconsistently indexed items. |
| Bounded infinite-scroll loading on `[data-test="SearchResultList"] li` | **Adopt & adapt** | Ensures lazy-loaded search results are enumerated; bounded by configurable `maxScrollSteps` and candidate cap. |
| Prisjakt product ID extraction (`[?&]p=(\d+)`) & `[data-test="ProductCardProductName"]` | **Adopt & adapt** | Stable `data-test` selectors with fallback selectors for resilience; preserves `prisjaktProductId` for deduplication and provenance. |
| Direct merchant ("store-only") cards (`a[href*='go-to-shop']` without `produkt.php`) | **Adopt for discovery only** | Preserves direct merchant leads as `DiscoveryCandidate` entries with `shopUrl` & `storeName`; **never** treated as verified offers until resolved and verified on the retailer page. |
| Product detail page `[data-test="PriceRow"]` parsing (`StoreInfoTitle`, `a[aria-label]`, `[data-test="PriceLabel"]`, `go-to-shop` link, `"Ingen butik säljer denna produkt"`) | **Adopt & adapt** | Extracts rich per-merchant offer descriptions and redirect links cleanly across **multiple** relevant Prisjakt product listings. |
| Cookie dismissal `button:has-text("Acceptera")` | **Adopt** | Covers Prisjakt's Swedish consent button (existing `base.ts` only checked `"Acceptera alla"`). |
| `filter_products()` keyword filtering on Prisjakt card titles & offer names | **Reject** | Filtering by variant keywords on aggregator titles drops valid retailer offers (directly causes the reported M-vs-L bug). |
| Treating `price is not None` or `has_go_to_shop` as verified/in-stock | **Reject** | Violates verification rules; aggregator availability is never authoritative. |
| Python runtime, `playwright_stealth`, Discord webhook, local JSON log files | **Reject** | Retain existing TypeScript/Node/Playwright + Cloudflare Workers/D1 + ntfy.sh stack. |
