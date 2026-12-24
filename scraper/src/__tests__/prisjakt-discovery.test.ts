import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCandidateFromDirectCard,
  buildCandidateFromPrisjaktOffer,
  buildPrisjaktSearchUrl,
  extractPrisjaktProductId,
  filterPrisjaktSearchCards,
  inferPrisjaktRowStock,
  parsePrisjaktAnchorOfferText,
  parsePrisjaktOfferRows,
  parsePrisjaktSearchCards,
} from '../discovery/prisjakt-parser.js';
import { buildDiscoveryQueries } from '../discovery/query-builder.js';
import type { ExchangeRates } from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';
import { buildOffersFromPrisjaktCandidates } from '../pipeline/prisjakt-hints.js';
import { runPriceCheckPipeline } from '../pipeline/runner.js';
import { PipelineLogger } from '../pipeline/logger.js';
import { resolveAndDeduplicateCandidates } from '../resolution/resolver.js';
import { canonicalizeUrl, unwrapRedirectUrlSync } from '../resolution/url-normalizer.js';

const flightDeckSpec: ProductSpecification = {
  brand: 'Oakley',
  productFamily: 'Flight Deck',
  model: 'Flight Deck',
  productType: 'goggles',
  required: {
    size: 'L',
    lens: { anyOf: ['Prizm Snow Torch Iridium', 'Prizm Snow Garnet'] },
  },
  excluded: {
    productTypes: ['replacement_lens'],
  },
};

test('buildDiscoveryQueries generates broad product-family query before size-specific query', () => {
  const queries = buildDiscoveryQueries(flightDeckSpec);
  assert.equal(queries[0], 'Oakley Flight Deck');
  assert.ok(queries.includes('Oakley Flight Deck L'));
});

test('buildDiscoveryQueries includes identifiers when present', () => {
  const queries = buildDiscoveryQueries({
    ...flightDeckSpec,
    identifiers: { gtin: ['888392404152'], mpn: ['OO7050-33'] },
  }, { maxQueries: 4 });
  assert.ok(queries.includes('Oakley Flight Deck'));
  assert.ok(queries.includes('888392404152'));
  assert.ok(queries.includes('Oakley OO7050-33'));
});

test('buildPrisjaktSearchUrl uses native ?search= format matching live Prisjakt', () => {
  assert.equal(
    buildPrisjaktSearchUrl('Oakley Flight Deck'),
    'https://www.prisjakt.nu/search?search=Oakley%20Flight%20Deck'
  );
  assert.equal(extractPrisjaktProductId('/produkt.php?p=5142891'), '5142891');
});

test('parsePrisjaktAnchorOfferText preserves comma-containing offer titles and strips Till butik', () => {
  const parsed = parsePrisjaktAnchorOfferText(
    'Skidresor.com SkidShop, Oakley Flight Deck M, PRIZM™, Matte Black, 1 968 kr, Till butikTill butik'
  );
  assert.equal(parsed.storeName, 'Skidresor.com SkidShop');
  assert.equal(parsed.offerTitle, 'Oakley Flight Deck M, PRIZM™, Matte Black');
  assert.equal(parsed.priceText, '1 968 kr');
});

test('Prisjakt search parser retains brand-omitted M card (PHASE MIPS black - M) under K2 Phase MIPS query and rejects Ersättningslins', () => {
  const helmetSpec: ProductSpecification = {
    brand: 'K2',
    model: 'Phase MIPS',
    productType: 'helmet',
    required: { size: { anyOf: ['L', 'L/XL'] } },
  };
  const cards = parsePrisjaktSearchCards([
    {
      name: 'PHASE MIPS black - M',
      shopHref: 'https://www.prisjakt.nu/go-to-shop/41989/offer/10288813244758_52916852195670?client_id=1551',
      hasGoToShop: true,
    },
    {
      name: 'K2 Phase MIPS',
      productHref: '/produkt.php?p=5598232',
      priceText: '1 139 kr',
    },
  ]);

  const filtered = filterPrisjaktSearchCards(cards, helmetSpec, 5, 'K2 Phase MIPS');
  assert.equal(filtered.directMerchantCards.length, 1);
  assert.equal(filtered.directMerchantCards[0].name, 'PHASE MIPS black - M');
  assert.equal(filtered.productListings.length, 1);

  const lensCards = parsePrisjaktSearchCards([
    {
      name: 'Oakley Flight Deck L Prizm Ersättningslins',
      productHref: '/produkt.php?p=15560663',
      priceText: '620 kr',
    },
  ]);
  const lensFiltered = filterPrisjaktSearchCards(lensCards, flightDeckSpec, 5, 'Oakley Flight Deck');
  assert.equal(lensFiltered.productListings.length, 0);
  assert.equal(lensFiltered.rejections.length, 1);
});

