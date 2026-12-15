# Ski Price Checker — Discovery & Verification Redesign Plan

## 1. Architectural Overview

We replace the monolithic `StoreAdapter` flow (where discovery, matching, extraction, and shipping fabrication were interleaved) with an explicit, typed, eight-stage pipeline:

```text
Watchlist Specification (Structured ProductSpecification, backward-compatible)
        │
        ▼
1. Broad Product Discovery (Prisjakt, Google Shopping, Direct Nordic Stores)
   • Multi-query expansion (family + model + variant queries)
   • Multiple relevant listings per source (no first-match cutoff)
   • No discarding on aggregator selectable attributes (size/colour/lens)
   • Provenance preserved per candidate
        │
        ▼
2. Candidate Resolution & Deduplication
   • Resolve aggregator redirect URLs (/go-to-shop/, Google redirects) to canonical retailer URLs
   • Normalize tracking parameters without collapsing distinct variant URLs
   • Merge duplicate discovery paths while preserving full provenance list
        │
        ▼
3. Retailer Product & Variant Extraction (Multi-Mechanism Framework)
   • Mechanism priority: Embedded App State → JSON-LD ProductGroup/Product →
     Retailer Storefront API / Adapter Override → HTML DOM → Playwright Interactive Selectors
   • Supports single-page selectable variants AND separate-URL sibling variant links
   • Extracts variant-specific price, currency, availability, shipping, and attributes independently
        │
        ▼
4. Strict Product & Variant Matching (Category-Agnostic Engine)
   • Distinguishes product family, model, productType, and attributes
   • Preserves meaningful single-character tokens (S, M, L)
   • Explicitly separates complete products from replacement parts/accessories
   • Evaluates required attributes independently (supports `anyOf` alternatives)
   • Rejects confirmed mandatory mismatches; marks missing mandatory attributes as `unknown`
   • Uses `preferred` attributes strictly for ranking bonus, never mandatory filtering
        │
        ▼
5. Price & Availability Verification
   • Explicit VerificationOutcome state machine:
     - `verified_available`
     - `verified_unavailable`
     - `confirmed_mismatch`
     - `unverified` (candidate requiring further verification)
     - `verification_failed` (network/bot-block/extraction error)
   • Retailer evidence always overrides aggregator claims
   • Scraping failures never become `verified_unavailable`
   • Unknown shipping represented as `null`, never `0`
        │
        ▼
6. Offer Ranking & Currency Normalization
   • Ranks `verified_available` offers by confirmed total cost (or product price when shipping unknown),
     with secondary tie-breaking by confirmed shipping & preference score
   • Distinguishes `priceSek` (product price) from `confirmedTotalSek` (`null` when shipping unknown)
   • Preserves `unverified`, `verified_unavailable`, and `verification_failed` records separately
     so unverified candidates never outrank verified offers
        │
        ▼
7. Persistence & Safe Migration (Cloudflare D1)
   • Additive migration `0002_redesign_schema.sql` (preserves existing `products`, `offers`, `price_history`)
   • Stores structured `spec_json` on `products`
   • Extends `scrape_runs` with `partial_failure` status and structured run diagnostics (`diagnostics_json`)
   • Extends `offers` with verification status, variant identity, shipping state, provenance, extraction mechanism, and `verified_at`
   • Preserves previously verified offers as `stale` when a subsequent run fails or cannot refresh them
        │
        ▼
8. Dashboard, API & Notifications
   • Watchlist UI supports structured specs (product type, required/anyOf attributes, preferred attributes, exclusions, identifiers) alongside simple mode
   • Offers view clearly separates Verified, Stale, Unverified Candidates, Unavailable, and Failed Checks
   • Clearly distinguishes product price vs confirmed total cost vs unknown shipping
   • `ntfy.sh` alerts fire ONLY on `verified_available` offers matching watchlist criteria, and explicitly report partial/total run failures
```

---

## 2. Core Data Contracts & Module Layout

### `scraper/src/` Module Structure

