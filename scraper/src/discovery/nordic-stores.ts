import { assertPageAccessible } from '../access.js';
import type { BrowserContext, Page } from 'playwright';
import { isDiscoveryCandidateRelevant } from '../domain/matcher.js';
import type {
  CandidateRejectionRecord,
  CountryCode,
  CurrencyCode,
  DiscoveryCandidate,
} from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';
import type { DiscoveryBudget, DiscoverySource, DiscoverySourceOutput } from './types.js';

export interface NordicStoreConfig {
  name: string;
  country: CountryCode;
  currency: CurrencyCode;
  hostPattern: RegExp;
  buildSearchUrl: (query: string) => string;
  productLinkPattern: RegExp;
  sizeSelector?: string;
}

export const NORDIC_STORE_CONFIGS: NordicStoreConfig[] = [
  {
    name: 'Intersport',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)intersport\.se$/i,
    buildSearchUrl: (q) => `https://www.intersport.se/sok?q=${q}`,
    productLinkPattern: /intersport\.se\/products\//i,
  },
  {
    name: 'Outnorth',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)outnorth\.(se|com)$/i,
    buildSearchUrl: (q) => `https://www.outnorth.com/se/search?q=${q}`,
    productLinkPattern: /outnorth\.(?:se\/|com\/se\/).+\/.+/i,
  },
  {
    name: 'Naturkompaniet',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)naturkompaniet\.se$/i,
    buildSearchUrl: (q) => `https://www.naturkompaniet.se/sok/?q=${q}`,
    productLinkPattern: /naturkompaniet\.se\/.+/i,
  },
  {
    name: 'XXL',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)xxl\.se$/i,
    buildSearchUrl: (q) => `https://www.xxl.se/search?query=${q}`,
    productLinkPattern: /xxl\.se\/.+\/p\//i,
  },
  {
    name: 'Addnature',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)addnature\.se$/i,
    buildSearchUrl: (q) => `https://www.addnature.se/search?q=${q}`,
    productLinkPattern: /addnature\.se\/.+\.html/i,
  },
  {
    name: 'Skistore',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)skistore\.se$/i,
    buildSearchUrl: (q) => `https://skistore.se/search?q=${q}`,
    productLinkPattern: /skistore\.se\/products\//i,
  },
  {
    name: 'Bergfreunde',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)bergfreunde\.se$/i,
    buildSearchUrl: (q) => `https://www.bergfreunde.se/search/?searchparam=${q}`,
    productLinkPattern: /bergfreunde\.se\/[a-z0-9-]+\//i,
  },
  {
    name: 'Stadium',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)stadium\.se$/i,
    buildSearchUrl: (q) => `https://www.stadium.se/search?SearchTerm=${q}`,
    productLinkPattern: /stadium\.se\/.+\.p\d+/i,
  },
  {
    name: 'Boozt',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)boozt\.com$/i,
    buildSearchUrl: (q) => `https://www.boozt.com/se/sv/search?q=${q}`,
    productLinkPattern: /boozt\.com\/se\/sv\/.+\/.+/i,
  },
  {
    name: 'Zalando',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)zalando\.se$/i,
    buildSearchUrl: (q) => `https://www.zalando.se/katalog/?q=${q}`,
    productLinkPattern: /zalando\.se\/.+\.html/i,
  },
  {
    name: 'RevolutionRace',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)revolutionrace\.se$/i,
    buildSearchUrl: (q) => `https://www.revolutionrace.se/search?q=${q}`,
    productLinkPattern: /revolutionrace\.se\/.+/i,
  },
  {
    name: 'Sporthandlarn',
    country: 'SE',
    currency: 'SEK',
    hostPattern: /(?:^|\.)sporthandlarn\.se$/i,
    buildSearchUrl: (q) => `https://www.sporthandlarn.se/search?type=product&q=${q}`,
    productLinkPattern: /sporthandlarn\.se\/products\//i,
  },
  {
    name: 'Snowcountry',
    country: 'EU',
    currency: 'EUR',
    hostPattern: /(?:^|\.)snowcountry\.eu$/i,
    buildSearchUrl: (q) => `https://www.snowcountry.eu/catalogsearch/result/?q=${q}`,
    productLinkPattern: /snowcountry\.eu\/.+\.html/i,
  },
  {
    name: 'Sport Conrad',
    country: 'EU',
    currency: 'EUR',
    hostPattern: /(?:^|\.)sport-conrad\.com$/i,
    buildSearchUrl: (q) => `https://www.sport-conrad.com/en/search/?searchparam=${q}`,
    productLinkPattern: /sport-conrad\.com\/en\/.+\.html/i,
  },
  {
    name: 'Fjellsport',
    country: 'NO',
    currency: 'NOK',
    hostPattern: /(?:^|\.)fjellsport\.no$/i,
    buildSearchUrl: (q) => `https://www.fjellsport.no/sok?q=${q}`,
    productLinkPattern: /fjellsport\.no\/.+/i,
  },
  {
    name: 'Anton Sport',
    country: 'NO',
    currency: 'NOK',
    hostPattern: /(?:^|\.)antonsport\.no$/i,
    buildSearchUrl: (q) => `https://www.antonsport.no/sok?q=${q}`,
    productLinkPattern: /antonsport\.no\/.+/i,
  },
];

export function findNordicStoreByHostname(hostname: string): NordicStoreConfig | undefined {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  return NORDIC_STORE_CONFIGS.find((cfg) => cfg.hostPattern.test(clean));
}

