import { toSek } from '../currency.js';
import type {
  CurrencyCode,
  DiscoveryProvenance,
  EvaluatedOffer,
  ExchangeRates,
  ShippingInfo,
  VerificationStatus,
} from './models.js';
import { canonicalizeAttributeKey, normalizeAttributeValue } from './normalize.js';

export function buildVariantIdentityKey(
  canonicalUrl: string,
  matchedAttributes: Record<string, string>,
  variantSku?: string,
  variantLabel?: string
): string {
  if (variantSku && variantSku.trim()) {
    return `${canonicalUrl}#sku:${variantSku.trim().toLowerCase()}`;
  }
  const attrParts = Object.entries(matchedAttributes)
    .map(([k, v]) => [canonicalizeAttributeKey(k), normalizeAttributeValue(k, v)] as const)
    .filter(([, v]) => Boolean(v))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`);

  if (attrParts.length > 0) {
    return `${canonicalUrl}#attrs:${attrParts.join('&')}`;
  }
  if (variantLabel && variantLabel.trim()) {
    return `${canonicalUrl}#label:${variantLabel.trim().toLowerCase()}`;
  }
  return canonicalUrl;
}

export function computeShippingPricing(
  shipping: ShippingInfo,
  rates: ExchangeRates
): {
  shippingStatus: ShippingInfo['status'];
  shippingSek: number | null;
  deliveryEligible: ShippingInfo['deliveryEligible'];
} {
  if (shipping.status === 'free') {
    return {
      shippingStatus: 'free',
      shippingSek: 0,
      deliveryEligible: shipping.deliveryEligible,
    };
  }
  if (shipping.status === 'confirmed') {
    if (shipping.amountSek !== null && Number.isFinite(shipping.amountSek) && shipping.amountSek >= 0) {
      return {
        shippingStatus: 'confirmed',
        shippingSek: Math.round(shipping.amountSek * 100) / 100,
        deliveryEligible: shipping.deliveryEligible,
      };
    }
    if (
      shipping.amountOriginal !== null &&
      Number.isFinite(shipping.amountOriginal) &&
      shipping.amountOriginal >= 0 &&
      shipping.currency
    ) {
      return {
        shippingStatus: 'confirmed',
        shippingSek: toSek(shipping.amountOriginal, shipping.currency, rates),
        deliveryEligible: shipping.deliveryEligible,
      };
    }
  }
  // Never represent unknown shipping as 0
  return {
    shippingStatus: 'unknown',
    shippingSek: null,
    deliveryEligible: shipping.deliveryEligible,
  };
}

export function computeOfferPricing(
  priceOriginal: number | null,
  currency: CurrencyCode | null,
  shipping: ShippingInfo,
  rates: ExchangeRates
): {
  priceSek: number | null;
  shippingStatus: ShippingInfo['status'];
  shippingSek: number | null;
  confirmedTotalSek: number | null;
  deliveryEligible: ShippingInfo['deliveryEligible'];
} {
  const priceSek =
    priceOriginal !== null && Number.isFinite(priceOriginal) && priceOriginal > 0 && currency
      ? toSek(priceOriginal, currency, rates)
      : null;

  const ship = computeShippingPricing(shipping, rates);

  const confirmedTotalSek =
    priceSek !== null && ship.shippingSek !== null
      ? Math.round((priceSek + ship.shippingSek) * 100) / 100
      : null;

  return {
    priceSek,
    shippingStatus: ship.shippingStatus,
    shippingSek: ship.shippingSek,
    confirmedTotalSek,
    deliveryEligible: ship.deliveryEligible,
  };
}

const STATUS_PRIORITY: Record<VerificationStatus, number> = {
  verified_available: 0,
  stale: 1,
  unverified: 2,
  verified_unavailable: 3,
  verification_failed: 4,
  confirmed_mismatch: 5,
};

