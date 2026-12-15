import type { BrowserContext } from 'playwright';
import { buildDiscoveryQueries } from '../discovery/query-builder.js';
import {
  DEFAULT_DISCOVERY_BUDGET,
  type DiscoveryBudget,
  type DiscoverySource,
} from '../discovery/types.js';
import type {
  CandidateRejectionRecord,
  DiscoveryCandidate,
  EvaluatedOffer,
  ExchangeRates,
  ExtractedProduct,
  PipelineRunResult,
  PipelineRunStatus,
  ProductRunDiagnostics,
  SourceExecutionReport,
} from '../domain/models.js';
import { deduplicateOffers, rankOffers } from '../domain/ranking.js';
import { resolveProductSpecification, type ProductSpecification, type WatchlistProduct } from '../domain/spec.js';
import { extractRetailerProductWithPlaywright } from '../extraction/extractor.js';
import {
  defaultHttpRedirectResolver,
  resolveAndDeduplicateCandidates,
  type RedirectResolverFn,
} from '../resolution/resolver.js';
import { PipelineLogger } from './logger.js';
import {
  applyStalenessPolicy,
  buildVerificationFailedOffer,
  verifyExtractedProduct,
} from './verify.js';

export type RetailerExtractorFn = (
  candidate: DiscoveryCandidate,
  spec: ProductSpecification
) => Promise<ExtractedProduct[]>;

export interface PipelineOptions {
  discoverySources: DiscoverySource[];
  budget?: Partial<DiscoveryBudget>;
  maxDiscoveryConcurrency?: number;
  maxVerificationConcurrency?: number;
  maxRetailerPagesPerProduct?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  hostRateLimitMs?: number;
  resolveRedirect?: RedirectResolverFn;
  extractRetailer?: RetailerExtractorFn;
  previousVerifiedOffers?: EvaluatedOffer[];
  logger?: PipelineLogger;
}

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < tasks.length) {
      const current = nextIdx++;
      results[current] = await tasks[current]();
    }
  }

  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), Math.max(1, tasks.length)) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

function isAccessRestrictionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /HTTP\s+(?:403|429)|cf-mitigated|challenge/i.test(msg);
}

async function withRetries<T>(
  fn: () => Promise<T>,
  maxRetries: number,
  baseDelayMs: number
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (isAccessRestrictionError(err)) {
        throw err;
      }
      if (attempt < maxRetries && baseDelayMs > 0) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

class HostRateLimiter {
  private readonly lastHit = new Map<string, number>();
  private readonly minIntervalMs: number;

  constructor(minIntervalMs: number) {
    this.minIntervalMs = minIntervalMs;
  }

  async wait(url: string): Promise<void> {
    if (this.minIntervalMs <= 0) return;
    let host = 'default';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      // ignore
    }
    const prev = this.lastHit.get(host) || 0;
    const elapsed = Date.now() - prev;
    if (elapsed < this.minIntervalMs) {
      await new Promise((r) => setTimeout(r, this.minIntervalMs - elapsed));
    }
    this.lastHit.set(host, Date.now());
  }
}

/**
 * Executes the full Discovery → Resolution & Deduplication → Retailer Extraction →
 * Strict Matching → Price & Availability Verification → Ranking pipeline.
 */
