import assert from 'node:assert/strict';
import test from 'node:test';
import { extractProductFromHtml, selectRelevantSiblingLinks } from '../extraction/extractor.js';
import { extractShippingFromText } from '../extraction/shipping.js';
import { verifyExtractedProduct } from '../pipeline/verify.js';
import type { ProductSpecification } from '../domain/spec.js';

test('JSON-LD ProductGroup extracts variant-specific prices, availability, and shipping', () => {
  const html = `<!doctype html><html><head>
    <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "ProductGroup",
      "name": "Oakley Flight Deck Goggles",
      "brand": { "@type": "Brand", "name": "Oakley" },
      "hasVariant": [
        {
          "@type": "Product",
          "name": "Oakley Flight Deck M Prizm Snow Torch Iridium",
          "size": "M",
          "sku": "OO7064-41",
          "additionalProperty": [{ "@type": "PropertyValue", "name": "Lens", "value": "Prizm Snow Torch Iridium" }],
          "offers": {
            "@type": "Offer",
            "price": 1299,
            "priceCurrency": "SEK",
            "availability": "https://schema.org/InStock",
            "shippingDetails": {
              "@type": "OfferShippingDetails",
              "shippingDestination": { "@type": "DefinedRegion", "addressCountry": "SE" },
              "shippingRate": { "@type": "MonetaryAmount", "value": 49, "currency": "SEK" }
            }
          }
        },
        {
          "@type": "Product",
          "name": "Oakley Flight Deck L Prizm Snow Torch Iridium",
          "size": "L",
          "sku": "OO7050-33",
          "additionalProperty": [{ "@type": "PropertyValue", "name": "Lens", "value": "Prizm Snow Torch Iridium" }],
          "offers": {
            "@type": "Offer",
            "price": 1599,
            "priceCurrency": "SEK",
            "availability": "https://schema.org/InStock"
          }
        }
      ]
    }
    </script>
  </head><body><h1>Oakley Flight Deck</h1></body></html>`;

  const extracted = extractProductFromHtml('https://outnorth.se/oakley/flight-deck', html);
  assert.deepEqual(extracted.mechanismsUsed, ['json_ld']);
  assert.equal(extracted.variants.length, 2);

  const variantM = extracted.variants.find((v) => v.attributes.size === 'M');
  const variantL = extracted.variants.find((v) => v.attributes.size === 'L');
  assert.equal(variantM?.priceOriginal, 1299);
  assert.equal(variantL?.priceOriginal, 1599);
  assert.equal(variantL?.availability, 'in_stock');
  assert.equal(variantM?.shipping?.status, 'confirmed');
  assert.equal(variantM?.shipping?.amountOriginal, 49);
  assert.equal(variantL?.shipping, undefined);
  assert.equal(extracted.shipping.status, 'unknown', 'M shipping must not propagate to L');
});

test('JSON-LD missing availability is treated as unknown, NEVER in_stock', () => {
  const html = `<html><head><script type="application/ld+json">
    {
      "@type": "Product",
      "name": "Oakley Flight Deck L Goggles",
      "brand": "Oakley",
      "size": "L",
      "offers": { "@type": "Offer", "price": 1499, "priceCurrency": "SEK" }
    }
  </script></head><body><h1>Oakley Flight Deck L</h1></body></html>`;

  const extracted = extractProductFromHtml('https://shop.se/p/1', html);
  assert.equal(extracted.variants[0].availability, 'unknown');
});

