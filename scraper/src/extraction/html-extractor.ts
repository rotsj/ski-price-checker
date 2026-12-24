import { parsePriceText } from '../currency.js';
import type {
  AvailabilityState,
  CountryCode,
  CurrencyCode,
  ExtractedVariant,
  SiblingVariantLink,
  ShippingInfo,
} from '../domain/models.js';
import { canonicalizeAttributeKey } from '../domain/normalize.js';
import { extractShippingFromText } from './shipping.js';

export interface HtmlVariantOptionSnapshot {
  attributeKey: string; // e.g. 'size', 'lens', 'colour'
  value: string;
  disabled: boolean;
  selected: boolean;
  outOfStockText: boolean;
  inStockText: boolean;
  priceText?: string;
  href?: string;
  sku?: string;
}

export interface HtmlPageSnapshot {
  url: string;
  title: string;
  h1: string;
  ogTitle?: string;
  brand?: string;
  breadcrumbs: string[];
  displayedPriceText: string;
  pageAvailabilityText: string;
  addToCartAvailable: boolean | null; // true=enabled CTA, false=disabled/sold-out CTA, null=not found
  shippingText: string;
  variantOptions: HtmlVariantOptionSnapshot[];
  jsonLdBlocks: string[];
  rawHtml: string;
}

export interface HtmlExtractionOutput {
  title: string;
  brand?: string;
  breadcrumbs: string[];
  displayedPrice: { amount: number; currency: CurrencyCode } | null;
  pageAvailability: AvailabilityState;
  variants: ExtractedVariant[];
  siblingLinks: SiblingVariantLink[];
  shipping: ShippingInfo;
  hasInteractiveUnpricedVariants: boolean;
}

const OUT_OF_STOCK_PATTERNS = [
  /sluts[aå]ld/i,
  /slut\s+i\s+lager/i,
  /ej\s+i\s+lager/i,
  /inte\s+i\s+lager/i,
  /tillf[aä]lligt\s+slut/i,
  /out\s+of\s+stock/i,
  /not\s+(?:currently\s+)?(?:available|in\s+stock)/i,
  /sold\s+out/i,
  /unavailable/i,
  /utsolgt/i,
  /ikke\s+p[aå]\s+lager/i,
  /udsolgt/i,
  /bevaka/i,
  /notify\s+me/i,
];

const IN_STOCK_PATTERNS = [
  /\bi\s+lager\b/i,
  /\bfinns\s+i\s+lager\b/i,
  /\bp[aå]\s+lager\b/i,
  /\bin\s+stock\b/i,
  /\bavailable\b/i,
  /\bl[aä]gg\s+i\s+varukorg\b/i,
  /\bk[oö]p\b/i,
  /\badd\s+to\s+cart\b/i,
  /\badd\s+to\s+bag\b/i,
];

export function detectTextAvailability(text: string): AvailabilityState {
  if (!text) return 'unknown';
  if (OUT_OF_STOCK_PATTERNS.some((re) => re.test(text))) {
    return 'out_of_stock';
  }
  if (IN_STOCK_PATTERNS.some((re) => re.test(text))) {
    return 'in_stock';
  }
  return 'unknown';
}

