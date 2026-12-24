import { isRetailerUrl } from '../../../shared/retailer-url.js';
import type { BrowserContext, Page } from 'playwright';
import { assertPageAccessible } from '../access.js';
import { findNordicStoreByHostname } from '../discovery/nordic-stores.js';
import type {
  CountryCode,
  CurrencyCode,
  ExtractedProduct,
  ExtractedVariant,
  ExtractionMechanism,
  SiblingVariantLink,
  ShippingInfo,
} from '../domain/models.js';
import { attributeValuesMatch, canonicalizeAttributeKey } from '../domain/normalize.js';
import { getConstraintValues, type ProductSpecification } from '../domain/spec.js';
import { canonicalizeUrl, inferCountryFromUrl, inferStoreNameFromUrl } from '../resolution/url-normalizer.js';
import { extractFromEmbeddedHtmlState, extractFromShopifyProductJson } from './embedded-state.js';
import {
  buildHtmlSnapshotFromRawHtml,
  extractFromHtmlSnapshot,
  type HtmlPageSnapshot,
} from './html-extractor.js';
import { extractFromJsonLd } from './json-ld.js';
import { probeInteractiveVariants } from './playwright-variants.js';
import { unknownShipping } from './shipping.js';

export interface RetailerAdapterOverride {
  name: string;
  matchesUrl: (url: string) => boolean;
  defaultCurrency?: CurrencyCode;
  defaultCountry?: CountryCode;
  /** Optional storefront JSON endpoint fetcher (e.g. Shopify `/products/<handle>.js`). */
  fetchStorefrontData?: (
    url: string,
    defaultCurrency: CurrencyCode | null
  ) => Promise<{
    title?: string;
    brand?: string;
    productTypeHint?: string;
    variants: ExtractedVariant[];
  } | null>;
}

/**
 * Reusable Shopify storefront adapter: fetches `/products/<handle>.js` when a retailer
 * exposes standard Shopify product JSON (e.g. Skistore.se and other Shopify storefronts).
 */
