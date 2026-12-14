import type { BrowserContext } from 'playwright';
import { parsePriceText, toSek } from '../currency.js';
import { buildSearchQuery, matchAvailableSize, matchesProductQuery } from '../matcher.js';
import type { ExchangeRates, ScrapedOffer, WatchlistProduct } from '../types.js';
import { dismissCookieBanner, verifyAndBuildOffer, type StoreAdapter } from './base.js';

function extractSizeTokensFromText(text: string): string[] {
  const tokens: string[] = [];
  const matches = text.match(/\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL)(?:\/(?:XXS|XS|S|M|L|XL|XXL))?\b/gi);
  if (matches) {
    tokens.push(...matches);
  }
  const numericMatches = text.match(/\b(EU\s*\d{2}(?:-\d{2})?|\d{2}(?:-\d{2})?\s*cm)\b/gi);
  if (numericMatches) {
    tokens.push(...numericMatches);
  }
  return Array.from(new Set(tokens));
}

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
      const query = encodeURIComponent(buildSearchQuery(product));
      await page.goto(`https://www.prisjakt.nu/search?search=${query}`, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });
      await dismissCookieBanner(page);
      await page
        .waitForSelector('a[href*="produkt.php"], a[href*="product.php"]', { timeout: 6000 })
        .catch(() => {});
      await page.waitForTimeout(1000);

      const productLinks = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('a[href*="produkt.php"], a[href*="product.php"]'))
          .filter((a) => !a.closest('header, nav, footer'))
          .slice(0, 10)
          .map((a) => {
            const cardText = a.closest('article, li, [class*="product" i], [class*="card" i]')?.textContent || '';
            const text = (a.textContent || a.getAttribute('aria-label') || cardText).trim();
            return {
              href: (a as HTMLAnchorElement).href,
              text,
            };
          });
      });

      const bestProductLink = productLinks.find((l) => matchesProductQuery(l.text, product));
      console.log(
        `[Prisjakt.nu] productLinks=${productLinks.length} matched=${bestProductLink ? bestProductLink.href : 'none'}`
      );
      if (!bestProductLink) return offers;

      await page.goto(bestProductLink.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await dismissCookieBanner(page);
      await page
        .waitForSelector('a[href*="/go-to-shop/"]', { timeout: 6000 })
        .catch(() => {});
      await page.waitForTimeout(1200);

      const goToShopLinks = await page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('a[href*="/go-to-shop/"]')) as HTMLAnchorElement[];
        const seen = new Set<string>();
        const list: Array<{ url: string; text: string }> = [];
        for (const link of links) {
          if (!link.href || seen.has(link.href)) continue;
          const text = (link.textContent || link.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          seen.add(link.href);
          list.push({ url: link.href, text });
          if (list.length >= 15) break;
        }
        return list;
      });

      console.log(`[Prisjakt.nu] goToShopLinks=${goToShopLinks.length}`);

      for (const m of goToShopLinks) {
        const parts = m.text.split(',').map((p) => p.trim());
        const storeName = parts[0] || 'Prisjakt Merchant';
        const priceMatch = m.text.match(/(\d[\d\s\u00a0.]*(?:,\d{1,2})?)\s*(?:kr|SEK|NOK|DKK|€|EUR)/i);
        const parsedPrice = priceMatch ? parsePriceText(priceMatch[0], 'SEK') : null;
        const inlineSizes = extractSizeTokensFromText(m.text);
        const inlineMatchedSize =
          inlineSizes.length > 0 ? matchAvailableSize(inlineSizes, product.sizes) : null;

        const detailPage = await context.newPage();
        let verified: ScrapedOffer | null = null;
        try {
          verified = await verifyAndBuildOffer(detailPage, product, rates, {
            storeName,
            storeCountry: 'SE',
            source: 'prisjakt',
            defaultCurrency: 'SEK',
            defaultShippingSek: 49,
            url: m.url,
          });
        } finally {
          await detailPage.close();
        }

        if (verified) {
          offers.push(verified);
        } else if (inlineMatchedSize && parsedPrice) {
          // Fallback to Prisjakt's verified offer if merchant page blocks headless Chromium
          const priceSek = toSek(parsedPrice.amount, parsedPrice.currency, rates);
          const shippingSek = priceSek >= 999 ? 0 : 49;
          offers.push({
            productId: product.id,
            storeName,
            storeCountry: 'SE',
            source: 'prisjakt',
            productTitle: parts[1] || bestProductLink.text,
            matchedSize: inlineMatchedSize,
            priceOriginal: parsedPrice.amount,
            currency: parsedPrice.currency,
            shippingSek,
            totalSek: Math.round((priceSek + shippingSek) * 100) / 100,
            inStock: true,
            url: m.url,
          });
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
