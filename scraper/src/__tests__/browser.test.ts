import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { chromium, type Browser } from 'playwright';
import {
  createNordicStoreDiscoverySource,
  findNordicStoreByHostname,
} from '../discovery/nordic-stores.js';
import { prisjaktDiscoverySource } from '../discovery/prisjakt.js';
import { PipelineLogger } from '../pipeline/logger.js';
import { runPriceCheckPipeline } from '../pipeline/runner.js';

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
});
after(async () => browser?.close());

const product = {
  id: 1,
  name: 'Phase MIPS',
  brand: 'K2',
  modelKeywords: 'Phase MIPS',
  sizes: ['L'],
  negativeKeywords: '',
  targetPriceSek: 1200,
};
const rates = { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11 };
const searchUrl = 'https://www.prisjakt.nu/search?search=K2%20Phase%20MIPS';
const listingUrl = 'https://www.prisjakt.nu/produkt.php?p=1001';
const retailerSearch = 'https://www.intersport.se/sok?q=K2%20Phase%20MIPS';
const retailerUrl = 'https://www.intersport.se/products/helmets/k2-phase-mips';

const searchWithHint = `
  <ul data-test="SearchResultList">
    <li>
      <h2>K2 Phase MIPS</h2><span data-test="PriceLabel">499 kr</span>
      <p class="text-xs mt-25">hos Example</p>
      <a href="/go-to-shop/123">Till butik</a>
    </li>
    <li><a href="/produkt.php?p=1001">K2 Phase MIPS</a></li>
    <li><a href="/produkt.php?p=1002">K2 Phase MIPS Black</a></li>
  </ul>`;
const retailerPage = `
  <h1>K2 Phase MIPS</h1>
  <script type="application/ld+json">
    {
      "@context": "https://schema.org", "@type": "Product",
      "brand": "K2", "name": "K2 Phase MIPS", "size": "L",
      "offers": {
        "@type": "Offer", "price": "1099", "priceCurrency": "SEK",
        "availability": "https://schema.org/InStock"
      }
    }
  </script>`;

for (const scenario of ['HTTP 403', 'HTTP 200 challenge', 'listing challenge after a hint']) {
  test(`Intersport remains verifiable during a Prisjakt ${scenario}`, async (t) => {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    t.after(() => context.close());
    const nodeFetch = t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('Unexpected Node request in offline test');
    });
    const listingBlocked = scenario === 'listing challenge after a hint';
    const requests: string[] = [];
    await context.route('**/*', (route) => {
      const url = route.request().url();
      requests.push(url);
      const html = (body: string, status = 200, headers = {}) =>
        route.fulfill({ contentType: 'text/html', status, headers, body });
      if (url === searchUrl) {
        if (listingBlocked) return html(searchWithHint);
        if (scenario === 'HTTP 403') return html('Forbidden', 403);
        return html('<title>Just a moment...</title>');
      }
      if (url === listingUrl) return html('Please wait', 200, { 'cf-mitigated': 'challenge' });
      if (url === retailerSearch) return html(`<main><a href="${retailerUrl}">K2 Phase MIPS</a></main>`);
      if (url === retailerUrl) return html(retailerPage);
      return route.abort();
    });

    const intersport = findNordicStoreByHostname('www.intersport.se');
    assert.ok(intersport);
    const result = await runPriceCheckPipeline(context, [product], rates, {
      discoverySources: [prisjaktDiscoverySource, createNordicStoreDiscoverySource(intersport)],
      budget: { maxQueriesPerSource: 1, maxScrollSteps: 0, rateLimitMs: 0 },
      hostRateLimitMs: 0,
      maxRetries: 1,
      logger: new PipelineLogger({ silent: true }),
    });

    // No retries, further listing visits, or affiliate clickouts after a restriction.
    const expected = [searchUrl, retailerSearch, retailerUrl];
    if (listingBlocked) expected.push(listingUrl);
    assert.deepEqual(requests.sort(), expected.sort());
    assert.equal(nodeFetch.mock.callCount(), 0);
    assert.equal(result.status, 'partial_failure');
    const [diagnostics] = result.diagnostics;
    const source = diagnostics.sources.find((report) => report.sourceType === 'prisjakt');
    assert.ok(source);
    assert.match(source.errorMessage ?? '', scenario === 'HTTP 403' ? /HTTP 403/ : /challenge/i);
    assert.equal(source.candidatesFound, listingBlocked ? 1 : 0);
    assert.equal(diagnostics.retailerPagesAttempted, 1);
    assert.equal(diagnostics.verifiedAvailableCount, 1);
    const [best, hint] = result.offers;
    assert.equal(best.verificationStatus, 'verified_available');
    assert.equal(best.url, retailerUrl);
    assert.equal(best.priceSek, 1099);
    assert.equal(best.matchedSize, 'L');
    assert.ok(best.extractionMechanisms.includes('json_ld'));
    if (listingBlocked) {
      assert.equal(hint.verificationStatus, 'unverified');
      assert.equal(hint.url, searchUrl);
      assert.equal(hint.priceSek, 499);
      assert.equal(hint.inStock, false);
    } else {
      assert.equal(result.offers.length, 1);
    }
  });
}