export const shopifyStorefrontAdapter: RetailerAdapterOverride = {
  name: 'Shopify Storefront API',
  matchesUrl(url: string): boolean {
    try {
      const u = new URL(url);
      return /\/products\/[a-z0-9-]+$/i.test(u.pathname);
    } catch {
      return false;
    }
  },
  async fetchStorefrontData(url, defaultCurrency) {
    try {
      const u = new URL(url);
      const jsUrl = `${u.origin}${u.pathname}.js`;
      const res = await fetch(jsUrl, {
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('json') && !contentType.includes('javascript')) return null;
      const data = (await res.json()) as Record<string, unknown>;
      const extracted = extractFromShopifyProductJson(data, defaultCurrency, url);
      if (!extracted || extracted.variants.length === 0) return null;
      return {
        title: extracted.title,
        brand: extracted.brand,
        productTypeHint: extracted.productTypeHint,
        variants: extracted.variants,
      };
    } catch {
      return null;
    }
  },
};

export const RETAILER_ADAPTERS: RetailerAdapterOverride[] = [shopifyStorefrontAdapter];

export function mergeShipping(primary: ShippingInfo, fallback: ShippingInfo): ShippingInfo {
  if (primary.deliveryEligible === 'no' || fallback.deliveryEligible === 'no') {
    return unknownShipping('no');
  }
  if (primary.status !== 'unknown') return primary;
  if (fallback.status !== 'unknown') return fallback;
  if (primary.deliveryEligible !== 'unknown') return primary;
  return fallback;
}

// Only the final storefront can supply market and currency defaults. A Swedish
// search result can redirect to a different country or international storefront.
function storefront(url: string) {
  const parsed = new URL(url);
  const known = findNordicStoreByHostname(parsed.hostname);
  const config = known?.productLinkPattern.test(parsed.origin + parsed.pathname) ? known : undefined;
  const country = config?.country ?? inferCountryFromUrl(url);
  return {
    name: known?.name,
    country,
    currency: config?.currency ?? (country === 'SE' ? 'SEK' : null),
  } as const;
}

function sameOriginProductUrl(href: string, base: string): string | undefined {
  try {
    const url = new URL(href, base);
    if (url.protocol === 'https:' && url.origin === new URL(base).origin &&
        !url.username && !url.password) return url.href;
  } catch {
    // Ignore malformed variant links.
  }
  return undefined;
}

/**
 * Pure, deterministic multi-mechanism extraction from an HtmlPageSnapshot (or raw HTML).
 * Combines Embedded App State → JSON-LD → HTML DOM in priority order without losing
 * variant-specific prices, availability, or sibling variant links.
 */
export function extractProductFromSnapshot(
  snapshot: HtmlPageSnapshot,
  options: {
    storeName?: string;
    storeCountry?: CountryCode;
    defaultCurrency?: CurrencyCode;
    destinationCountry?: CountryCode;
    adapterData?: {
      title?: string;
      brand?: string;
      productTypeHint?: string;
      variants: ExtractedVariant[];
    } | null;
    probedVariants?: ExtractedVariant[];
  } = {}
): ExtractedProduct {
  const canonical = canonicalizeUrl(snapshot.url);
  const market = storefront(snapshot.url);
  const meaningfulHint =
    options.storeName && !/prisjakt|google shopping|unknown store/i.test(options.storeName)
      ? options.storeName
      : undefined;
  const storeName = market.name || meaningfulHint || inferStoreNameFromUrl(canonical);
  const storeCountry = market.country;
  const defaultCurrency = options.defaultCurrency ?? market.currency;
  const destinationCountry = options.destinationCountry || 'SE';

  const mechanismsUsed: ExtractionMechanism[] = [];

  const embedded = extractFromEmbeddedHtmlState(snapshot.rawHtml, defaultCurrency, canonical);
  const jsonLd = extractFromJsonLd(snapshot.jsonLdBlocks, defaultCurrency, destinationCountry);
  const htmlRes = extractFromHtmlSnapshot(
    snapshot, defaultCurrency, destinationCountry, storeCountry === destinationCountry
  );

  let variants: ExtractedVariant[] = [];

  // Mechanism priority for authoritative per-variant price & stock:
  // 1. Retailer adapter / Storefront API
  // 2. Embedded App State (Shopify / WooCommerce / Next.js)
  // 3. JSON-LD (ProductGroup / Product Offer[])
  // 4. HTML DOM + Playwright interactive probing
  if (options.adapterData?.variants.some((v) => v.currency)) {
    mechanismsUsed.push('retailer_adapter');
    variants = [...options.adapterData.variants];
  } else if (embedded.foundState && (embedded.variants.some((v) => v.currency) || !jsonLd.variants.length)) {
    mechanismsUsed.push('embedded_state');
    variants = [...embedded.variants];
  } else if (jsonLd.foundStructuredData && jsonLd.variants.length > 0) {
    mechanismsUsed.push('json_ld');
    variants = [...jsonLd.variants];

    // If JSON-LD has only a single page-level offer without size/variant attributes,
    // while HTML has explicit priced/interactive variants, merge or supplement carefully:
    const jsonLdHasVariantAttrs = jsonLd.variants.some(
      (v) => Object.keys(v.attributes).length > 0
    );
    if (!jsonLdHasVariantAttrs && htmlRes.variants.length > 1) {
      mechanismsUsed.push('html');
      const onlySingleJsonLd = jsonLd.variants.length === 1 ? jsonLd.variants[0] : null;
      // Preserve HTML variant stock & explicit per-variant prices; only inherit JSON-LD price
      // onto the selected/default variant or when all variants have no individual price & no probing occurred
      variants = htmlRes.variants.map((hv) => {
        if (hv.priceOriginal !== null) return hv;
        if (hv.isDefault && onlySingleJsonLd?.priceOriginal) {
          return {
            ...hv,
            priceOriginal: onlySingleJsonLd.priceOriginal,
            currency: onlySingleJsonLd.currency,
          };
        }
        return hv;
      });
    }
  } else {
    mechanismsUsed.push('html');
    variants = [...htmlRes.variants];
  }

  // Merge Playwright interactively probed variants (highest accuracy for JS-driven price/stock changes!)
  if (options.probedVariants && options.probedVariants.length > 0) {
    mechanismsUsed.push('playwright_interactive');
    for (const pv of options.probedVariants) {
      const idx = variants.findIndex((existing) =>
        Object.entries(pv.attributes).every(
          ([k, v]) => v && existing.attributes[k] && attributeValuesMatch(k, existing.attributes[k]!, v)
        )
      );
      if (idx >= 0) {
        variants[idx] = {
          ...variants[idx],
          priceOriginal: pv.priceOriginal ?? variants[idx].priceOriginal,
          currency: pv.currency ?? variants[idx].currency,
          availability: pv.availability !== 'unknown' ? pv.availability : variants[idx].availability,
          availabilityEvidence: pv.availabilityEvidence || variants[idx].availabilityEvidence,
          url: pv.url || variants[idx].url,
        };
      } else {
        variants.push(pv);
      }
    }
  }

  const shipping = mergeShipping(jsonLd.shipping, htmlRes.shipping);
  // Only keep links to variants on the storefront that supplied the price.
  // Relative links from JSON-LD or embedded state need the original page URL.
  variants = variants.flatMap((variant) => {
    if (!variant.url) return [variant];
    const url = sameOriginProductUrl(variant.url, snapshot.url);
    return url ? [{ ...variant, url }] : [];
  });

  const title =
    options.adapterData?.title ||
    embedded.title ||
    jsonLd.title ||
    htmlRes.title ||
    snapshot.title ||
    '';
  const brand = options.adapterData?.brand || embedded.brand || jsonLd.brand || htmlRes.brand;
  const productTypeHint =
    options.adapterData?.productTypeHint || embedded.productTypeHint || jsonLd.productTypeHint;

  return {
    canonicalUrl: canonical,
    finalUrl: snapshot.url,
    storeName,
    storeCountry,
    title,
    brand,
    description: jsonLd.description,
    breadcrumbs: snapshot.breadcrumbs,
    productTypeHint,
    identifiers: jsonLd.identifiers,
    attributes: jsonLd.attributes,
    variants,
    siblingLinks: htmlRes.siblingLinks.filter((link) => sameOriginProductUrl(link.url, snapshot.url)),
    shipping,
    mechanismsUsed: Array.from(new Set(mechanismsUsed)),
    extractedAt: new Date().toISOString(),
  };
}

/**
 * Pure helper for deterministic tests: extracts an ExtractedProduct directly from raw HTML.
 */
export function extractProductFromHtml(
  url: string,
  rawHtml: string,
  options: {
    storeName?: string;
    storeCountry?: CountryCode;
    defaultCurrency?: CurrencyCode;
    destinationCountry?: CountryCode;
  } = {}
): ExtractedProduct {
  const snapshot = buildHtmlSnapshotFromRawHtml(url, rawHtml);
  return extractProductFromSnapshot(snapshot, options);
}

async function dismissRetailerCookies(page: Page): Promise<void> {
  const selectors = [
    'button:has-text("Acceptera alla")',
    'button:has-text("Acceptera")',
    'button:has-text("Godkänn alla")',
    'button:has-text("Accept all")',
    'button:has-text("Tillåt alla")',
    'button:has-text("Jag förstår")',
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 700 })) {
        await btn.click({ timeout: 900 });
        return;
      }
    } catch {
      // ignore
    }
  }
}

