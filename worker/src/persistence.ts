import type {
  EvaluatedOfferInput,
  OfferEvaluationRow,
  OfferInput,
  PipelineRunStatus,
  ProductSummaryItem,
  VerificationStatus,
} from './types';

const STATUS_RANK: Record<VerificationStatus, number> = {
  verified_available: 0,
  stale: 1,
  unverified: 2,
  verified_unavailable: 3,
  verification_failed: 4,
  confirmed_mismatch: 5,
};

export function effectivePriceSek(offer: {
  confirmedTotalSek: number | null;
  priceSek: number | null;
}): number | null {
  if (offer.confirmedTotalSek !== null && Number.isFinite(offer.confirmedTotalSek)) {
    return offer.confirmedTotalSek;
  }
  if (offer.priceSek !== null && Number.isFinite(offer.priceSek)) {
    return offer.priceSek;
  }
  return null;
}

export function sortEvaluatedOffers(offers: EvaluatedOfferInput[]): EvaluatedOfferInput[] {
  return [...offers].sort((a, b) => {
    const statusDiff = STATUS_RANK[a.verificationStatus] - STATUS_RANK[b.verificationStatus];
    if (statusDiff !== 0) return statusDiff;

    const aInelig = a.deliveryEligible === 'no' ? 1 : 0;
    const bInelig = b.deliveryEligible === 'no' ? 1 : 0;
    if (aInelig !== bInelig) return aInelig - bInelig;

    const aCost = effectivePriceSek(a) ?? Number.POSITIVE_INFINITY;
    const bCost = effectivePriceSek(b) ?? Number.POSITIVE_INFINITY;
    if (aCost !== bCost) return aCost - bCost;

    const aShipUnknown = a.shippingStatus === 'unknown' ? 1 : 0;
    const bShipUnknown = b.shippingStatus === 'unknown' ? 1 : 0;
    if (aShipUnknown !== bShipUnknown) return aShipUnknown - bShipUnknown;

    return (b.preferenceScore || 0) - (a.preferenceScore || 0);
  });
}

export function convertLegacyOfferToEvaluated(
  o: OfferInput,
  nowIso: string
): EvaluatedOfferInput {
  return {
    productId: o.productId,
    offerKey: `${o.url}#size=${o.matchedSize}`,
    verificationStatus: o.inStock ? 'verified_available' : 'verified_unavailable',
    storeName: o.storeName,
    storeCountry: o.storeCountry || 'SE',
    source: o.source || 'direct_store',
    productTitle: o.productTitle,
    variantLabel: o.matchedSize ? `size: ${o.matchedSize}` : '',
    matchedAttributes: o.matchedSize ? { size: o.matchedSize } : {},
    matchedSize: o.matchedSize || '',
    priceOriginal: o.priceOriginal,
    currency: o.currency || 'SEK',
    priceSek: Math.max(0, o.totalSek - (o.shippingSek || 0)),
    shippingStatus: o.shippingSek === 0 ? 'free' : 'confirmed',
    shippingSek: o.shippingSek ?? null,
    confirmedTotalSek: o.totalSek,
    deliveryEligible: 'unknown',
    availability: o.inStock ? 'in_stock' : 'out_of_stock',
    inStock: Boolean(o.inStock),
    preferenceScore: 0,
    url: o.url,
    canonicalUrl: o.url,
    provenance: [],
    extractionMechanisms: [],
    reasons: ['Legacy scraper payload'],
    verifiedAt: nowIso,
    checkedAt: nowIso,
  };
}