test('Prisjakt search parser preserves multiple listings (including size M) and direct merchant cards', () => {
  const rawCards = [
    {
      name: 'Oakley Flight Deck L Prizm Snow Torch Iridium',
      productHref: '/produkt.php?p=1001',
      priceText: '1 999 kr',
    },
    {
      name: 'Oakley Flight Deck M Prizm Snow Torch Iridium',
      productHref: '/produkt.php?p=1002',
      priceText: '1 399 kr',
    },
    {
      name: 'Oakley Flight Deck L Replacement Lens Prizm Snow Torch',
      productHref: '/produkt.php?p=1003',
      priceText: '799 kr',
    },
    {
      name: 'Oakley Flight Deck Prizm Snow Garnet',
      shopHref: '/go-to-shop/998877',
      storeText: 'hos Skistore',
      priceText: '1 495 kr',
      hasGoToShop: true,
    },
  ];

  const parsed = parsePrisjaktSearchCards(rawCards);
  assert.equal(parsed.length, 4);

  const filtered = filterPrisjaktSearchCards(parsed, flightDeckSpec, 5);
  // BOTH Flight Deck L (1001) and Flight Deck M (1002) are retained!
  assert.equal(filtered.productListings.length, 2);
  assert.deepEqual(
    filtered.productListings.map((c) => c.prisjaktProductId),
    ['1001', '1002']
  );
  // Direct merchant card preserved for discovery (NOT verified!)
  assert.equal(filtered.directMerchantCards.length, 1);
  assert.equal(filtered.directMerchantCards[0].storeName, 'Skistore');
  // Replacement lens rejected at discovery
  assert.equal(filtered.rejections.length, 1);
  assert.ok(filtered.rejections[0].reason.includes('replacement_lens'));

  const directCandidate = buildCandidateFromDirectCard(
    filtered.directMerchantCards[0],
    42,
    'Oakley Flight Deck',
    '2026-01-01T00:00:00.000Z'
  );
  assert.ok(directCandidate);
  assert.equal(directCandidate.aggregatorInStockHint, true);
  assert.equal(directCandidate.storeNameHint, 'Skistore');
});

test('Prisjakt offer rows build candidates with full provenance and null aggregatorInStockHint', () => {
  const [listing] = parsePrisjaktSearchCards([
    {
      name: 'Oakley Flight Deck M Prizm Snow Torch Iridium',
      productHref: '/produkt.php?p=1002',
      priceText: '1 399 kr',
    },
  ]);

  const offers = parsePrisjaktOfferRows([
    {
      storeName: 'Outnorth',
      offerTitle: 'Oakley Flight Deck M Matte Black / Prizm Snow Torch',
      priceText: '1 399 kr',
      shopHref: '/go-to-shop/555111',
    },
  ]);

  assert.equal(offers.length, 1);
  const candidate = buildCandidateFromPrisjaktOffer(
    listing,
    offers[0],
    42,
    'Oakley Flight Deck',
    '2026-01-01T00:00:00.000Z'
  );
  assert.equal(candidate.rawUrl, 'https://www.prisjakt.nu/go-to-shop/555111');
  assert.equal(candidate.aggregatorInStockHint, null);
  assert.equal(candidate.provenance[0].prisjaktProductId, '1002');
  assert.equal(candidate.provenance[0].listingUrl, 'https://www.prisjakt.nu/produkt.php?p=1002');
});

test('canonicalizeUrl strips tracking parameters while preserving variant query params', () => {
  const a = canonicalizeUrl(
    'https://www.Outnorth.se/oakley/flight-deck/?utm_source=prisjakt&variant=size-l&pj_id=123#top'
  );
  const b = canonicalizeUrl(
    'https://www.outnorth.se/oakley/flight-deck?variant=size-l&fbclid=xyz'
  );
  const c = canonicalizeUrl(
    'https://www.outnorth.se/oakley/flight-deck?variant=size-m&utm_medium=cpc'
  );

  assert.equal(a, 'https://www.outnorth.se/oakley/flight-deck?variant=size-l');
  assert.equal(a, b);
  assert.notEqual(a, c); // Distinct variant query param NOT collapsed!

  assert.equal(
    unwrapRedirectUrlSync('https://www.google.se/url?q=https%3A%2F%2Fskistore.se%2Fproducts%2Fflight-deck&sa=U'),
    'https://skistore.se/products/flight-deck'
  );
});

