import type { BrowserContext, Page } from 'playwright';
import { parsePriceText, toSek } from '../currency.js';
import { matchAvailableSize, matchesProductQuery } from '../matcher.js';
import type { ExchangeRates, ScrapedOffer, WatchlistProduct } from '../types.js';

export interface StoreAdapter {
  name: string;
  country: 'SE' | 'NO' | 'DK' | 'EU';
  source: 'prisjakt' | 'google_shopping' | 'direct_store';
  search(
    context: BrowserContext,
    product: WatchlistProduct,
    rates: ExchangeRates
  ): Promise<ScrapedOffer[]>;
}

export interface ProductPageDetails {
  title: string;
  priceAmount: number | null;
  currency: 'SEK' | 'NOK' | 'DKK' | 'EUR';
  inStockSizes: string[];
  shippingText?: string;
}

export async function dismissCookieBanner(page: Page): Promise<void> {
  const selectors = [
    'button:has-text("Acceptera alla")',
    'button:has-text("Godkänn alla")',
    'button:has-text("Accept all")',
    'button:has-text("Tillåt alla")',
    'button:has-text("Jag förstår")',
    '[id*="accept" i]',
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 800 })) {
        await btn.click({ timeout: 1000 });
        return;
      }
    } catch {
      // ignore
    }
  }
}

export async function extractProductPageDetails(
  page: Page,
  defaultCurrency: 'SEK' | 'NOK' | 'DKK' | 'EUR' = 'SEK',
  customSizeSelector?: string
): Promise<ProductPageDetails | null> {
  await dismissCookieBanner(page);

  const raw = await page.evaluate((sizeSel) => {
    const title =
      document.querySelector('h1')?.textContent?.trim() ||
      document.title?.trim() ||
      '';

    // 1. Parse JSON-LD schema.org Product / ProductGroup
    const ldScripts = Array.from(
      document.querySelectorAll('script[type="application/ld+json"]')
    );
    const ldSizes: string[] = [];
    let ldPrice: number | null = null;
    let ldCurrency: string | null = null;

    const queue: unknown[] = [];
    for (const s of ldScripts) {
      try {
        queue.push(JSON.parse(s.textContent || ''));
      } catch {
        // ignore invalid JSON-LD
      }
    }

    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) {
        for (const item of node) queue.push(item);
        continue;
      }
      const obj = node as Record<string, unknown>;
      const type = String(obj['@type'] || '');

      if (type.includes('Offer')) {
        const avail = String(obj.availability || '');
        const inStock =
          !avail ||
          avail.includes('InStock') ||
          avail.includes('OnlineOnly') ||
          avail.includes('LimitedAvailability');
        if (inStock) {
          const p = Number(obj.price ?? (obj.priceSpecification as Record<string, unknown>)?.price);
          if (Number.isFinite(p) && p > 0 && ldPrice === null) {
            ldPrice = p;
            ldCurrency = String(obj.priceCurrency || '');
          }
        }
      }

      if (type.includes('Product') && obj.size) {
        const offers = obj.offers as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
        const offerList = Array.isArray(offers) ? offers : offers ? [offers] : [];
        const anyInStock =
          offerList.length === 0 ||
          offerList.some((o) => {
            const av = String(o.availability || '');
            return !av || av.includes('InStock') || av.includes('OnlineOnly');
          });
        if (anyInStock) {
          ldSizes.push(String(obj.size));
        }
      }

      for (const val of Object.values(obj)) {
        if (val && typeof val === 'object') queue.push(val);
      }
    }

    // 2. DOM price fallback
    const priceSelectors = [
      '[data-testid*="price" i]',
      '[class*="current-price" i]',
      '[class*="product-price" i]',
      '[itemprop="price"]',
      '.price',
    ];
    let domPriceText = '';
    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      if (el?.textContent?.trim()) {
        domPriceText = el.textContent.trim();
        break;
      }
    }

    // 3. DOM in-stock size selectors
    const domSizes: string[] = [];
    const selectorList = [
      sizeSel,
      '[data-testid*="size" i] button:not([disabled])',
      '[class*="size" i] button:not([disabled])',
      '[class*="size" i] label',
      '[class*="size" i] [role="radio"]:not([aria-disabled="true"])',
      '[class*="size" i] li:not([class*="disabled" i]):not([class*="out" i])',
      'select[name*="size" i] option:not([disabled])',
      'select[id*="size" i] option:not([disabled])',
      '[data-size]:not([disabled]):not([aria-disabled="true"])',
    ].filter(Boolean) as string[];

    for (const sel of selectorList) {
      const els = Array.from(document.querySelectorAll(sel));
      for (const el of els) {
        const cls = (el.getAttribute('class') || '').toLowerCase();
        const ariaDisabled = el.getAttribute('aria-disabled') === 'true';
        if (
          ariaDisabled ||
          cls.includes('out-of-stock') ||
          cls.includes('sold-out') ||
          cls.includes('unavailable') ||
          cls.includes('disabled')
        ) {
          continue;
        }
        const txt = (
          el.getAttribute('data-size') ||
          el.textContent ||
          ''
        )
          .replace(/\(slutsåld\)|\(out of stock\)/gi, '')
          .trim();
        if (
          txt &&
          txt.length <= 18 &&
          !/välj|choose|select|storlekstabell|size guide|size chart/i.test(txt)
        ) {
          domSizes.push(txt);
        }
      }
      if (domSizes.length > 0) break;
    }

    return {
      title,
      ldPrice,
      ldCurrency,
      domPriceText,
      sizes: Array.from(new Set([...ldSizes, ...domSizes])),
    };
  }, customSizeSelector ?? null);

  if (!raw.title) return null;

  let priceAmount: number | null = raw.ldPrice;
  let currency: 'SEK' | 'NOK' | 'DKK' | 'EUR' = defaultCurrency;

  if (raw.ldCurrency === 'SEK' || raw.ldCurrency === 'NOK' || raw.ldCurrency === 'DKK' || raw.ldCurrency === 'EUR') {
    currency = raw.ldCurrency;
  }

  if (priceAmount === null && raw.domPriceText) {
    const parsed = parsePriceText(raw.domPriceText, defaultCurrency);
    if (parsed) {
      priceAmount = parsed.amount;
      currency = parsed.currency;
    }
  }

  return {
    title: raw.title,
    priceAmount,
    currency,
    inStockSizes: raw.sizes,
  };
}

