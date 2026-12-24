import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { fetchExchangeRates } from '../currency.js';
import { scheduledSources } from '../discovery/sources.js';
import type { WatchlistProduct } from '../domain/spec.js';
import { PipelineLogger } from '../pipeline/logger.js';
import { runPriceCheckPipeline } from '../pipeline/runner.js';

const LIVE_ENABLED = process.env.RUN_LIVE_TESTS === '1';

/**
 * Opt-in live integration test against Prisjakt.nu + Nordic retailer pages.
 * Separated from deterministic regression tests; skipped unless `RUN_LIVE_TESTS=1`.
 */
test(
  'live Prisjakt + retailer discovery & verification for Oakley Flight Deck L',
  { skip: !LIVE_ENABLED },
  async () => {
    const product: WatchlistProduct = {
      id: 999,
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

    const rates = await fetchExchangeRates();
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
    const context = await browser.newContext({
      locale: 'sv-SE',
      timezoneId: 'Europe/Stockholm',
    });

    try {
      const logger = new PipelineLogger();
      const result = await runPriceCheckPipeline(context, [product], rates, {
        discoverySources: scheduledSources(process.env.SERPER_API_KEY),
        budget: {
          maxQueriesPerSource: 1,
          maxScrollSteps: 3,
          maxListingsPerQuery: 3,
          maxOffersPerListing: 8,
          maxCandidatesPerSource: 10,
        },
        maxRetailerPagesPerProduct: 6,
        maxRetries: 0,
        logger,
      });

      assert.ok(result.diagnostics.length === 1);
      assert.notEqual(result.status, 'failed', result.errorMessage);
      const diagnostics = result.diagnostics[0];
      assert.ok(diagnostics.retailerPagesAttempted > diagnostics.retailerPagesFailed,
        'No retailer product page could be checked. Inspect source diagnostics.');
      console.log('Live validation summary:', JSON.stringify(result.diagnostics[0], null, 2));
    } finally {
      await browser.close();
    }
  }
);
