import { isRetailerUrl } from '../../shared/retailer-url';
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

// Every scraper submission covers the active watchlist. Empty submissions count
// too. A manual dispatch that failed before the scraper ran has no summary.
export const LATEST_RESULTS_RUN = `(
  SELECT MAX(id) FROM scrape_runs
  WHERE run_outcome IS NOT NULL AND summary_text IS NOT NULL
)`;

// The old Prisjakt-only pipeline wrote unverified clickout prices into history.
// Retain the data, but don't use it as a baseline for alerts or price charts.
export const VERIFIED_HISTORY = `NOT EXISTS (
  SELECT 1 FROM offer_evaluations e
  WHERE e.product_id = price_history.product_id AND e.run_id = price_history.run_id
    AND e.offer_key LIKE 'prisjakt::%' AND e.url = price_history.best_url
    AND e.verification_status = 'verified_available'
)`;

function verificationIssue(
  status: VerificationStatus,
  key: string,
  delivery: EvaluatedOfferInput['deliveryEligible'],
  country: string,
  currency: string | null,
  url: string
): string | null {
  if (status !== 'verified_available' && status !== 'stale') return null;
  if (key.startsWith('prisjakt::')) return 'Prisjakt listing only. No retailer verification.';
  if (!isRetailerUrl(url)) return 'Missing direct retailer URL';
  if (delivery === 'no') return 'Does not ship to Sweden';
  if (delivery !== 'yes' && !(country === 'SE' && currency === 'SEK')) {
    return 'Delivery to Sweden unconfirmed';
  }
  return null;
}

export function normalizeEvaluationRow(row: OfferEvaluationRow): OfferEvaluationRow {
  const reason = verificationIssue(row.verification_status, row.offer_key, row.delivery_eligible,
    row.store_country, row.currency, row.url);
  if (!reason) return row;
  return {
    ...row,
    verification_status: 'unverified',
    in_stock: 0,
    availability: 'unknown',
    verified_at: null,
    stale_reason: null,
    reasons_json: JSON.stringify([reason]),
  };
}

function normalizeOffer(offer: EvaluatedOfferInput): EvaluatedOfferInput {
  const reason = verificationIssue(offer.verificationStatus, offer.offerKey, offer.deliveryEligible,
    offer.storeCountry, offer.currency, offer.url);
  if (!reason) return offer;
  return {
    ...offer,
    verificationStatus: 'unverified',
    inStock: false,
    availability: 'unknown',
    verifiedAt: null,
    stale: false,
    staleReason: undefined,
    reasons: [reason],
  };
}

// Return URL seeds only. Every price, variant, stock and shipping fact must
// be collected again before an offer can be considered verified.
export async function recentRetailerUrls(db: D1Database): Promise<Map<number, string[]>> {
  const { results } = await db.prepare(
    `SELECT product_id, url, MAX(verified_at) AS last_verified
     FROM offer_evaluations
     WHERE product_id IN (SELECT id FROM products WHERE active = 1)
       AND verification_status IN ('verified_available', 'verified_unavailable')
       AND datetime(verified_at) >= datetime('now', '-30 days')
       AND delivery_eligible <> 'no' AND offer_key NOT LIKE 'prisjakt::%'
       AND url LIKE 'https://%'
     GROUP BY product_id, canonical_url
     ORDER BY run_id DESC, verification_status = 'verified_available' DESC,
              COALESCE(confirmed_total_sek, price_sek) ASC NULLS LAST, last_verified DESC`
  ).all<{ product_id: number; url: string }>();

  const urls = new Map<number, string[]>();
  for (const { product_id, url } of results) {
    const list = urls.get(product_id) || [];
    if (list.length >= 5 || list.includes(url) || !isRetailerUrl(url)) continue;
    list.push(url);
    urls.set(product_id, list);
  }
  return urls;
}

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
  const normalized = incomingOffers.map(normalizeOffer);
  const incomingKeys = new Set<string>();
  const failedCanonicalUrls = new Set<string>();

  for (const offer of normalized) {
    incomingKeys.add(offer.offerKey);
    if (offer.verificationStatus === 'verification_failed') {
      failedCanonicalUrls.add(offer.canonicalUrl);
    }
  }

  const staleCarryovers: EvaluatedOfferInput[] = [];
  for (const prev of previousVerifiedOffers.map(normalizeOffer)) {
    if (prev.verificationStatus !== 'verified_available' && prev.verificationStatus !== 'stale') {
      continue;
    }

    // A current evaluation, even an unverified one (e.g. delivery denied),
    // supersedes stale data for the exact same variant.
    if (incomingKeys.has(prev.offerKey)) continue;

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
        reasons: [...new Set([...(prev.reasons || []), staleReason])],
      });
      incomingKeys.add(prev.offerKey);
    }
  }

  return sortEvaluatedOffers([...normalized, ...staleCarryovers]);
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
  const normalized = offers.map(normalizeOffer);
  const verifiedAvailable = sortEvaluatedOffers(
    normalized.filter(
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
    unverifiedCount: normalized.filter((o) => o.verificationStatus === 'unverified').length,
    staleCount: normalized.filter((o) => o.verificationStatus === 'stale').length,
    failedCount: offers.filter((o) => o.verificationStatus === 'verification_failed').length,
    unavailableCount: offers.filter((o) => o.verificationStatus === 'verified_unavailable').length,
  };
}
