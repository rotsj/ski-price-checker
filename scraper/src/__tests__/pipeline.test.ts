import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiscoverySource, DiscoverySourceOutput } from '../discovery/types.js';
import type { DiscoveryCandidate, ExchangeRates } from '../domain/models.js';
import type { WatchlistProduct } from '../domain/spec.js';
import { extractProductFromHtml } from '../extraction/extractor.js';
import { PipelineLogger } from '../pipeline/logger.js';
import { runPriceCheckPipeline } from '../pipeline/runner.js';

const RATES: ExchangeRates = { SEK: 1, NOK: 0.98, DKK: 1.52, EUR: 11.35 };

const FLIGHT_DECK_L_WATCHLIST: WatchlistProduct = {
  id: 10,
  name: 'Flight Deck L',
  brand: 'Oakley',
  modelKeywords: 'Flight Deck',
  sizes: ['L'],
  negativeKeywords: '',
  targetPriceSek: 1500,
  spec: {
    brand: 'Oakley',
    productFamily: 'Flight Deck',
    model: 'Flight Deck',
    productType: 'goggles',
    required: {
      size: 'L',
      lens: {
        anyOf: ['Prizm Snow Torch Iridium', 'Prizm Snow Garnet'],
      },
    },
    preferred: {
      strapColour: ['black', 'navy'],
    },
    excluded: {
      productTypes: ['replacement_lens'],
    },
    destinationCountry: 'SE',
  },
};

function makeStaticSource(
  name: string,
  sourceType: 'prisjakt' | 'google_shopping' | 'direct_store',
  candidates: DiscoveryCandidate[]
): DiscoverySource {
  return {
    name,
    sourceType,
    async discover(_ctx, _productId, _spec, queries): Promise<DiscoverySourceOutput> {
      return { candidates, queriesRun: queries, rejections: [] };
    },
  };
}

function makeFailingSource(
  name: string,
  sourceType: 'prisjakt' | 'google_shopping' | 'direct_store',
  message: string
): DiscoverySource {
  return {
    name,
    sourceType,
    async discover(): Promise<DiscoverySourceOutput> {
      throw new Error(message);
    },
  };
}

function makeCandidate(
  url: string,
  titleHint: string,
  storeName: string,
  source: 'prisjakt' | 'google_shopping' | 'direct_store' = 'prisjakt',
  extra: Partial<DiscoveryCandidate> = {}
): DiscoveryCandidate {
  return {
    candidateKey: `${source}:${url}`,
    productId: FLIGHT_DECK_L_WATCHLIST.id,
    rawUrl: url,
    storeNameHint: storeName,
    storeCountryHint: 'SE',
    titleHint,
    aggregatorInStockHint: true,
    provenance: [
      {
        source,
        sourceName: source === 'prisjakt' ? 'Prisjakt.nu' : storeName,
        query: 'Oakley Flight Deck',
        discoveredAt: '2026-01-01T10:00:00.000Z',
        aggregatorTitle: titleHint,
        aggregatorInStockHint: true,
      },
    ],
    ...extra,
  };
}

// Scenario 1: Aggregator lists M; retailer also offers L -> Discover and verify L
test('Scenario 1: Aggregator lists M, retailer also offers L -> discovers and verifies L', async () => {
  const htmlMap: Record<string, string> = {
    'https://retailer.se/oakley-flight-deck': `<html><head><script type="application/ld+json">{
      "@type": "ProductGroup",
      "name": "Oakley Flight Deck Goggles",
      "brand": "Oakley",
      "hasVariant": [
        {
          "@type": "Product",
          "size": "M",
          "sku": "FD-M",
          "additionalProperty": [{"@type":"PropertyValue","name":"Lens","value":"Prizm Snow Torch Iridium"}],
          "offers": {"@type":"Offer","price":1299,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
        },
        {
          "@type": "Product",
          "size": "L",
          "sku": "FD-L",
          "additionalProperty": [{"@type":"PropertyValue","name":"Lens","value":"Prizm Snow Torch Iridium"}],
          "offers": {"@type":"Offer","price":1299,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
        }
      ]
    }</script></head><body><h1>Oakley Flight Deck Goggles</h1><p>Fri frakt</p></body></html>`,
  };

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate(
          'https://www.prisjakt.nu/go-to-shop/m-listing',
          'Oakley Flight Deck M Prizm Snow Torch Iridium',
          'Retailer SE'
        ),
      ]),
    ],
    resolveRedirect: async () => 'https://retailer.se/oakley-flight-deck?utm_source=prisjakt',
    extractRetailer: async (c) => [
      extractProductFromHtml(c.canonicalUrl!, htmlMap[c.canonicalUrl!], {
        storeName: 'Retailer SE',
      }),
    ],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.status, 'completed');
  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].matchedAttributes.size, 'L');
  assert.equal(verified[0].priceSek, 1299);
  assert.equal(verified[0].confirmedTotalSek, 1299);
  assert.equal(verified[0].inStock, true);
});

