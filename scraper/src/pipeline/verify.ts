import { evaluateProductAndVariantMatch } from '../domain/matcher.js';
import type {
  CandidateRejectionRecord,
  DiscoveryCandidate,
  EvaluatedOffer,
  ExchangeRates,
  ExtractedProduct,
  ExtractedVariant,
  VerificationStatus,
} from '../domain/models.js';
import { buildVariantIdentityKey, computeOfferPricing } from '../domain/ranking.js';
import type { ProductSpecification } from '../domain/spec.js';
import { canonicalizeUrl } from '../resolution/url-normalizer.js';

export interface ProductVerificationResult {
  offers: EvaluatedOffer[];
  rejections: CandidateRejectionRecord[];
  variantsEvaluated: number;
  counts: {
    verifiedAvailable: number;
    verifiedUnavailable: number;
    unverified: number;
    confirmedMismatch: number;
  };
}

function buildMatchedAttributesMap(
  variant: ExtractedVariant,
  matchedRequired: Array<{ key: string; matchedValue?: string }>
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(variant.attributes || {})) {
    if (v && v.trim()) map[k] = v.trim();
  }
  for (const req of matchedRequired) {
    if (req.matchedValue) {
      map[req.key] = req.matchedValue;
    }
  }
  return map;
}

function formatVariantLabel(
  variant: ExtractedVariant,
  matchedAttributes: Record<string, string>
): string {
  const parts = Object.entries(matchedAttributes)
    .map(([k, v]) => `${k}: ${v}`)
    .filter(Boolean);
  if (parts.length > 0) return parts.join(' / ');
  return variant.label || variant.sku || 'Default';
}

/**
 * Evaluates every extracted variant on a retailer product page independently against the
 * specification and classifies each into an explicit VerificationStatus.
 *
 * Guarantees:
 * - Never infers availability from aggregator metadata.
 * - Never fabricates price or shipping (unknown shipping -> null, confirmedTotalSek -> null).
 * - Missing mandatory attributes -> `unverified`, never `verified_available`.
 * - Confirmed mandatory mismatch or wrong product type -> `confirmed_mismatch` (rejected).
 */
