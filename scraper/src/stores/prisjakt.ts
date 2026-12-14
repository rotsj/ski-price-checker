import type { BrowserContext } from 'playwright';
import { matchesProductQuery } from '../matcher.js';
import type { ExchangeRates, ScrapedOffer, WatchlistProduct } from '../types.js';
import { dismissCookieBanner, verifyAndBuildOffer, type StoreAdapter } from './base.js';

export const prisjaktAdapter: StoreAdapter = {
  name: 'Prisjakt.nu',
  country: 'SE',
  source: 'prisjakt',

  async search(
    context: BrowserContext,
    product: WatchlistProduct,
    rates: ExchangeRates
  ): Promise<ScrapedOffer[]> {
    const page = await context.newPage();
    const offers: ScrapedOffer[] = [];
    try {
      const query = encodeURIComponent(`${product.brand} ${product.modelKeywords}`);
      await page.goto(`https://www.prisjakt.nu/search?search=${query}`, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });
      await dismissCookieBanner(page);
      await page.waitForTimeout(1500);

      // Find top matching product page link on Prisjakt
      const productLinks = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('a[href*="/produkt.php?p="], a[href*="/product.php?p="]'))
          .slice(0, 6)
          .map((a) => ({
            href: (a as HTMLAnchorElement).href,
            text: a.textContent?.trim() || '',
          }));
      });

      const bestProductLink = productLinks.find((l) => matchesProductQuery(l.text, product));
      if (!bestProductLink) return offers;

      await page.goto(bestProductLink.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(1500);

      // Collect top merchant offer links (Prisjakt redirect / clickout links)
      const merchantOffers = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[data-testid*="price" i], a[href*="/redirect/"], a[href*="/ut/"]'));
        const seen = new Set<string>();
        const list: Array<{ storeName: string; url: string }> = [];
        for (const el of rows) {
          const link = el.tagName === 'A' ? (el as HTMLAnchorElement) : el.closest('a');
          if (!link?.href || seen.has(link.href)) continue;
          seen.add(link.href);
          const storeName = link.getAttribute('aria-label') || link.textContent?.trim() || 'Prisjakt Merchant';
          list.push({ storeName: storeName.slice(0, 40), url: link.href });
          if (list.length >= 4) break;
        }
        return list;
      });

      for (const m of merchantOffers) {
        const detailPage = await context.newPage();
        try {
          const verified = await verifyAndBuildOffer(detailPage, product, rates, {
            storeName: m.storeName,
            storeCountry: 'SE',
            source: 'prisjakt',
            defaultCurrency: 'SEK',
            defaultShippingSek: 49,
            url: m.url,
          });
          if (verified) offers.push(verified);
        } finally {
          await detailPage.close();
        }
      }
    } catch (err) {
      console.warn(`Prisjakt error for ${product.name}:`, err instanceof Error ? err.message : err);
    } finally {
      await page.close();
    }
    return offers;
  },
};
