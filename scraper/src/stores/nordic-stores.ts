import type { BrowserContext } from 'playwright';
import { buildSearchQuery, matchesProductQuery } from '../matcher.js';
import type { ExchangeRates, ScrapedOffer, WatchlistProduct } from '../types.js';
import { dismissCookieBanner, verifyAndBuildOffer, type StoreAdapter } from './base.js';

interface NordicStoreConfig {
  name: string;
  country: 'SE' | 'NO' | 'DK' | 'EU';
  currency: 'SEK' | 'NOK' | 'DKK' | 'EUR';
  defaultShippingSek: number;
  buildSearchUrl: (query: string) => string;
  productLinkPattern: RegExp;
  sizeSelector?: string;
}

const NORDIC_STORES: NordicStoreConfig[] = [
  {
    name: 'Intersport',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.intersport.se/sok?q=${q}`,
    productLinkPattern: /intersport\.se\/products\//i,
  },
  {
    name: 'Outnorth',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.outnorth.se/search?q=${q}`,
    productLinkPattern: /outnorth\.se\/.+\/.+/i,
  },
  {
    name: 'Naturkompaniet',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.naturkompaniet.se/sok/?q=${q}`,
    productLinkPattern: /naturkompaniet\.se\/.+/i,
  },
  {
    name: 'XXL',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.xxl.se/search?query=${q}`,
    productLinkPattern: /xxl\.se\/.+\/p\//i,
  },
  {
    name: 'Addnature',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.addnature.se/search?q=${q}`,
    productLinkPattern: /addnature\.se\/.+\.html/i,
  },
  {
    name: 'Skistore',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 59,
    buildSearchUrl: (q) => `https://skistore.se/search?q=${q}`,
    productLinkPattern: /skistore\.se\/products\//i,
  },
  {
    name: 'Bergfreunde',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 59,
    buildSearchUrl: (q) => `https://www.bergfreunde.se/search/?searchparam=${q}`,
    productLinkPattern: /bergfreunde\.se\/[a-z0-9-]+\//i,
  },
  {
    name: 'Stadium',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.stadium.se/search?SearchTerm=${q}`,
    productLinkPattern: /stadium\.se\/.+\.p\d+/i,
  },
  {
    name: 'Boozt',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.boozt.com/se/sv/search?q=${q}`,
    productLinkPattern: /boozt\.com\/se\/sv\/.+\/.+/i,
  },
  {
    name: 'Zalando',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 0,
    buildSearchUrl: (q) => `https://www.zalando.se/katalog/?q=${q}`,
    productLinkPattern: /zalando\.se\/.+\.html/i,
  },
  {
    name: 'RevolutionRace',
    country: 'SE',
    currency: 'SEK',
    defaultShippingSek: 49,
    buildSearchUrl: (q) => `https://www.revolutionrace.se/search?q=${q}`,
    productLinkPattern: /revolutionrace\.se\/.+/i,
  },
  {
    name: 'Fjellsport',
    country: 'NO',
    currency: 'NOK',
    defaultShippingSek: 79,
    buildSearchUrl: (q) => `https://www.fjellsport.no/sok?q=${q}`,
    productLinkPattern: /fjellsport\.no\/.+/i,
  },
  {
    name: 'Anton Sport',
    country: 'NO',
    currency: 'NOK',
    defaultShippingSek: 79,
    buildSearchUrl: (q) => `https://www.antonsport.no/sok?q=${q}`,
    productLinkPattern: /antonsport\.no\/.+/i,
  },
];

function createNordicStoreAdapter(cfg: NordicStoreConfig): StoreAdapter {
  return {
    name: cfg.name,
    country: cfg.country,
    source: 'direct_store',

    async search(
      context: BrowserContext,
      product: WatchlistProduct,
      rates: ExchangeRates
    ): Promise<ScrapedOffer[]> {
      const page = await context.newPage();
      const offers: ScrapedOffer[] = [];
      try {
        const query = encodeURIComponent(buildSearchQuery(product));
        await page.goto(cfg.buildSearchUrl(query), {
          waitUntil: 'domcontentloaded',
          timeout: 15000,
        });
        await dismissCookieBanner(page);
        await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
        await page.waitForTimeout(1500);

        const candidateLinks = await page.evaluate((patternStr) => {
          const regex = new RegExp(patternStr, 'i');
          const root = document.querySelector('main, [role="main"]') || document.body;
          const seen = new Set<string>();
          const links: Array<{ href: string; text: string }> = [];
          for (const a of Array.from(root.querySelectorAll('a[href]'))) {
            if (a.closest('header, nav, footer')) continue;
            const href = (a as HTMLAnchorElement).href;
            if (!href || seen.has(href) || !regex.test(href)) continue;
            const cardText = a.closest('article, li, [class*="product" i], [class*="card" i]')?.textContent || '';
            const imgAlt = a.querySelector('img')?.getAttribute('alt') || '';
            const text = (
              a.textContent ||
              a.getAttribute('aria-label') ||
              a.getAttribute('title') ||
              imgAlt ||
              cardText
            ).trim();
            if (text.length < 4) continue;
            seen.add(href);
            links.push({ href, text });
            if (links.length >= 25) break;
          }
          return links;
        }, cfg.productLinkPattern.source);

        const matchingUrls = candidateLinks
          .filter((l) => matchesProductQuery(l.text, product))
          .slice(0, 2);

        console.log(`[${cfg.name}] candidates=${candidateLinks.length} matching=${matchingUrls.length}`);

        for (const item of matchingUrls) {
          const detailPage = await context.newPage();
          try {
            const verified = await verifyAndBuildOffer(detailPage, product, rates, {
              storeName: cfg.name,
              storeCountry: cfg.country,
              source: 'direct_store',
              defaultCurrency: cfg.currency,
              defaultShippingSek: cfg.defaultShippingSek,
              url: item.href,
              sizeSelector: cfg.sizeSelector,
            });
            if (verified) offers.push(verified);
          } finally {
            await detailPage.close();
          }
        }
      } catch (err) {
        console.warn(`${cfg.name} error for ${product.name}:`, err instanceof Error ? err.message : err);
      } finally {
        await page.close();
      }
      return offers;
    },
  };
}

export const nordicStoreAdapters: StoreAdapter[] = NORDIC_STORES.map(createNordicStoreAdapter);