// A store may change its search route. On 404, use the public GET form
// advertised by its own storefront. Never fall back after an access block.
async function searchStore(page: Page, cfg: NordicStoreConfig, query: string, timeout: number) {
  const navigate = (url: string) => page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  let searchUrl = cfg.buildSearchUrl(encodeURIComponent(query));
  let response = await navigate(searchUrl);
  const label = cfg.name + ' search';
  if (response?.status() === 404 && !response.headers()['cf-mitigated']) {
    const home = new URL('/', searchUrl);
    await assertPageAccessible(page, await navigate(home.href), cfg.name + ' storefront');
    const form = await page.evaluate(() => {
      for (const element of document.forms) {
        if (element.method !== 'get') continue;
        const field = element.querySelector<HTMLInputElement>(
          'input[type="search"][name], input[name="q"], input[name="searchparam"], input[name="query"]'
        );
        if (field?.name) return { action: element.action, name: field.name };
      }
    });
    if (form) {
      const route = new URL(form.action);
      route.searchParams.set(form.name, query);
      if (route.origin === home.origin && route.href !== new URL(searchUrl).href) {
        searchUrl = route.href;
        response = await navigate(searchUrl);
      }
    }
  }
  await assertPageAccessible(page, response, label);
  return searchUrl;
}

export function createNordicStoreDiscoverySource(cfg: NordicStoreConfig): DiscoverySource {
  return {
    name: cfg.name,
    sourceType: 'direct_store',

    async discover(
      context: BrowserContext,
      productId: number,
      spec: ProductSpecification,
      queries: string[],
      budget: DiscoveryBudget
    ): Promise<DiscoverySourceOutput> {
      const page = await context.newPage();
      const candidates: DiscoveryCandidate[] = [];
      const rejections: CandidateRejectionRecord[] = [];
      const queriesRun: string[] = [];
      const seenUrls = new Set<string>();
      const discoveredAt = new Date().toISOString();

      // Use primary broad query (plus optional second query) for direct stores
      const selectedQueries = queries.slice(0, Math.min(2, budget.maxQueriesPerSource));
      const perStoreLimit = Math.min(8, budget.maxCandidatesPerSource);

      try {
        for (const query of selectedQueries) {
          if (candidates.length >= perStoreLimit) break;
          queriesRun.push(query);

          const searchUrl = await searchStore(page, cfg, query, budget.navigationTimeoutMs);

          for (const sel of [
            'button:has-text("Acceptera alla")',
            'button:has-text("Acceptera")',
            'button:has-text("Godkänn alla")',
            'button:has-text("Accept all")',
          ]) {
            try {
              const btn = page.locator(sel).first();
              if (await btn.isVisible({ timeout: 600 })) {
                await btn.click({ timeout: 800 });
                break;
              }
            } catch {
              // ignore
            }
          }

          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(1000);

          const rawLinks = await page.evaluate((patternStr) => {
            const regex = new RegExp(patternStr, 'i');
            const root = document.querySelector('main, [role="main"]') || document.body;
            const seen = new Set<string>();
            const links: Array<{ href: string; text: string }> = [];
            for (const a of Array.from(root.querySelectorAll('a[href]'))) {
              if (a.closest('header, nav, footer')) continue;
              const href = (a as HTMLAnchorElement).href;
              if (typeof href !== 'string' || !href.startsWith('https://')) continue;
              if (!href || seen.has(href) || !regex.test(href)) continue;
              const cardText =
                a.closest('article, li, [class*="product" i], [class*="card" i]')?.textContent || '';
              const imgAlt = a.querySelector('img')?.getAttribute('alt') || '';
              const text = (
                a.textContent ||
                a.getAttribute('aria-label') ||
                a.getAttribute('title') ||
                imgAlt ||
                cardText
              )
                .replace(/\s+/g, ' ')
                .trim();
              if (text.length < 4) continue;
              seen.add(href);
              links.push({ href, text });
              if (links.length >= 30) break;
            }
            return links;
          }, cfg.productLinkPattern.source);

          for (const item of rawLinks) {
            if (candidates.length >= perStoreLimit) break;
            if (seenUrls.has(item.href)) continue;

            const url = new URL(item.href);
            if (url.protocol !== 'https:' || !cfg.hostPattern.test(url.hostname)) continue;
            const rel = isDiscoveryCandidateRelevant(item.text, spec, query);
            if (!rel.relevant) {
              rejections.push({
                url: item.href,
                title: item.text,
                source: cfg.name,
                stage: 'discovery',
                reason: rel.reason || 'Irrelevant at discovery',
              });
              continue;
            }

            seenUrls.add(item.href);
            candidates.push({
              candidateKey: `direct:${item.href}`,
              productId,
              rawUrl: item.href,
              resolvedUrl: item.href,
              storeNameHint: cfg.name,
              storeCountryHint: cfg.country,
              titleHint: item.text,
              provenance: [
                {
                  source: 'direct_store',
                  sourceName: cfg.name,
                  query,
                  discoveredAt,
                  listingUrl: searchUrl,
                  aggregatorTitle: item.text,
                  merchantHint: cfg.name,
                },
              ],
            });
          }
        }

        return { candidates, queriesRun, rejections };
      } finally {
        await page.close();
      }
    },
  };
}

export const nordicStoreDiscoverySources: DiscoverySource[] = NORDIC_STORE_CONFIGS.map(
  createNordicStoreDiscoverySource
);
