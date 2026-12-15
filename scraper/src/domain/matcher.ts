import type {
  AttributeEvaluation,
  ExtractedProduct,
  ExtractedVariant,
  MatchEvaluation,
} from './models.js';
import {
  attributeValuesMatch,
  canonicalizeAttributeKey,
  containsPhraseTokens,
  extractSizeCandidatesFromText,
  inferProductType,
  normalizeAttributeValue,
  normalizeProductType,
  normalizeSizeValue,
  normalizeText,
  tokenize,
  tokenizeRawWords,
} from './normalize.js';
import { getConstraintValues, type ProductSpecification } from './spec.js';

const SELECTABLE_SIZE_TOKENS = new Set([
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
  's/m',
  'm/l',
  'l/xl',
]);

/**
 * Extracts core model identity tokens from a specification, separating out the brand
 * and any standalone size tokens if `size` is already a required attribute.
 */
export function getCoreModelTokens(spec: ProductSpecification): string[] {
  const brandTokens = new Set(tokenizeRawWords(spec.brand));
  const rawModel = [spec.productFamily, spec.model].filter(Boolean).join(' ');
  const tokens = tokenizeRawWords(rawModel);
  const hasRequiredSize = Object.keys(spec.required || {}).some(
    (k) => canonicalizeAttributeKey(k) === 'size'
  );

  const unique: string[] = [];
  for (const tok of tokens) {
    if (brandTokens.has(tok)) continue;
    // If size is tracked as a separate required attribute, don't force a size token into model identity
    if (hasRequiredSize && SELECTABLE_SIZE_TOKENS.has(tok)) continue;
    if (!unique.includes(tok)) {
      unique.push(tok);
    }
  }
  return unique;
}

/**
 * High-recall relevance filter used ONLY during Discovery.
 *
 * Crucially:
 * - Does NOT reject a candidate because aggregator metadata lists a different
 *   selectable attribute (e.g. size M when watching size L, or a different colour/lens).
 * - Rejects clearly wrong brands, unrelated models, and unambiguously excluded
 *   product types (e.g. replacement_lens when excluded) or excluded keywords.
 */
export function isDiscoveryCandidateRelevant(
  title: string,
  spec: ProductSpecification,
  searchQueryContext?: string
): { relevant: boolean; reason?: string } {
  if (!title || !title.trim()) {
    return { relevant: false, reason: 'Empty discovery title' };
  }

  // 1. Brand check (whole-token or compound match).
  // Aggregator search cards returned for a brand-scoped query (e.g. query "K2 Phase MIPS"
  // returning card "PHASE MIPS black - M") sometimes omit the brand in the card text while
  // listing it on the retailer page; allow those through ONLY when all >=2 core model tokens
  // match in the card title itself.
  const normBrand = normalizeText(spec.brand);
  const coreTokens = getCoreModelTokens(spec);
  const titleTokens = new Set(tokenize(title));
  const strongModelMatch =
    coreTokens.length >= 2 && coreTokens.every((t) => titleTokens.has(t));

  if (normBrand) {
    const brandInTitle =
      containsPhraseTokens(title, spec.brand) ||
      normalizeText(title).includes(normBrand.replace(/\s+/g, ''));
    const brandInQuery =
      Boolean(searchQueryContext) &&
      (containsPhraseTokens(searchQueryContext!, spec.brand) ||
        normalizeText(searchQueryContext!).includes(normBrand.replace(/\s+/g, '')));
    if (!brandInTitle && !(brandInQuery && strongModelMatch)) {
      return { relevant: false, reason: `Brand mismatch (expected "${spec.brand}")` };
    }
  }

  // 2. Explicit excluded product types (only reject when unambiguously detected)
  const excludedTypes = (spec.excluded?.productTypes || [])
    .map(normalizeProductType)
    .filter(Boolean) as string[];
  if (excludedTypes.length > 0) {
    const inferred = inferProductType([title]);
    if (inferred.productType && excludedTypes.includes(inferred.productType)) {
      return {
        relevant: false,
        reason: `Excluded product type detected at discovery (${inferred.productType})`,
      };
    }
  }

  // 3. Explicit excluded keywords (word-boundary matched — never raw substring!)
  for (const kw of spec.excluded?.keywords || []) {
    if (!kw.trim()) continue;
    // Never reject on a single-char size token during discovery
    if (SELECTABLE_SIZE_TOKENS.has(normalizeText(kw))) continue;
    if (containsPhraseTokens(title, kw)) {
      return { relevant: false, reason: `Excluded keyword "${kw}"` };
    }
  }

  // 4. Product family / core model overlap (checked strictly against the card title!)
  const familyTokens = spec.productFamily ? tokenizeRawWords(spec.productFamily) : [];

  if (familyTokens.length > 0) {
    const familyHits = familyTokens.filter((t) => titleTokens.has(t)).length;
    if (familyHits === familyTokens.length) {
      return { relevant: true };
    }
  }

  if (coreTokens.length === 0) {
    return { relevant: true };
  }

  const hits = coreTokens.filter((t) => titleTokens.has(t)).length;
  // High recall threshold: require all tokens for 1-2 token models, or >= 50% (min 2) for longer models
  const minRequired =
    coreTokens.length <= 2 ? coreTokens.length : Math.max(2, Math.ceil(coreTokens.length * 0.5));

  if (hits < minRequired) {
    return {
      relevant: false,
      reason: `Low model token overlap (${hits}/${coreTokens.length} matched)`,
    };
  }

  return { relevant: true };
}

