import { parseCurrency, parsePriceText } from '../currency.js';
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
  defaultCurrency: CurrencyCode | null,
  destinationCountry: CountryCode = 'SE'
): ShippingInfo | null {
  if (!shippingDetails) return null;
  const list = Array.isArray(shippingDetails) ? shippingDetails : [shippingDetails];

  let matchedForDest: Record<string, unknown> | null = null;
  let ineligibleForDest = false;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const dest = obj.shippingDestination;
    const destinations = Array.isArray(dest) ? dest : [dest];
    const countries = destinations.flatMap((region) => {
      const country = region?.addressCountry;
      return Array.isArray(country) ? country : [country];
    }).map((country) => {
      const code = String(country?.name ?? country ?? '').toUpperCase().trim();
      return code === 'SWEDEN' || code === 'SVERIGE' ? 'SE' : code;
    }).filter(Boolean);

    const excluded = obj.doesNotShip === true || obj.doesNotShip === 'true';
    if (countries.length === 0) {
      // A generic shipping rate is not evidence that the store ships to Sweden.
      if (excluded && !dest) return unknownShipping('no');
      continue;
    }
    if (!countries.includes(destinationCountry)) {
      if (!excluded) ineligibleForDest = true;
      continue;
    }
    if (excluded) return unknownShipping('no');
    matchedForDest ??= obj;
  }

  if (!matchedForDest) {
    return ineligibleForDest ? unknownShipping('no') : null;
  }

  const rate = matchedForDest.shippingRate as Record<string, unknown> | undefined;
  if (!rate || typeof rate !== 'object') {
    return unknownShipping('yes');
  }

  const currency = parseCurrency(rate.currency, defaultCurrency);
  const rawValue = rate.value;
  if (!currency || (typeof rawValue !== 'number' && typeof rawValue !== 'string') ||
      String(rawValue).trim() === '') {
    return unknownShipping('yes');
  }
  const num = Number(rawValue);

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
  defaultCurrency: CurrencyCode | null,
  destinationCountry: CountryCode = 'SE',
  productPriceOriginal?: number | null,
  domesticStore = true
): ShippingInfo {
  if (!text) return unknownShipping();
  let cleaned = text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ');

  // Detect explicit non-delivery to destination
  let deliveryEligible: DeliveryEligibility = 'unknown';
  if (destinationCountry === 'SE') {
    if (
      /levererar\s+(?:endast|bara)\s+(?:inom|till)\s+(?:norge|danmark|finland|tyskland)/i.test(cleaned) ||
      /ships?\s+only\s+(?:to|within)\s+(?:norway|denmark|finland|germany|us|uk)/i.test(cleaned) ||
      /(?:levererar|skickar) (?:inte|ej) (?:längre )?till sverige/i.test(cleaned)
    ) {
      return unknownShipping('no');
    }
    const explicitDestination =
      /\b(?:(?:leverans|levererar?|skickar?|frakt) till sverige|(?:ship(?:s|ping)?|deliver(?:s|y)?) to sweden)\b/gi;
    for (const match of cleaned.matchAll(explicitDestination)) {
      // Check the nearby clause on both sides. A phrase such as "ship to
      // Sweden" may be part of a denial or a question in the retailer's FAQ.
      const before = cleaned.slice(Math.max(0, match.index - 50), match.index).split(/[.!?;]/).pop()!;
      const after = cleaned.slice(match.index + match[0].length, match.index + match[0].length + 50);
      const deniedBefore = /\b(?:not|never|cannot|unable|inte|ej|aldrig)\b|n['’]t\b|\b(?:no|ingen) (?:free |fri )?$/i;
      const deniedAfter = /^\s*[:–-]?\s*(?:(?:is|currently|temporarily|är|erbjuds|för närvarande) )*(?:not|no longer|unavailable|unsupported|suspended|inte|ej)\b/i;
      if (deniedBefore.test(before) || deniedAfter.test(after)) {
        return unknownShipping('no');
      }
      if (!/^[^.!?;]*\?/.test(after)) deliveryEligible = 'yes';
    }
  }

  if (!domesticStore) {
    // Limit foreign shipping prices to claims attached to the destination.
    const destRate = destinationCountry === 'SE' && cleaned.match(
      /(?:(?:fri|gratis|free) )?(?:frakt till sverige|leverans till sverige|shipping to sweden|delivery to sweden)\b[^!?\n]{0,40}/i
    );
    if (deliveryEligible !== 'yes' || !destRate) return unknownShipping(deliveryEligible);
    // Do not attribute a separate domestic rate to Swedish delivery.
    cleaned = destRate[0].split(/\.\s/)[0].replace(/ till sverige| to sweden/i, '');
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
          deliveryEligible,
          evidenceText: freeOverMatch[0].trim(),
        };
      }
    }
  }

  // Unconditional free shipping (avoid matching "fri frakt över ...")
  const unconditionalFree = cleaned.match(
    /(?:alltid\s+)?(?:fri\s+frakt|gratis\s+frakt|free\s+shipping)(?!\s*(?:över|over|från|from|vid\s+köp|on\s+orders|for\s+orders))/i
  );
  if (unconditionalFree) {
    return {
      status: 'free',
      amountOriginal: 0,
      currency: defaultCurrency,
      amountSek: 0,
      deliveryEligible,
      evidenceText: unconditionalFree[0].trim(),
    };
  }

  // Explicit shipping cost (e.g. "Frakt: 49 kr", "Fraktkostnad 59 SEK", "Shipping: €9.90")
  const explicitCost = cleaned.match(
    /(?:fraktkostnad|fraktavgift|frakt|leverans(?:kostnad)?|shipping(?:\s+cost)?|delivery)\s*[:=-]?\s*(€\s*\d+(?:[.,]\d{1,2})?|\d[\d\s.]*(?:,\d{1,2})?\s*(?:kr|sek|nok|dkk|eur|€))/i
  );
  if (explicitCost) {
    const parsed = parsePriceText(explicitCost[1], defaultCurrency);
    if (parsed) {
      return {
        status: parsed.amount === 0 ? 'free' : 'confirmed',
        amountOriginal: parsed.amount,
        currency: parsed.currency,
        amountSek: parsed.currency === 'SEK' ? parsed.amount : null,
        deliveryEligible,
        evidenceText: explicitCost[0].trim(),
      };
    }
  }

  return unknownShipping(deliveryEligible);
}
