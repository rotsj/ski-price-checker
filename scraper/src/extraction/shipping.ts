import { parsePriceText } from '../currency.js';
import type {
  CountryCode,
  CurrencyCode,
  DeliveryEligibility,
  ShippingInfo,
} from '../domain/models.js';

export function unknownShipping(deliveryEligible: DeliveryEligibility = 'unknown'): ShippingInfo {
  return {
    status: 'unknown',
    amountOriginal: null,
    currency: null,
    amountSek: null,
    deliveryEligible,
  };
}

/**
 * Extracts shipping details from schema.org OfferShippingDetails objects when present.
 */
export function extractShippingFromJsonLd(
  shippingDetails: unknown,
  defaultCurrency: CurrencyCode,
  destinationCountry: CountryCode = 'SE'
): ShippingInfo | null {
  if (!shippingDetails) return null;
  const list = Array.isArray(shippingDetails) ? shippingDetails : [shippingDetails];

  let matchedForDest: Record<string, unknown> | null = null;
  let ineligibleForDest = false;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const dest = obj.shippingDestination as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
    if (dest) {
      const destList = Array.isArray(dest) ? dest : [dest];
      const countries = destList
        .map((d) => String(d.addressCountry || '').toUpperCase().trim())
        .filter(Boolean);
      if (countries.length > 0) {
        if (countries.includes(destinationCountry)) {
          matchedForDest = obj;
          break;
        } else {
          ineligibleForDest = true;
          continue;
        }
      }
    }
    if (!matchedForDest) {
      matchedForDest = obj;
    }
  }

  if (!matchedForDest) {
    return ineligibleForDest ? unknownShipping('no') : null;
  }

  const doesNotShip = matchedForDest.doesNotShip === true;
  if (doesNotShip) {
    return {
      status: 'unknown',
      amountOriginal: null,
      currency: null,
      amountSek: null,
      deliveryEligible: 'no',
      evidenceText: 'schema.org doesNotShip=true',
    };
  }

  const rate = matchedForDest.shippingRate as Record<string, unknown> | undefined;
  if (!rate || typeof rate !== 'object') {
    return unknownShipping('yes');
  }

  const rawValue = rate.value ?? rate.minValue;
  const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
  const rawCurr = String(rate.currency || defaultCurrency).toUpperCase();
  const currency: CurrencyCode =
    rawCurr === 'SEK' || rawCurr === 'NOK' || rawCurr === 'DKK' || rawCurr === 'EUR'
      ? rawCurr
      : defaultCurrency;

  if (Number.isFinite(num) && num === 0) {
    return {
      status: 'free',
      amountOriginal: 0,
      currency,
      amountSek: 0,
      deliveryEligible: 'yes',
      evidenceText: `schema.org shippingRate=0 ${currency}`,
    };
  }

  if (Number.isFinite(num) && num > 0) {
    return {
      status: 'confirmed',
      amountOriginal: num,
      currency,
      amountSek: currency === 'SEK' ? num : null,
      deliveryEligible: 'yes',
      evidenceText: `schema.org shippingRate=${num} ${currency}`,
    };
  }

  return unknownShipping('yes');
}

/**
 * Extracts explicit shipping evidence from retailer page text.
 * Never fabricates or guesses shipping: if no clear evidence exists, returns `status: 'unknown'`.
 */
export function extractShippingFromText(
  text: string,
  defaultCurrency: CurrencyCode,
  destinationCountry: CountryCode = 'SE',
  productPriceOriginal?: number | null
): ShippingInfo {
  if (!text) return unknownShipping();
  const cleaned = text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');

  // Detect explicit non-delivery to destination
  let deliveryEligible: DeliveryEligibility = 'unknown';
  if (destinationCountry === 'SE') {
    if (
      /levererar\s+(?:endast|bara)\s+(?:inom|till)\s+(?:norge|danmark|finland|tyskland)/i.test(cleaned) ||
      /ships?\s+only\s+(?:to|within)\s+(?:norway|denmark|finland|germany|us|uk)/i.test(cleaned) ||
      /vi\s+levererar\s+inte\s+till\s+sverige/i.test(cleaned)
    ) {
      deliveryEligible = 'no';
    } else if (/leverans\s+till\s+sverige|fri\s+frakt|frakt\s+\d+/i.test(cleaned)) {
      deliveryEligible = 'yes';
    }
  }

  // Free shipping over threshold (e.g. "Fri frakt över 499 kr" / "Free shipping over 1000 SEK")
  const freeOverMatch = cleaned.match(
    /(?:fri|gratis|free)\s+(?:frakt|leverans|shipping)[^.!\n]{0,30}(?:över|over|från|from)\s+(\d[\d\s.]*(?:,\d{1,2})?)\s*(kr|sek|nok|dkk|eur|€)?/i
  );
  if (freeOverMatch && productPriceOriginal !== null && productPriceOriginal !== undefined) {
    const parsedThreshold = parsePriceText(
      `${freeOverMatch[1]} ${freeOverMatch[2] || defaultCurrency}`,
      defaultCurrency
    );
    if (parsedThreshold && parsedThreshold.currency === defaultCurrency) {
      if (productPriceOriginal >= parsedThreshold.amount) {
        return {
          status: 'free',
          amountOriginal: 0,
          currency: defaultCurrency,
          amountSek: 0,
          deliveryEligible: deliveryEligible === 'no' ? 'no' : 'yes',
          evidenceText: freeOverMatch[0].trim(),
        };
      }
    }
  }

  // Unconditional free shipping (avoid matching "fri frakt över ...")
  const unconditionalFree = cleaned.match(
    /(?:alltid\s+)?(?:fri\s+frakt|gratis\s+frakt|free\s+shipping)(?!\s*(?:över|over|från|from|vid\s+köp))/i
  );
  if (unconditionalFree) {
    return {
      status: 'free',
      amountOriginal: 0,
      currency: defaultCurrency,
      amountSek: 0,
      deliveryEligible: deliveryEligible === 'no' ? 'no' : 'yes',
      evidenceText: unconditionalFree[0].trim(),
    };
  }

  // Explicit shipping cost (e.g. "Frakt: 49 kr", "Fraktkostnad 59 SEK", "Shipping: €9.90")
  const explicitCost = cleaned.match(
    /(?:fraktkostnad|fraktavgift|frakt|leveranskostnad|shipping(?:\s+cost)?)\s*[:=-]?\s*(?:från\s+)?(\d[\d\s.]*(?:,\d{1,2})?)\s*(kr|sek|nok|dkk|eur|€)/i
  );
  if (explicitCost) {
    const parsed = parsePriceText(`${explicitCost[1]} ${explicitCost[2]}`, defaultCurrency);
    if (parsed) {
      return {
        status: parsed.amount === 0 ? 'free' : 'confirmed',
        amountOriginal: parsed.amount,
        currency: parsed.currency,
        amountSek: parsed.currency === 'SEK' ? parsed.amount : null,
        deliveryEligible: deliveryEligible === 'no' ? 'no' : 'yes',
        evidenceText: explicitCost[0].trim(),
      };
    }
  }

  return unknownShipping(deliveryEligible);
}
