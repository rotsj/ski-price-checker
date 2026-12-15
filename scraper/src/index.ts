import { chromium } from 'playwright';
import { fetchExchangeRates } from './currency.js';
import type { EvaluatedOffer, PipelineRunStatus, ProductRunDiagnostics } from './domain/models.js';
import type { WatchlistProduct } from './domain/spec.js';
import { PipelineLogger } from './pipeline/logger.js';
import { runPrisjaktOnlyPipeline } from './pipeline/prisjakt-only.js';

const WORKER_URL = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const SCRAPER_API_SECRET = process.env.SCRAPER_API_SECRET || '';
const RUN_ID = process.env.RUN_ID ? Number(process.env.RUN_ID) : undefined;
const TRIGGER_SOURCE: 'cron' | 'manual' =
  process.env.TRIGGER_SOURCE === 'manual' ? 'manual' : 'cron';

async function postResults(payload: {
  runId?: number;
  triggerSource: 'cron' | 'manual';
  status: PipelineRunStatus;
  errorMessage?: string;
  evaluatedOffers: EvaluatedOffer[];
  diagnostics: ProductRunDiagnostics[];
}): Promise<void> {
  const res = await fetch(`${WORKER_URL}/api/scraper/results`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SCRAPER_API_SECRET}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to post results (${res.status}): ${text}`);
  }
  const body = await res.json().catch(() => ({}));
  console.log('Worker results response:', JSON.stringify(body));
}

async function main(): Promise<void> {
  if (!WORKER_URL || !SCRAPER_API_SECRET) {
    throw new Error('Missing WORKER_URL or SCRAPER_API_SECRET environment variables.');
  }

  const logger = new PipelineLogger();
  const watchlistRes = await fetch(`${WORKER_URL}/api/scraper/watchlist`, {
    headers: {
      Authorization: `Bearer ${SCRAPER_API_SECRET}`,
    },
  });

  if (!watchlistRes.ok) {
    throw new Error(`Failed to fetch watchlist (${watchlistRes.status})`);
  }

  const { products } = (await watchlistRes.json()) as { products: WatchlistProduct[] };
  logger.info('watchlist_loaded', { count: products.length });

  if (products.length === 0) {
    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: 'completed',
      evaluatedOffers: [],
      diagnostics: [],
    });
    return;
  }

  const rates = await fetchExchangeRates();
  logger.info('exchange_rates_loaded', { rates });

  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    locale: 'sv-SE',
    timezoneId: 'Europe/Stockholm',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  try {
    const result = await runPrisjaktOnlyPipeline(context, products, rates, {
      budget: {
        maxQueriesPerSource: 1,
        maxScrollSteps: 2,
        maxListingsPerQuery: 3,
        maxOffersPerListing: 15,
        maxCandidatesPerSource: 25,
        rateLimitMs: 1800,
      },
      interProductDelayMs: 3000,
      logger,
    });

    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: result.status,
      errorMessage: result.errorMessage,
      evaluatedOffers: result.offers,
      diagnostics: result.diagnostics,
    });

    logger.info('results_posted', {
      status: result.status,
      totalEvaluated: result.offers.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: 'failed',
      errorMessage: message,
      evaluatedOffers: [],
      diagnostics: [],
    });
    throw err;
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