async function capturePlaywrightSnapshot(page: Page): Promise<HtmlPageSnapshot> {
  const rawHtml = await page.content();
  const baseSnapshot = buildHtmlSnapshotFromRawHtml(page.url(), rawHtml);

  // Enrich with live computed DOM info (breadcrumbs, rendered variant controls, live price)
  const domEnrichment = await page.evaluate(() => {
    const h1 = document.querySelector('h1')?.textContent?.trim() || '';
    const breadcrumbs = Array.from(
      document.querySelectorAll('nav[aria-label*="breadcrumb" i] a, [class*="breadcrumb" i] a')
    )
      .map((a) => (a.textContent || '').trim())
      .filter(Boolean);

    const priceSelectors = [
      '[data-testid*="price" i]',
      '[class*="current-price" i]',
      '[class*="product-price" i]',
      '[itemprop="price"]',
      '.price',
    ];
    let displayedPriceText = '';
    for (const sel of priceSelectors) {
      const el = document.querySelector(sel);
      const val = el?.getAttribute('content') || el?.textContent || '';
      if (val.trim() && /\d/.test(val)) {
        displayedPriceText = val.trim();
        break;
      }
    }

    return { h1, breadcrumbs, displayedPriceText };
  });

  return {
    ...baseSnapshot,
    h1: domEnrichment.h1 || baseSnapshot.h1,
    breadcrumbs: domEnrichment.breadcrumbs.length > 0 ? domEnrichment.breadcrumbs : baseSnapshot.breadcrumbs,
    displayedPriceText: domEnrichment.displayedPriceText || baseSnapshot.displayedPriceText,
  };
}

/**
 * Selects sibling variant links that potentially match the target specification's
 * required attributes (e.g. a size-L link found on a size-M product page).
 */
