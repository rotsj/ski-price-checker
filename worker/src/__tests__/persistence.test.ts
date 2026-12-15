import assert from 'node:assert/strict';
import test from 'node:test';
import { formatNtfySummary } from '../ntfy';
import {
  buildProductSummaryItem,
  mergeWithPreviousVerifiedOffers,
  sortEvaluatedOffers,
} from '../persistence';
import type { EvaluatedOfferInput } from '../types';

function makeOffer(overrides: Partial<EvaluatedOfferInput>): EvaluatedOfferInput {
  return {
    productId: 1,
    offerKey: 'https://outnorth.se/fd#size=l',
    verificationStatus: 'verified_available',
    storeName: 'Outnorth',
    storeCountry: 'SE',
    source: 'prisjakt',
    productTitle: 'Oakley Flight Deck L',
    variantLabel: 'size: L / lens: Prizm Snow Torch Iridium',
    matchedSize: 'L',
    priceOriginal: 1399,
    currency: 'SEK',
    priceSek: 1399,
    shippingStatus: 'free',
    shippingSek: 0,
    confirmedTotalSek: 1399,
    deliveryEligible: 'yes',
    availability: 'in_stock',
    inStock: true,
    preferenceScore: 0,
    url: 'https://outnorth.se/fd',
    canonicalUrl: 'https://outnorth.se/fd',
    verifiedAt: '2026-01-01T10:00:00.000Z',
    checkedAt: '2026-01-01T10:00:00.000Z',
    ...overrides,
  };
}

test('unverified candidates NEVER outrank verified offers or trigger deal notifications', () => {
  const cheaperUnverified = makeOffer({
    offerKey: 'https://sketchy.se/fd#unverified',
    verificationStatus: 'unverified',
    storeName: 'Unverified Store',
    priceOriginal: 899,
    priceSek: 899,
    confirmedTotalSek: 899,
    inStock: false,
    verifiedAt: null,
  });

  const verified = makeOffer({
    offerKey: 'https://outnorth.se/fd#verified',
    verificationStatus: 'verified_available',
    storeName: 'Outnorth',
    priceOriginal: 1499,
    priceSek: 1499,
    confirmedTotalSek: 1499,
  });

  const sorted = sortEvaluatedOffers([cheaperUnverified, verified]);
  assert.equal(sorted[0].verificationStatus, 'verified_available');
  assert.equal(sorted[0].storeName, 'Outnorth');

  // If ONLY unverified exists, notification MUST NOT treat it as a target hit
  const summaryOnlyUnverified = buildProductSummaryItem(
    { name: 'Flight Deck L', brand: 'Oakley', target_price_sek: 1200 },
    [cheaperUnverified],
    null
  );
  assert.equal(summaryOnlyUnverified.bestTotalSek, null);
  assert.equal(summaryOnlyUnverified.unverifiedCount, 1);

  const msg = formatNtfySummary([summaryOnlyUnverified], 'cron', 'completed');
  assert.ok(!msg.title.includes('Deal Alert'));
  assert.ok(msg.body.includes('No verified in-stock offer'));
  assert.ok(msg.body.includes('1 unverified'));
});

test('mergeWithPreviousVerifiedOffers marks unrefreshed verified offer stale and updates when freshly unavailable', () => {
  const prevVerified = makeOffer({
    verifiedAt: '2026-01-01T08:00:00.000Z',
  });

  // Case 1: Retailer refresh fails -> previous verified preserved as stale
  const failedRefresh = makeOffer({
    offerKey: 'https://outnorth.se/fd#verification_failed',
    verificationStatus: 'verification_failed',
    priceOriginal: null,
    priceSek: null,
    confirmedTotalSek: null,
    inStock: false,
    availability: 'unknown',
    verifiedAt: null,
    errorMessage: 'HTTP 503',
  });

  const mergedOnFail = mergeWithPreviousVerifiedOffers(
    [failedRefresh],
    [prevVerified],
    'partial_failure',
    '2026-01-01T12:00:00.000Z'
  );
  const stale = mergedOnFail.find((o) => o.verificationStatus === 'stale');
  assert.ok(stale);
  assert.equal(stale?.verifiedAt, '2026-01-01T08:00:00.000Z');
  assert.equal(stale?.priceSek, 1399);

  // Case 2: Retailer explicitly verifies variant unavailable -> fresh evidence supersedes old verified offer
  const freshUnavailable = makeOffer({
    verificationStatus: 'verified_unavailable',
    availability: 'out_of_stock',
    inStock: false,
    verifiedAt: '2026-01-01T12:00:00.000Z',
  });
  const mergedOnOos = mergeWithPreviousVerifiedOffers(
    [freshUnavailable],
    [prevVerified],
    'completed',
    '2026-01-01T12:00:00.000Z'
  );
  assert.equal(mergedOnOos.some((o) => o.verificationStatus === 'stale'), false);
  assert.equal(mergedOnOos[0].verificationStatus, 'verified_unavailable');
});

test('formatNtfySummary reports failed runs, partial failures, and unknown shipping transparently', () => {
  const failedMsg = formatNtfySummary([], 'cron', 'failed', 'All 15 discovery sources failed');
  assert.equal(failedMsg.title, 'Ski Price Check Failed');
  assert.equal(failedMsg.priority, 'high');
  assert.ok(failedMsg.body.includes('All 15 discovery sources failed'));

  const unknownShipOffer = makeOffer({
    shippingStatus: 'unknown',
    shippingSek: null,
    confirmedTotalSek: null,
    priceSek: 1299,
  });
  const summary = buildProductSummaryItem(
    { name: 'Flight Deck L', brand: 'Oakley', target_price_sek: 1400 },
    [unknownShipOffer],
    null
  );
  const partialMsg = formatNtfySummary([summary], 'manual', 'partial_failure', '1/15 source failed');
  assert.ok(partialMsg.title.includes('(Partial)'));
  assert.ok(partialMsg.title.includes('Deal Alert'));
  assert.ok(partialMsg.body.includes('1299 SEK + shipping unknown'));
  assert.ok(partialMsg.body.includes('Warning (partial failure)'));
});
