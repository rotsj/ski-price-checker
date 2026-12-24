import assert from 'node:assert/strict';
import test from 'node:test';
import { isRetailerUrl } from '../../../shared/retailer-url.js';
import { googleSearchSource } from '../discovery/google-search.js';
import { findNordicStoreByHostname, NORDIC_STORE_CONFIGS } from '../discovery/nordic-stores.js';
import { merchantSources, scheduledSources } from '../discovery/sources.js';
import type { DiscoverySource } from '../discovery/types.js';
import type { WatchlistProduct } from '../domain/spec.js';
import { extractProductFromHtml } from '../extraction/extractor.js';
import { PipelineLogger } from '../pipeline/logger.js';
import { runPriceCheckPipeline, type PipelineOptions } from '../pipeline/runner.js';

const product: WatchlistProduct = {
  id: 11, name: 'Phase MIPS', brand: 'K2', modelKeywords: 'Phase MIPS',
  sizes: ['L'], negativeKeywords: '', targetPriceSek: 1200,
};
const rates = { SEK: 1, EUR: 11, DKK: 1.5, NOK: 1 };
const url = 'https://ski-shop.de/k2-phase?size=L';
const listing = { title: 'K2 Phase MIPS', link: url, snippet: 'Only 1 SEK. In stock!' };
const page = (href: string) => extractProductFromHtml(href, `<script type="application/ld+json">{
  "@type":"Product","name":"K2 Phase MIPS","size":"L",
  "offers":{"price":100,"priceCurrency":"EUR","availability":"InStock",
    "shippingDetails":{"shippingDestination":{"addressCountry":"SE"}}}
}</script>`);

function run(sources: DiscoverySource[], products = [product], options: Partial<PipelineOptions> = {}) {
  return runPriceCheckPipeline(null, products, rates, {
    discoverySources: sources, hostRateLimitMs: 0, retryBaseDelayMs: 0, maxRetries: 2,
    logger: new PipelineLogger({ silent: true }),
    extractRetailer: async (candidate) => [page(candidate.resolvedUrl!)],
    ...options,
  });
}

test('No key required. All configured stores rotate through a bounded four-hour schedule', () => {
  const seen = new Set<string>();
  for (let slot = 0; slot < 3; slot++) {
    const sources = scheduledSources(' ', slot * 4 * 3600000);
    assert.deepEqual(sources.map((s) => s.sourceType), ['prisjakt', ...Array(6).fill('direct_store')]);
    assert.ok(sources.some((s) => ['Snowcountry', 'Sport Conrad'].includes(s.name)));
    sources.forEach((s) => seen.add(s.name));
  }
  assert.ok(NORDIC_STORE_CONFIGS.every((s) => seen.has(s.name)));
  assert.equal(scheduledSources('key').filter((s) => s.sourceType === 'google_search').length, 1);
  assert.equal(findNordicStoreByHostname('fakeboozt.com'), undefined);
});

test('Follow named Prisjakt shops through configured search pages only, without repeats', () => {
  const names = ['Intersport', 'SportHandlarn.se', 'XXL', 'attacker.invalid', 'Stadium webbshop'];
  const extras = merchantSources(names, scheduledSources(undefined, 0));
  assert.deepEqual(extras.map((s) => s.name).sort(), ['Sporthandlarn', 'Stadium']);
  assert.equal(merchantSources(names, []).length, 2);
});

test('Search links and D1 seeds exclude opaque redirects, non-HTTPS and local addresses', () => {
  for (const address of ['http://shop.se', 'https://127.0.0.1/x', 'https://[::1]/x',
    'https://user@site.se/', 'https://localhost', 'https://shop.local/', 'javascript:alert(1)',
    'https://www.prisjakt.nu/go-to-shop/1', 'https://www.google.se/url?q=abc',
    'https://www.awin1.com/ad', 'https://www.pricerunner.se/item', 'https://shop.de:8080/']) {
    assert.equal(isRetailerUrl(address), false, address);
  }
  assert.ok(isRetailerUrl(url));
});

