import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePriceText, toSek } from '../currency.js';
import {
  evaluateProductAndVariantMatch,
  isDiscoveryCandidateRelevant,
} from '../domain/matcher.js';
import type { ExtractedProduct, ExtractedVariant } from '../domain/models.js';
import { inferProductType, tokenize } from '../domain/normalize.js';
import { resolveProductSpecification, type ProductSpecification, type WatchlistProduct } from '../domain/spec.js';
import { matchAvailableSize, matchesProductQuery } from '../matcher.js';

const sampleLegacyProduct: WatchlistProduct = {
  id: 1,
  name: '260 Tech Merino Base Layer',
  brand: 'Icebreaker',
  modelKeywords: '260 tech ls half zip',
  sizes: ['M', 'L'],
  negativeKeywords: 'kids junior women',
  targetPriceSek: 950,
};

const oakleyGogglesSpec: ProductSpecification = {
  brand: 'Oakley',
  productFamily: 'Flight Deck',
  model: 'Flight Deck',
  productType: 'goggles',
  required: {
    size: 'L',
    lens: {
      anyOf: ['Prizm Snow Torch Iridium', 'Prizm Snow Garnet'],
    },
  },
  preferred: {
    strapColour: ['black', 'navy'],
  },
  excluded: {
    productTypes: ['replacement_lens'],
  },
};

