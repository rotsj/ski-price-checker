import type {
  AvailabilityState,
  CurrencyCode,
  ExtractedVariant,
} from '../domain/models.js';
import { canonicalizeAttributeKey } from '../domain/normalize.js';

export interface EmbeddedStateExtractionOutput {
  title?: string;
  brand?: string;
  productTypeHint?: string;
  variants: ExtractedVariant[];
  foundState: boolean;
  platform?: 'shopify' | 'woocommerce' | 'next_data' | 'generic_json';
}

function normalizePriceNumber(raw: unknown, isCentsHint = false): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num =
    typeof raw === 'number'
      ? raw
      : Number(String(raw).replace(/\s+/g, '').replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return null;
  if (isCentsHint && Number.isInteger(num) && num >= 10000) {
    // Shopify JSON API represents prices in minor units (e.g. 159900 -> 1599.00 SEK)
    return Math.round((num / 100) * 100) / 100;
  }
  return num;
}

function parseBoolAvailability(val: unknown): AvailabilityState {
  if (val === true || val === 'in_stock' || val === 'InStock' || val === 'available') {
    return 'in_stock';
  }
  if (val === false || val === 'out_of_stock' || val === 'OutOfStock' || val === 'unavailable') {
    return 'out_of_stock';
  }
  if (typeof val === 'number') {
    return val > 0 ? 'in_stock' : 'out_of_stock';
  }
  return 'unknown';
}

/**
 * Parses a Shopify product JSON object (from `/products/<handle>.js` or embedded ProductJson).
 */
export function extractFromShopifyProductJson(
  productObj: Record<string, unknown>,
  defaultCurrency: CurrencyCode = 'SEK',
  baseUrl?: string
): EmbeddedStateExtractionOutput | null {
  const rawVariants = productObj.variants;
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return null;

  const optionNames: string[] = [];
  if (Array.isArray(productObj.options)) {
    for (const opt of productObj.options) {
      if (typeof opt === 'string') {
        optionNames.push(canonicalizeAttributeKey(opt));
      } else if (opt && typeof opt === 'object' && typeof (opt as Record<string, unknown>).name === 'string') {
        optionNames.push(canonicalizeAttributeKey(String((opt as Record<string, unknown>).name)));
      }
    }
  }

  const variants: ExtractedVariant[] = [];
  for (const rv of rawVariants) {
    if (!rv || typeof rv !== 'object') continue;
    const v = rv as Record<string, unknown>;
    const attrs: Record<string, string | undefined> = {};

    const optValues = [v.option1, v.option2, v.option3];
    for (let i = 0; i < optValues.length; i++) {
      const val = optValues[i];
      if (typeof val !== 'string' || !val.trim() || val.toLowerCase() === 'default title') continue;
      const key = optionNames[i] || `option${i + 1}`;
      attrs[key] = val.trim();
    }

    const priceIsCents = typeof v.price === 'number';
    const price = normalizePriceNumber(v.price, priceIsCents);
    const availability = parseBoolAvailability(v.available ?? v.in_stock ?? v.inventory_quantity);

    let variantUrl: string | undefined;
    if (baseUrl && v.id) {
      try {
        const u = new URL(baseUrl);
        u.searchParams.set('variant', String(v.id));
        variantUrl = u.toString();
      } catch {
        // ignore
      }
    }

    variants.push({
      variantId: v.id ? String(v.id) : undefined,
      sku: typeof v.sku === 'string' && v.sku.trim() ? v.sku.trim() : undefined,
      gtin: typeof v.barcode === 'string' && v.barcode.trim() ? v.barcode.trim() : undefined,
      label: typeof v.title === 'string' ? v.title.trim() : undefined,
      rawTitle:
        typeof productObj.title === 'string' && typeof v.title === 'string'
          ? `${productObj.title} ${v.title}`.trim()
          : undefined,
      url: variantUrl,
      attributes: attrs,
      priceOriginal: price,
      currency: price !== null ? defaultCurrency : null,
      availability,
      availabilityEvidence:
        v.available !== undefined ? `shopify.available=${String(v.available)}` : undefined,
    });
  }

  return {
    title: typeof productObj.title === 'string' ? productObj.title.trim() : undefined,
    brand: typeof productObj.vendor === 'string' ? productObj.vendor.trim() : undefined,
    productTypeHint: typeof productObj.type === 'string' ? productObj.type.trim() : undefined,
    variants,
    foundState: variants.length > 0,
    platform: 'shopify',
  };
}

