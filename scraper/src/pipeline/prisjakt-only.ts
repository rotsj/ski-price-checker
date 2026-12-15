import type { BrowserContext } from 'playwright';
import { toSek } from '../currency.js';
import { prisjaktDiscoverySource } from '../discovery/prisjakt.js';
import { buildDiscoveryQueries } from '../discovery/query-builder.js';
import {
  DEFAULT_DISCOVERY_BUDGET,
  type DiscoveryBudget,
  type DiscoverySource,
} from '../discovery/types.js';
import type {
  CandidateRejectionRecord,
  CurrencyCode,
  DiscoveryCandidate,
  EvaluatedOffer,
  ExchangeRates,
  PipelineRunResult,
  PipelineRunStatus,
  ProductRunDiagnostics,
  SourceExecutionReport,
} from '../domain/models.js';
import {
  containsPhraseTokens,
  inferProductType,
  normalizeProductType,
} from '../domain/normalize.js';
import { deduplicateOffers, rankOffers } from '../domain/ranking.js';
import {
  resolveProductSpecification,
  type ProductSpecification,
  type WatchlistProduct,
} from '../domain/spec.js';
import { PipelineLogger } from './logger.js';

export interface PrisjaktOnlyOptions {
  discoverySource?: DiscoverySource;
  budget?: Partial<DiscoveryBudget>;
  interProductDelayMs?: number;
  logger?: PipelineLogger;
}

function isExcludedBySpec(title: string, spec: ProductSpecification): string | null {
  const excludedTypes = (spec.excluded?.productTypes || [])
    .map(normalizeProductType)
    .filter(Boolean) as string[];
  const inferred = inferProductType([title]);
  if (inferred.productType && excludedTypes.includes(inferred.productType)) {
    return `Excluded product type (${inferred.productType})`;
  }
  // Even without explicit excluded.productTypes, filter out spare lenses/parts for complete products
  if (inferred.isAccessoryOrPart) {
    const modelIsPart = inferProductType([spec.model, spec.productFamily]).isAccessoryOrPart;
    if (!modelIsPart) {
      return `Excluded accessory/replacement part (${inferred.productType})`;
    }
  }
  for (const kw of spec.excluded?.keywords || []) {
    if (!kw.trim()) continue;
    if (containsPhraseTokens(title, kw)) {
      return `Excluded keyword "${kw}"`;
    }
  }
  return null;
}

/**
 * Converts Prisjakt discovery candidates directly into ranked offers without
 * visiting `/go-to-shop/` redirects or filtering by size.
 *
 * - Excludes offers explicitly marked out of stock on Prisjakt (`aggregatorInStockHint === false`)
 * - Excludes offers missing a numeric price
 * - Excludes replacement parts/lenses and explicit excluded keywords
 * - Deduplicates multiple offers from the same store at the same price (preserving provenance)
 * - Keeps shipping explicitly `unknown` (`shippingSek: null`, `confirmedTotalSek: null`)
 */
export function buildOffersFromPrisjaktCandidates(
  candidates: DiscoveryCandidate[],
  spec: ProductSpecification,
  rates: ExchangeRates,
  nowIso: string = new Date().toISOString()
): {
  offers: EvaluatedOffer[];
  rejections: CandidateRejectionRecord[];
} {
  const offers: EvaluatedOffer[] = [];
  const rejections: CandidateRejectionRecord[] = [];

  for (const c of candidates) {
    const title = c.titleHint || '';
    const storeName = c.storeNameHint || 'Prisjakt Merchant';

    if (c.aggregatorInStockHint === false) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'verification',
        reason: 'Marked out of stock on Prisjakt',
      });
      continue;
    }

    const excludedReason = isExcludedBySpec(title, spec);
    if (excludedReason) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'matching',
        reason: excludedReason,
      });
      continue;
    }

    const priceOriginal = c.aggregatorPrice ?? null;
    const currency: CurrencyCode = c.aggregatorCurrency || 'SEK';
    if (priceOriginal === null || !Number.isFinite(priceOriginal) || priceOriginal <= 0) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'verification',
        reason: 'Missing price on Prisjakt listing',
      });
      continue;
    }

    const priceSek = toSek(priceOriginal, currency, rates);
    const offerKey = `prisjakt::${storeName.toLowerCase().trim()}::${Math.round(priceSek)}`;
    const stockNote =
      c.aggregatorInStockHint === true
        ? 'Listed in stock on Prisjakt (size not checked on retailer)'
        : 'Listed on Prisjakt (size/stock not checked on retailer)';

    offers.push({
      productId: c.productId,
      offerKey,
      verificationStatus: 'verified_available',
      storeName,
      storeCountry: c.storeCountryHint || 'SE',
      source: 'prisjakt',
      productTitle: title,
      variantLabel: title,
      matchedAttributes: {},
      matchedSize: 'Any',
      priceOriginal,
      currency,
      priceSek,
      shippingStatus: 'unknown',
      shippingSek: null,
      confirmedTotalSek: null,
      deliveryEligible: 'unknown',
      availability: 'in_stock',
      inStock: true,
      preferenceScore: 0,
      url: c.rawUrl,
      canonicalUrl: c.rawUrl,
      provenance: [...c.provenance],
      extractionMechanisms: [],
      reasons: [stockNote],
      verifiedAt: nowIso,
      checkedAt: nowIso,
    });
  }

  return {
    offers: rankOffers(deduplicateOffers(offers)),
    rejections,
  };
}