export async function runPriceCheckPipeline(
  context: BrowserContext | null,
  products: WatchlistProduct[],
  rates: ExchangeRates,
  options: PipelineOptions
): Promise<PipelineRunResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const logger = options.logger || new PipelineLogger();
  const budget: DiscoveryBudget = {
    ...DEFAULT_DISCOVERY_BUDGET,
    ...(options.budget || {}),
  };

  const maxDiscoveryConcurrency = options.maxDiscoveryConcurrency ?? 3;
  const maxVerificationConcurrency = options.maxVerificationConcurrency ?? 3;
  const maxRetailerPagesPerProduct = options.maxRetailerPagesPerProduct ?? 30;
  const maxRetries = options.maxRetries ?? 1;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 250;
  const resolveRedirect = options.resolveRedirect || defaultHttpRedirectResolver;
  const rateLimiter = new HostRateLimiter(options.hostRateLimitMs ?? 300);

  const extractRetailer: RetailerExtractorFn =
    options.extractRetailer ||
    (async (candidate, spec) => {
      if (!context) {
        throw new Error('BrowserContext is required when no custom extractRetailer is provided');
      }
      const targetUrl = candidate.resolvedUrl || candidate.rawUrl;
      await rateLimiter.wait(targetUrl);
      return extractRetailerProductWithPlaywright(context, targetUrl, spec, {
        storeName: candidate.storeNameHint,
        storeCountry: candidate.storeCountryHint,
        timeoutMs: budget.navigationTimeoutMs,
      });
    });

  const allOffers: EvaluatedOffer[] = [];
  const allDiagnostics: ProductRunDiagnostics[] = [];
  let totalSourceAttempts = 0;
  let totalSourceFailures = 0;
  let totalRetailerFailures = 0;

  for (const product of products) {
    const prodStart = Date.now();
    const spec = resolveProductSpecification(product);
    const queries = buildDiscoveryQueries(spec, { maxQueries: budget.maxQueriesPerSource });

    logger.info('product_pipeline_start', {
      productId: product.id,
      productName: `${product.brand} ${product.name}`,
      queries,
    });

    const sourceReports: SourceExecutionReport[] = [];
    const discoveredCandidates: DiscoveryCandidate[] = [];
    const productRejections: CandidateRejectionRecord[] = [];

    // Stage 1: Broad Product Discovery
    const discoveryTasks = options.discoverySources.map((source) => async () => {
      const srcStart = Date.now();
      totalSourceAttempts++;
      try {
        const output = await withRetries(
          () => source.discover(context as BrowserContext, product.id, spec, queries, budget),
          maxRetries,
          retryBaseDelayMs
        );
        const report: SourceExecutionReport = {
          source: source.name,
          sourceType: source.sourceType,
          status: 'succeeded',
          queriesRun: output.queriesRun,
          candidatesFound: output.candidates.length,
          candidatesRejectedAtDiscovery: output.rejections.length,
          durationMs: Date.now() - srcStart,
        };
        sourceReports.push(report);
        discoveredCandidates.push(...output.candidates);
        productRejections.push(...output.rejections);

        logger.info('discovery_source_completed', {
          productId: product.id,
          source: source.name,
          queriesRun: output.queriesRun,
          candidatesFound: output.candidates.length,
          rejected: output.rejections.length,
          durationMs: report.durationMs,
        });
      } catch (err) {
        totalSourceFailures++;
        const msg = err instanceof Error ? err.message : String(err);
        const report: SourceExecutionReport = {
          source: source.name,
          sourceType: source.sourceType,
          status: 'failed',
          queriesRun: queries,
          candidatesFound: 0,
          candidatesRejectedAtDiscovery: 0,
          durationMs: Date.now() - srcStart,
          errorMessage: msg,
        };
        sourceReports.push(report);
        logger.warn('discovery_source_failed', {
          productId: product.id,
          source: source.name,
          error: msg,
          durationMs: report.durationMs,
        });
      }
    });

    await runWithConcurrency(discoveryTasks, maxDiscoveryConcurrency);

    // Stage 2: Candidate Resolution & Deduplication
    const resolvedCandidates = await resolveAndDeduplicateCandidates(
      discoveredCandidates,
      resolveRedirect
    );
    const boundedCandidates = resolvedCandidates.slice(0, maxRetailerPagesPerProduct);

    // Pause briefly between aggregator discovery and retailer verification so we do not
    // immediately burst redirect endpoints on the same aggregator host.
    if (boundedCandidates.length > 0 && (options.hostRateLimitMs ?? 300) > 0) {
      await new Promise((r) => setTimeout(r, options.hostRateLimitMs ?? 300));
    }

    logger.info('candidate_resolution_completed', {
      productId: product.id,
      discoveredCount: discoveredCandidates.length,
      uniqueResolvedCount: resolvedCandidates.length,
      attemptingCount: boundedCandidates.length,
    });

    // Stage 3, 4 & 5: Retailer Extraction, Strict Matching & Verification
    const productOffers: EvaluatedOffer[] = [];
    let retailerPagesAttempted = 0;
    let retailerPagesFailed = 0;
    let variantsEvaluated = 0;
    let verifiedAvailableCount = 0;
    let verifiedUnavailableCount = 0;
    let unverifiedCount = 0;
    let confirmedMismatchCount = 0;
    let verificationFailedCount = 0;

    const verifyTasks = boundedCandidates.map((candidate) => async () => {
      retailerPagesAttempted++;
      const verifyStart = Date.now();
      try {
        const extractedPages = await withRetries(
          () => extractRetailer(candidate, spec),
          maxRetries,
          retryBaseDelayMs
        );

        const nowIso = new Date().toISOString();
        for (const extracted of extractedPages) {
          const result = verifyExtractedProduct(candidate, extracted, spec, rates, nowIso);
          productOffers.push(...result.offers);
          productRejections.push(...result.rejections);
          variantsEvaluated += result.variantsEvaluated;
          verifiedAvailableCount += result.counts.verifiedAvailable;
          verifiedUnavailableCount += result.counts.verifiedUnavailable;
          unverifiedCount += result.counts.unverified;
          confirmedMismatchCount += result.counts.confirmedMismatch;

          logger.info('retailer_verified', {
            productId: product.id,
            store: extracted.storeName,
            url: extracted.canonicalUrl,
            mechanisms: extracted.mechanismsUsed,
            variantsEvaluated: result.variantsEvaluated,
            verifiedAvailable: result.counts.verifiedAvailable,
            verifiedUnavailable: result.counts.verifiedUnavailable,
            unverified: result.counts.unverified,
            confirmedMismatch: result.counts.confirmedMismatch,
            durationMs: Date.now() - verifyStart,
          });
        }
      } catch (err) {
        retailerPagesFailed++;
        totalRetailerFailures++;
        verificationFailedCount++;
        const msg = err instanceof Error ? err.message : String(err);
        productOffers.push(buildVerificationFailedOffer(candidate, msg));
        productRejections.push({
          url: candidate.canonicalUrl || candidate.rawUrl,
          title: candidate.titleHint,
          source: candidate.storeNameHint || 'Unknown Store',
          stage: 'verification',
          reason: msg,
        });
        logger.warn('retailer_verification_failed', {
          productId: product.id,
          url: candidate.canonicalUrl || candidate.rawUrl,
          error: msg,
          durationMs: Date.now() - verifyStart,
        });
      }
    });

    await runWithConcurrency(verifyTasks, maxVerificationConcurrency);

    const dedupedProductOffers = deduplicateOffers(productOffers);
    allOffers.push(...dedupedProductOffers);

    allDiagnostics.push({
      productId: product.id,
      productName: `${product.brand} ${product.name}`,
      queriesGenerated: queries,
      sources: sourceReports,
      totalCandidatesDiscovered: discoveredCandidates.length,
      uniqueCandidatesResolved: resolvedCandidates.length,
      retailerPagesAttempted,
      retailerPagesFailed,
      variantsEvaluated,
      verifiedAvailableCount,
      verifiedUnavailableCount,
      unverifiedCount,
      confirmedMismatchCount,
      verificationFailedCount,
      rejections: productRejections,
      durationMs: Date.now() - prodStart,
    });
  }

  // Determine overall run status explicitly
  let status: PipelineRunStatus = 'completed';
  let errorMessage: string | undefined;

  if (totalSourceAttempts > 0 && totalSourceFailures === totalSourceAttempts) {
    status = 'failed';
    errorMessage = `All ${totalSourceAttempts} discovery source executions failed.`;
  } else if (totalSourceFailures > 0 || totalRetailerFailures > 0) {
    status = 'partial_failure';
    const parts: string[] = [];
    if (totalSourceFailures > 0) {
      parts.push(`${totalSourceFailures}/${totalSourceAttempts} discovery source(s) failed`);
    }
    if (totalRetailerFailures > 0) {
      parts.push(`${totalRetailerFailures} retailer verification(s) failed`);
    }
    errorMessage = parts.join('; ');
  }

  const finishedMs = Date.now();
  const finishedAt = new Date(finishedMs).toISOString();

  // Preserve previously verified offers as stale if they could not be refreshed
  const withStaleness = options.previousVerifiedOffers?.length
    ? applyStalenessPolicy(options.previousVerifiedOffers, allOffers, status, finishedAt)
    : allOffers;

  const finalOffers = rankOffers(deduplicateOffers(withStaleness));

  logger.info('pipeline_run_finished', {
    status,
    durationMs: finishedMs - startedMs,
    totalOffers: finalOffers.length,
    verifiedAvailable: finalOffers.filter((o) => o.verificationStatus === 'verified_available').length,
    unverified: finalOffers.filter((o) => o.verificationStatus === 'unverified').length,
    stale: finalOffers.filter((o) => o.verificationStatus === 'stale').length,
    failed: finalOffers.filter((o) => o.verificationStatus === 'verification_failed').length,
  });

  return {
    status,
    startedAt,
    finishedAt,
    durationMs: finishedMs - startedMs,
    errorMessage,
    offers: finalOffers,
    diagnostics: allDiagnostics,
  };
}
