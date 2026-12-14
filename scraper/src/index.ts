import { chromium } from 'playwright';
import { fetchExchangeRates } from './currency.js';
import { googleShoppingAdapter } from './stores/google-shopping.js';
import { nordicStoreAdapters } from './stores/nordic-stores.js';
import { prisjaktAdapter } from './stores/prisjakt.js';
import type { StoreAdapter } from './stores/base.js';
import type { ScrapedOffer, WatchlistProduct } from './types.js';

const WORKER_URL = (process.env.WORKER_URL || '').replace(/\/+$/, '');
const SCRAPER_API_SECRET = process.env.SCRAPER_API_SECRET || '';
const RUN_ID = process.env.RUN_ID ? Number(process.env.RUN_ID) : undefined;
const TRIGGER_SOURCE: 'cron' | 'manual' =
  process.env.TRIGGER_SOURCE === 'manual' ? 'manual' : 'cron';

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<T[]> {
  const results: T[] = [];
  let index = 0;

  async function worker(): Promise<void> {
    while (index < tasks.length) {
      const current = index++;
      results[current] = await tasks[current]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function postResults(payload: {
  runId?: number;
  triggerSource: 'cron' | 'manual';
  status: 'completed' | 'failed';
  errorMessage?: string;
  offers: ScrapedOffer[];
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

  const watchlistRes = await fetch(`${WORKER_URL}/api/scraper/watchlist`, {
    headers: {
      Authorization: `Bearer ${SCRAPER_API_SECRET}`,
    },
  });

  if (!watchlistRes.ok) {
    throw new Error(`Failed to fetch watchlist (${watchlistRes.status})`);
  }

  const { products } = (await watchlistRes.json()) as { products: WatchlistProduct[] };
  console.log(`Loaded ${products.length} active products.`);

  if (products.length === 0) {
    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: 'completed',
      offers: [],
    });
    return;
  }

  const rates = await fetchExchangeRates();
  console.log('Exchange rates to SEK:', rates);

  const adapters: StoreAdapter[] = [
    prisjaktAdapter,
    googleShoppingAdapter,
    ...nordicStoreAdapters,
  ];

  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const context = await browser.newContext({
    locale: 'sv-SE',
    timezoneId: 'Europe/Stockholm',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  const allOffers: ScrapedOffer[] = [];

  try {
    for (const product of products) {
      console.log(`Checking: ${product.brand} ${product.name} (sizes: ${product.sizes.join(', ')})`);
      const tasks = adapters.map((adapter) => async () => {
        try {
          return await adapter.search(context, product, rates);
        } catch (err) {
          console.warn(`Adapter ${adapter.name} failed:`, err);
          return [] as ScrapedOffer[];
        }
      });

      const perAdapterOffers = await runWithConcurrency(tasks, 4);
      for (const list of perAdapterOffers) {
        allOffers.push(...list);
      }
    }

    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: 'completed',
      offers: allOffers,
    });
    console.log(`Posted ${allOffers.length} verified in-stock offers.`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await postResults({
      runId: RUN_ID,
      triggerSource: TRIGGER_SOURCE,
      status: 'failed',
      errorMessage: message,
      offers: [],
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