test('Shopify search sessions do not change variant identity', () => {
  const product = 'https://skistore.se/products/flight-deck-l';
  const tracked = product + '?_pos=2&_sid=bd20f8276&_ss=r&variant=111';
  assert.equal(canonicalizeUrl(tracked), product + '?variant=111');
  assert.notEqual(canonicalizeUrl(tracked), product + '?variant=222');
});

test('resolveAndDeduplicateCandidates merges duplicate discovery paths while keeping all provenance', async () => {
  const mockResolver = async (rawUrl: string) => {
    if (rawUrl.includes('prisjakt.nu/go-to-shop/555')) {
      return 'https://www.outnorth.se/oakley/flight-deck?utm_source=prisjakt';
    }
    return rawUrl;
  };

  const candidates = [
    {
      candidateKey: 'pj',
      productId: 1,
      rawUrl: 'https://www.prisjakt.nu/go-to-shop/555',
      storeNameHint: 'Outnorth',
      titleHint: 'Oakley Flight Deck M',
      provenance: [
        {
          source: 'prisjakt' as const,
          sourceName: 'Prisjakt.nu',
          query: 'Oakley Flight Deck',
          discoveredAt: '2026-01-01T00:00:00.000Z',
          prisjaktProductId: '1002',
        },
      ],
    },
    {
      candidateKey: 'direct',
      productId: 1,
      rawUrl: 'https://www.outnorth.se/oakley/flight-deck/?fbclid=abc',
      storeNameHint: 'Outnorth',
      titleHint: 'Oakley Flight Deck Goggles',
      provenance: [
        {
          source: 'direct_store' as const,
          sourceName: 'Outnorth',
          query: 'Oakley Flight Deck',
          discoveredAt: '2026-01-01T00:01:00.000Z',
        },
      ],
    },
  ];

  const resolved = await resolveAndDeduplicateCandidates(candidates, mockResolver);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].canonicalUrl, 'https://www.outnorth.se/oakley/flight-deck');
  assert.equal(resolved[0].provenance.length, 2);
  assert.deepEqual(
    resolved[0].provenance.map((p) => p.source).sort(),
    ['direct_store', 'prisjakt']
  );
});

test('inferPrisjaktRowStock distinguishes in-stock, delivery time, and out-of-stock rows', () => {
  assert.equal(inferPrisjaktRowStock('1 199 kr I lager Intersport'), true);
  assert.equal(inferPrisjaktRowStock('1 139 kr Leverans: 2-5 dagar Outnorth'), true);
  assert.equal(inferPrisjaktRowStock('899 kr Ej i lager Stadium'), false);
  assert.equal(inferPrisjaktRowStock('899 kr Slut i lager'), false);
  assert.equal(inferPrisjaktRowStock('899 kr'), null);
});

