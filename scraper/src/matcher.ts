import type { WatchlistProduct } from './types.js';

const SIZE_ALIASES: Record<string, string[]> = {
  XS: ['xs', 'x-small', 'extra small'],
  S: ['s', 'small'],
  M: ['m', 'medium'],
  L: ['l', 'large'],
  XL: ['xl', 'x-large', 'extra large'],
  XXL: ['xxl', '2xl', 'xx-large'],
};

function normalizeToken(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9.+/-]/g, ' ')
    .trim();
}

export function buildSearchQuery(product: WatchlistProduct): string {
  const brand = product.brand.trim();
  const keywords = product.modelKeywords.trim();
  if (!brand) return keywords;
  if (keywords.toLowerCase().includes(brand.toLowerCase())) {
    return keywords;
  }
  return `${brand} ${keywords}`.trim();
}

export function normalizeSize(size: string): string {
  return size
    .toLowerCase()
    .replace(/^(size|strl|storlek|str\.?)\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchAvailableSize(
  availableInStockSizes: string[],
  desiredSizes: string[]
): string | null {
  const normalizedAvailable = availableInStockSizes.map(normalizeSize).filter(Boolean);

  for (const desired of desiredSizes) {
    const target = normalizeSize(desired);
    const upperTarget = desired.trim().toUpperCase();
    const aliases = SIZE_ALIASES[upperTarget] || [target];

    const found = normalizedAvailable.some((avail) => {
      if (avail === target || aliases.includes(avail)) return true;
      // Handle e.g. "M (EU 48-50)" or "EU 42 / UK 8"
      const parts = avail.split(/[/()|,]+/).map((p) => p.trim());
      return parts.some((p) => p === target || aliases.includes(p));
    });

    if (found) {
      return desired.trim();
    }
  }

  return null;
}

export function matchesProductQuery(title: string, product: WatchlistProduct): boolean {
  const normTitle = ` ${normalizeToken(title)} `;
  const normBrand = normalizeToken(product.brand);

  if (normBrand && !normTitle.includes(` ${normBrand} `) && !normTitle.includes(normBrand)) {
    return false;
  }

  const negatives = product.negativeKeywords
    .split(/[\s,]+/)
    .map(normalizeToken)
    .filter(Boolean);

  for (const neg of negatives) {
    if (normTitle.includes(` ${neg} `) || normTitle.includes(neg)) {
      return false;
    }
  }

  const keywords = product.modelKeywords
    .split(/[\s,]+/)
    .map(normalizeToken)
    .filter((k) => k.length >= 2 && k !== normBrand);

  if (keywords.length === 0) return true;

  let matchedCount = 0;
  for (const kw of keywords) {
    if (normTitle.includes(kw)) {
      matchedCount++;
    }
  }

  // Require all keywords for short queries (<=2), or at least 65% (min 2) for longer queries
  const minRequired = keywords.length <= 2 ? keywords.length : Math.max(2, Math.ceil(keywords.length * 0.65));
  return matchedCount >= minRequired;
}