export function verifyExtractedProduct(
  candidate: DiscoveryCandidate,
  extracted: ExtractedProduct,
  spec: ProductSpecification,
  rates: ExchangeRates,
  nowIso: string = new Date().toISOString()
): ProductVerificationResult {
  const offers: EvaluatedOffer[] = [];
  const rejections: CandidateRejectionRecord[] = [];
  const counts = {
    verifiedAvailable: 0,
    verifiedUnavailable: 0,
    unverified: 0,
    confirmedMismatch: 0,
  };

  const primarySource = candidate.provenance[0]?.source || 'direct_store';
  const primarySourceName = candidate.provenance[0]?.sourceName || extracted.storeName;

  if (extracted.variants.length === 0) {
    counts.unverified++;
    offers.push({
      productId: candidate.productId,
      offerKey: buildVariantIdentityKey(extracted.canonicalUrl, {}, undefined, 'no-variants'),
      verificationStatus: 'unverified',
      storeName: extracted.storeName,
      storeCountry: extracted.storeCountry,
      source: primarySource,
      productTitle: extracted.title || candidate.titleHint,
      variantLabel: 'Unverified (no variant details extracted)',
      matchedAttributes: {},
      matchedSize: '',
      priceOriginal: null,
      currency: null,
      priceSek: null,
      shippingStatus: 'unknown',
      shippingSek: null,
      confirmedTotalSek: null,
      deliveryEligible: extracted.shipping.deliveryEligible,
      availability: 'unknown',
      inStock: false,
      preferenceScore: 0,
      url: extracted.finalUrl,
      canonicalUrl: extracted.canonicalUrl,
      provenance: [...candidate.provenance],
      extractionMechanisms: [...extracted.mechanismsUsed],
      reasons: ['No variant price or availability could be extracted from retailer page'],
      verifiedAt: null,
      checkedAt: nowIso,
    });
    return { offers, rejections, variantsEvaluated: 0, counts };
  }

  let anyNonMismatchOnPage = false;
  const mismatchReasons: string[] = [];

  for (const variant of extracted.variants) {
    const match = evaluateProductAndVariantMatch(extracted, variant, spec);

    if (match.overallStatus === 'confirmed_mismatch') {
      counts.confirmedMismatch++;
      if (match.rejectionReasons.length > 0) {
        mismatchReasons.push(match.rejectionReasons.join('; '));
      }
      continue;
    }

    anyNonMismatchOnPage = true;

    const variantShipping = extracted.shipping.deliveryEligible === 'no'
      ? extracted.shipping
      : variant.shipping ?? extracted.shipping;
    const pricing = computeOfferPricing(
      variant.priceOriginal,
      variant.currency,
      variantShipping,
      rates
    );

    const matchedAttributes = buildMatchedAttributesMap(variant, match.requiredAttributes);
    const variantLabel = formatVariantLabel(variant, matchedAttributes);
    const variantUrl = variant.url || extracted.finalUrl;
    const variantCanonical = canonicalizeUrl(variantUrl);
    const offerKey = buildVariantIdentityKey(
      variantCanonical,
      matchedAttributes,
      variant.sku,
      variantLabel
    );

    let verificationStatus: VerificationStatus;
    const reasons: string[] = [];
    const destination = spec.destinationCountry ?? 'SE';
    const domestic = extracted.storeCountry === destination &&
      (destination !== 'SE' || variant.currency === 'SEK');

    if (match.overallStatus === 'unknown') {
      verificationStatus = 'unverified';
      reasons.push(...match.unknownReasons);
      counts.unverified++;
    } else if (variant.availability === 'out_of_stock') {
      verificationStatus = 'verified_unavailable';
      reasons.push(
        variant.availabilityEvidence
          ? `Retailer reports unavailable (${variant.availabilityEvidence})`
          : 'Retailer reports variant unavailable'
      );
      counts.verifiedUnavailable++;
    } else if (pricing.deliveryEligible === 'no' || (!domestic && pricing.deliveryEligible !== 'yes')) {
      verificationStatus = 'unverified';
      reasons.push(pricing.deliveryEligible === 'no'
        ? 'Retailer excludes delivery to ' + destination
        : 'No confirmation of delivery to ' + destination);
      counts.unverified++;
    } else if (variant.availability === 'in_stock' && pricing.priceSek !== null) {
      verificationStatus = 'verified_available';
      reasons.push(
        variant.availabilityEvidence
          ? `Retailer verified in stock (${variant.availabilityEvidence})`
          : 'Retailer verified in stock'
      );
      counts.verifiedAvailable++;
    } else {
      verificationStatus = 'unverified';
      if (variant.availability === 'unknown') {
        reasons.push('Retailer availability could not be verified');
      }
      if (pricing.priceSek === null) {
        reasons.push('Variant-specific price could not be verified');
      }
      counts.unverified++;
    }

    offers.push({
      productId: candidate.productId,
      offerKey,
      verificationStatus,
      storeName: extracted.storeName,
      storeCountry: extracted.storeCountry,
      source: primarySource,
      productTitle: extracted.title || candidate.titleHint,
      variantLabel,
      variantSku: variant.sku,
      matchedAttributes,
      matchedSize: matchedAttributes.size || '',
      priceOriginal: variant.priceOriginal,
      currency: variant.currency,
      priceSek: pricing.priceSek,
      shippingStatus: pricing.shippingStatus,
      shippingSek: pricing.shippingSek,
      confirmedTotalSek: pricing.confirmedTotalSek,
      deliveryEligible: pricing.deliveryEligible,
      availability: variant.availability,
      inStock: verificationStatus === 'verified_available',
      preferenceScore: match.preferenceScore,
      url: variantUrl,
      canonicalUrl: variantCanonical,
      provenance: [...candidate.provenance],
      extractionMechanisms: [...extracted.mechanismsUsed],
      reasons,
      verifiedAt:
        verificationStatus === 'verified_available' || verificationStatus === 'verified_unavailable'
          ? nowIso
          : null,
      checkedAt: nowIso,
    });
  }

  if (!anyNonMismatchOnPage) {
    rejections.push({
      url: extracted.finalUrl,
      title: extracted.title || candidate.titleHint,
      source: primarySourceName,
      stage: 'matching',
      reason: mismatchReasons[0] || 'No variant matched product specification',
    });
  }

  return {
    offers,
    rejections,
    variantsEvaluated: extracted.variants.length,
    counts,
  };
}

