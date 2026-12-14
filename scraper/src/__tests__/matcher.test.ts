import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePriceText, toSek } from '../currency.js';
import { matchAvailableSize, matchesProductQuery } from '../matcher.js';
import type { WatchlistProduct } from '../types.js';

const sampleProduct: WatchlistProduct = {
  id: 1,
  name: '260 Tech Merino Base Layer',
  brand: 'Icebreaker',
  modelKeywords: '260 tech ls half zip',
  sizes: ['M', 'L'],
  negativeKeywords: 'kids junior women',
  targetPriceSek: 950,
};

test('matchesProductQuery matches brand and model keywords', () => {
  assert.equal(
    matchesProductQuery('Icebreaker M 260 Tech LS Half Zip Merino', sampleProduct),
    true
  );
});

test('matchesProductQuery rejects negative keywords', () => {
  assert.equal(
    matchesProductQuery('Icebreaker Women 260 Tech LS Half Zip', sampleProduct),
    false
  );
  assert.equal(
    matchesProductQuery('Icebreaker Kids 260 Tech LS Half Zip', sampleProduct),
    false
  );
});

test('matchesProductQuery rejects wrong brand', () => {
  assert.equal(
    matchesProductQuery('Devold 260 Tech LS Half Zip', sampleProduct),
    false
  );
});

test('matchAvailableSize matches exact and aliased sizes', () => {
  assert.equal(matchAvailableSize(['S', 'Medium', 'XL'], ['M', 'L']), 'M');
  assert.equal(matchAvailableSize(['EU 42', 'EU 43'], ['42']), null);
  assert.equal(matchAvailableSize(['EU 42 / UK 8', 'EU 43'], ['EU 42']), 'EU 42');
  assert.equal(matchAvailableSize(['S', 'XL'], ['M', 'L']), null);
});

test('parsePriceText parses Nordic price formats', () => {
  assert.deepEqual(parsePriceText('1 299 kr'), { amount: 1299, currency: 'SEK' });
  assert.deepEqual(parsePriceText('1.299,50 NOK'), { amount: 1299.5, currency: 'NOK' });
  assert.deepEqual(parsePriceText('€89.90'), { amount: 89.9, currency: 'EUR' });
});

test('toSek converts foreign currencies', () => {
  const rates = { SEK: 1, NOK: 0.98, DKK: 1.5, EUR: 11.4 };
  assert.equal(toSek(100, 'EUR', rates), 1140);
  assert.equal(toSek(1000, 'NOK', rates), 980);
});