```text
scraper/src/
├── types.ts                        # Re-exports domain & pipeline types + legacy compatibility types
├── domain/
│   ├── spec.ts                     # ProductSpecification, AttributeConstraint (exact / anyOf), legacy converter
│   ├── models.ts                   # DiscoveryCandidate, DiscoveryProvenance, ExtractedProduct, ExtractedVariant,
│   │                               # MatchEvaluation, VerificationOutcome, VerifiedOfferRecord, PipelineRunReport
│   ├── normalize.ts                # Tokenization (preserving S/M/L), alias normalization, product-type inference
│   ├── matcher.ts                  # Category-agnostic strict product & variant matcher + discovery relevance scorer
│   └── ranking.ts                  # Pricing normalization, shipping semantics, ranking & deduplication
├── discovery/
│   ├── query-builder.ts            # Multi-query expansion (broad family, model, identifier queries)
│   ├── types.ts                    # DiscoverySource interface, DiscoveryBudget, DiscoverySourceResult
│   ├── prisjakt.ts                 # Redesigned Prisjakt discovery (adopted reference techniques, no variant pre-filtering)
│   ├── google-shopping.ts          # Redesigned Google Shopping SE discovery
│   └── nordic-stores.ts            # Redesigned Nordic direct store discovery
├── resolution/
│   ├── url-normalizer.ts           # Canonical URL normalization preserving variant query params
│   └── resolver.ts                 # Redirect resolution (/go-to-shop/, Google links) + provenance-preserving dedup
├── extraction/
│   ├── types.ts                    # ExtractionResult, ExtractionMechanism, RetailerAdapter
│   ├── json-ld.ts                  # Schema.org Product / ProductGroup / hasVariant / Offer extractor
│   ├── embedded-state.ts           # Shopify JSON, __NEXT_DATA__, WooCommerce, generic embedded JSON extractor
│   ├── html-extractor.ts           # Semantic DOM extractor (attributes, variant lists, sibling links, shipping, stock)
│   ├── playwright-variants.ts      # Interactive Playwright selector probing (clicks variant options, observes price/stock)
│   ├── shipping.ts                 # Shipping cost extraction (SEK/NOK/DKK/EUR or free-shipping evidence; null when unknown)
│   ├── adapters.ts                 # Retailer-specific adapter registry & overrides (e.g., Shopify stores, Nordic retailers)
│   └── extractor.ts                # Multi-mechanism extraction orchestrator + sibling variant URL follower
├── pipeline/
│   ├── logger.ts                   # Structured JSON/human pipeline event logger
│   ├── runner.ts                   # End-to-end orchestrator (bounded concurrency, retries, timeouts, rate limiting)
│   └── verify.ts                   # Pure verification & state-classification engine (fully unit-testable)
├── currency.ts                     # FX rate fetching + Nordic price parser
├── index.ts                        # CLI / GitHub Actions entrypoint talking to Worker API
└── __tests__/
    ├── matcher.test.ts             # Spec normalization, single-char tokens, product types, required/anyOf/preferred
    ├── extraction.test.ts          # JSON-LD, embedded state, HTML, shipping, variant-specific pricing/stock fixtures
    ├── prisjakt-discovery.test.ts  # Deterministic Prisjakt HTML/DOM parsing & reference technique regression tests
    ├── pipeline.test.ts            # Full 15-scenario regression suite (M-vs-L, staleness, partial/total failure, dedup, etc.)
    └── live-integration.test.ts    # Opt-in live validation suite (skipped unless RUN_LIVE_TESTS=1)
```

### `worker/src/` & Migration Updates

```text
worker/
├── migrations/
│   ├── 0001_init.sql               # Untouched historical migration
│   └── 0002_redesign_schema.sql    # Additive migration (spec_json, verification fields, partial_failure, staleness)
└── src/
    ├── types.ts                    # Updated API & DB row types (backward compatible)
    ├── persistence.ts              # Pure result-ingestion, staleness transition, and summary logic (unit-testable)
    ├── ntfy.ts                     # Verified-only deal notifications + partial/failed run alerts
    ├── index.ts                    # Updated Worker routes (/api/scraper/*, /api/products/*)
    └── ui.ts                       # Updated accessible dashboard with structured spec editor & verification badges
```