// Scenario 2: Aggregator lists M; retailer only offers M -> Reject as an L offer
test('Scenario 2: Aggregator lists M, retailer only offers M -> rejects as an L offer', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type": "Product",
    "name": "Oakley Flight Deck M Goggles",
    "brand": "Oakley",
    "size": "M",
    "additionalProperty": [{"@type":"PropertyValue","name":"Lens","value":"Prizm Snow Torch Iridium"}],
    "offers": {"@type":"Offer","price":1199,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck M</h1></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://retailer.se/fd-m-only', 'Oakley Flight Deck M', 'Retailer SE'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.offers.filter((o) => o.verificationStatus === 'verified_available').length, 0);
  assert.equal(result.diagnostics[0].confirmedMismatchCount, 1);
});

// Scenario 3: Default variant is cheaper than requested variant -> Return requested variant's actual price
test('Scenario 3: Default variant cheaper than requested variant -> returns requested variant actual price', async () => {
  const html = `<html><body><script type="application/json" data-product-json>${JSON.stringify({
    title: 'Oakley Flight Deck Goggles',
    vendor: 'Oakley',
    type: 'goggles',
    options: ['Size', 'Lens'],
    variants: [
      { id: 1, title: 'M / Prizm Snow Torch Iridium', option1: 'M', option2: 'Prizm Snow Torch Iridium', price: 109900, available: true, sku: 'M1' },
      { id: 2, title: 'L / Prizm Snow Torch Iridium', option1: 'L', option2: 'Prizm Snow Torch Iridium', price: 169900, available: true, sku: 'L1' },
    ],
  })}</script></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Direct', 'direct_store', [
        makeCandidate('https://skistore.se/products/flight-deck', 'Oakley Flight Deck', 'Skistore', 'direct_store'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].priceOriginal, 1699);
  assert.equal(verified[0].priceSek, 1699);
});

// Scenario 4: Default variant is available; requested variant is unavailable -> Do not report requested variant as available
test('Scenario 4: Default variant available, requested variant unavailable -> reports verified_unavailable', async () => {
  const html = `<html><body><script type="application/json" data-product-json>${JSON.stringify({
    title: 'Oakley Flight Deck Goggles',
    vendor: 'Oakley',
    type: 'goggles',
    options: ['Size', 'Lens'],
    variants: [
      { id: 1, title: 'M / Prizm Snow Torch Iridium', option1: 'M', option2: 'Prizm Snow Torch Iridium', price: 129900, available: true, sku: 'M1' },
      { id: 2, title: 'L / Prizm Snow Torch Iridium', option1: 'L', option2: 'Prizm Snow Torch Iridium', price: 129900, available: false, sku: 'L1' },
    ],
  })}</script></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://skistore.se/products/flight-deck', 'Oakley Flight Deck', 'Skistore'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.offers.filter((o) => o.verificationStatus === 'verified_available').length, 0);
  const unavailable = result.offers.filter((o) => o.verificationStatus === 'verified_unavailable');
  assert.equal(unavailable.length, 1);
  assert.equal(unavailable[0].inStock, false);
});

