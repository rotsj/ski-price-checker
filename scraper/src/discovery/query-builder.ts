import { canonicalizeAttributeKey, normalizeText } from '../domain/normalize.js';
import { getConstraintValues, type ProductSpecification } from '../domain/spec.js';

export interface QueryBuilderOptions {
  maxQueries?: number;
}

const SELECTABLE_SIZE_WORDS = new Set([
  'xxs',
  'xs',
  's',
  'm',
  'l',
  'xl',
  'xxl',
  '2xl',
  '3xl',
  'xm',
  'small',
  'medium',
  'large',
]);

function stripBrandAndSelectableSizes(
  raw: string,
  brand: string,
  stripSizes: boolean
): string {
  const brandWords = new Set(normalizeText(brand).split(/\s+/).filter(Boolean));
  const words = raw.trim().split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => {
    const norm = normalizeText(w);
    if (!norm) return false;
    if (brandWords.has(norm)) return false;
    if (stripSizes && SELECTABLE_SIZE_WORDS.has(norm)) return false;
    return true;
  });
  return kept.join(' ').trim();
}

/**
 * Generates bounded, deduplicated discovery queries that prioritise recall:
 * 1. Broad product-family/model query without selectable attributes (so aggregators
 *    listing size M are discovered when searching for size L).
 * 2. Identifier queries (GTIN / MPN / SKU) when configured.
 * 3. Targeted variation including primary required attribute (e.g. size)
 *    when the broad query alone may be noisy on large catalogues.
 */
export function buildDiscoveryQueries(
  spec: ProductSpecification,
  options: QueryBuilderOptions = {}
): string[] {
  const maxQueries = options.maxQueries ?? 3;
  const queries: string[] = [];
  const seen = new Set<string>();

  const pushQuery = (q: string) => {
    const cleaned = q.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(cleaned);
  };

  const brand = spec.brand.trim();
  const hasRequiredSize = Object.keys(spec.required || {}).some(
    (k) => canonicalizeAttributeKey(k) === 'size'
  );
  const family = stripBrandAndSelectableSizes(spec.productFamily || '', brand, hasRequiredSize);
  const coreModel =
    stripBrandAndSelectableSizes(spec.model || '', brand, hasRequiredSize) || spec.model.trim();

  // 1. Broad product family / core model query (no size/colour/lens restriction)
  if (family) {
    pushQuery(brand ? `${brand} ${family}` : family);
  }
  pushQuery(brand ? `${brand} ${coreModel}` : coreModel);

  // 2. Identifier queries (GTIN, MPN, SKU)
  for (const gtin of spec.identifiers?.gtin || []) {
    pushQuery(gtin);
  }
  for (const mpn of spec.identifiers?.mpn || []) {
    pushQuery(brand ? `${brand} ${mpn}` : mpn);
  }

  // 3. Targeted variant query (secondary to broad query, never sole query)
  const sizeEntry = Object.entries(spec.required || {}).find(
    ([k]) => canonicalizeAttributeKey(k) === 'size'
  );
  if (sizeEntry) {
    const sizes = getConstraintValues(sizeEntry[1]);
    if (sizes.length === 1 && sizes[0].length <= 6) {
      pushQuery(`${brand} ${coreModel} ${sizes[0]}`);
    }
  }

  return queries.slice(0, maxQueries);
}