function makeExtractedProduct(overrides: Partial<ExtractedProduct>): ExtractedProduct {
  return {
    canonicalUrl: 'https://example.se/products/oakley-flight-deck',
    finalUrl: 'https://example.se/products/oakley-flight-deck',
    storeName: 'Example Store',
    storeCountry: 'SE',
    title: 'Oakley Flight Deck L Goggles',
    brand: 'Oakley',
    attributes: {},
    variants: [],
    siblingLinks: [],
    shipping: {
      status: 'unknown',
      amountOriginal: null,
      currency: null,
      amountSek: null,
      deliveryEligible: 'unknown',
    },
    mechanismsUsed: ['json_ld'],
    extractedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeVariant(overrides: Partial<ExtractedVariant>): ExtractedVariant {
  return {
    attributes: {},
    priceOriginal: 1599,
    currency: 'SEK',
    availability: 'in_stock',
    ...overrides,
  };
}

test('tokenize preserves meaningful single-character attributes S, M, L', () => {
  const tokens = tokenize('Oakley Flight Deck L / M');
  assert.ok(tokens.includes('l'));
  assert.ok(tokens.includes('m'));
  assert.ok(tokens.includes('flight'));
  assert.ok(tokens.includes('deck'));
});

test('matchesProductQuery backward-compat matches brand, model, and rejects negative keywords', () => {
  assert.equal(
    matchesProductQuery('Icebreaker M 260 Tech LS Half Zip Merino', sampleLegacyProduct),
    true
  );
  assert.equal(
    matchesProductQuery('Icebreaker Women 260 Tech LS Half Zip', sampleLegacyProduct),
    false
  );
  assert.equal(
    matchesProductQuery('Icebreaker Kids 260 Tech LS Half Zip', sampleLegacyProduct),
    false
  );
  assert.equal(
    matchesProductQuery('Devold 260 Tech LS Half Zip', sampleLegacyProduct),
    false
  );
});

test('discovery relevance does NOT discard Prisjakt size M listing when watching size L', () => {
  const res = isDiscoveryCandidateRelevant(
    'Oakley Flight Deck M Matte Black Prizm Snow Torch Iridium',
    oakleyGogglesSpec
  );
  assert.equal(res.relevant, true);
});

test('discovery relevance rejects explicit replacement lens listing', () => {
  const res = isDiscoveryCandidateRelevant(
    'Oakley Flight Deck L Replacement Lens Prizm Snow Torch Iridium',
    oakleyGogglesSpec
  );
  assert.equal(res.relevant, false);
});

test('inferProductType distinguishes complete goggles from replacement lenses (EN & SV)', () => {
  assert.equal(
    inferProductType(['Oakley Flight Deck L Skidglasögon Prizm Snow Torch']).productType,
    'goggles'
  );
  assert.equal(
    inferProductType(['Oakley Flight Deck L Extralins Prizm Snow Torch']).productType,
    'replacement_lens'
  );
  assert.equal(
    inferProductType(['Oakley Flight Deck L Replacement Lens Prizm Torch']).productType,
    'replacement_lens'
  );
  assert.equal(
    inferProductType(['Oakley Flight Deck L Goggles with Prizm Snow Torch Lens']).productType,
    'goggles'
  );
});

test('strict matcher accepts matching size L and anyOf lens, scores preferred strap colour', () => {
  const product = makeExtractedProduct({
    title: 'Oakley Flight Deck Goggles',
  });
  const variantBlack = makeVariant({
    label: 'L / Matte Black / Prizm Snow Torch Iridium',
    attributes: {
      size: 'L',
      lens: 'Prizm Snow Torch Iridium',
      strapColour: 'Matte Black',
    },
  });
  const variantRed = makeVariant({
    label: 'L / Red / Prizm Snow Garnet',
    attributes: {
      size: 'L',
      lens: 'Prizm Snow Garnet',
      strapColour: 'Red',
    },
  });

  const evalBlack = evaluateProductAndVariantMatch(product, variantBlack, oakleyGogglesSpec);
  assert.equal(evalBlack.overallStatus, 'matched');
  assert.ok(evalBlack.preferenceScore > 0);

  const evalRed = evaluateProductAndVariantMatch(product, variantRed, oakleyGogglesSpec);
  assert.equal(evalRed.overallStatus, 'matched');
  assert.equal(evalRed.preferenceScore, 0);
  assert.ok(evalBlack.preferenceScore > evalRed.preferenceScore);
});

test('strict matcher rejects size M when size L is required', () => {
  const product = makeExtractedProduct({ title: 'Oakley Flight Deck M Goggles' });
  const variant = makeVariant({
    attributes: { size: 'M', lens: 'Prizm Snow Torch Iridium' },
  });
  const evaluation = evaluateProductAndVariantMatch(product, variant, oakleyGogglesSpec);
  assert.equal(evaluation.overallStatus, 'confirmed_mismatch');
  assert.equal(
    evaluation.requiredAttributes.find((a) => a.key === 'size')?.status,
    'mismatch'
  );
});

test('strict matcher rejects wrong lens colour while accepting alias for expected lens', () => {
  const product = makeExtractedProduct({ title: 'Oakley Flight Deck L Goggles' });

  const wrongLens = evaluateProductAndVariantMatch(
    product,
    makeVariant({ attributes: { size: 'L', lens: 'Prizm Snow Sapphire Iridium' } }),
    oakleyGogglesSpec
  );
  assert.equal(wrongLens.overallStatus, 'confirmed_mismatch');

  const aliasLens = evaluateProductAndVariantMatch(
    product,
    makeVariant({ attributes: { size: 'Large', lens: 'Prizm Torch' } }),
    oakleyGogglesSpec
  );
  assert.equal(aliasLens.overallStatus, 'matched');
});

test('strict matcher marks missing mandatory attribute as unknown (not matched)', () => {
  const product = makeExtractedProduct({
    title: 'Oakley Flight Deck Goggles', // no size, no lens
  });
  const variant = makeVariant({
    attributes: { size: 'L' }, // lens missing!
  });
  const evaluation = evaluateProductAndVariantMatch(product, variant, oakleyGogglesSpec);
  assert.equal(evaluation.overallStatus, 'unknown');
  assert.equal(evaluation.requiredAttributes.find((a) => a.key === 'size')?.status, 'matched');
  assert.equal(evaluation.requiredAttributes.find((a) => a.key === 'lens')?.status, 'unknown');
});

test('strict matcher rejects replacement lens even when sharing model, size, and lens name', () => {
  const product = makeExtractedProduct({
    title: 'Oakley Flight Deck L Reservlins Prizm Snow Torch Iridium',
  });
  const variant = makeVariant({
    attributes: { size: 'L', lens: 'Prizm Snow Torch Iridium' },
  });
  const evaluation = evaluateProductAndVariantMatch(product, variant, oakleyGogglesSpec);
  assert.equal(evaluation.overallStatus, 'confirmed_mismatch');
  assert.equal(evaluation.productTypeStatus, 'excluded');
});

test('strict matcher is category-agnostic (works for helmets, jackets, gloves)', () => {
  const helmetSpec: ProductSpecification = {
    brand: 'POC',
    model: 'Obex MIPS',
    productType: 'helmet',
    required: {
      size: { anyOf: ['M/L', 'L'] },
      colour: 'black',
    },
    excluded: {
      productTypes: ['replacement_part'],
    },
  };

  const helmetProd = makeExtractedProduct({
    brand: 'POC',
    title: 'POC Obex MIPS Skidhjälm',
  });
  const matchingHelmet = evaluateProductAndVariantMatch(
    helmetProd,
    makeVariant({ attributes: { size: 'M/L', colour: 'Matt Svart' } }),
    helmetSpec
  );
  assert.equal(matchingHelmet.overallStatus, 'matched');

  const earpads = evaluateProductAndVariantMatch(
    makeExtractedProduct({ brand: 'POC', title: 'POC Obex MIPS Ear Pads' }),
    makeVariant({ attributes: { size: 'M/L', colour: 'Black' } }),
    helmetSpec
  );
  assert.equal(earpads.overallStatus, 'confirmed_mismatch');
});

test('resolveProductSpecification upgrades legacy watchlist product cleanly', () => {
  const spec = resolveProductSpecification(sampleLegacyProduct);
  assert.equal(spec.brand, 'Icebreaker');
  assert.deepEqual(spec.required.size, { anyOf: ['M', 'L'] });
  assert.deepEqual(spec.excluded?.keywords, ['kids', 'junior', 'women']);
});

test('matchAvailableSize matches exact and aliased sizes', () => {
  assert.equal(matchAvailableSize(['S', 'Medium', 'XL'], ['M', 'L']), 'M');
  assert.equal(matchAvailableSize(['EU 42', 'EU 43'], ['42']), null);
  assert.equal(matchAvailableSize(['EU 42 / UK 8', 'EU 43'], ['EU 42']), 'EU 42');
  assert.equal(matchAvailableSize(['S', 'XL'], ['M', 'L']), null);
});

test('parsePriceText and toSek parse Nordic price formats and convert currencies', () => {
  assert.deepEqual(parsePriceText('1 299 kr'), { amount: 1299, currency: 'SEK' });
  assert.deepEqual(parsePriceText('1.299,50 NOK'), { amount: 1299.5, currency: 'NOK' });
  assert.deepEqual(parsePriceText('€89.90'), { amount: 89.9, currency: 'EUR' });

  const rates = { SEK: 1, NOK: 0.98, DKK: 1.5, EUR: 11.4 };
  assert.equal(toSek(100, 'EUR', rates), 1140);
  assert.equal(toSek(1000, 'NOK', rates), 980);
});