function mergeProvenance(
  a: DiscoveryProvenance[],
  b: DiscoveryProvenance[]
): DiscoveryProvenance[] {
  const seen = new Set<string>();
  const merged: DiscoveryProvenance[] = [];
  for (const item of [...a, ...b]) {
    const key = [
      item.source,
      item.sourceName,
      item.query,
      item.listingUrl || '',
      item.prisjaktProductId || '',
      item.aggregatorTitle || '',
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

/**
 * Deduplicates offers resolving to the same (productId, offerKey), preserving
 * the higher-confidence record and merging discovery provenance across all paths.
 */
export function deduplicateOffers(offers: EvaluatedOffer[]): EvaluatedOffer[] {
  const byKey = new Map<string, EvaluatedOffer>();

  for (const offer of offers) {
    const mapKey = `${offer.productId}::${offer.offerKey}`;
    const existing = byKey.get(mapKey);
    if (!existing) {
      byKey.set(mapKey, { ...offer, provenance: [...offer.provenance] });
      continue;
    }

    const mergedProvenance = mergeProvenance(existing.provenance, offer.provenance);
    const mergedMechanisms = Array.from(
      new Set([...existing.extractionMechanisms, ...offer.extractionMechanisms])
    );

    const existingPriority = STATUS_PRIORITY[existing.verificationStatus];
    const incomingPriority = STATUS_PRIORITY[offer.verificationStatus];

    // Prefer higher-confidence verification status; on tie prefer confirmed shipping, then lower price
    let winner = existing;
    if (incomingPriority < existingPriority) {
      winner = offer;
    } else if (incomingPriority === existingPriority) {
      const existingHasTotal = existing.confirmedTotalSek !== null;
      const incomingHasTotal = offer.confirmedTotalSek !== null;
      if (incomingHasTotal && !existingHasTotal) {
        winner = offer;
      } else {
        const existingCost = existing.confirmedTotalSek ?? existing.priceSek ?? Infinity;
        const incomingCost = offer.confirmedTotalSek ?? offer.priceSek ?? Infinity;
        if (incomingCost < existingCost) {
          winner = offer;
        }
      }
    }

    byKey.set(mapKey, {
      ...winner,
      provenance: mergedProvenance,
      extractionMechanisms: mergedMechanisms,
    });
  }

  return Array.from(byKey.values());
}

/**
 * Ranks offers strictly:
 * 1. Verification status tier: verified_available ALWAYS outranks stale/unverified/unavailable/failed.
 * 2. Within verified_available: delivery-eligible ahead of ineligible, then effective price
 *    (confirmedTotalSek ?? priceSek) ascending, then confirmed shipping before unknown shipping,
 *    then higher preferenceScore.
 */
export function rankOffers(offers: EvaluatedOffer[]): EvaluatedOffer[] {
  return [...offers].sort((a, b) => {
    const statusDiff = STATUS_PRIORITY[a.verificationStatus] - STATUS_PRIORITY[b.verificationStatus];
    if (statusDiff !== 0) return statusDiff;

    // Delivery ineligible sinks below eligible/unknown
    const aIneligible = a.deliveryEligible === 'no' ? 1 : 0;
    const bIneligible = b.deliveryEligible === 'no' ? 1 : 0;
    if (aIneligible !== bIneligible) return aIneligible - bIneligible;

    const aCost = a.confirmedTotalSek ?? a.priceSek ?? Number.POSITIVE_INFINITY;
    const bCost = b.confirmedTotalSek ?? b.priceSek ?? Number.POSITIVE_INFINITY;
    if (aCost !== bCost) return aCost - bCost;

    // Tie-break: confirmed/free shipping ahead of unknown shipping
    const aShipKnown = a.shippingStatus === 'unknown' ? 1 : 0;
    const bShipKnown = b.shippingStatus === 'unknown' ? 1 : 0;
    if (aShipKnown !== bShipKnown) return aShipKnown - bShipKnown;

    // Tie-break: preferred attribute score descending
    if (a.preferenceScore !== b.preferenceScore) {
      return b.preferenceScore - a.preferenceScore;
    }

    return a.storeName.localeCompare(b.storeName);
  });
}