test('Shopify embedded product JSON extracts multi-lens and multi-size variants with independent prices and stock', () => {
  const shopifyJson = JSON.stringify({
    title: 'Oakley Flight Deck Goggles',
    vendor: 'Oakley',
    type: 'goggles',
    options: ['Size', 'Lens', 'Strap Colour'],
    variants: [
      {
        id: 101,
        title: 'M / Prizm Snow Torch Iridium / Matte Black',
        option1: 'M',
        option2: 'Prizm Snow Torch Iridium',
        option3: 'Matte Black',
        price: 119900,
        available: true,
        sku: 'FD-M-TORCH',
      },
      {
        id: 102,
        title: 'L / Prizm Snow Torch Iridium / Matte Black',
        option1: 'L',
        option2: 'Prizm Snow Torch Iridium',
        option3: 'Matte Black',
        price: 149900,
        available: true,
        sku: 'FD-L-TORCH',
      },
      {
        id: 103,
        title: 'L / Prizm Snow Garnet / Navy',
        option1: 'L',
        option2: 'Prizm Snow Garnet',
        option3: 'Navy',
        price: 134900,
        available: true,
        sku: 'FD-L-GARNET',
      },
      {
        id: 104,
        title: 'L / Prizm Snow Sapphire / White',
        option1: 'L',
        option2: 'Prizm Snow Sapphire',
        option3: 'White',
        price: 124900,
        available: false,
        sku: 'FD-L-SAPPHIRE',
      },
    ],
  });

  const html = `<html><body>
    <h1>Oakley Flight Deck Goggles</h1>
    <script type="application/json" data-product-json>${shopifyJson}</script>
  </body></html>`;

  const extracted = extractProductFromHtml('https://skistore.se/products/oakley-flight-deck', html);
  assert.deepEqual(extracted.mechanismsUsed, ['embedded_state']);
  assert.equal(extracted.variants.length, 4);

  const torchL = extracted.variants.find((v) => v.sku === 'FD-L-TORCH');
  const garnetL = extracted.variants.find((v) => v.sku === 'FD-L-GARNET');
  const sapphireL = extracted.variants.find((v) => v.sku === 'FD-L-SAPPHIRE');

  assert.equal(torchL?.priceOriginal, 1499);
  assert.equal(torchL?.availability, 'in_stock');
  assert.equal(garnetL?.priceOriginal, 1349);
  assert.equal(garnetL?.availability, 'in_stock');
  assert.equal(sapphireL?.availability, 'out_of_stock');
});

test('HTML extractor marks "(slutsåld)" size buttons as out_of_stock (regression for old base.ts bug)', () => {
  const html = `<html><body>
    <span class="brand">Oakley</span>
    <h1>Flight Deck Goggles Prizm Snow Torch Iridium</h1>
    <div class="product-price">1 399 kr</div>
    <button class="size-option active" data-size="M">M</button>
    <button class="size-option" data-size="L">L (slutsåld)</button>
    <button>Lägg i varukorg</button>
  </body></html>`;

  const extracted = extractProductFromHtml('https://shop.se/p/flight-deck', html);
  const vM = extracted.variants.find((v) => v.attributes.size === 'M');
  const vL = extracted.variants.find((v) => v.attributes.size === 'L');
  assert.equal(vM?.availability, 'in_stock');
  assert.equal(vL?.availability, 'out_of_stock');
});

test('HTML extractor discovers sibling variant URL links (separate pages per size)', () => {
  const html = `<html><body>
    <span class="brand">Oakley</span>
    <h1>Flight Deck M Goggles Prizm Snow Torch Iridium</h1>
    <div class="product-price">1 399 kr</div>
    <a class="size-link active" data-size="M" href="/oakley-flight-deck-m">M</a>
    <a class="size-link" data-size="L" href="/oakley-flight-deck-l">L</a>
  </body></html>`;

  const extracted = extractProductFromHtml('https://retailer.se/oakley-flight-deck-m', html);
  assert.equal(extracted.siblingLinks.length, 1);
  assert.equal(extracted.siblingLinks[0].url, 'https://retailer.se/oakley-flight-deck-l');

  const spec: ProductSpecification = {
    brand: 'Oakley',
    model: 'Flight Deck',
    required: { size: 'L' },
  };
  const relevant = selectRelevantSiblingLinks(
    extracted.siblingLinks,
    spec,
    new Set(['https://retailer.se/oakley-flight-deck-m'])
  );
  assert.equal(relevant.length, 1);
  assert.equal(relevant[0].url, 'https://retailer.se/oakley-flight-deck-l');
});

test('extractShippingFromText distinguishes confirmed shipping, free shipping, non-delivery, and unknown', () => {
  const unknown = extractShippingFromText('Oakley Flight Deck L 1499 kr i lager', 'SEK', 'SE', 1499);
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.amountOriginal, null);
  assert.equal(unknown.amountSek, null);

  const confirmed = extractShippingFromText('Frakt: 59 kr. Snabb leverans.', 'SEK', 'SE', 899);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.amountOriginal, 59);

  const freeThresholdMet = extractShippingFromText('Fri frakt över 999 kr', 'SEK', 'SE', 1299);
  assert.equal(freeThresholdMet.status, 'free');
  assert.equal(freeThresholdMet.amountSek, 0);

  const freeThresholdNotMet = extractShippingFromText('Fri frakt över 999 kr', 'SEK', 'SE', 599);
  assert.equal(freeThresholdNotMet.status, 'unknown');

  const noDelivery = extractShippingFromText('Levererar endast inom Norge', 'NOK', 'SE', 1499);
  assert.equal(noDelivery.deliveryEligible, 'no');
});