export function rowToEvaluatedOffer(row: OfferEvaluationRow): EvaluatedOfferInput {
  const safeParse = <T>(raw: string | null, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  return {
    productId: row.product_id,
    offerKey: row.offer_key,
    verificationStatus: row.verification_status,
    storeName: row.store_name,
    storeCountry: row.store_country,
    source: row.source,
    productTitle: row.product_title,
    variantLabel: row.variant_label,
    variantSku: row.variant_sku || undefined,
    matchedAttributes: safeParse<Record<string, string>>(row.matched_attributes_json, {}),
    matchedSize: row.matched_size,
    priceOriginal: row.price_original,
    currency: row.currency,
    priceSek: row.price_sek,
    shippingStatus: row.shipping_status,
    shippingSek: row.shipping_sek,
    confirmedTotalSek: row.confirmed_total_sek,
    deliveryEligible: row.delivery_eligible,
    availability: row.availability,
    inStock: Boolean(row.in_stock),
    preferenceScore: row.preference_score,
    url: row.url,
    canonicalUrl: row.canonical_url,
    provenance: safeParse<unknown[]>(row.provenance_json, []),
    extractionMechanisms: safeParse<string[]>(row.extraction_mechanisms_json, []),
    reasons: safeParse<string[]>(row.reasons_json, []),
    errorMessage: row.error_message || undefined,
    verifiedAt: row.verified_at,
    checkedAt: row.checked_at,
    stale: row.verification_status === 'stale',
    staleReason: row.stale_reason || undefined,
  };
}

/**
 * Merges incoming evaluated offers for a product with previously verified offers:
 * - If a previously verified offer could not be refreshed (because the run failed,
 *   partially failed, or its retailer URL failed verification), preserve its historical
 *   price & verifiedAt timestamp and mark it `stale`.
 * - If the new run freshly verified that offer as `verified_available` or
 *   `verified_unavailable`, the fresh retailer evidence supersedes the old record.
 */
export function mergeWithPreviousVerifiedOffers(
  incomingOffers: EvaluatedOfferInput[],
  previousVerifiedOffers: EvaluatedOfferInput[],
  runStatus: PipelineRunStatus,
  nowIso: string
): EvaluatedOfferInput[] {
  const incomingByKey = new Map<string, EvaluatedOfferInput>();
  const failedCanonicalUrls = new Set<string>();

  for (const offer of incomingOffers) {
    incomingByKey.set(offer.offerKey, offer);
    if (offer.verificationStatus === 'verification_failed') {
      failedCanonicalUrls.add(offer.canonicalUrl);
    }
  }

  const staleCarryovers: EvaluatedOfferInput[] = [];
  for (const prev of previousVerifiedOffers) {
    if (prev.verificationStatus !== 'verified_available' && prev.verificationStatus !== 'stale') {
      continue;
    }

    const refreshed = incomingByKey.get(prev.offerKey);
    if (
      refreshed &&
      (refreshed.verificationStatus === 'verified_available' ||
        refreshed.verificationStatus === 'verified_unavailable' ||
        refreshed.verificationStatus === 'stale')
    ) {
      continue;
    }

    const urlFailed = failedCanonicalUrls.has(prev.canonicalUrl);
    if (runStatus !== 'completed' || urlFailed) {
      const staleReason = urlFailed
        ? 'Retailer refresh failed; preserving last verified offer'
        : runStatus === 'failed'
          ? 'Price check failed across all sources; preserving last verified offer'
          : 'Partial source failure prevented refreshing this offer';

      staleCarryovers.push({
        ...prev,
        verificationStatus: 'stale',
        inStock: false,
        stale: true,
        staleReason,
        checkedAt: nowIso,
        reasons: [...(prev.reasons || []), staleReason],
      });
    }
  }

  return sortEvaluatedOffers([...incomingOffers, ...staleCarryovers]);
}

/**
 * Builds the product summary item used for notifications and run summaries.
 * ONLY `verified_available` offers (with valid price and eligible delivery) can become
 * the reported best offer or trigger deal/target alerts.
 */
export function buildProductSummaryItem(
  product: { name: string; brand: string; target_price_sek: number | null },
  offers: EvaluatedOfferInput[],
  previousBestSek: number | null
): ProductSummaryItem {
  const verifiedAvailable = sortEvaluatedOffers(
    offers.filter(
      (o) =>
        o.verificationStatus === 'verified_available' &&
        o.deliveryEligible !== 'no' &&
        effectivePriceSek(o) !== null &&
        (effectivePriceSek(o) as number) > 0
    )
  );

  const best = verifiedAvailable[0] || null;
  const bestPriceSek = best?.priceSek ?? null;
  const bestTotalSek = best ? effectivePriceSek(best) : null;

  return {
    productName: product.name,
    brand: product.brand,
    bestPriceSek,
    bestTotalSek,
    shippingStatus: best?.shippingStatus ?? 'unknown',
    previousBestSek,
    targetPriceSek: product.target_price_sek,
    bestStore: best?.storeName ?? null,
    matchedSize: best?.matchedSize || null,
    variantLabel: best?.variantLabel || best?.matchedSize || null,
    bestUrl: best?.url ?? null,
    unverifiedCount: offers.filter((o) => o.verificationStatus === 'unverified').length,
    staleCount: offers.filter((o) => o.verificationStatus === 'stale').length,
    failedCount: offers.filter((o) => o.verificationStatus === 'verification_failed').length,
    unavailableCount: offers.filter((o) => o.verificationStatus === 'verified_unavailable').length,
  };
}
