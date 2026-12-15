import assert from 'node:assert/strict';
import test from 'node:test';
import { extractProductFromHtml, selectRelevantSiblingLinks } from '../extraction/extractor.js';
import { extractShippingFromText } from '../extraction/shipping.js';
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
  assert.equal(extracted.shipping.status, 'confirmed');
  assert.equal(extracted.shipping.amountOriginal, 49);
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