function hasIdentifierMatch(
  product: ExtractedProduct,
  variant: ExtractedVariant,
  spec: ProductSpecification
): boolean {
  if (!spec.identifiers) return false;
  const checkList = (expected?: string[], observed?: Array<string | undefined>): boolean => {
    if (!expected || expected.length === 0 || !observed) return false;
    const normExp = new Set(expected.map((v) => v.trim().toLowerCase()).filter(Boolean));
    return observed.some((v) => v && normExp.has(v.trim().toLowerCase()));
  };

  return (
    checkList(spec.identifiers.gtin, [variant.gtin, ...(product.identifiers?.gtin || [])]) ||
    checkList(spec.identifiers.mpn, [variant.mpn, ...(product.identifiers?.mpn || [])]) ||
    checkList(spec.identifiers.sku, [variant.sku, ...(product.identifiers?.sku || [])])
  );
}

/**
 * Collects observed values for a given attribute key from variant-level evidence first,
 * falling back to product-level attributes / title only when variant-level evidence
 * does not specify that attribute.
 */
function collectObservedAttributeValues(
  key: string,
  product: ExtractedProduct,
  variant: ExtractedVariant
): { values: string[]; source: 'variant' | 'product' | 'title' | 'none' } {
  const canonKey = canonicalizeAttributeKey(key);

  // 1. Explicit variant attribute map (highest authority)
  const variantValues: string[] = [];
  for (const [k, v] of Object.entries(variant.attributes || {})) {
    if (v && canonicalizeAttributeKey(k) === canonKey) {
      variantValues.push(v.trim());
    }
  }
  if (variantValues.length > 0) {
    return { values: Array.from(new Set(variantValues)), source: 'variant' };
  }

  // 2. Variant label / rawTitle (for size or explicit attribute phrasing)
  const variantText = [variant.label, variant.rawTitle].filter(Boolean).join(' ');
  if (canonKey === 'size' && variantText) {
    const sizesFromVariant = extractSizeCandidatesFromText(variantText);
    if (sizesFromVariant.length > 0) {
      return { values: sizesFromVariant, source: 'variant' };
    }
  }

  // 3. Explicit product-level attribute map
  const productValues: string[] = [];
  for (const [k, v] of Object.entries(product.attributes || {})) {
    if (v && canonicalizeAttributeKey(k) === canonKey) {
      productValues.push(v.trim());
    }
  }
  if (productValues.length > 0) {
    return { values: Array.from(new Set(productValues)), source: 'product' };
  }

  // 4. Title/variant text extraction fallback
  const fullText = [variant.rawTitle, variant.label, product.title].filter(Boolean).join(' ');
  if (canonKey === 'size') {
    const sizesFromTitle = extractSizeCandidatesFromText(fullText);
    if (sizesFromTitle.length > 0) {
      return { values: sizesFromTitle, source: 'title' };
    }
    return { values: [], source: 'none' };
  }

  if (variantText) {
    return { values: [variantText], source: 'variant' };
  }
  if (product.title) {
    return { values: [product.title], source: 'title' };
  }

  return { values: [], source: 'none' };
}