// Scenario 5: Multiple lens colours have different prices -> Evaluate each relevant variant independently
test('Scenario 5: Multiple lens colours with different prices evaluated independently', async () => {
  const html = `<html><body><script type="application/json" data-product-json>${JSON.stringify({
    title: 'Oakley Flight Deck Goggles',
    vendor: 'Oakley',
    type: 'goggles',
    options: ['Size', 'Lens'],
    variants: [
      { id: 1, title: 'L / Prizm Snow Torch Iridium', option1: 'L', option2: 'Prizm Snow Torch Iridium', price: 159900, available: true, sku: 'L-TORCH' },
      { id: 2, title: 'L / Prizm Snow Garnet', option1: 'L', option2: 'Prizm Snow Garnet', price: 139900, available: true, sku: 'L-GARNET' },
      { id: 3, title: 'L / Prizm Snow Jade Iridium', option1: 'L', option2: 'Prizm Snow Jade Iridium', price: 119900, available: true, sku: 'L-JADE' },
    ],
  })}</script></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Direct', 'direct_store', [
        makeCandidate('https://skistore.se/products/flight-deck', 'Oakley Flight Deck', 'Skistore', 'direct_store'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 2); // Torch + Garnet (Jade rejected!)
  assert.equal(verified[0].priceSek, 1399);
  assert.equal(verified[0].matchedAttributes.lens, 'Prizm Snow Garnet');
  assert.equal(verified[1].priceSek, 1599);
  assert.equal(verified[1].matchedAttributes.lens, 'Prizm Snow Torch Iridium');
});

// Scenario 6: Complete goggles and replacement lenses share model names -> Distinguish product types
test('Scenario 6: Complete goggles vs replacement lens sharing model name are distinguished', async () => {
  const pages: Record<string, string> = {
    'https://shop.se/lens': `<html><head><script type="application/ld+json">{
      "@type":"Product","name":"Oakley Flight Deck L Replacement Lens Prizm Snow Torch Iridium",
      "brand":"Oakley","size":"L",
      "offers":{"@type":"Offer","price":799,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
    }</script></head><body><h1>Oakley Flight Deck L Replacement Lens</h1></body></html>`,
    'https://shop.se/goggles': `<html><head><script type="application/ld+json">{
      "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium",
      "brand":"Oakley","size":"L",
      "offers":{"@type":"Offer","price":1499,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
    }</script></head><body><h1>Oakley Flight Deck L Goggles</h1></body></html>`,
  };

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://shop.se/lens', 'Oakley Flight Deck L Lens', 'Shop SE'),
        makeCandidate('https://shop.se/goggles', 'Oakley Flight Deck L Goggles', 'Shop SE'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, pages[c.canonicalUrl!])],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].canonicalUrl, 'https://shop.se/goggles');
  assert.equal(verified[0].priceSek, 1499);
});

// Scenario 7: Multiple relevant aggregator listings exist -> Evaluate beyond the first listing
test('Scenario 7: Multiple relevant aggregator listings evaluated beyond first listing', async () => {
  const pages: Record<string, string> = {
    'https://expensive.se/fd-l': `<html><head><script type="application/ld+json">{
      "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
      "offers":{"@type":"Offer","price":1999,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
    }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`,
    'https://cheap.se/fd': `<html><head><script type="application/ld+json">{
      "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
      "offers":{"@type":"Offer","price":1299,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
    }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`,
  };

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://expensive.se/fd-l', 'Oakley Flight Deck L', 'Expensive SE'),
        makeCandidate('https://cheap.se/fd', 'Oakley Flight Deck M', 'Cheap SE'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, pages[c.canonicalUrl!])],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 2);
  assert.equal(verified[0].canonicalUrl, 'https://cheap.se/fd');
  assert.equal(verified[0].priceSek, 1299);
});

// Scenario 8: Mandatory attribute cannot be determined -> Mark candidate unverified
test('Scenario 8: Missing mandatory attribute marks candidate unverified (never verified_available)', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1199,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck L Goggles</h1></body></html>`; // No lens info!

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://shop.se/fd-no-lens', 'Oakley Flight Deck L', 'Shop SE'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.offers.filter((o) => o.verificationStatus === 'verified_available').length, 0);
  const unverified = result.offers.filter((o) => o.verificationStatus === 'unverified');
  assert.equal(unverified.length, 1);
  assert.ok(unverified[0].reasons.some((r) => r.includes('lens')));
});

// Scenario 9: Aggregator reports stock; retailer reports unavailable -> Retailer evidence takes precedence
test('Scenario 9: Aggregator reports stock, retailer reports unavailable -> retailer wins', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1199,"priceCurrency":"SEK","availability":"https://schema.org/OutOfStock"}
  }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://shop.se/fd-oos', 'Oakley Flight Deck L', 'Shop SE', 'prisjakt', {
          aggregatorInStockHint: true,
          aggregatorPrice: 1199,
        }),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.offers.filter((o) => o.verificationStatus === 'verified_available').length, 0);
  assert.equal(result.offers[0].verificationStatus, 'verified_unavailable');
  assert.equal(result.offers[0].inStock, false);
});

