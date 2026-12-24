import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { createSessionCookie } from '../auth';
import worker from '../index';
import { formatNtfySummary } from '../ntfy';
import {
  buildProductSummaryItem,
  mergeWithPreviousVerifiedOffers,
  sortEvaluatedOffers,
} from '../persistence';
import type { Env, EvaluatedOfferInput } from '../types';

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

test('foreign stores require Swedish delivery and old clickouts never trigger alerts', () => {
  const product = { name: 'Flight Deck', brand: 'Oakley', target_price_sek: 2000 };
  const foreign = makeOffer({ storeCountry: 'EU', currency: 'EUR', url: 'https://store.de/fd' });
  assert.equal(buildProductSummaryItem(product, [foreign], null).bestStore, foreign.storeName);
  for (const offer of [
    makeOffer({ deliveryEligible: 'no' }),
    makeOffer({ deliveryEligible: 'unknown', currency: 'EUR' }),
    makeOffer({ ...foreign, deliveryEligible: 'unknown' }),
    makeOffer({ offerKey: 'prisjakt::store::1399' }),
    makeOffer({ url: 'https://www.prisjakt.nu/go-to-shop/abc' }),
    makeOffer({ url: 'javascript:alert(1)' }),
  ]) {
    const summary = buildProductSummaryItem(product, [offer], null);
    assert.equal(summary.bestUrl, null);
    assert.equal(summary.bestTotalSek, null);
    assert.equal(summary.unverifiedCount, 1);
    const merged = mergeWithPreviousVerifiedOffers([offer], [makeOffer({ offerKey: offer.offerKey })],
      'partial_failure', new Date().toISOString());
    assert.deepEqual(merged.map(o => o.verificationStatus), ['unverified']);
  }
});

// Run the actual Worker routes and SQL on a fresh in-memory copy of both migrations.
async function setupWorker() {
  const db = new DatabaseSync(':memory:');
  for (const file of ['0001_init.sql', '0002_redesign_schema.sql']) {
    db.exec(readFileSync(new URL('../../migrations/' + file, import.meta.url), 'utf8'));
  }
  db.exec(`INSERT INTO products(name, brand, model_keywords, sizes_json)
    VALUES ('Flight Deck', 'Oakley', 'Flight Deck', '["L"]')`);
  const env = {
    SESSION_SECRET: 'test',
    SCRAPER_API_SECRET: 'scraper',
    DB: {
      prepare(query: string) {
        const sql = db.prepare(query);
        let params: SQLInputValue[] = [];
        return {
          bind(...args: SQLInputValue[]) { params = args; return this; },
          all() { return { results: sql.all(...params) }; },
          first() { return sql.get(...params); },
          run() { return { meta: { last_row_id: sql.run(...params).lastInsertRowid } }; },
        };
      },
      batch(statements: {run(): unknown}[]) { return statements.map(s => s.run()); },
    },
  } as unknown as Env;
  const cookie = await createSessionCookie('test', true);
  async function api(path: string, payload?: object) {
    const res = await worker.fetch(new Request('https://worker.test/api/' + path, {
      method: payload ? 'POST' : 'GET',
      headers: { Cookie: cookie, Authorization: 'Bearer scraper' },
      body: payload ? JSON.stringify(payload) : undefined,
    }), env);
    assert.equal(res.status, 200);
    return res.json();
  }
  return { db, api };
}

test('recent retailer links survive empty runs but live prices do not', async t => {
  const { db, api } = await setupWorker();
  t.after(() => db.close());
  const offer = makeOffer({ verifiedAt: new Date().toISOString() });
  await api('scraper/results', { evaluatedOffers: [offer] });
  assert.equal((await api('products')).products[0].bestOffer.price_sek, 1399);
  await api('scraper/results', { status: 'failed' });
  assert.equal((await api('products')).products[0].bestStaleOffer.price_sek, 1399);
  await api('scraper/results', { status: 'completed', evaluatedOffers: [] });
  await api('scraper/results', { status: 'failed' });
  assert.deepEqual((await api('products')).products[0].offers, []);
  const details = await api('products/1/history');
  assert.deepEqual(details.evaluations, []);
  assert.equal(details.history.length, 1);
  assert.deepEqual((await api('scraper/watchlist')).products[0].retailerUrls, [offer.url]);
});

test('old Prisjakt-only D1 data remains available as unverified, outside deal history', async t => {
  const { db, api } = await setupWorker();
  t.after(() => db.close());
  await api('scraper/results', { evaluatedOffers: [makeOffer({ verifiedAt: new Date().toISOString() })] });
  db.exec("UPDATE offer_evaluations SET offer_key = 'prisjakt::store::1399'");
  const product = (await api('products')).products[0];
  assert.equal(product.bestOffer, null);
  assert.equal(product.counts.unverified, 1);
  const details = await api('products/1/history');
  assert.equal(details.evaluations[0].verification_status, 'unverified');
  assert.equal(details.evaluations[0].verified_at, null);
  assert.deepEqual(details.history, []);
  assert.deepEqual((await api('scraper/watchlist')).products[0].retailerUrls, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM price_history').get()?.n, 1);
});

test('watchlist URL refresh is bounded, deduplicated and excludes unsafe and expired URLs', async t => {
  const { db, api } = await setupWorker();
  t.after(() => db.close());
  const urls = Array.from({ length: 7 }, (_, i) => 'https://outnorth.se/fd?variant=' + i);
  const invalid = ['https://www.prisjakt.nu/go-to-shop/789', 'https://www.google.se/url?foo',
    'https://127.0.0.1/p', 'https://user@outnorth.se/fd', 'http://outnorth.se/fd'];
  const offers = [...invalid, urls[0], ...urls].map((url, i) => makeOffer({
    url, canonicalUrl: url, offerKey: url + '#' + i,
    verificationStatus: 'verified_unavailable', inStock: false, availability: 'out_of_stock',
    verifiedAt: new Date(Date.now() - i * 1000).toISOString(),
  }));
  await api('scraper/results', { evaluatedOffers: offers });
  const links = async () => (await api('scraper/watchlist')).products[0].retailerUrls;
  assert.deepEqual(await links(), urls.slice(0, 5));
  db.exec("UPDATE offer_evaluations SET verified_at = datetime('now', '-31 days')");
  assert.deepEqual(await links(), []);
});