test('A merchant name can lead to direct verification without following its Prisjakt clickout', async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  const requests: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    requests.push(url);
    const html = (body: string) => route.fulfill({ contentType: 'text/html', body });
    if (url === searchUrl) return html('<ul data-test="SearchResultList"><li><a href="/produkt.php?p=1001">K2 Phase MIPS</a></li></ul>');
    if (url === listingUrl) return html(`<div data-test="PriceRow">
      <span class="StoreInfoTitle">Intersport</span>
      <a href="/go-to-shop/opaque" aria-label="K2 Phase MIPS">Buy</a>
      <span data-test="PriceLabel">799 kr</span></div>`);
    if (url === retailerSearch) return html(`<main><a href="${retailerUrl}">K2 Phase MIPS</a></main>`);
    if (url === retailerUrl) return html(retailerPage);
    return route.abort();
  });
  const result = await runPriceCheckPipeline(context, [product], { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11 }, {
    discoverySources: [prisjaktDiscoverySource],
    followMerchantHints: true,
    budget: { maxQueriesPerSource: 1, maxScrollSteps: 0, rateLimitMs: 0 },
    hostRateLimitMs: 0,
    logger: new PipelineLogger({ silent: true }),
  });

  assert.deepEqual(requests, [searchUrl, listingUrl, retailerSearch, retailerUrl]);
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.offers.map((o) => [o.verificationStatus, o.priceSek, o.url]), [
    ['verified_available', 1099, retailerUrl],
    ['unverified', 799, listingUrl],
  ]);
});

test('A redirect back to a comparison site cannot supply a product price or trigger adapter fetches', async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  const nodeFetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Unexpected storefront request');
  });
  await context.route('**/*', (route) => route.request().url() === retailerUrl
    // Scripted navigation creates a second interceptable request. Playwright
    // routes do not intercept subsequent hops in an HTTP redirect chain.
    ? route.fulfill({ contentType: 'text/html', body:
        '<script>setTimeout(() => location.replace("https://www.pricerunner.se/products/helmet"), 100)</script>' })
    : route.fulfill({ contentType: 'text/html', body: retailerPage }));
  const result = await runPriceCheckPipeline(context, [{ ...product, retailerUrls: [retailerUrl] }],
    { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11 }, {
      discoverySources: [], maxRetries: 0, logger: new PipelineLogger({ silent: true }),
    });
  assert.equal(nodeFetch.mock.callCount(), 0);
  assert.equal(result.offers[0].verificationStatus, 'verification_failed');
  assert.match(result.offers[0].errorMessage!, /redirect destination/);
});

test('A missing search route uses the store GET form but a 403 stops immediately', async (t) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.after(() => context.close());
  const home = 'https://www.bergfreunde.se/';
  const missing = home + 'search/?searchparam=K2%20Phase%20MIPS';
  const replacement = home + 's/?q=K2+Phase+MIPS';
  const shop = findNordicStoreByHostname('www.bergfreunde.se')!;
  const requests: string[] = [];
  let status = 404;
  await context.route('**/*', (route) => {
    const url = route.request().url();
    requests.push(url);
    if (url === missing) return route.fulfill({ status, contentType: 'text/html', body: 'Search unavailable' });
    if (url === home) return route.fulfill({ contentType: 'text/html',
      body: '<form action="/s/"><input type="search" name="q"></form>' });
    if (url === replacement) return route.fulfill({ contentType: 'text/html',
      body: '<main><a href="/helmets-k2-phase/">K2 Phase MIPS</a></main>' });
    return route.abort();
  });
  const run = () => runPriceCheckPipeline(context, [product], { SEK: 1, NOK: 1, DKK: 1.5, EUR: 11 }, {
    discoverySources: [createNordicStoreDiscoverySource(shop)],
    budget: { maxQueriesPerSource: 1 }, maxRetries: 0, maxRetailerPagesPerProduct: 0,
    logger: new PipelineLogger({ silent: true }),
  });
  assert.equal((await run()).diagnostics[0].totalCandidatesDiscovered, 1);
  assert.deepEqual(requests, [missing, home, replacement]);
  requests.length = 0;
  status = 403;
  assert.equal((await run()).status, 'failed');
  assert.deepEqual(requests, [missing]);
});