/**
 * Walks generic embedded state JSON (e.g. Next.js `__NEXT_DATA__`, Nuxt, or storefront state)
 * looking for product objects with explicit per-variant price & stock arrays.
 */
function extractFromGenericStateObject(
  root: unknown,
  defaultCurrency: CurrencyCode,
  platform: 'next_data' | 'generic_json'
): EmbeddedStateExtractionOutput | null {
  const queue: unknown[] = [root];
  const visited = new Set<unknown>();
  let steps = 0;

  while (queue.length > 0 && steps < 4000) {
    steps++;
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);

    if (Array.isArray(curr)) {
      for (const item of curr) queue.push(item);
      continue;
    }

    const obj = curr as Record<string, unknown>;
    const variantList = obj.variants || obj.skus || obj.sizeVariants || obj.items;

    if (Array.isArray(variantList) && variantList.length > 0) {
      const sample = variantList[0];
      if (sample && typeof sample === 'object') {
        const sObj = sample as Record<string, unknown>;
        const looksLikeVariant =
          'price' in sObj ||
          'salePrice' in sObj ||
          'currentPrice' in sObj ||
          'inStock' in sObj ||
          'available' in sObj ||
          'isAvailable' in sObj ||
          'size' in sObj;

        if (looksLikeVariant) {
          // If it looks like Shopify product JSON, delegate
          if ('option1' in sObj && Array.isArray(obj.options)) {
            const shopify = extractFromShopifyProductJson(obj, defaultCurrency);
            if (shopify) return shopify;
          }

          const variants: ExtractedVariant[] = [];
          for (const rv of variantList) {
            if (!rv || typeof rv !== 'object') continue;
            const v = rv as Record<string, unknown>;
            const attrs: Record<string, string | undefined> = {};
            for (const key of ['size', 'storlek', 'color', 'colour', 'lens', 'strapColour', 'strapColor']) {
              if (typeof v[key] === 'string' && String(v[key]).trim()) {
                attrs[canonicalizeAttributeKey(key)] = String(v[key]).trim();
              }
            }
            if (v.attributes && typeof v.attributes === 'object') {
              for (const [ak, av] of Object.entries(v.attributes as Record<string, unknown>)) {
                if (typeof av === 'string' && av.trim()) {
                  attrs[canonicalizeAttributeKey(ak)] = av.trim();
                }
              }
            }

            const rawPrice =
              v.salePrice ??
              v.currentPrice ??
              v.price ??
              (v.pricing as Record<string, unknown> | undefined)?.current;
            const price = normalizePriceNumber(
              typeof rawPrice === 'object' && rawPrice !== null
                ? (rawPrice as Record<string, unknown>).amount ?? (rawPrice as Record<string, unknown>).value
                : rawPrice,
              false
            );
            const rawCurr = String(
              v.currency ||
                (typeof rawPrice === 'object' && rawPrice !== null
                  ? (rawPrice as Record<string, unknown>).currency
                  : '') ||
                obj.currency ||
                defaultCurrency
            ).toUpperCase();
            const currency: CurrencyCode =
              rawCurr === 'SEK' || rawCurr === 'NOK' || rawCurr === 'DKK' || rawCurr === 'EUR'
                ? rawCurr
                : defaultCurrency;

            const availability = parseBoolAvailability(
              v.inStock ?? v.available ?? v.isAvailable ?? v.stockStatus ?? v.stock ?? v.quantity
            );

            if (Object.keys(attrs).length === 0 && !v.sku && !v.label && !v.name && price === null) {
              continue;
            }

            variants.push({
              variantId: v.id ? String(v.id) : undefined,
              sku: typeof v.sku === 'string' ? v.sku : undefined,
              gtin: typeof v.gtin === 'string' ? v.gtin : typeof v.ean === 'string' ? v.ean : undefined,
              label:
                typeof v.label === 'string'
                  ? v.label
                  : typeof v.name === 'string'
                    ? v.name
                    : Object.values(attrs).filter(Boolean).join(' / ') || undefined,
              url: typeof v.url === 'string' ? v.url : undefined,
              attributes: attrs,
              priceOriginal: price,
              currency: price !== null ? currency : null,
              availability,
              availabilityEvidence: `embedded_state:${platform}`,
            });
          }

          if (variants.length > 0) {
            return {
              title:
                typeof obj.title === 'string'
                  ? obj.title
                  : typeof obj.name === 'string'
                    ? obj.name
                    : undefined,
              brand:
                typeof obj.brand === 'string'
                  ? obj.brand
                  : typeof (obj.brand as Record<string, unknown> | undefined)?.name === 'string'
                    ? String((obj.brand as Record<string, unknown>).name)
                    : undefined,
              productTypeHint:
                typeof obj.productType === 'string'
                  ? obj.productType
                  : typeof obj.category === 'string'
                    ? obj.category
                    : undefined,
              variants,
              foundState: true,
              platform,
            };
          }
        }
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') queue.push(val);
    }
  }

  return null;
}

