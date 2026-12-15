import type {
  AvailabilityState,
  CountryCode,
  CurrencyCode,
  ExtractedVariant,
  ShippingInfo,
} from '../domain/models.js';
import { canonicalizeAttributeKey } from '../domain/normalize.js';
import { extractShippingFromJsonLd, unknownShipping } from './shipping.js';

export interface JsonLdExtractionOutput {
  title?: string;
  brand?: string;
  description?: string;
  productTypeHint?: string;
  identifiers: {
    sku: string[];
    mpn: string[];
    gtin: string[];
  };
  attributes: Record<string, string | undefined>;
  variants: ExtractedVariant[];
  shipping: ShippingInfo;
  foundStructuredData: boolean;
}

export function parseSchemaAvailability(raw: unknown): {
  state: AvailabilityState;
  evidence?: string;
} {
  if (!raw) return { state: 'unknown' };
  const text = String(raw).trim();
  if (!text) return { state: 'unknown' };
  const lower = text.toLowerCase();

  if (
    lower.includes('outofstock') ||
    lower.includes('soldout') ||
    lower.includes('discontinued') ||
    lower.includes('backorder') ||
    lower.includes('preorder') ||
    lower.includes('out_of_stock')
  ) {
    return { state: 'out_of_stock', evidence: text };
  }

  if (
    lower.includes('instock') ||
    lower.includes('onlineonly') ||
    lower.includes('limitedavailability') ||
    lower.includes('in_stock')
  ) {
    return { state: 'in_stock', evidence: text };
  }

  return { state: 'unknown', evidence: text };
}

function parseCurrency(raw: unknown, fallback: CurrencyCode): CurrencyCode {
  const upper = String(raw || '').toUpperCase().trim();
  if (upper === 'SEK' || upper === 'NOK' || upper === 'DKK' || upper === 'EUR') {
    return upper;
  }
  return fallback;
}

function extractOfferPrice(offer: Record<string, unknown>): number | null {
  const candidates = [
    offer.price,
    (offer.priceSpecification as Record<string, unknown> | undefined)?.price,
  ];
  for (const val of candidates) {
    if (val === undefined || val === null || val === '') continue;
    const num = typeof val === 'number' ? val : Number(String(val).replace(',', '.').replace(/\s+/g, ''));
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

function extractBrandName(brandField: unknown): string | undefined {
  if (!brandField) return undefined;
  if (typeof brandField === 'string') return brandField.trim() || undefined;
  if (typeof brandField === 'object') {
    const obj = brandField as Record<string, unknown>;
    if (typeof obj.name === 'string') return obj.name.trim() || undefined;
  }
  return undefined;
}

function extractAdditionalProperties(obj: Record<string, unknown>): Record<string, string> {
  const attrs: Record<string, string> = {};
  const addProps = obj.additionalProperty;
  const list = Array.isArray(addProps) ? addProps : addProps ? [addProps] : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const prop = item as Record<string, unknown>;
    const name = typeof prop.name === 'string' ? prop.name.trim() : '';
    const value = prop.value !== undefined && prop.value !== null ? String(prop.value).trim() : '';
    if (name && value) {
      attrs[canonicalizeAttributeKey(name)] = value;
    }
  }
  return attrs;
}

function extractStringField(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object' && typeof (v as Record<string, unknown>).name === 'string') {
    return String((v as Record<string, unknown>).name).trim() || undefined;
  }
  return undefined;
}

function getTypes(obj: Record<string, unknown>): string[] {
  const raw = obj['@type'];
  if (Array.isArray(raw)) return raw.map((t) => String(t));
  if (typeof raw === 'string') return [raw];
  return [];
}