// Scenario 10: Retailer verification fails -> Do not fabricate price or availability
test('Scenario 10: Retailer verification fails -> marks verification_failed without fabricating price or stock', async () => {
  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://blocked.se/fd-l', 'Oakley Flight Deck L', 'Blocked SE', 'prisjakt', {
          aggregatorPrice: 1199,
          aggregatorCurrency: 'SEK',
          aggregatorInStockHint: true,
        }),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async () => {
      throw new Error('HTTP 403 Cloudflare challenge');
    },
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.status, 'partial_failure');
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].verificationStatus, 'verification_failed');
  assert.equal(result.offers[0].priceOriginal, null);
  assert.equal(result.offers[0].priceSek, null);
  assert.equal(result.offers[0].inStock, false);
  assert.equal(result.offers[0].availability, 'unknown');
});

// Scenario 11: Every discovery source fails -> Report failed execution
test('Scenario 11: Every discovery source fails -> reports failed run status', async () => {
  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeFailingSource('Prisjakt.nu', 'prisjakt', 'Prisjakt timeout'),
      makeFailingSource('Google Shopping SE', 'google_shopping', 'HTTP 429'),
    ],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.status, 'failed');
  assert.ok(result.errorMessage?.includes('All 2 discovery source executions failed'));
});

// Scenario 12: One discovery source fails -> Preserve valid results and report partial failure
test('Scenario 12: One discovery source fails -> preserves valid offers and reports partial_failure', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1450,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeFailingSource('Google Shopping SE', 'google_shopping', 'Consent wall'),
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://outnorth.se/fd-l', 'Oakley Flight Deck L', 'Outnorth'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.status, 'partial_failure');
  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].priceSek, 1450);
});

// Scenario 13: Previously verified offer cannot be refreshed -> Preserve historical evidence and mark stale
test('Scenario 13: Previously verified offer cannot be refreshed -> preserved and marked stale', async () => {
  const previouslyVerifiedHtml = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1399,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  // Run 1: verified successfully
  const run1 = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://outnorth.se/fd-l', 'Oakley Flight Deck L', 'Outnorth'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, previouslyVerifiedHtml)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });
  assert.equal(run1.offers[0].verificationStatus, 'verified_available');

  // Run 2: retailer temporarily blocks / fails verification
  const run2 = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://outnorth.se/fd-l', 'Oakley Flight Deck L', 'Outnorth'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async () => {
      throw new Error('503 Service Unavailable');
    },
    previousVerifiedOffers: run1.offers,
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const stale = run2.offers.find((o) => o.verificationStatus === 'stale');
  const failed = run2.offers.find((o) => o.verificationStatus === 'verification_failed');
  assert.ok(stale, 'Previously verified offer should be preserved as stale');
  assert.ok(failed, 'Failed refresh attempt should also be recorded');
  assert.equal(stale.priceSek, 1399);
  assert.equal(stale.verifiedAt, run1.offers[0].verifiedAt);
  assert.equal(stale.stale, true);
});

// Scenario 14: Duplicate discovery paths resolve to the same variant -> Deduplicate without losing provenance
test('Scenario 14: Duplicate discovery paths deduplicated without losing provenance', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1499,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  let extractCallCount = 0;
  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        makeCandidate('https://www.prisjakt.nu/go-to-shop/777', 'Oakley Flight Deck L', 'Outnorth', 'prisjakt'),
      ]),
      makeStaticSource('Outnorth', 'direct_store', [
        makeCandidate('https://www.outnorth.se/oakley/flight-deck-l?fbclid=xyz', 'Oakley Flight Deck L', 'Outnorth', 'direct_store'),
      ]),
    ],
    resolveRedirect: async (u) =>
      u.includes('prisjakt.nu') ? 'https://www.outnorth.se/oakley/flight-deck-l?utm_source=prisjakt' : u,
    extractRetailer: async (c) => {
      extractCallCount++;
      return [extractProductFromHtml(c.canonicalUrl!, html)];
    },
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(extractCallCount, 1, 'Should only scrape the deduplicated retailer URL once');
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].provenance.length, 2);
  assert.deepEqual(
    result.offers[0].provenance.map((p) => p.source).sort(),
    ['direct_store', 'prisjakt']
  );
});

