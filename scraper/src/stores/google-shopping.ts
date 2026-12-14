import type { BrowserContext } from 'playwright';
import { matchesProductQuery } from '../matcher.js';
import type { ExchangeRates, ScrapedOffer, WatchlistProduct } from '../types.js';
import { dismissCookieBanner, verifyAndBuildOffer, type StoreAdapter } from './base.js';

export const googleShoppingAdapter: StoreAdapter = {
  name: 'Google Shopping SE',
  country: 'SE',
  source: 'google_shopping',

  async search(
    context: BrowserContext,
    product: WatchlistProduct,
    rates: ExchangeRates
  ): Promise<ScrapedOffer[]> {
    const page = await context.newPage();
    const offers: ScrapedOffer[] = [];
    try {
      const query = encodeURIComponent(`${product.brand} ${product.modelKeywords}`);
      await page.goto(`https://www.google.se/search?tbm=shop&hl=sv&gl=se&q=${query}`, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });
      await dismissCookieBanner(page);
      await page.waitForTimeout(1500);

      const candidates = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('.sh-dgr__content, .sh-dlr__list-result'));
        return cards.slice(0, 6).map((card) => {
          const title = card.querySelector('h3, .tAxDx')?.textContent?.trim() || '';
          const store = card.querySelector('.aULzUe, .IuHnof')?.textContent?.trim() || 'Google Shopping Store';
          const link = (card.querySelector('a[href^="http"]') as HTMLAnchorElement | null)?.href || '';
          return { title, store, url: link };
        });
      });

      const matching = candidates.filter((c) => c.url && matchesProductQuery(c.title, product)).slice(0, 3);

      for (const c of matching) {
        const detailPage = await context.newPage();
        try {
          const verified = await verifyAndBuildOffer(detailPage, product, rates, {
            storeName: c.store,
            storeCountry: 'SE',
            source: 'google_shopping',
            defaultCurrency: 'SEK',
            defaultShippingSek: 49,
            url: c.url,
          });
          if (verified) offers.push(verified);
        } finally {
          await detailPage.close();
        }
      }
    } catch (err) {
      console.warn(`Google Shopping SE error for ${product.name}:`, err instanceof Error ? err.message : err);
    } finally {
      await page.close();
    }
    return offers;
  },
};
