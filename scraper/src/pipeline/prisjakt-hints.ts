import { toSek } from '../currency.js';
import { buildPrisjaktSearchUrl } from '../discovery/prisjakt-parser.js';
import type { CandidateRejectionRecord, CurrencyCode, DiscoveryCandidate, EvaluatedOffer, ExchangeRates } from '../domain/models.js';
import {
  containsPhraseTokens,
  inferProductType,
  normalizeProductType,
} from '../domain/normalize.js';
import { deduplicateOffers, rankOffers } from '../domain/ranking.js';
import type { ProductSpecification } from '../domain/spec.js';

function isExcludedBySpec(title: string, spec: ProductSpecification): string | null {
  const excludedTypes = (spec.excluded?.productTypes || [])
    .map(normalizeProductType)
    .filter(Boolean) as string[];
  const inferred = inferProductType([title]);
  if (inferred.productType && excludedTypes.includes(inferred.productType)) {
    return `Excluded product type (${inferred.productType})`;
  }
  // Even without explicit excluded.productTypes, filter out spare lenses/parts for complete products
  if (inferred.isAccessoryOrPart) {
    const modelIsPart = inferProductType([spec.model, spec.productFamily]).isAccessoryOrPart;
    if (!modelIsPart) {
      return `Excluded accessory/replacement part (${inferred.productType})`;
    }
  }
  for (const kw of spec.excluded?.keywords || []) {
    if (!kw.trim()) continue;
    if (containsPhraseTokens(title, kw)) {
      return `Excluded keyword "${kw}"`;
    }
  }
  return null;
}

/** Preserve prices for human follow-up without following clickouts or claiming verification. */
export function buildOffersFromPrisjaktCandidates(
  candidates: DiscoveryCandidate[],
  spec: ProductSpecification,
  rates: ExchangeRates,
  nowIso: string = new Date().toISOString()
): {
  offers: EvaluatedOffer[];
  rejections: CandidateRejectionRecord[];
} {
  const offers: EvaluatedOffer[] = [];
  const rejections: CandidateRejectionRecord[] = [];

  for (const c of candidates) {
    const title = c.titleHint || '';
    const storeName = c.storeNameHint || 'Prisjakt Merchant';

    if (c.aggregatorInStockHint === false) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'verification',
        reason: 'Marked out of stock on Prisjakt',
      });
      continue;
    }

    const excludedReason = isExcludedBySpec(title, spec);
    if (excludedReason) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'matching',
        reason: excludedReason,
      });
      continue;
    }

    const priceOriginal = c.aggregatorPrice ?? null;
    const currency: CurrencyCode = c.aggregatorCurrency || 'SEK';
    if (priceOriginal === null || !Number.isFinite(priceOriginal) || priceOriginal <= 0) {
      rejections.push({
        url: c.rawUrl,
        title,
        source: storeName,
        stage: 'verification',
        reason: 'Missing price on Prisjakt listing',
      });
      continue;
    }

    const priceSek = toSek(priceOriginal, currency, rates);
    const listing = c.provenance.find((p) => p.source === 'prisjakt');
    const url = listing?.prisjaktProductId && /^\d+$/.test(listing.prisjaktProductId)
      ? `https://www.prisjakt.nu/produkt.php?p=${listing.prisjaktProductId}`
      : buildPrisjaktSearchUrl(listing?.query || `${spec.brand} ${spec.model}`);
    const offerKey = `hint::${url}::${storeName.toLowerCase().trim()}::${priceSek}`;
    offers.push({
      productId: c.productId,
      offerKey,
      verificationStatus: 'unverified',
      storeName,
      storeCountry: c.storeCountryHint || 'SE',
      source: 'prisjakt',
      productTitle: title,
      variantLabel: title,
      matchedAttributes: {},
      matchedSize: '',
      priceOriginal,
      currency,
      priceSek,
      shippingStatus: 'unknown',
      shippingSek: null,
      confirmedTotalSek: null,
      deliveryEligible: 'unknown',
      availability: 'unknown',
      inStock: false,
      preferenceScore: 0,
      url,
      canonicalUrl: url,
      provenance: [...c.provenance],
      extractionMechanisms: [],
      reasons: ['Prisjakt listing only. Retailer price, variant and stock unconfirmed.'],
      verifiedAt: null,
      checkedAt: nowIso,
    });
  }

  return {
    offers: rankOffers(deduplicateOffers(offers)),
    rejections,
  };
}