---

## 3. Detailed Design Decisions

### 3.1 Category-Agnostic Product Specification (`domain/spec.ts`)
```ts
export type AttributeValueConstraint =
  | string
  | { anyOf: string[] };

export interface ProductSpecification {
  brand: string;
  productFamily?: string;
  model: string;
  productType?: string; // e.g. 'goggles', 'helmet', 'jacket', 'base_layer', 'gloves', 'boots'
  required: Record<string, AttributeValueConstraint>; // e.g. { size: 'L', lens: { anyOf: [...] } }
  preferred?: Record<string, string[]>;               // e.g. { strapColour: ['black', 'navy'] }
  excluded?: {
    productTypes?: string[];                          // e.g. ['replacement_lens', 'case', 'accessory']
    keywords?: string[];                              // e.g. ['kids', 'junior', 'women']
    attributes?: Record<string, string[]>;
  };
  identifiers?: {
    sku?: string[];
    mpn?: string[];
    gtin?: string[];
  };
  destinationCountry?: 'SE' | 'NO' | 'DK' | 'FI';
}
```
- **Backward Compatibility:** Existing watchlist rows with only `brand`, `model_keywords`, `sizes_json`, and `negative_keywords` are automatically upgraded on read into a `ProductSpecification` (with `required.size = sizes.length === 1 ? sizes[0] : { anyOf: sizes }` and `excluded.keywords = ...`) without breaking existing rows or API clients.
- **No Hardcoded Skiing Engine:** The matcher operates generically over `required` / `preferred` / `excluded` attribute dictionaries plus pluggable alias tables and generic product-type/accessory taxonomy rules.

### 3.2 Broad Discovery & Query Strategy (`discovery/`)
- `buildDiscoveryQueries(spec)` generates bounded, deduplicated queries:
  1. Broad family/model query: `${brand} ${productFamily || model}` (no size/colour/lens restriction — ensures Prisjakt size-M pages are discovered when searching for size L!).
  2. Identifier queries (GTIN / MPN / SKU) when specified.
  3. Targeted query with primary non-selectable differentiator if model is short/ambiguous.
- **Prisjakt Discovery (`discovery/prisjakt.ts`):**
  - Uses `https://www.prisjakt.nu/search?availability=any&query=...`.
  - Dismisses cookie banners (`Acceptera`, `Acceptera alla`, etc.).
  - Scrolls lazily up to `maxScrollSteps` over `[data-test="SearchResultList"] li`.
  - Extracts BOTH regular `produkt.php?p=<id>` listings AND direct merchant `go-to-shop` cards.
  - Filters search cards ONLY with broad **product-identity** relevance (brand + family/model overlap, NOT size/colour/lens and NOT rejecting just because the title says `M` when target is `L`!). Still excludes clear wrong product types if explicitly excluded (e.g. `replacement_lens` when unambiguously a spare lens, while keeping uncertain cards for verification).
  - Visits up to `maxListingsPerQuery` (default 5) relevant Prisjakt product pages (not just the first!).
  - On each product page, parses `[data-test="PriceRow"]` (with fallback to `a[href*="/go-to-shop/"]`) to capture merchant name, offer title, aggregator price, and `go-to-shop` redirect URL.
- **Google Shopping & Direct Nordic Stores:**
  - Emit `DiscoveryCandidate` records (never `ScrapedOffer`) with provenance `{ source, query, discoveredAt, listingUrl, aggregatorTitle, aggregatorPrice, aggregatorInStockHint }`.
  - Bounded limits (`maxCandidatesPerSource`, `maxRetailerPagesPerProduct`, per-host rate limiting, timeouts, retries).

### 3.3 Candidate Resolution & Deduplication (`resolution/`)
- Resolves aggregator redirect URLs (`/go-to-shop/`, Google `/url?` redirects) to final retailer URLs via HTTP `HEAD`/`GET` (with Playwright fallback if blocked).
- Normalizes URLs by stripping tracking params (`utm_*`, `fbclid`, `gclid`, `ref`, `pj_*`) while **preserving** variant-identifying query params (`variant`, `size`, `sku`, `color`, `lens`, `option`, `id`).
- Deduplicates candidates sharing the same canonical retailer URL + variant hint, merging their `provenance[]` arrays so no discovery path is lost.

