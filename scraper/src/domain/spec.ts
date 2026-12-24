export type AttributeValueConstraint =
  | string
  | {
      anyOf: string[];
    };

export interface ProductIdentifiers {
  sku?: string[];
  mpn?: string[];
  gtin?: string[];
}

export interface ProductExclusions {
  productTypes?: string[];
  keywords?: string[];
  attributes?: Record<string, string[]>;
}

export interface ProductSpecification {
  brand: string;
  productFamily?: string;
  model: string;
  productType?: string;
  required: Record<string, AttributeValueConstraint>;
  preferred?: Record<string, string[]>;
  excluded?: ProductExclusions;
  identifiers?: ProductIdentifiers;
  destinationCountry?: 'SE' | 'NO' | 'DK' | 'FI';
}

export interface WatchlistProduct {
  id: number;
  name: string;
  brand: string;
  modelKeywords: string;
  sizes: string[];
  negativeKeywords: string;
  targetPriceSek: number | null;
  retailerUrls?: string[];
  spec?: ProductSpecification | null;
}

export function getConstraintValues(constraint: AttributeValueConstraint): string[] {
  if (typeof constraint === 'string') {
    const trimmed = constraint.trim();
    return trimmed ? [trimmed] : [];
  }
  return (constraint.anyOf || []).map((v) => v.trim()).filter(Boolean);
}

/**
 * Converts a legacy watchlist product (brand, modelKeywords, sizes, negativeKeywords)
 * or an already-structured product into a normalized ProductSpecification.
 */
export function resolveProductSpecification(product: WatchlistProduct): ProductSpecification {
  if (product.spec) {
    const required: Record<string, AttributeValueConstraint> = { ...product.spec.required };
    if (!required.size && product.sizes.length > 0) {
      required.size =
        product.sizes.length === 1 ? product.sizes[0] : { anyOf: [...product.sizes] };
    }
    const excludedKeywords = new Set<string>(product.spec.excluded?.keywords || []);
    if (product.negativeKeywords) {
      for (const tok of product.negativeKeywords.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean)) {
        excludedKeywords.add(tok);
      }
    }
    return {
      brand: (product.spec.brand || product.brand).trim(),
      productFamily: product.spec.productFamily?.trim() || undefined,
      model: (product.spec.model || product.modelKeywords || product.name).trim(),
      productType: product.spec.productType?.trim() || undefined,
      required,
      preferred: product.spec.preferred,
      excluded: {
        productTypes: product.spec.excluded?.productTypes || [],
        keywords: Array.from(excludedKeywords),
        attributes: product.spec.excluded?.attributes,
      },
      identifiers: product.spec.identifiers,
      destinationCountry: product.spec.destinationCountry || 'SE',
    };
  }

  const required: Record<string, AttributeValueConstraint> = {};
  const cleanSizes = product.sizes.map((s) => s.trim()).filter(Boolean);
  if (cleanSizes.length === 1) {
    required.size = cleanSizes[0];
  } else if (cleanSizes.length > 1) {
    required.size = { anyOf: cleanSizes };
  }

  const negKeywords = product.negativeKeywords
    ? product.negativeKeywords
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    brand: product.brand.trim(),
    model: (product.modelKeywords || product.name).trim(),
    required,
    excluded: negKeywords.length > 0 ? { keywords: negKeywords } : undefined,
    destinationCountry: 'SE',
  };
}