/**
 * Extracts structured variant data from raw HTML containing embedded JSON state:
 * - `<script id="__NEXT_DATA__" type="application/json">`
 * - Shopify `<script type="application/json" data-product-json>` or `id="ProductJson..."`
 * - WooCommerce `data-product_variations="[...]"`
 */
export function extractFromEmbeddedHtmlState(
  html: string,
  defaultCurrency: CurrencyCode = 'SEK',
  baseUrl?: string
): EmbeddedStateExtractionOutput {
  // 1. Shopify embedded product JSON
  const shopifyScriptRegex =
    /<script[^>]+(?:data-product-json|id=["'][^"']*product[^"']*json[^"']*["'])[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = shopifyScriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim()) as Record<string, unknown>;
      const target =
        parsed.product && typeof parsed.product === 'object'
          ? (parsed.product as Record<string, unknown>)
          : parsed;
      const res = extractFromShopifyProductJson(target, defaultCurrency, baseUrl);
      if (res && res.variants.length > 0) return res;
    } catch {
      // ignore invalid JSON
    }
  }

  // 2. WooCommerce data-product_variations
  const wooMatch = html.match(/data-product_variations=["']([^"']+)["']/i);
  if (wooMatch) {
    try {
      const decoded = wooMatch[1]
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&#039;/g, "'");
      const list = JSON.parse(decoded) as Array<Record<string, unknown>>;
      if (Array.isArray(list) && list.length > 0) {
        const variants: ExtractedVariant[] = list.map((v) => {
          const attrs: Record<string, string | undefined> = {};
          if (v.attributes && typeof v.attributes === 'object') {
            for (const [k, val] of Object.entries(v.attributes as Record<string, unknown>)) {
              const cleanKey = canonicalizeAttributeKey(k.replace(/^attribute_(?:pa_)?/i, ''));
              if (typeof val === 'string' && val.trim()) {
                attrs[cleanKey] = val.trim();
              }
            }
          }
          const price = normalizePriceNumber(v.display_price ?? v.display_regular_price, false);
          return {
            variantId: v.variation_id ? String(v.variation_id) : undefined,
            sku: typeof v.sku === 'string' && v.sku ? v.sku : undefined,
            label: Object.values(attrs).filter(Boolean).join(' / ') || undefined,
            attributes: attrs,
            priceOriginal: price,
            currency: price !== null ? defaultCurrency : null,
            availability: parseBoolAvailability(v.is_in_stock),
            availabilityEvidence: `woocommerce.is_in_stock=${String(v.is_in_stock)}`,
          };
        });
        return {
          variants,
          foundState: true,
          platform: 'woocommerce',
        };
      }
    } catch {
      // ignore
    }
  }

  // 3. Next.js __NEXT_DATA__
  const nextMatch = html.match(
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (nextMatch) {
    try {
      const parsed = JSON.parse(nextMatch[1].trim());
      const res = extractFromGenericStateObject(parsed, defaultCurrency, 'next_data');
      if (res && res.variants.length > 0) return res;
    } catch {
      // ignore
    }
  }

  return { variants: [], foundState: false };
}