test('Prisjakt prices remain unverified and out-of-stock hints are dropped', () => {
  const rates: ExchangeRates = { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11.3 };
  const k2Spec: ProductSpecification = {
    brand: 'K2',
    model: 'Phase MIPS',
    productType: 'helmet',
    required: { size: 'L' },
  };

  const candidates = [
    {
      candidateKey: 'sp-m',
      productId: 1,
      rawUrl: 'https://www.prisjakt.nu/go-to-shop/41989/offer/m',
      storeNameHint: 'SportHandlarn',
      storeCountryHint: 'SE' as const,
      titleHint: 'PHASE MIPS black - M',
      aggregatorPrice: 499,
      aggregatorCurrency: 'SEK' as const,
      aggregatorInStockHint: true,
      provenance: [
        {
          source: 'prisjakt' as const,
          sourceName: 'Prisjakt.nu',
          query: 'K2 Phase MIPS',
          discoveredAt: '2026-12-15T14:00:00.000Z',
          aggregatorTitle: 'PHASE MIPS black - M',
        },
      ],
    },
    {
      candidateKey: 'sp-lxl',
      productId: 1,
      rawUrl: 'https://www.prisjakt.nu/go-to-shop/41989/offer/lxl',
      storeNameHint: 'SportHandlarn',
      storeCountryHint: 'SE' as const,
      titleHint: 'PHASE MIPS black - L/XL',
      aggregatorPrice: 499,
      aggregatorCurrency: 'SEK' as const,
      aggregatorInStockHint: true,
      provenance: [
        {
          source: 'prisjakt' as const,
          sourceName: 'Prisjakt.nu',
          query: 'K2 Phase MIPS',
          discoveredAt: '2026-12-15T14:00:00.000Z',
          aggregatorTitle: 'PHASE MIPS black - L/XL',
        },
      ],
    },
    {
      candidateKey: 'stadium-oos',
      productId: 1,
      rawUrl: 'https://www.prisjakt.nu/go-to-shop/5073/offer/oos',
      storeNameHint: 'Stadium webbshop',
      storeCountryHint: 'SE' as const,
      titleHint: 'K2 Phase MIPS Green',
      aggregatorPrice: 399,
      aggregatorCurrency: 'SEK' as const,
      aggregatorInStockHint: false,
      provenance: [],
    },
    {
      candidateKey: 'outnorth',
      productId: 1,
      rawUrl: 'https://www.prisjakt.nu/go-to-shop/2420/offer/1',
      storeNameHint: 'Outnorth',
      storeCountryHint: 'SE' as const,
      titleHint: 'K2 Sports Phase Mips Helmet Black, L/XL',
      aggregatorPrice: 1139,
      aggregatorCurrency: 'SEK' as const,
      aggregatorInStockHint: true,
      provenance: [],
    },
  ];

  const { offers, rejections } = buildOffersFromPrisjaktCandidates(candidates, k2Spec, rates);
  // Stadium OOS rejected; SportHandlarn M + L/XL at 499 kr deduplicated into 1 with 2 provenance entries
  assert.equal(rejections.length, 1);
  assert.equal(offers.length, 2);
  assert.equal(offers[0].storeName, 'SportHandlarn');
  assert.equal(offers[0].priceSek, 499);
  assert.equal(offers[0].shippingStatus, 'unknown');
  assert.equal(offers[0].confirmedTotalSek, null);
  assert.equal(offers[0].provenance.length, 2);
  assert.equal(offers[1].storeName, 'Outnorth');
  assert.equal(offers[1].priceSek, 1139);
});

test('runPriceCheckPipeline reports partial_failure when one product fails and failed when all fail', async () => {
  const rates: ExchangeRates = { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11.3 };
  const products = [
    { id: 1, name: 'Phase MIPS', brand: 'K2', modelKeywords: 'Phase MIPS', sizes: ['L'], negativeKeywords: '', targetPriceSek: 700 },
    { id: 2, name: 'Flight Deck', brand: 'Oakley', modelKeywords: 'Flight Deck', sizes: ['L'], negativeKeywords: '', targetPriceSek: 1400 },
  ];

  const partial = await runPriceCheckPipeline(null, products, rates, {
    maxRetries: 1,
    logger: new PipelineLogger({ silent: true }),
    discoverySources: [{
      name: 'Prisjakt.nu',
      sourceType: 'prisjakt',
      async discover(_ctx, productId, _spec, queries) {
        if (productId === 2) throw new Error('HTTP 403 (cf-mitigated: challenge)');
        return {
          queriesRun: queries,
          rejections: [],
          candidates: [
            {
              candidateKey: 'c1',
              productId: 1,
              rawUrl: 'https://www.prisjakt.nu/go-to-shop/41989/offer/m',
              storeNameHint: 'SportHandlarn',
              storeCountryHint: 'SE',
              titleHint: 'PHASE MIPS black - M',
              aggregatorPrice: 499,
              aggregatorCurrency: 'SEK',
              aggregatorInStockHint: true,
              provenance: [{ source: 'prisjakt', sourceName: 'Prisjakt.nu', query: queries[0], discoveredAt: '2026-01-01' }],
            },
          ],
        };
      },
    }],
  });

  assert.equal(partial.status, 'partial_failure');
  assert.equal(partial.offers.length, 1);
  assert.equal(partial.offers[0].priceSek, 499);
  assert.equal(partial.offers[0].verifiedAt, null);
  assert.equal(partial.offers[0].availability, 'unknown');
  assert.equal(partial.offers[0].verificationStatus, 'unverified');
  assert.equal(partial.diagnostics[0].retailerPagesAttempted, 0);

  const failed = await runPriceCheckPipeline(null, products, rates, {
    maxRetries: 1,
    logger: new PipelineLogger({ silent: true }),
    discoverySources: [{
      name: 'Prisjakt.nu',
      sourceType: 'prisjakt',
      async discover() {
        throw new Error('HTTP 403');
      },
    }],
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.offers.length, 0);
});
