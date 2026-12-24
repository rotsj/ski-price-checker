import type { CurrencyCode, ExchangeRates } from './types.js';

const FALLBACK_RATES: ExchangeRates = {
  SEK: 1,
  NOK: 0.98,
  DKK: 1.52,
  EUR: 11.35,
};

export async function fetchExchangeRates(): Promise<ExchangeRates> {
  try {
    const res = await fetch('https://api.frankfurter.app/latest?from=SEK&to=NOK,DKK,EUR', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return FALLBACK_RATES;
    const data = (await res.json()) as { rates?: Record<string, number> };
    const r = data.rates || {};
    // Frankfurter returns how many units of target currency = 1 SEK, so invert for -> SEK
    return {
      SEK: 1,
      NOK: r.NOK ? 1 / r.NOK : FALLBACK_RATES.NOK,
      DKK: r.DKK ? 1 / r.DKK : FALLBACK_RATES.DKK,
      EUR: r.EUR ? 1 / r.EUR : FALLBACK_RATES.EUR,
    };
  } catch {
    return FALLBACK_RATES;
  }
}

export function toSek(
  amount: number,
  currency: 'SEK' | 'NOK' | 'DKK' | 'EUR',
  rates: ExchangeRates
): number {
  const rate = rates[currency] ?? 1;
  return Math.round(amount * rate * 100) / 100;
}

/** Only use a storefront's default if the currency is missing, never if it is unsupported. */
export function parseCurrency(raw: unknown, fallback: CurrencyCode | null): CurrencyCode | null {
  const code = String(raw ?? '').toUpperCase().trim();
  if (!code) return fallback;
  return code === 'SEK' || code === 'NOK' || code === 'DKK' || code === 'EUR' ? code : null;
}

export function parsePriceText(
  raw: string,
  defaultCurrency: CurrencyCode | null = 'SEK'
): { amount: number; currency: CurrencyCode } | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (/[£$¥]|\b(?:GBP|USD|CAD|CHF|PLN|CZK|HUF|ISK|AUD|CNY|JPY|RON|ZŁ)\b/.test(upper)) return null;
  let currency = defaultCurrency;
  if (upper.includes('EUR') || upper.includes('€')) currency = 'EUR';
  else if (upper.includes('NOK')) currency = 'NOK';
  else if (upper.includes('DKK')) currency = 'DKK';
  else if (upper.includes('SEK')) currency = 'SEK';
  if (!currency) return null;

  // Normalize Swedish/Nordic formatting: "1 299,50 kr" or "1.299,00" or "1299:-"
  const cleaned = raw
    .replace(/\u00a0/g, ' ')
    .replace(/:-/g, '')
    .replace(/[^\d.,\s]/g, '')
    .trim();

  if (!cleaned) return null;

  // Remove thousand spaces
  let numStr = cleaned.replace(/\s+/g, '');
  // If both . and , exist, treat . as thousands if it precedes ,
  if (numStr.includes('.') && numStr.includes(',')) {
    if (numStr.lastIndexOf(',') > numStr.lastIndexOf('.')) {
      numStr = numStr.replace(/\./g, '').replace(',', '.');
    } else {
      numStr = numStr.replace(/,/g, '');
    }
  } else if (numStr.includes(',')) {
    const parts = numStr.split(',');
    if (parts[1] && parts[1].length <= 2) {
      numStr = parts.join('.');
    } else {
      numStr = parts.join('');
    }
  } else if (numStr.includes('.')) {
    const parts = numStr.split('.');
    // "1.299" in Nordic formatting is 1299
    if (parts[1] && parts[1].length === 3) {
      numStr = parts.join('');
    }
  }

  const amount = Number(numStr);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return { amount, currency };
}