export async function verifyAndBuildOffer(
  page: Page,
  product: WatchlistProduct,
  rates: ExchangeRates,
  meta: {
    storeName: string;
    storeCountry: 'SE' | 'NO' | 'DK' | 'EU';
    source: 'prisjakt' | 'google_shopping' | 'direct_store';
    defaultCurrency: 'SEK' | 'NOK' | 'DKK' | 'EUR';
    defaultShippingSek: number;
    url: string;
    sizeSelector?: string;
  }
): Promise<ScrapedOffer | null> {
  try {
    await page.goto(meta.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(1000);
    const details = await extractProductPageDetails(page, meta.defaultCurrency, meta.sizeSelector);
    if (!details || details.priceAmount === null) {
      console.log(`[${meta.storeName}] Skip ${meta.url}: missing title/price`);
      return null;
    }

    if (!matchesProductQuery(details.title, product)) {
      console.log(`[${meta.storeName}] Skip "${details.title}": title mismatch`);
      return null;
    }

    const matchedSize = matchAvailableSize(details.inStockSizes, product.sizes);
    if (!matchedSize) {
      console.log(
        `[${meta.storeName}] Skip "${details.title}": size mismatch (found: ${details.inStockSizes.join(', ') || 'none'})`
      );
      return null;
    }

    const priceSek = toSek(details.priceAmount, details.currency, rates);
    const shippingSek = priceSek >= 999 ? 0 : meta.defaultShippingSek;

    return {
      productId: product.id,
      storeName: meta.storeName,
      storeCountry: meta.storeCountry,
      source: meta.source,
      productTitle: details.title,
      matchedSize,
      priceOriginal: details.priceAmount,
      currency: details.currency,
      shippingSek,
      totalSek: Math.round((priceSek + shippingSek) * 100) / 100,
      inStock: true,
      url: page.url(),
    };
  } catch (err) {
    console.warn(`[${meta.storeName}] Error on ${meta.url}:`, err instanceof Error ? err.message : err);
    return null;
  }
}