function cleanOptionValue(raw: string): string {
  return raw
    .replace(/\((?:sluts[aå]ld|out\s+of\s+stock|sold\s+out|slut\s+i\s+lager|utsolgt|i\s+lager|in\s+stock)\)/gi, '')
    .replace(/\s*[-–—]\s*(?:sluts[aå]ld|out\s+of\s+stock|sold\s+out|ej\s+i\s+lager).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveRelativeUrl(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

/**
 * Parses a raw HTML string into an HtmlPageSnapshot in pure Node (used for deterministic
 * unit/regression tests and lightweight HTTP extraction without requiring a browser).
 */
export function buildHtmlSnapshotFromRawHtml(url: string, rawHtml: string): HtmlPageSnapshot {
  const decodeEntities = (s: string) =>
    s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const h1Match = rawHtml.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = rawHtml.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i
  );
  const brandMetaMatch = rawHtml.match(
    /<meta[^>]+(?:property|name)=["'](?:product:brand|brand)["'][^>]+content=["']([^"']+)["']/i
  );
  const brandElMatch = rawHtml.match(
    /<(?:a|span|div)[^>]+class=["'][^"']*brand[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|span|div)>/i
  );

  const jsonLdBlocks: string[] = [];
  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = ldRegex.exec(rawHtml)) !== null) {
    if (m[1].trim()) jsonLdBlocks.push(m[1].trim());
  }

  // Price extraction from common attributes/classes
  let displayedPriceText = '';
  const pricePatterns = [
    /<[^>]+(?:data-testid=["'][^"']*price[^"']*["']|itemprop=["']price["']|class=["'][^"']*(?:current-price|product-price|price)[^"']*["'])[^>]*>([\s\S]*?)<\/[^>]+>/i,
  ];
  for (const re of pricePatterns) {
    const pm = rawHtml.match(re);
    if (pm) {
      const txt = decodeEntities(pm[1]);
      if (/\d/.test(txt)) {
        displayedPriceText = txt;
        break;
      }
    }
  }

  // Extract variant buttons/links/options from elements with data-variant-* or size/lens/color selectors
  const variantOptions: HtmlVariantOptionSnapshot[] = [];

  // <select name="...size|lens|color...">
  const selectRegex = /<select([^>]*)>([\s\S]*?)<\/select>/gi;
  while ((m = selectRegex.exec(rawHtml)) !== null) {
    const attrsStr = m[1];
    const inner = m[2];
    const nameMatch = attrsStr.match(/(?:name|id|data-attribute)=["']([^"']+)["']/i);
    const rawKey = nameMatch ? nameMatch[1] : 'size';
    if (!/(size|storlek|strl|lens|lins|color|colour|farg|variant)/i.test(rawKey)) continue;
    const attrKey = canonicalizeAttributeKey(rawKey.replace(/^attribute_/i, ''));

    const optRegex = /<option([^>]*)>([\s\S]*?)<\/option>/gi;
    let om: RegExpExecArray | null;
    while ((om = optRegex.exec(inner)) !== null) {
      const oAttrs = om[1];
      const oText = decodeEntities(om[2]);
      if (!oText || /välj|choose|select/i.test(oText)) continue;
      const disabled =
        /\bdisabled\b/i.test(oAttrs) || /data-available=["']false["']/i.test(oAttrs);
      const selected = /\bselected\b/i.test(oAttrs);
      const priceAttr = oAttrs.match(/data-price=["']([^"']+)["']/i)?.[1];
      const skuAttr = oAttrs.match(/data-sku=["']([^"']+)["']/i)?.[1];
      variantOptions.push({
        attributeKey: attrKey,
        value: oText,
        disabled,
        selected,
        outOfStockText: OUT_OF_STOCK_PATTERNS.some((re) => re.test(oText)),
        inStockText: IN_STOCK_PATTERNS.some((re) => re.test(oText)),
        priceText: priceAttr,
        sku: skuAttr,
      });
    }
  }

  // Buttons / anchors with data-size / data-variant-size / data-lens / data-attribute
  const controlRegex = /<(button|a)([^>]*)>([\s\S]*?)<\/\1>/gi;
  while ((m = controlRegex.exec(rawHtml)) !== null) {
    const tag = m[1].toLowerCase();
    const attrsStr = m[2];
    const text = decodeEntities(m[3]);
    const sizeAttr = attrsStr.match(/data-size=["']([^"']+)["']/i)?.[1];
    const lensAttr = attrsStr.match(/data-lens=["']([^"']+)["']/i)?.[1];
    const colorAttr = attrsStr.match(/data-(?:color|colour)=["']([^"']+)["']/i)?.[1];
    const variantAttrKey = attrsStr.match(/data-variant-attr=["']([^"']+)["']/i)?.[1];
    const variantAttrVal = attrsStr.match(/data-variant-value=["']([^"']+)["']/i)?.[1];
    const isSizeClass = /class=["'][^"']*(?:size-option|variant-option|size-btn|size-link)[^"']*["']/i.test(
      attrsStr
    );

    if (!sizeAttr && !lensAttr && !colorAttr && !variantAttrVal && !isSizeClass) continue;

    const attrKey = canonicalizeAttributeKey(
      variantAttrKey || (lensAttr ? 'lens' : colorAttr ? 'colour' : 'size')
    );
    const value = variantAttrVal || sizeAttr || lensAttr || colorAttr || text;
    if (!value || /storlekstabell|size guide|size chart/i.test(value)) continue;

    const cls = attrsStr.match(/class=["']([^"']+)["']/i)?.[1] || '';
    const disabled =
      /\bdisabled\b/i.test(attrsStr) ||
      /aria-disabled=["']true["']/i.test(attrsStr) ||
      /data-available=["']false["']/i.test(attrsStr) ||
      /(out-of-stock|sold-out|unavailable|disabled)/i.test(cls);
    const selected =
      /aria-(?:checked|selected|pressed)=["']true["']/i.test(attrsStr) ||
      /\b(?:active|selected)\b/i.test(cls);
    const priceAttr = attrsStr.match(/data-price=["']([^"']+)["']/i)?.[1];
    const skuAttr = attrsStr.match(/data-sku=["']([^"']+)["']/i)?.[1];
    const hrefAttr = tag === 'a' ? attrsStr.match(/href=["']([^"']+)["']/i)?.[1] : undefined;

    variantOptions.push({
      attributeKey: attrKey,
      value: text || value,
      disabled,
      selected,
      outOfStockText: OUT_OF_STOCK_PATTERNS.some((re) => re.test(text)),
      inStockText: IN_STOCK_PATTERNS.some((re) => re.test(text)),
      priceText: priceAttr,
      href: hrefAttr,
      sku: skuAttr,
    });
  }

  // Shipping & availability text
  const strippedBody = decodeEntities(
    rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  );

  // Add-to-cart button state
  let addToCartAvailable: boolean | null = null;
  const ctaMatch = rawHtml.match(
    /<button([^>]*)>[^<]*(?:l[aä]gg\s+i\s+varukorg|add\s+to\s+cart|add\s+to\s+bag|k[oö]p\s+nu)[^<]*<\/button>/i
  );
  if (ctaMatch) {
    const ctaAttrs = ctaMatch[1];
    const isDisabled =
      /\bdisabled\b/i.test(ctaAttrs) || /aria-disabled=["']true["']/i.test(ctaAttrs);
    addToCartAvailable = !isDisabled;
  }

  return {
    url,
    title: titleMatch ? decodeEntities(titleMatch[1]) : '',
    h1: h1Match ? decodeEntities(h1Match[1]) : '',
    ogTitle: ogTitleMatch ? decodeEntities(ogTitleMatch[1]) : undefined,
    brand: brandMetaMatch
      ? decodeEntities(brandMetaMatch[1])
      : brandElMatch
        ? decodeEntities(brandElMatch[1])
        : undefined,
    breadcrumbs: [],
    displayedPriceText,
    pageAvailabilityText: strippedBody.slice(0, 4000),
    addToCartAvailable,
    shippingText: strippedBody.slice(0, 6000),
    variantOptions,
    jsonLdBlocks,
    rawHtml,
  };
}

/**
 * Extracts variants, sibling links, availability, and shipping from an HtmlPageSnapshot.
 */
export function extractFromHtmlSnapshot(
  snapshot: HtmlPageSnapshot,
  defaultCurrency: CurrencyCode | null = 'SEK',
  destinationCountry: CountryCode = 'SE',
  domesticStore = true
): HtmlExtractionOutput {
  const title = snapshot.h1 || snapshot.ogTitle || snapshot.title || '';
  const displayedPrice = snapshot.displayedPriceText
    ? parsePriceText(snapshot.displayedPriceText, defaultCurrency)
    : null;

  let pageAvailability: AvailabilityState = 'unknown';
  if (snapshot.addToCartAvailable === false) {
    pageAvailability = 'out_of_stock';
  } else if (snapshot.addToCartAvailable === true) {
    pageAvailability = 'in_stock';
  } else {
    pageAvailability = detectTextAvailability(snapshot.pageAvailabilityText);
  }

  const variants: ExtractedVariant[] = [];
  const siblingLinks: SiblingVariantLink[] = [];
  const seenSiblingUrls = new Set<string>();
  let hasInteractiveUnpricedVariants = false;

  const hasAnySelectedOption = snapshot.variantOptions.some((o) => o.selected);
  const allOptionsHaveExplicitPrices =
    snapshot.variantOptions.length > 0 &&
    snapshot.variantOptions.every((o) => Boolean(o.priceText));

  for (const opt of snapshot.variantOptions) {
    const attrKey = canonicalizeAttributeKey(opt.attributeKey);
    const cleanedValue = cleanOptionValue(opt.value);
    if (!cleanedValue) continue;

    // Sibling variant link (<a href="..."> pointing to a different URL)
    if (opt.href) {
      const resolvedHref = resolveRelativeUrl(opt.href, snapshot.url);
      if (resolvedHref !== snapshot.url && !seenSiblingUrls.has(resolvedHref)) {
        seenSiblingUrls.add(resolvedHref);
        siblingLinks.push({
          url: resolvedHref,
          label: cleanedValue,
          attributeHint: { key: attrKey, value: cleanedValue },
        });
      }
    }

    // Strict availability: NEVER turn "(slutsåld)" or disabled option into in_stock!
    let availability: AvailabilityState;
    let evidence = 'html_option';
    if (opt.disabled || opt.outOfStockText) {
      availability = 'out_of_stock';
      evidence = opt.disabled ? 'html_option:disabled' : 'html_option:out_of_stock_text';
    } else if (opt.inStockText) {
      availability = 'in_stock';
      evidence = 'html_option:in_stock_text';
    } else if (opt.selected && pageAvailability !== 'unknown') {
      availability = pageAvailability;
      evidence = `html_selected_option:${pageAvailability}`;
    } else if (!opt.href && pageAvailability === 'in_stock') {
      // Enabled option on an in-stock page (no disabled/OOS indicator)
      availability = 'in_stock';
      evidence = 'html_option:enabled_on_instock_page';
    } else {
      availability = 'unknown';
      evidence = 'html_option:unknown';
    }

    const optParsedPrice = opt.priceText ? parsePriceText(opt.priceText, defaultCurrency) : null;
    let priceOriginal: number | null = optParsedPrice?.amount ?? null;
    let currency: CurrencyCode | null = optParsedPrice?.currency ?? null;

    if (priceOriginal === null && displayedPrice) {
      if (opt.selected || (!hasAnySelectedOption && !opt.href && snapshot.variantOptions.length === 1)) {
        priceOriginal = displayedPrice.amount;
        currency = displayedPrice.currency;
      } else if (!allOptionsHaveExplicitPrices && !opt.href) {
        // Non-selected button without explicit price: flag for interactive Playwright check
        // so we don't mistakenly assume default variant's price applies to every variant!
        hasInteractiveUnpricedVariants = true;
      }
    }

    variants.push({
      sku: opt.sku,
      label: cleanedValue,
      url: opt.href ? resolveRelativeUrl(opt.href, snapshot.url) : snapshot.url,
      attributes: { [attrKey]: cleanedValue },
      priceOriginal,
      currency,
      availability,
      availabilityEvidence: evidence,
      isDefault: opt.selected,
    });
  }

  // If no variant options exist on the page, emit a single page-level variant
  if (variants.length === 0 && (title || displayedPrice)) {
    variants.push({
      label: title,
      rawTitle: title,
      url: snapshot.url,
      attributes: {},
      priceOriginal: displayedPrice?.amount ?? null,
      currency: displayedPrice?.currency ?? null,
      availability: pageAvailability,
      availabilityEvidence: `html_page:${pageAvailability}`,
      isDefault: true,
    });
  }

  const shipping = extractShippingFromText(
    snapshot.shippingText,
    displayedPrice?.currency || defaultCurrency,
    destinationCountry,
    displayedPrice?.amount ?? null,
    domesticStore
  );

  return {
    title,
    brand: snapshot.brand,
    breadcrumbs: snapshot.breadcrumbs,
    displayedPrice,
    pageAvailability,
    variants,
    siblingLinks,
    shipping,
    hasInteractiveUnpricedVariants,
  };
}