/**
 * Evaluates a single non-size descriptive attribute (e.g. lens, colour) when only free-form
 * text (product/variant title) is available rather than a structured attribute field.
 *
 * Rules:
 * - If any expected value matches the text -> 'matched'
 * - If structured evidence exists and contradicts all expected values -> 'mismatch'
 * - If free-form text contains a known contradictory value for this attribute domain -> 'mismatch'
 * - Otherwise (cannot be determined from text) -> 'unknown'
 */
function evaluateFreeTextAttribute(
  key: string,
  expectedValues: string[],
  freeText: string,
  isStructuredSource: boolean
): AttributeEvaluation {
  const canonKey = canonicalizeAttributeKey(key);

  for (const exp of expectedValues) {
    if (attributeValuesMatch(canonKey, freeText, exp)) {
      return {
        key: canonKey,
        expected: expectedValues,
        observed: [freeText],
        status: 'matched',
        matchedValue: exp,
      };
    }
  }

  if (isStructuredSource) {
    return {
      key: canonKey,
      expected: expectedValues,
      observed: [freeText],
      status: 'mismatch',
    };
  }

  // For free-form titles, detect clear contradictory values for known domains
  if (canonKey === 'lens') {
    const normText = normalizeText(freeText);
    // Common lens family indicators in titles (e.g. "Prizm Snow Jade", "Prizm Sapphire", "Photochromic", "Clear")
    const lensMatch = normText.match(
      /\b(prizm\s+(?:snow\s+)?[a-z]+(?:\s+iridium)?|chromapop\s+[a-z]+(?:\s+[a-z]+)?|sonar\s+[a-z]+|photochromic|clear\s+lens)\b/i
    );
    if (lensMatch) {
      const detectedLens = lensMatch[1].trim();
      const matchesExpected = expectedValues.some((exp) =>
        attributeValuesMatch('lens', detectedLens, exp)
      );
      if (!matchesExpected) {
        return {
          key: canonKey,
          expected: expectedValues,
          observed: [detectedLens],
          status: 'mismatch',
        };
      }
    }
  }

  return {
    key: canonKey,
    expected: expectedValues,
    observed: [],
    status: 'unknown',
  };
}

/**
 * Strict, category-agnostic product and variant matcher executed AFTER retailer extraction.
 */