// Scenario 15: Shipping cost is unknown -> Do not present an invented total cost
test('Scenario 15: Unknown shipping cost does NOT invent 0 or a fabricated total cost', async () => {
  const html = `<html><head><script type="application/ld+json">{
    "@type":"Product","name":"Oakley Flight Deck L Goggles Prizm Snow Torch Iridium","brand":"Oakley","size":"L",
    "offers":{"@type":"Offer","price":1399,"priceCurrency":"SEK","availability":"https://schema.org/InStock"}
  }</script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  const result = await runPriceCheckPipeline(null, [FLIGHT_DECK_L_WATCHLIST], RATES, {
    discoverySources: [
      makeStaticSource('Direct', 'direct_store', [
        makeCandidate('https://shop.se/fd-l', 'Oakley Flight Deck L', 'Shop SE', 'direct_store'),
      ]),
    ],
    resolveRedirect: async (u) => u,
    extractRetailer: async (c) => [extractProductFromHtml(c.canonicalUrl!, html)],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  const offer = result.offers[0];
  assert.equal(offer.verificationStatus, 'verified_available');
  assert.equal(offer.priceSek, 1399);
  assert.equal(offer.shippingStatus, 'unknown');
  assert.equal(offer.shippingSek, null);
  assert.equal(offer.confirmedTotalSek, null);
});

// Live-captured regression fixture: Prisjakt direct card advertises "PHASE MIPS black - M"
// while Sporthandlarn.se also offers size L/XL at 499 SEK in stock (shipping unknown on product page)
test('Scenario 16 (live-captured Sporthandlarn fixture): Prisjakt M card discovers and verifies L/XL at 499 SEK', async () => {
  const k2Watchlist: WatchlistProduct = {
    id: 1,
    name: 'K2 Sports Phase MIPS',
    brand: 'K2',
    modelKeywords: 'Phase MIPS',
    sizes: ['L/XL'],
    negativeKeywords: '',
    targetPriceSek: 700,
    spec: {
      brand: 'K2',
      model: 'Phase MIPS',
      productType: 'helmet',
      required: { size: { anyOf: ['L', 'L/XL'] } },
      destinationCountry: 'SE',
    },
  };

  const sporthandlarnHtml = `<!doctype html><html><head>
    <title>PHASE MIPS black | Skidhjälm med MIPS-skydd</title>
  </head><body>
    <h1>PHASE MIPS black</h1>
    <script type="application/json" data-product-json>${JSON.stringify({
      title: 'PHASE MIPS black',
      vendor: 'K2',
      type: 'Helmet',
      options: [{ name: 'Size', position: 1, values: ['M', 'L/XL'] }],
      variants: [
        {
          id: 52916852195670,
          title: 'M',
          option1: 'M',
          option2: null,
          price: 49900,
          available: true,
          sku: '10E4021.1.1-M',
        },
        {
          id: 52916852228438,
          title: 'L/XL',
          option1: 'L/XL',
          option2: null,
          price: 49900,
          available: true,
          sku: '10E4021.1.1-L/XL',
        },
      ],
    })}</script>
  </body></html>`;

  const result = await runPriceCheckPipeline(null, [k2Watchlist], RATES, {
    discoverySources: [
      makeStaticSource('Prisjakt.nu', 'prisjakt', [
        {
          candidateKey: 'prisjakt-direct:m',
          productId: 1,
          rawUrl:
            'https://www.prisjakt.nu/go-to-shop/41989/offer/10288813244758_52916852195670?client_id=1551',
          storeNameHint: 'Prisjakt Direct Merchant',
          storeCountryHint: 'SE',
          titleHint: 'PHASE MIPS black - M',
          aggregatorInStockHint: null,
          provenance: [
            {
              source: 'prisjakt',
              sourceName: 'Prisjakt.nu',
              query: 'K2 Phase MIPS',
              discoveredAt: '2026-12-15T12:29:00.000Z',
              listingUrl: 'https://www.prisjakt.nu/search?search=K2%20Phase%20MIPS',
              aggregatorTitle: 'PHASE MIPS black - M',
              aggregatorInStockHint: null,
            },
          ],
        },
      ]),
    ],
    resolveRedirect: async () => 'https://www.sporthandlarn.se/products/phase-mips-black?variant=52916852195670',
    extractRetailer: async (candidate) => [
      extractProductFromHtml(
        candidate.resolvedUrl!,
        sporthandlarnHtml,
        { storeName: 'Prisjakt Direct Merchant' }
      ),
    ],
    maxRetries: 0,
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.equal(result.status, 'completed');
  const verified = result.offers.filter((o) => o.verificationStatus === 'verified_available');
  assert.equal(verified.length, 1);
  assert.equal(verified[0].storeName, 'Sporthandlarn');
  assert.equal(verified[0].matchedAttributes.size, 'L/XL');
  assert.equal(verified[0].priceOriginal, 499);
  assert.equal(verified[0].priceSek, 499);
  assert.equal(verified[0].shippingStatus, 'unknown');
  assert.equal(verified[0].confirmedTotalSek, null);
  assert.equal(verified[0].inStock, true);
});