function extractProductNodeVariants(
  node: Record<string, unknown>,
  defaultCurrency: CurrencyCode,
  destinationCountry: CountryCode,
  inheritedAttrs: Record<string, string | undefined>
): {
  variants: ExtractedVariant[];
  shipping?: ShippingInfo;
  skus: string[];
  mpns: string[];
  gtins: string[];
} {
  const nodeAttrs: Record<string, string | undefined> = {
    ...inheritedAttrs,
    ...extractAdditionalProperties(node),
  };
  const size = extractStringField(node, 'size');
  if (size) nodeAttrs.size = size;
  const color = extractStringField(node, 'color') || extractStringField(node, 'colour');
  if (color) nodeAttrs.colour = color;

  const sku = extractStringField(node, 'sku');
  const mpn = extractStringField(node, 'mpn');
  const gtin =
    extractStringField(node, 'gtin13') ||
    extractStringField(node, 'gtin14') ||
    extractStringField(node, 'gtin12') ||
    extractStringField(node, 'gtin8') ||
    extractStringField(node, 'gtin');

  const skus = sku ? [sku] : [];
  const mpns = mpn ? [mpn] : [];
  const gtins = gtin ? [gtin] : [];

  const nodeTitle = extractStringField(node, 'name');
  const nodeUrl = extractStringField(node, 'url');
  const variants: ExtractedVariant[] = [];
  let shipping: ShippingInfo | undefined;

  const rawOffers = node.offers;
  const offerList: Array<Record<string, unknown>> = [];

  const pushOffers = (entry: unknown) => {
    if (!entry || typeof entry !== 'object') return;
    if (Array.isArray(entry)) {
      for (const item of entry) pushOffers(item);
      return;
    }
    const obj = entry as Record<string, unknown>;
    const types = getTypes(obj);
    if (types.some((t) => t.includes('AggregateOffer')) && obj.offers) {
      pushOffers(obj.offers);
      return;
    }
    offerList.push(obj);
  };
  pushOffers(rawOffers);

  if (offerList.length === 0) {
    // Variant node without offers: preserve attributes & unknown price/availability
    if (size || color || sku || Object.keys(nodeAttrs).length > 0) {
      variants.push({
        sku,
        mpn,
        gtin,
        rawTitle: nodeTitle,
        label: [size, color].filter(Boolean).join(' / ') || nodeTitle,
        url: nodeUrl,
        attributes: nodeAttrs,
        priceOriginal: null,
        currency: null,
        availability: 'unknown',
      });
    }
    return { variants, shipping, skus, mpns, gtins };
  }

  for (const offer of offerList) {
    const offerTypes = getTypes(offer);
    // Do NOT fabricate a single variant price from AggregateOffer lowPrice when individual offers aren't present
    if (offerTypes.some((t) => t.includes('AggregateOffer')) && !offer.price) {
      continue;
    }

    const offerPrice = extractOfferPrice(offer);
    const offerCurrency = offerPrice !== null ? parseCurrency(offer.priceCurrency, defaultCurrency) : null;
    const avail = parseSchemaAvailability(offer.availability);
    const offerShip = extractShippingFromJsonLd(
      offer.shippingDetails,
      offerCurrency || defaultCurrency,
      destinationCountry
    );
    if (offerShip && !shipping) shipping = offerShip;

    const offerSku = extractStringField(offer, 'sku') || sku;
    const offerGtin = extractStringField(offer, 'gtin13') || extractStringField(offer, 'gtin') || gtin;
    const offerUrl = extractStringField(offer, 'url') || nodeUrl;
    const offerName = extractStringField(offer, 'name') || nodeTitle;
    const offerAttrs: Record<string, string | undefined> = {
      ...nodeAttrs,
      ...extractAdditionalProperties(offer),
    };

    const itemOffered = offer.itemOffered as Record<string, unknown> | undefined;
    if (itemOffered && typeof itemOffered === 'object') {
      const itemSize = extractStringField(itemOffered, 'size');
      const itemColor = extractStringField(itemOffered, 'color');
      if (itemSize) offerAttrs.size = itemSize;
      if (itemColor) offerAttrs.colour = itemColor;
      Object.assign(offerAttrs, extractAdditionalProperties(itemOffered));
    }

    if (offerSku && !skus.includes(offerSku)) skus.push(offerSku);
    if (offerGtin && !gtins.includes(offerGtin)) gtins.push(offerGtin);

    variants.push({
      sku: offerSku,
      mpn,
      gtin: offerGtin,
      rawTitle: offerName,
      label:
        [offerAttrs.size, offerAttrs.lens, offerAttrs.colour].filter(Boolean).join(' / ') ||
        offerName,
      url: offerUrl,
      attributes: offerAttrs,
      priceOriginal: offerPrice,
      currency: offerCurrency,
      availability: avail.state,
      availabilityEvidence: avail.evidence,
      shipping: offerShip || undefined,
    });
  }

  return { variants, shipping, skus, mpns, gtins };
}