### 3.4 Multi-Mechanism Retailer Extraction (`extraction/`)
Given a resolved retailer URL (or raw HTML/DOM in deterministic tests), the extractor evaluates mechanisms in reliability order and merges structured signals:
1. **Retailer-Specific Adapter Override** (e.g., Shopify `/products/<handle>.js` or embedded `ShopifyAnalytics` / `meta.product`, plus Nordic store configs).
2. **Embedded Application State** (`__NEXT_DATA__`, `__NUXT__`, Shopify `data-product-json` / `product.variants`, WooCommerce `data-product_variations`, custom JSON scripts).
3. **Structured JSON-LD** (`ProductGroup` with `hasVariant`, `Product` with array of `Offer`s or variant `size`/`color`/`sku`/`gtin`, carefully mapping each `Offer` to its own variant — never applying one offer's price to a different variant!).
4. **Semantic HTML Extraction** (title + brand from eyebrow/meta/og:title/breadcrumbs, variant buttons/radios/selects with explicit disabled/out-of-stock detection including `(slutsåld)`/`(out of stock)`/`slutsåld`, sibling variant links `<a href>` inside variant pickers, shipping cost notices, delivery country cues).
5. **Interactive Playwright Variant Selection** (when static extraction cannot determine variant-specific price/availability, clicks the candidate variant option in Playwright, waits for DOM price/availability update, and reads the updated variant state).
6. **Sibling Variant URL Traversal** (bounded, max 3 hops): When a retailer models sizes/lenses as separate product URLs linked from the current page (e.g., on the M page there is a link `<a href="/product-l">L</a>`), follows the matching sibling link and extracts that page too!

### 3.5 Strict Matching & Verification (`domain/matcher.ts`, `pipeline/verify.ts`)
- **Tokenizer:** Preserves single-character alphanumeric tokens (`S`, `M`, `L`, `1`, `2`), strips diacritics, handles hyphenated/slashed tokens (`S/M`, `Prizm-Snow-Torch`).
- **Product Type Detection:** Generic taxonomy detecting complete product vs replacement part / accessory (e.g., `replacement lens`, `extralins`, `reservlins`, `spare lens`, `lins`, `fodral`, `case`, `bag`, `strap` when not the target type) across English, Swedish, Norwegian, and Danish terms.
- **Attribute Matching:**
  - Normalizes aliases (sizes `L`↔`Large`↔`Stor`, colours `black`↔`svart`, `navy`↔`marinblå`, lens aliases `Prizm Torch`↔`Prizm Snow Torch Iridium`, etc., extensible via generic alias registry).
  - For each key in `spec.required`:
    - Confirmed match → `matched`
    - Extracted attribute value(s) contradict all acceptable values → `mismatch` (confirmed)
    - Attribute cannot be determined from product + variant evidence → `unknown`
  - Decision matrix:
    - Any excluded productType/keyword/attribute confirmed → `confirmed_mismatch`
    - Brand or core model/family mismatch → `confirmed_mismatch`
    - Any required attribute `mismatch` → `confirmed_mismatch`
    - Any required attribute `unknown` → `unverified` (never `verified_available`!)
    - All required attributes `matched`:
      - Retailer availability confirmed `in_stock` AND valid variant price extracted → `verified_available`
      - Retailer availability confirmed `out_of_stock` → `verified_unavailable`
      - Retailer availability `unknown` or price missing → `unverified`
    - Extraction/network/bot-block error → `verification_failed` (never `verified_unavailable`!)

### 3.6 Pricing, Shipping & Ranking (`domain/ranking.ts`)
- Every offer carries:
  - `priceOriginal`, `currency`, `priceSek`
  - `shippingOriginal`, `shippingCurrency`, `shippingSek` (`number | null` — `0` ONLY when free shipping is confirmed by retailer evidence; `null` when unknown!)
  - `shippingStatus`: `'confirmed' | 'free' | 'unknown'`
  - `confirmedTotalSek`: `number | null` (`priceSek + shippingSek` ONLY when shipping is confirmed/free; `null` when shipping is unknown)
  - `deliveryEligible`: `'yes' | 'no' | 'unknown'`
  - `preferenceScore`: bonus from matching `spec.preferred` attributes
- Ranking order for `verified_available` offers:
  1. `deliveryEligible !== 'no'` ahead of ineligible
  2. Effective comparison cost (`confirmedTotalSek ?? priceSek`) ascending (with clear UI/API distinction between confirmed total and product-only price)
  3. Confirmed shipping before unknown shipping on price tie
  4. Higher `preferenceScore` on tie
- Unverified candidates are stored separately with lower priority and **never** promoted as verified best price or trigger deal alerts.

### 3.7 Run Status, Staleness & Persistence (`worker/migrations/0002_redesign_schema.sql`, `worker/src/persistence.ts`)
- `scrape_runs.status`: `'running' | 'completed' | 'partial_failure' | 'failed'`
  - If all discovery sources fail → `'failed'`
  - If some sources fail or some retailer verifications fail while other sources succeed → `'partial_failure'`
  - If all sources succeed cleanly → `'completed'`
- **Staleness Preservation:**
  - Previously `verified_available` offers for a product are stored with `last_verified_at`.
  - If a subsequent run fails (`failed`) or a specific retailer URL fails verification (`verification_failed`) or cannot be refreshed, we **do not** erase or fabricate unavailability for the previously verified offer. Instead, the latest view marks previously verified offers whose verification could not be refreshed as `stale` (retaining their original `verified_at` timestamp, price, and store alongside the refresh failure reason).
  - If a subsequent run explicitly verifies that variant as `verified_unavailable`, that retailer evidence updates the variant status to `verified_unavailable`.

---

## 4. Incremental Implementation Plan

1. **Increment 1 — Core Domain Types, Spec, Normalizer, & Strict Matcher (`scraper/src/domain/`):**
   - Implement `spec.ts`, `models.ts`, `normalize.ts`, `matcher.ts`, `ranking.ts`.
   - Write comprehensive unit tests (`matcher.test.ts`). Run `npm run test:scraper` & `typecheck`.
2. **Increment 2 — Discovery & Candidate Resolution (`scraper/src/discovery/`, `scraper/src/resolution/`):**
   - Implement `query-builder.ts`, `url-normalizer.ts`, `resolver.ts`, `prisjakt.ts` (adopting validated reference techniques), `google-shopping.ts`, `nordic-stores.ts`.
   - Write deterministic discovery & Prisjakt DOM fixture tests (`prisjakt-discovery.test.ts`).
3. **Increment 3 — Multi-Mechanism Retailer Extraction & Verification (`scraper/src/extraction/`, `scraper/src/pipeline/`):**
   - Implement `json-ld.ts`, `embedded-state.ts`, `html-extractor.ts`, `shipping.ts`, `playwright-variants.ts`, `adapters.ts`, `extractor.ts`, `verify.ts`, `logger.ts`, `runner.ts`, and update `scraper/src/index.ts`.
   - Write deterministic extraction tests (`extraction.test.ts`) and full 15-scenario pipeline regression tests (`pipeline.test.ts`).
4. **Increment 4 — Persistence, Worker API, Notifications & Dashboard (`worker/`):**
   - Create `worker/migrations/0002_redesign_schema.sql`.
   - Implement `worker/src/persistence.ts`, update `worker/src/types.ts`, `worker/src/ntfy.ts`, `worker/src/index.ts`, and `worker/src/ui.ts` (following modern web guidance).
   - Add deterministic tests for Worker persistence, staleness, and notification gating.
5. **Increment 5 — Validation, Live Check (where practical), & Documentation:**
   - Run full deterministic test suite + typecheck across `scraper` and `worker`.
   - Run opt-in live validation if network access is available (clearly documented with actual observed outputs; never fabricated).
   - Update `README.md` and `docs/` with migration instructions, architecture summary, and known limitations.
