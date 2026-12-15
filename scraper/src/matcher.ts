import { attributeValuesMatch, normalizeSizeValue } from './domain/normalize.js';
import { isDiscoveryCandidateRelevant } from './domain/matcher.js';
import { resolveProductSpecification, type WatchlistProduct } from './domain/spec.js';

export {
  evaluateProductAndVariantMatch,
  getCoreModelTokens,
  isDiscoveryCandidateRelevant,
} from './domain/matcher.js';
export * from './domain/normalize.js';
export * from './domain/spec.js';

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
  return normalizeSizeValue(size);
}

export function matchAvailableSize(
  availableInStockSizes: string[],
  desiredSizes: string[]
): string | null {
  for (const desired of desiredSizes) {
    const found = availableInStockSizes.some((avail) =>
      attributeValuesMatch('size', avail, desired)
    );
    if (found) {
      return desired.trim();
    }
  }
  return null;
}

export function matchesProductQuery(title: string, product: WatchlistProduct): boolean {
  const spec = resolveProductSpecification(product);
  return isDiscoveryCandidateRelevant(title, spec).relevant;
}