function verifyRetailerPage(url: string, html: string) {
  const product = extractProductFromHtml(url, html, { storeCountry: 'SE' });
  return verifyExtractedProduct(
    {
      productId: 99,
      candidateKey: 'fixture',
      rawUrl: url,
      titleHint: '',
      provenance: [],
    },
    product,
    { brand: 'Oakley', model: 'Flight Deck', required: { size: 'L' }, destinationCountry: 'SE' },
    { SEK: 1, EUR: 11, DKK: 1.5, NOK: 0.98 }
  ).offers[0];
}

function productHtml(offer: Record<string, unknown>, text = '') {
  return '<script type="application/ld+json">' + JSON.stringify({
    '@type': 'Product',
    name: 'Oakley Flight Deck L',
    size: 'L',
    offers: { '@type': 'Offer', price: 99, availability: 'InStock', ...offer },
  }) + '</script><p>' + text + '</p>';
}

test('European retailer verifies Sweden delivery, converts both prices, and resolves a relative product URL', () => {
  const offer = verifyRetailerPage('https://retailer.de/shop/flight', productHtml({
    priceCurrency: 'EUR',
    url: '?size=L',
    shippingDetails: [
      { shippingDestination: { addressCountry: 'DE' }, shippingRate: { value: 0, currency: 'EUR' } },
      { shippingDestination: { addressCountry: ['FI', 'SE'] }, shippingRate: { value: 5.5, currency: 'EUR' } },
    ],
  }));
  assert.equal(offer.storeCountry, 'EU', 'a search hint cannot override the final storefront');
  assert.equal(offer.verificationStatus, 'verified_available');
  assert.equal(offer.deliveryEligible, 'yes');
  assert.equal(offer.priceSek, 1089);
  assert.equal(offer.confirmedTotalSek, 1149.5);
  assert.equal(offer.url, 'https://retailer.de/shop/flight?size=L');
});

test('Generic rates, domestic-only shipping and explicit exclusions do not qualify foreign offers', () => {
  for (const [shippingDetails, text] of [
    [undefined, 'Free shipping'],
    [{ shippingRate: { value: 0, currency: 'EUR' } }, ''],
    [{ shippingDestination: { addressCountry: 'DE' } }, 'Free shipping'],
    [{ shippingDestination: { addressCountry: 'SE' }, doesNotShip: true }, 'Free shipping'],
    [{ shippingDestination: { addressCountry: 'SE' } }, 'We do not ship to Sweden.'],
    [undefined, 'No shipping to Sweden'],
    [undefined, 'Do you ship to Sweden?'],
  ] as const) {
    const offer = verifyRetailerPage('https://shop.de/p/1', productHtml({
      priceCurrency: 'EUR', shippingDetails,
    }, text));
    assert.equal(offer.verificationStatus, 'unverified');
    assert.equal(offer.inStock, false);
    assert.equal(offer.confirmedTotalSek, null);
  }
});

test('Delivery denials before and after the destination override positive shipping metadata', () => {
  for (const text of [
    'We do not currently ship to Sweden.',
    'Shipping to Sweden is not supported.',
    'We are unable to ship to Sweden.',
    'We do not offer delivery to Sweden.',
    'Leverans till Sverige erbjuds inte.',
    'Vi kan inte leverera till Sverige.',
  ]) {
    const offer = verifyRetailerPage('https://shop.eu/p/1', productHtml({
      priceCurrency: 'EUR',
      shippingDetails: { shippingDestination: { addressCountry: 'SE' } },
    }, text));
    assert.equal(offer.deliveryEligible, 'no', text);
    assert.equal(offer.verificationStatus, 'unverified', text);
  }
});

test('A recommended product cannot supply a cheaper price under the main product title', () => {
  const main = productHtml({ priceCurrency: 'SEK', price: 1400, url: '/flight-deck' });
  const recommendation = productHtml({ priceCurrency: 'SEK', price: 79, url: '/socks' })
    .replace('Oakley Flight Deck L', 'Generic Socks L');
  const extracted = extractProductFromHtml('https://shop.se/flight-deck', main + recommendation);
  assert.equal(extracted.variants.length, 1);
  assert.equal(extracted.variants[0].priceOriginal, 1400);
  assert.equal(extracted.variants[0].url, 'https://shop.se/flight-deck');
});