/**
 * Extracts structured product & per-variant data from JSON-LD `<script type="application/ld+json">`
 * text blocks. Handles ProductGroup + hasVariant as well as Product + Offer[].
 */
export function extractFromJsonLd(
  rawBlocks: string[],
  defaultCurrency: CurrencyCode = 'SEK',
  destinationCountry: CountryCode = 'SE'
): JsonLdExtractionOutput {
  const out: JsonLdExtractionOutput = {
    identifiers: { sku: [], mpn: [], gtin: [] },
    attributes: {},
    variants: [],
    shipping: unknownShipping(),
    foundStructuredData: false,
  };

  const queue: unknown[] = [];
  for (const raw of rawBlocks) {
    try {
      const parsed = JSON.parse(raw);
      queue.push(parsed);
    } catch {
      // ignore invalid JSON-LD block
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
    if (Array.isArray(obj['@graph'])) {
      for (const g of obj['@graph']) queue.push(g);
    }

    const types = getTypes(obj);
    const isProductGroup = types.some((t) => t === 'ProductGroup' || t.endsWith('/ProductGroup'));
    const isProduct = types.some((t) => t === 'Product' || t.endsWith('/Product'));

    if (isProductGroup) {
      out.foundStructuredData = true;
      if (!out.title) out.title = extractStringField(obj, 'name');
      if (!out.brand) out.brand = extractBrandName(obj.brand);
      if (!out.description) out.description = extractStringField(obj, 'description');
      if (!out.productTypeHint) out.productTypeHint = extractStringField(obj, 'category');

      const groupAttrs = extractAdditionalProperties(obj);
      Object.assign(out.attributes, groupAttrs);

      const hasVariant = obj.hasVariant;
      const variantNodes = Array.isArray(hasVariant)
        ? hasVariant
        : hasVariant
          ? [hasVariant]
          : [];
      for (const vn of variantNodes) {
        if (!vn || typeof vn !== 'object') continue;
        const res = extractProductNodeVariants(
          vn as Record<string, unknown>,
          defaultCurrency,
          destinationCountry,
          groupAttrs
        );
        out.variants.push(...res.variants);
        out.identifiers.sku.push(...res.skus);
        out.identifiers.mpn.push(...res.mpns);
        out.identifiers.gtin.push(...res.gtins);
        if (res.shipping && out.shipping.status === 'unknown') {
          out.shipping = res.shipping;
        }
      }
      continue;
    }

    if (isProduct) {
      out.foundStructuredData = true;
      if (!out.title) out.title = extractStringField(obj, 'name');
      if (!out.brand) out.brand = extractBrandName(obj.brand);
      if (!out.description) out.description = extractStringField(obj, 'description');
      if (!out.productTypeHint) out.productTypeHint = extractStringField(obj, 'category');

      const res = extractProductNodeVariants(obj, defaultCurrency, destinationCountry, {});
      out.variants.push(...res.variants);
      out.identifiers.sku.push(...res.skus);
      out.identifiers.mpn.push(...res.mpns);
      out.identifiers.gtin.push(...res.gtins);
      if (res.shipping && out.shipping.status === 'unknown') {
        out.shipping = res.shipping;
      }
      continue;
    }

    // Recurse into wrapper objects (e.g. WebPage.mainEntity)
    if (obj.mainEntity && typeof obj.mainEntity === 'object') {
      queue.push(obj.mainEntity);
    }
  }

  out.identifiers.sku = Array.from(new Set(out.identifiers.sku));
  out.identifiers.mpn = Array.from(new Set(out.identifiers.mpn));
  out.identifiers.gtin = Array.from(new Set(out.identifiers.gtin));

  return out;
}