/**
 * Builds an explicit `verification_failed` offer record when retailer extraction fails.
 * Never fabricates price or availability and never converts scraping failure into unavailability.
 */
export function buildVerificationFailedOffer(
  candidate: DiscoveryCandidate,
  errorMessage: string,
  nowIso: string = new Date().toISOString()
): EvaluatedOffer {
  const canonical = candidate.canonicalUrl || canonicalizeUrl(candidate.resolvedUrl || candidate.rawUrl);
  const primarySource = candidate.provenance[0]?.source || 'direct_store';

  return {
    productId: candidate.productId,
    offerKey: `${canonical}#verification_failed`,
    verificationStatus: 'verification_failed',
    storeName: candidate.storeNameHint || 'Unknown Store',
    storeCountry: candidate.storeCountryHint || 'SE',
    source: primarySource,
    productTitle: candidate.titleHint,
    variantLabel: 'Verification failed',
    matchedAttributes: {},
    matchedSize: '',
    priceOriginal: null,
    currency: null,
    priceSek: null,
    shippingStatus: 'unknown',
    shippingSek: null,
    confirmedTotalSek: null,
    deliveryEligible: 'unknown',
    availability: 'unknown',
    inStock: false,
    preferenceScore: 0,
    url: candidate.resolvedUrl || candidate.rawUrl,
    canonicalUrl: canonical,
    provenance: [...candidate.provenance],
    extractionMechanisms: [],
    reasons: [`Retailer verification failed: ${errorMessage}`],
    errorMessage,
    verifiedAt: null,
    checkedAt: nowIso,
  };
}

/**
 * Preserves previously verified offers as `stale` when a subsequent run cannot refresh them
 * (e.g. retailer verification failed or discovery failed), without overwriting historical
 * evidence or falsely reporting unavailability.
 *
 * If the current run explicitly verified the same offer as `verified_available` or
 * `verified_unavailable`, the fresh retailer evidence takes precedence.
 */
export function applyStalenessPolicy(
  previousVerifiedOffers: EvaluatedOffer[],
  currentRunOffers: EvaluatedOffer[],
  runStatus: 'completed' | 'partial_failure' | 'failed',
  nowIso: string = new Date().toISOString()
): EvaluatedOffer[] {
  const currentByKey = new Map<string, EvaluatedOffer>();
  const failedUrls = new Set<string>();

  for (const offer of currentRunOffers) {
    currentByKey.set(`${offer.productId}::${offer.offerKey}`, offer);
    if (offer.verificationStatus === 'verification_failed') {
      failedUrls.add(`${offer.productId}::${offer.canonicalUrl}`);
    }
  }

  const preservedStale: EvaluatedOffer[] = [];
  for (const prev of previousVerifiedOffers) {
    if (prev.verificationStatus !== 'verified_available' && prev.verificationStatus !== 'stale') {
      continue;
    }

    const key = `${prev.productId}::${prev.offerKey}`;
    const refreshed = currentByKey.get(key);

    // If freshly verified (available or unavailable), fresh evidence supersedes
    if (
      refreshed &&
      (refreshed.verificationStatus === 'verified_available' ||
        refreshed.verificationStatus === 'verified_unavailable')
    ) {
      continue;
    }

    const urlFailed = failedUrls.has(`${prev.productId}::${prev.canonicalUrl}`);
    const shouldPreserveAsStale = runStatus !== 'completed' || urlFailed;

    if (shouldPreserveAsStale) {
      const staleReason = urlFailed
        ? 'Retailer refresh failed; preserving last verified offer'
        : runStatus === 'failed'
          ? 'Run failed across all discovery sources; preserving last verified offer'
          : 'Run partially failed and could not refresh this offer';

      preservedStale.push({
        ...prev,
        verificationStatus: 'stale',
        inStock: false, // Stale offers are not currently verified available
        stale: true,
        staleReason,
        checkedAt: nowIso,
        reasons: [...(prev.reasons || []), staleReason],
      });
    }
  }

  return [...currentRunOffers, ...preservedStale];
}