test('English and Swedish delivery confirmation permits cross-border items without inventing a shipping cost', () => {
  for (const text of [
    'We ship to Sweden',
    'Leverans till Sverige',
    'Shipping to Sweden. Free shipping in Germany.',
    'We deliver to Sweden but not Norway.',
    'Shipping to Sweden, no extra duties.',
  ]) {
    const offer = verifyRetailerPage('https://shop.eu/p/1', productHtml({ priceCurrency: 'EUR' }, text));
    assert.equal(offer.verificationStatus, 'verified_available');
    assert.equal(offer.deliveryEligible, 'yes');
    assert.equal(offer.shippingStatus, 'unknown');
    assert.equal(offer.confirmedTotalSek, null);
  }
});

test('Destination-specific text shipping rates are converted with the item price', () => {
  const offer = verifyRetailerPage('https://shop.eu/p/1',
    productHtml({ priceCurrency: 'EUR' }, 'Shipping to Sweden: €9.90'));
  assert.equal(offer.deliveryEligible, 'yes');
  assert.equal(offer.shippingSek, 108.9);
  assert.equal(offer.confirmedTotalSek, 1197.9);
});

test('Swedish storefronts cannot override explicit non-delivery or unsupported currencies', () => {
  const url = 'https://shop.se/p/1';
  const excluded = verifyRetailerPage(url, productHtml({ priceCurrency: 'SEK' }, 'Vi levererar inte till Sverige'));
  assert.equal(excluded.deliveryEligible, 'no');
  assert.equal(excluded.verificationStatus, 'unverified');
  assert.equal(verifyRetailerPage(url, productHtml({ priceCurrency: 'EUR' })).verificationStatus, 'unverified');
  for (const priceCurrency of ['USD', 'GBP', 'PLN']) {
    const unknown = verifyRetailerPage(url, productHtml({ priceCurrency }, 'We ship to Sweden'));
    assert.equal(unknown.verificationStatus, 'unverified');
    assert.equal(unknown.priceSek, null);
  }
});

test('Unknown stores must specify currency even with explicit shipping to Sweden', () => {
  const url = 'https://shop.eu/p/1';
  for (const html of [
    productHtml({}, 'We ship to Sweden'),
    '<h1>Oakley Flight Deck L</h1><p class="product-price">99.00</p>In stock. We ship to Sweden',
    '<script type="application/json" data-product-json>{"title":"Oakley Flight Deck L","variants":[{"price":9900,"available":true}]}</script>We ship to Sweden',
  ]) {
    const offer = verifyRetailerPage(url, html);
    assert.equal(offer.verificationStatus, 'unverified');
    assert.equal(offer.priceSek, null);
  }
});

test('Shopify EUR minor units below 10000 use the advertised currency and convert correctly', () => {
  const html = '<script type="application/json" data-product-json>' + JSON.stringify({
    title: 'Oakley Flight Deck L',
    currency: 'EUR',
    variants: [{ price: 9900, available: true }],
  }) + '</script>Ships to Sweden';
  const offer = verifyRetailerPage('https://shop.eu/p/1', html);
  assert.equal(offer.priceOriginal, 99);
  assert.equal(offer.priceSek, 1089);
  assert.equal(offer.verificationStatus, 'verified_available');
});

test('An international retailer may assume local delivery only for its configured Swedish storefront', () => {
  const html = productHtml({ priceCurrency: 'SEK' });
  assert.equal(verifyRetailerPage('https://www.boozt.com/se/sv/oakley/flight', html).verificationStatus,
    'verified_available');
  assert.equal(verifyRetailerPage('https://www.boozt.com/dk/da/oakley/flight', html).verificationStatus,
    'unverified');
});

test('Variant and sibling links stay on the original retailer and exclude unsafe schemes or credentials', () => {
  const url = 'https://retailer.se/product';
  for (const href of ['javascript:alert(1)', '//elsewhere.se/p/1', 'https://user@retailer.se/p/1']) {
    const result = extractProductFromHtml(url, productHtml({ url: href, priceCurrency: 'SEK' }) +
      '<a data-size="L" href="' + href + '">L</a>');
    assert.equal(result.variants.length, 0);
    assert.equal(result.siblingLinks.length, 0);
  }
});