/**
 * Runs simplified Prisjakt-only price checking across the watchlist:
 * - Searches Prisjakt with a single broad query per product (no size filter)
 * - Visits top relevant `produkt.php` listings + captures direct store search cards
 * - Never navigates to `/go-to-shop/` redirects (avoiding Cloudflare affiliate blocks)
 * - Ranks lowest in-stock Prisjakt-listed offers per product
 */
export async function runPrisjaktOnlyPipeline(
  context: BrowserContext | null,
  products: WatchlistProduct[],
  rates: ExchangeRates,
  options: PrisjaktOnlyOptions = {}
): Promise<PipelineRunResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const logger = options.logger || new PipelineLogger();
  const source = options.discoverySource || prisjaktDiscoverySource;
  const interProductDelayMs = options.interProductDelayMs ?? 3000;
  const budget: DiscoveryBudget = {
    ...DEFAULT_DISCOVERY_BUDGET,
    maxQueriesPerSource: 1,
    maxScrollSteps: 2,
    maxListingsPerQuery: 3,
    maxOffersPerListing: 15,
    maxCandidatesPerSource: 25,
    rateLimitMs: 1800,
    ...(options.budget || {}),
  };

  const allOffers: EvaluatedOffer[] = [];
  const allDiagnostics: ProductRunDiagnostics[] = [];
  let attempts = 0;
  let failures = 0;

  for (let i = 0; i < products.length; i++) {
    const product = products[i];
    if (i > 0 && interProductDelayMs > 0) {
      await new Promise((r) => setTimeout(r, interProductDelayMs));
    }

    const prodStart = Date.now();
    const spec = resolveProductSpecification(product);
    const queries = buildDiscoveryQueries(spec, { maxQueries: budget.maxQueriesPerSource });

    logger.info('product_pipeline_start', {
      productId: product.id,
      productName: `${product.brand} ${product.name}`,
      mode: 'prisjakt_only',
      queries,
    });

    attempts++;
    const srcStart = Date.now();
    const sourceReports: SourceExecutionReport[] = [];
    const rejections: CandidateRejectionRecord[] = [];
    let discoveredCount = 0;
    let productOffers: EvaluatedOffer[] = [];

    const browser = context?.browser?.() ?? null;
    const isolatedContext = browser
      ? await browser.newContext({
          locale: 'sv-SE',
          timezoneId: 'Europe/Stockholm',
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        })
      : null;

    try {
      const output = await source.discover(
        (isolatedContext || context) as BrowserContext,
        product.id,
        spec,
        queries,
        budget
      );
      discoveredCount = output.candidates.length;
      rejections.push(...output.rejections);

      const built = buildOffersFromPrisjaktCandidates(output.candidates, spec, rates);
      productOffers = built.offers;
      rejections.push(...built.rejections);
      allOffers.push(...productOffers);

      sourceReports.push({
        source: source.name,
        sourceType: source.sourceType,
        status: 'succeeded',
        queriesRun: output.queriesRun,
        candidatesFound: output.candidates.length,
        candidatesRejectedAtDiscovery: output.rejections.length,
        durationMs: Date.now() - srcStart,
      });

      logger.info('prisjakt_only_product_completed', {
        productId: product.id,
        discovered: discoveredCount,
        rankedOffers: productOffers.length,
        bestOffer: productOffers[0]
          ? {
              store: productOffers[0].storeName,
              priceSek: productOffers[0].priceSek,
              title: productOffers[0].productTitle,
            }
          : null,
        durationMs: Date.now() - prodStart,
      });
    } catch (err) {
      failures++;
      const msg = err instanceof Error ? err.message : String(err);
      sourceReports.push({
        source: source.name,
        sourceType: source.sourceType,
        status: 'failed',
        queriesRun: queries,
        candidatesFound: 0,
        candidatesRejectedAtDiscovery: 0,
        durationMs: Date.now() - srcStart,
        errorMessage: msg,
      });
      logger.warn('discovery_source_failed', {
        productId: product.id,
        source: source.name,
        error: msg,
        durationMs: Date.now() - srcStart,
      });
    } finally {
      if (isolatedContext) {
        await isolatedContext.close();
      }
    }

    allDiagnostics.push({
      productId: product.id,
      productName: `${product.brand} ${product.name}`,
      queriesGenerated: queries,
      sources: sourceReports,
      totalCandidatesDiscovered: discoveredCount,
      uniqueCandidatesResolved: discoveredCount,
      retailerPagesAttempted: 0,
      retailerPagesFailed: 0,
      variantsEvaluated: discoveredCount,
      verifiedAvailableCount: productOffers.length,
      verifiedUnavailableCount: 0,
      unverifiedCount: 0,
      confirmedMismatchCount: rejections.length,
      verificationFailedCount: 0,
      rejections,
      durationMs: Date.now() - prodStart,
    });
  }

  let status: PipelineRunStatus = 'completed';
  let errorMessage: string | undefined;
  if (attempts > 0 && failures === attempts) {
    status = 'failed';
    errorMessage = `Prisjakt discovery failed for all ${attempts} product(s).`;
  } else if (failures > 0) {
    status = 'partial_failure';
    errorMessage = `Prisjakt discovery failed for ${failures}/${attempts} product(s).`;
  }

  const finishedMs = Date.now();
  const finishedAt = new Date(finishedMs).toISOString();

  logger.info('pipeline_run_finished', {
    mode: 'prisjakt_only',
    status,
    durationMs: finishedMs - startedMs,
    totalOffers: allOffers.length,
  });

  return {
    status,
    startedAt,
    finishedAt,
    durationMs: finishedMs - startedMs,
    errorMessage,
    offers: allOffers,
    diagnostics: allDiagnostics,
  };
}