export function selectRelevantSiblingLinks(
  siblingLinks: SiblingVariantLink[],
  spec: ProductSpecification,
  visitedCanonicalUrls: Set<string>,
  maxHops = 3
): SiblingVariantLink[] {
  const relevant: SiblingVariantLink[] = [];
  const requiredEntries = Object.entries(spec.required || {}).map(([k, constraint]) => ({
    key: canonicalizeAttributeKey(k),
    values: getConstraintValues(constraint),
  }));

  for (const link of siblingLinks) {
    if (relevant.length >= maxHops) break;
    const canon = canonicalizeUrl(link.url);
    if (visitedCanonicalUrls.has(canon)) continue;

    const hintKey = link.attributeHint ? canonicalizeAttributeKey(link.attributeHint.key) : undefined;
    const hintVal = link.attributeHint?.value || link.label;

    const matchesAnyRequired = requiredEntries.some((req) => {
      if (hintKey && hintKey !== req.key) return false;
      return req.values.some((exp) => attributeValuesMatch(req.key, hintVal, exp));
    });

    if (matchesAnyRequired) {
      relevant.push(link);
    }
  }

  return relevant;
}

export interface PlaywrightExtractionOptions {
  storeName?: string;
  storeCountry?: CountryCode;
  defaultCurrency?: CurrencyCode;
  timeoutMs?: number;
  maxSiblingHops?: number;
}

/**
 * Extracts a retailer product page using Playwright + Storefront Adapters + JSON-LD +
 * Embedded State + HTML + Interactive Variant Probing, and follows relevant sibling
 * variant URLs (bounded by `maxSiblingHops`) when variants live on separate pages.
 */
export async function extractRetailerProductWithPlaywright(
  context: BrowserContext,
  url: string,
  spec: ProductSpecification,
  options: PlaywrightExtractionOptions = {}
): Promise<ExtractedProduct[]> {
  const results: ExtractedProduct[] = [];
  const visited = new Set<string>();
  const queue: string[] = [url];
  const maxTotalPages = 1 + (options.maxSiblingHops ?? 2);
  const timeoutMs = options.timeoutMs ?? 18000;

  while (queue.length > 0 && results.length < maxTotalPages) {
    const targetUrl = queue.shift()!;
    const initialCanon = canonicalizeUrl(targetUrl);
    if (visited.has(initialCanon)) continue;
    visited.add(initialCanon);

    const page = await context.newPage();
    try {
      const response = await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: timeoutMs,
      });
      await assertPageAccessible(page, response, 'Retailer');

      await dismissRetailerCookies(page);
      await page.waitForTimeout(1000);

      if (!isRetailerUrl(page.url())) throw new Error('Invalid retailer redirect destination');
      const finalCanon = canonicalizeUrl(page.url());
      visited.add(finalCanon);

      const currency = options.defaultCurrency ?? storefront(page.url()).currency;

      // Optional retailer-specific storefront API override (e.g. Shopify .js)
      let adapterData = null;
      for (const adapter of RETAILER_ADAPTERS) {
        if (adapter.matchesUrl(finalCanon) && adapter.fetchStorefrontData) {
          adapterData = await adapter.fetchStorefrontData(finalCanon, currency);
          if (adapterData) break;
        }
      }

      const snapshot = await capturePlaywrightSnapshot(page);
      const preliminary = extractProductFromSnapshot(snapshot, {
        storeName: options.storeName,
        storeCountry: options.storeCountry,
        defaultCurrency: options.defaultCurrency,
        destinationCountry: spec.destinationCountry || 'SE',
        adapterData,
      });

      // Run interactive Playwright probing when static extraction did not yield priced,
      // known-availability variants (e.g., JS-only variant price switching)
      const needsInteractiveProbing =
        !adapterData &&
        preliminary.mechanismsUsed.includes('html') &&
        preliminary.variants.some(
          (v) => v.priceOriginal === null || v.availability === 'unknown'
        );

      let finalProduct = preliminary;
      if (needsInteractiveProbing) {
        const probed = await probeInteractiveVariants(page, spec, currency);
        if (probed.length > 0) {
          finalProduct = extractProductFromSnapshot(snapshot, {
            storeName: options.storeName,
            storeCountry: options.storeCountry,
            defaultCurrency: options.defaultCurrency,
            destinationCountry: spec.destinationCountry || 'SE',
            adapterData,
            probedVariants: probed,
          });
        }
      }

      results.push(finalProduct);

      // Enqueue relevant sibling variant links (e.g. size L link found on size M page)
      const siblingLinks = selectRelevantSiblingLinks(
        finalProduct.siblingLinks,
        spec,
        visited,
        Math.max(0, maxTotalPages - results.length)
      );
      for (const link of siblingLinks) {
        queue.push(link.url);
      }
    } finally {
      await page.close();
    }
  }

  return results;
}