export function evaluateProductAndVariantMatch(
  product: ExtractedProduct,
  variant: ExtractedVariant,
  spec: ProductSpecification
): MatchEvaluation {
  const rejectionReasons: string[] = [];
  const unknownReasons: string[] = [];

  const identityText = [
    product.brand,
    product.title,
    variant.rawTitle,
    ...(product.breadcrumbs || []),
  ]
    .filter(Boolean)
    .join(' ');

  const identifierMatched = hasIdentifierMatch(product, variant, spec);

  // 1. Product Type & Explicit Exclusions
  const inferredType = inferProductType([
    product.productTypeHint,
    product.title,
    variant.rawTitle,
    ...(product.breadcrumbs || []),
  ]);
  const expectedType = normalizeProductType(spec.productType);
  const excludedTypes = (spec.excluded?.productTypes || [])
    .map(normalizeProductType)
    .filter(Boolean) as string[];

  let productTypeStatus: MatchEvaluation['productTypeStatus'] = 'unknown';

  if (inferredType.productType && excludedTypes.includes(inferredType.productType)) {
    productTypeStatus = 'excluded';
    rejectionReasons.push(`Excluded product type: ${inferredType.productType}`);
  } else if (expectedType) {
    if (inferredType.productType) {
      if (inferredType.productType === expectedType) {
        productTypeStatus = 'matched';
      } else {
        productTypeStatus = 'mismatch';
        rejectionReasons.push(
          `Product type mismatch: expected ${expectedType}, detected ${inferredType.productType}`
        );
      }
    } else if (inferredType.isAccessoryOrPart) {
      productTypeStatus = 'mismatch';
      rejectionReasons.push(`Detected accessory/replacement part when expecting ${expectedType}`);
    } else {
      // Product type not explicitly stated in title (common on retailer pages); don't reject if model matches
      productTypeStatus = 'unknown';
    }
  } else if (inferredType.isAccessoryOrPart) {
    // Even without explicit expectedType, reject spare parts/accessories if not requested in model
    const modelMentionsPart = inferProductType([spec.model, spec.productFamily]).isAccessoryOrPart;
    if (!modelMentionsPart) {
      productTypeStatus = 'excluded';
      rejectionReasons.push(
        `Detected replacement part/accessory (${inferredType.productType}) for complete product spec`
      );
    }
  } else if (inferredType.productType) {
    productTypeStatus = 'matched';
  }

  // Excluded keywords (strict whole-token check)
  for (const kw of spec.excluded?.keywords || []) {
    if (!kw.trim()) continue;
    if (containsPhraseTokens([product.title, variant.rawTitle, variant.label].filter(Boolean).join(' '), kw)) {
      rejectionReasons.push(`Matched excluded keyword: "${kw}"`);
    }
  }

  // Excluded attributes
  for (const [exKey, exVals] of Object.entries(spec.excluded?.attributes || {})) {
    const obs = collectObservedAttributeValues(exKey, product, variant);
    if (obs.source === 'variant' || obs.source === 'product') {
      for (const obsVal of obs.values) {
        if (exVals.some((ev) => attributeValuesMatch(exKey, obsVal, ev))) {
          rejectionReasons.push(`Matched excluded attribute ${exKey}="${obsVal}"`);
        }
      }
    }
  }

  // 2. Brand & Model Identity
  let productIdentityStatus: MatchEvaluation['productIdentityStatus'] = 'matched';

  const brandCheckText = [
    product.brand,
    product.title,
    variant.rawTitle,
    ...(product.breadcrumbs || []),
    product.canonicalUrl,
  ]
    .filter(Boolean)
    .join(' ');

  const normBrand = normalizeText(spec.brand);
  if (normBrand && !identifierMatched) {
    const brandOk =
      containsPhraseTokens(brandCheckText, spec.brand) ||
      normalizeText(brandCheckText).includes(normBrand.replace(/\s+/g, ''));
    if (!brandOk) {
      productIdentityStatus = 'mismatch';
      rejectionReasons.push(`Brand mismatch: expected "${spec.brand}"`);
    }
  }

  if (productIdentityStatus === 'matched' && !identifierMatched) {
    const coreTokens = getCoreModelTokens(spec);
    const availableTokens = new Set(tokenize(identityText));

    if (coreTokens.length > 0) {
      const matchedTokens = coreTokens.filter((t) => availableTokens.has(t));
      const minRequired =
        coreTokens.length <= 2
          ? coreTokens.length
          : Math.max(2, Math.ceil(coreTokens.length * 0.75));
      if (matchedTokens.length < minRequired) {
        productIdentityStatus = 'mismatch';
        rejectionReasons.push(
          `Model mismatch: matched ${matchedTokens.length}/${coreTokens.length} tokens (${matchedTokens.join(', ') || 'none'})`
        );
      }
    }
  }

  // 3. Mandatory (Required) Attributes — evaluated independently
  const requiredAttributes: AttributeEvaluation[] = [];
  for (const [rawKey, constraint] of Object.entries(spec.required || {})) {
    const canonKey = canonicalizeAttributeKey(rawKey);
    const expectedValues = getConstraintValues(constraint);
    if (expectedValues.length === 0) continue;

    const observed = collectObservedAttributeValues(canonKey, product, variant);

    if (observed.source === 'none' || observed.values.length === 0) {
      requiredAttributes.push({
        key: canonKey,
        expected: expectedValues,
        observed: [],
        status: 'unknown',
      });
      unknownReasons.push(`Required attribute "${canonKey}" could not be determined`);
      continue;
    }

    if (canonKey === 'size') {
      let matchedExp: string | undefined;
      for (const obsVal of observed.values) {
        for (const exp of expectedValues) {
          if (attributeValuesMatch('size', obsVal, exp)) {
            matchedExp = exp;
            break;
          }
        }
        if (matchedExp) break;
      }

      if (matchedExp) {
        requiredAttributes.push({
          key: canonKey,
          expected: expectedValues,
          observed: observed.values,
          status: 'matched',
          matchedValue: matchedExp,
        });
      } else {
        // Explicit size observed and it contradicts all expected sizes
        const normObs = observed.values.map(normalizeSizeValue).filter(Boolean);
        if (normObs.length > 0) {
          requiredAttributes.push({
            key: canonKey,
            expected: expectedValues,
            observed: observed.values,
            status: 'mismatch',
          });
          rejectionReasons.push(
            `Required size mismatch: expected [${expectedValues.join(' | ')}], found [${observed.values.join(', ')}]`
          );
        } else {
          requiredAttributes.push({
            key: canonKey,
            expected: expectedValues,
            observed: [],
            status: 'unknown',
          });
          unknownReasons.push(`Required attribute "size" could not be determined`);
        }
      }
      continue;
    }

    // Non-size attributes (lens, colour, flex, length, etc.)
    const isStructured = observed.source === 'variant' || observed.source === 'product';
    if (isStructured) {
      let matchedExp: string | undefined;
      for (const obsVal of observed.values) {
        for (const exp of expectedValues) {
          if (attributeValuesMatch(canonKey, obsVal, exp)) {
            matchedExp = exp;
            break;
          }
        }
        if (matchedExp) break;
      }

      if (matchedExp) {
        requiredAttributes.push({
          key: canonKey,
          expected: expectedValues,
          observed: observed.values,
          status: 'matched',
          matchedValue: matchedExp,
        });
      } else {
        // If structured variant label is e.g. just "L" (a size) and not a lens/colour, treat as unknown rather than mismatch!
        const allValuesAreJustSizes =
          canonKey !== 'size' &&
          observed.values.every((v) => SELECTABLE_SIZE_TOKENS.has(normalizeSizeValue(v)));
        if (allValuesAreJustSizes) {
          // Check product title as fallback before declaring unknown
          const fallbackEval = evaluateFreeTextAttribute(
            canonKey,
            expectedValues,
            [variant.rawTitle, product.title].filter(Boolean).join(' '),
            false
          );
          requiredAttributes.push(fallbackEval);
          if (fallbackEval.status === 'mismatch') {
            rejectionReasons.push(
              `Required attribute "${canonKey}" mismatch: expected [${expectedValues.join(' | ')}], found [${fallbackEval.observed.join(', ')}]`
            );
          } else if (fallbackEval.status === 'unknown') {
            unknownReasons.push(`Required attribute "${canonKey}" could not be determined`);
          }
        } else {
          // Also check if the attribute appears in product title (e.g. variant label only holds colour while lens is in title)
          const titleEval = evaluateFreeTextAttribute(
            canonKey,
            expectedValues,
            [variant.rawTitle, product.title, ...observed.values].filter(Boolean).join(' '),
            false
          );
          if (titleEval.status === 'matched') {
            requiredAttributes.push(titleEval);
          } else {
            // Confirm mismatch only if the attribute actually came from an explicit attribute key match
            const hasExplicitKey =
              Object.keys(variant.attributes || {}).some(
                (k) => canonicalizeAttributeKey(k) === canonKey && Boolean(variant.attributes[k])
              ) ||
              Object.keys(product.attributes || {}).some(
                (k) => canonicalizeAttributeKey(k) === canonKey && Boolean(product.attributes[k])
              );
            if (hasExplicitKey) {
              requiredAttributes.push({
                key: canonKey,
                expected: expectedValues,
                observed: observed.values,
                status: 'mismatch',
              });
              rejectionReasons.push(
                `Required attribute "${canonKey}" mismatch: expected [${expectedValues.join(' | ')}], found [${observed.values.join(', ')}]`
              );
            } else if (titleEval.status === 'mismatch') {
              requiredAttributes.push(titleEval);
              rejectionReasons.push(
                `Required attribute "${canonKey}" mismatch: expected [${expectedValues.join(' | ')}], found [${titleEval.observed.join(', ')}]`
              );
            } else {
              requiredAttributes.push({
                key: canonKey,
                expected: expectedValues,
                observed: [],
                status: 'unknown',
              });
              unknownReasons.push(`Required attribute "${canonKey}" could not be determined`);
            }
          }
        }
      }
    } else {
      const evalRes = evaluateFreeTextAttribute(
        canonKey,
        expectedValues,
        observed.values.join(' '),
        false
      );
      requiredAttributes.push(evalRes);
      if (evalRes.status === 'mismatch') {
        rejectionReasons.push(
          `Required attribute "${canonKey}" mismatch: expected [${expectedValues.join(' | ')}], found [${evalRes.observed.join(', ')}]`
        );
      } else if (evalRes.status === 'unknown') {
        unknownReasons.push(`Required attribute "${canonKey}" could not be determined`);
      }
    }
  }

  // 4. Optional Preferred Attributes (ranking bonus only — NEVER rejects)
  const preferredMatches: Array<{ key: string; value: string }> = [];
  let preferenceScore = 0;

  for (const [rawKey, prefValues] of Object.entries(spec.preferred || {})) {
    const canonKey = canonicalizeAttributeKey(rawKey);
    const observed = collectObservedAttributeValues(canonKey, product, variant);
    const searchPool = [
      ...observed.values,
      variant.label,
      variant.rawTitle,
      product.title,
    ].filter((v): v is string => Boolean(v));

    for (let idx = 0; idx < prefValues.length; idx++) {
      const pref = prefValues[idx];
      const matched = searchPool.some((val) => attributeValuesMatch(canonKey, val, pref));
      if (matched) {
        preferredMatches.push({ key: canonKey, value: pref });
        // Earlier preferences in the list score slightly higher
        preferenceScore += Math.max(1, prefValues.length - idx);
        break;
      }
    }
  }

  // 5. Final classification
  const hasMismatch =
    rejectionReasons.length > 0 ||
    productIdentityStatus === 'mismatch' ||
    productTypeStatus === 'mismatch' ||
    productTypeStatus === 'excluded' ||
    requiredAttributes.some((a) => a.status === 'mismatch');

  const hasUnknownRequired = requiredAttributes.some((a) => a.status === 'unknown');

  let overallStatus: MatchEvaluation['overallStatus'];
  if (hasMismatch) {
    overallStatus = 'confirmed_mismatch';
  } else if (hasUnknownRequired) {
    overallStatus = 'unknown';
  } else {
    overallStatus = 'matched';
  }

  return {
    isProductMatch: productIdentityStatus === 'matched' && productTypeStatus !== 'mismatch' && productTypeStatus !== 'excluded',
    productIdentityStatus,
    productTypeStatus,
    detectedProductType: inferredType.productType,
    requiredAttributes,
    preferredMatches,
    preferenceScore,
    overallStatus,
    rejectionReasons,
    unknownReasons,
  };
}