test('One localized Google API call per product. Ignore snippets, wrappers, mismatches and duplicates', async () => {
  for (const international of [false, true]) {
    const calls: Request[] = [];
    const source = googleSearchSource('private-value', international, async (input, init) => {
      calls.push(new Request(input, init));
      return Response.json({ organic: [
        null, {}, listing, { ...listing, link: url + '&utm_source=search' },
        { ...listing, link: 'https://www.google.se/shopping/product/1' },
        { ...listing, link: 'https://127.0.0.1/' },
        { title: 'Generic socks', link: 'https://sock.se/s' },
      ] });
    });
    const result = await run([source]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://google.serper.dev/search');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.get('X-API-KEY'), 'private-value');
    const body = await calls[0].json();
    assert.equal(body.gl, 'se');
    assert.equal(body.hl, international ? 'en' : 'sv');
    assert.match(body.q, /K2 Phase MIPS/);
    assert.equal(result.diagnostics[0].retailerPagesAttempted, 1);
    assert.equal(result.offers[0].verificationStatus, 'verified_available');
    assert.equal(result.offers[0].priceSek, 1100);
    assert.equal(result.offers[0].source, 'google_search');
    assert.equal(result.offers[0].provenance[0].aggregatorPrice, undefined);
    assert.ok(!JSON.stringify(result).includes('private-value'));
  }
});

test('Quota and authorization errors stop API calls for the run, yet fresh retailer checks continue', async () => {
  for (const status of [401, 403, 429]) {
    let calls = 0;
    const source = googleSearchSource('secret', false, async () => {
      calls++;
      return new Response('Do not log this body', { status });
    });
    const result = await run([source], [1, 2, 3].map((id) => ({
      ...product, id, retailerUrls: ['https://www.prisjakt.nu/go-to-shop/123', url],
    })));
    assert.equal(calls, 1);
    assert.equal(result.status, 'partial_failure');
    assert.equal(result.offers.length, 3);
    assert.ok(result.offers.every((o) => o.priceSek === 1100 && o.url === url));
    assert.match(result.diagnostics[1].sources[0].errorMessage!, /Skipped/);
    assert.ok(!JSON.stringify(result).includes('Do not log'));
  }
});

test('Malformed Google responses and provider errors are reported without spending retry credits', async () => {
  for (const response of [Response.json({}), new Response('Bad gateway', { status: 502 })]) {
    let calls = 0;
    const result = await run([googleSearchSource('secret', true, async () => {
      calls++;
      return response;
    })]);
    assert.equal(calls, 1);
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.offers, []);
  }
});

test('Refresh seeds are rechecked once and merged with Google evidence. A failed refresh has no price', async () => {
  const source = googleSearchSource('secret', true, async () => Response.json({ organic: [listing] }));
  const items = [{ ...product, retailerUrls: [url, url + '&utm_source=ref'] }];
  const refreshed = await run([source], items);
  assert.equal(refreshed.diagnostics[0].retailerPagesAttempted, 1);
  assert.equal(refreshed.offers[0].provenance.length, 2);
  let attempts = 0;
  const blocked = await run([source], items, { extractRetailer: async () => {
    attempts++;
    throw new Error('HTTP 403');
  } });
  assert.equal(attempts, 1);
  assert.equal(blocked.status, 'partial_failure');
  assert.equal(blocked.offers[0].verificationStatus, 'verification_failed');
  assert.equal(blocked.offers[0].priceSek, null);
});

test('Source order is fair under a tight verification budget and timeouts cannot claim completion', async () => {
  const api = googleSearchSource('secret', true, async () => Response.json({ organic: [
    listing, { ...listing, link: 'https://other.de/k2' },
  ] }));
  const store: DiscoverySource = {
    name: 'Store', sourceType: 'direct_store',
    async discover() {
      return { queriesRun: [], rejections: [], candidates: [{
        candidateKey: 'shop', productId: product.id, rawUrl: 'https://shop.se/k2',
        titleHint: 'K2 Phase MIPS', provenance: [],
      }] };
    },
  };
  const result = await run([api, store], [product], { maxRetailerPagesPerProduct: 2 });
  assert.deepEqual(result.offers.map((o) => o.url).sort(), ['https://shop.se/k2', url].sort());
  const expired = await run([store], [product], { maxRunMs: 0 });
  assert.equal(expired.status, 'failed');
  assert.match(expired.errorMessage!, /Time limit/);
});
