import type { BrowserContext, Page } from 'playwright';
import type { CandidateRejectionRecord, DiscoveryCandidate } from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';
import {
  buildCandidateFromDirectCard,
  buildCandidateFromPrisjaktOffer,
  buildPrisjaktSearchUrl,
  filterPrisjaktSearchCards,
  parsePrisjaktAnchorOfferText,
  parsePrisjaktOfferRows,
  parsePrisjaktSearchCards,
  type RawPrisjaktOfferRow,
  type RawPrisjaktSearchCard,
} from './prisjakt-parser.js';
import type { DiscoveryBudget, DiscoverySource, DiscoverySourceOutput } from './types.js';

export async function dismissPrisjaktCookies(page: Page): Promise<void> {
  const selectors = [
    'button:has-text("Acceptera alla")',
    'button:has-text("Acceptera")',
    'button:has-text("Godkänn alla")',
    'button:has-text("Accept all")',
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 1000 })) {
        await btn.click({ timeout: 1200 });
        await page.waitForTimeout(400);
        return;
      }
    } catch {
      // ignore
    }
  }
}

async function scrollSearchResults(page: Page, maxScrollSteps: number): Promise<void> {
  let prevCount = 0;
  for (let i = 0; i < maxScrollSteps; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1200);
    const count = await page.evaluate(() => {
      const listItems = document.querySelectorAll('[data-test="SearchResultList"] li');
      if (listItems.length > 0) return listItems.length;
      return document.querySelectorAll('a[href*="produkt.php"], a[href*="go-to-shop"]').length;
    });
    if (count === prevCount && i >= 1) {
      break;
    }
    prevCount = count;
  }
}

async function extractRawSearchCards(page: Page): Promise<RawPrisjaktSearchCard[]> {
  return page.evaluate(() => {
    const cards: RawPrisjaktSearchCard[] = [];
    const listItems = Array.from(
      document.querySelectorAll('[data-test="SearchResultList"] li')
    );

    if (listItems.length > 0) {
      for (const item of listItems) {
        const productLink = item.querySelector('a[href*="produkt"]') as HTMLAnchorElement | null;
        const storeLink = item.querySelector('a[href*="go-to-shop"]') as HTMLAnchorElement | null;
        const nameEl =
          item.querySelector('[data-test="ProductCardProductName"]') ||
          item.querySelector('p.font-heavy.text-s') ||
          item.querySelector('h2, h3') ||
          productLink;
        const name = (nameEl?.textContent || productLink?.getAttribute('aria-label') || '').trim();
        if (!name) continue;

        const fullText = (item.textContent || '').replace(/\s+/g, ' ').trim();
        const priceLabelEl = item.querySelector('[data-test="PriceLabel"]');
        const heaviestEl = item.querySelector('.font-heaviest');
        let priceText = priceLabelEl?.textContent?.trim() || '';
        if (!priceText || !/\d/.test(priceText)) {
          const heaviestTxt = heaviestEl?.textContent?.trim() || '';
          if (/\d/.test(heaviestTxt)) {
            priceText = heaviestTxt;
          }
        }
        if (!priceText) {
          const priceMatch = fullText.match(/(\d[\d\s\u00a0.]*(?:,\d{1,2})?)\s*(?:kr|SEK|NOK|DKK|€|EUR)/i);
          if (priceMatch) priceText = priceMatch[0].trim();
        }

        const hosEl = item.querySelector('p.text-xs.mt-25');
        let storeText = hosEl?.textContent?.trim() || '';
        if (!storeText) {
          const hosMatch = fullText.match(/hos\s+(.+?)(?:\+\d+\s*butik|Gå till butik|$)/i);
          if (hosMatch) storeText = `hos ${hosMatch[1].trim()}`;
        }

        const cardDiv =
          item.querySelector('div[role="link"]') ||
          item.querySelector('div[class*="product-card"]') ||
          item.firstElementChild;
        const outerCls = cardDiv?.getAttribute('class') || '';

        cards.push({
          name,
          productHref: productLink?.getAttribute('href') || undefined,
          shopHref: storeLink?.getAttribute('href') || undefined,
          priceText: priceText || undefined,
          storeText: storeText || undefined,
          grayedOut: /opacity/i.test(outerCls),
          hasGoToShop: Boolean(storeLink),
        });
      }
      return cards;
    }

    // Fallback when SearchResultList test-id is absent
    const links = Array.from(
      document.querySelectorAll('a[href*="produkt.php"], a[href*="product.php"]')
    ).filter((a) => !a.closest('header, nav, footer')) as HTMLAnchorElement[];

    for (const a of links.slice(0, 30)) {
      const container = a.closest('article, li, [class*="product" i], [class*="card" i]');
      const name = (
        a.querySelector('[data-test="ProductCardProductName"]')?.textContent ||
        a.textContent ||
        a.getAttribute('aria-label') ||
        container?.textContent ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (!name) continue;
      cards.push({
        name,
        productHref: a.getAttribute('href') || a.href,
      });
    }

    return cards;
  });
}

async function extractRawOfferRows(page: Page, maxOffers: number): Promise<{
  noStores: boolean;
  rows: RawPrisjaktOfferRow[];
}> {
  return page.evaluate((limit) => {
    const bodyText = document.body?.innerText || '';
    const noStores = /ingen butik säljer denna produkt/i.test(bodyText);
    const rows: RawPrisjaktOfferRow[] = [];

    const priceRows = Array.from(document.querySelectorAll('[data-test="PriceRow"]'));
    if (priceRows.length > 0) {
      for (const row of priceRows) {
        if (rows.length >= limit) break;
        let storeName = '';
        for (const span of Array.from(row.querySelectorAll('span'))) {
          const cls = typeof span.className === 'string' ? span.className : '';
          if (cls.includes('StoreInfoTitle')) {
            storeName = (span.textContent || '').trim();
            break;
          }
        }
        const shopLink =
          (row.querySelector('a[href*="go-to-shop"]') as HTMLAnchorElement | null) ||
          (row.querySelector('a[aria-label]') as HTMLAnchorElement | null);
        const offerTitle = (
          row.querySelector('a[aria-label]')?.getAttribute('aria-label') ||
          shopLink?.getAttribute('aria-label') ||
          shopLink?.textContent ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        const priceEl = row.querySelector('[data-test="PriceLabel"]');
        const shopHref = shopLink?.getAttribute('href') || shopLink?.href || '';
        if (!shopHref) continue;

        rows.push({
          storeName: storeName || offerTitle.split(',')[0]?.trim() || 'Prisjakt Merchant',
          offerTitle,
          priceText: priceEl?.textContent?.trim() || '',
          shopHref,
        });
      }
      return { noStores, rows };
    }

    // Primary DOM on current Prisjakt: OfferClickoutButton / go-to-shop anchors
    const anchors = Array.from(
      document.querySelectorAll('a[data-test="OfferClickoutButton"], a[href*="/go-to-shop/"]')
    ) as HTMLAnchorElement[];
    const seen = new Set<string>();
    for (const a of anchors) {
      if (rows.length >= limit) break;
      const href = a.getAttribute('href') || a.href;
      const text = (a.getAttribute('aria-label') || a.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!href || seen.has(href) || text.length < 10) continue;
      seen.add(href);
      const container =
        a.closest('li, tr, [role="listitem"], article') || a.parentElement?.parentElement;
      const rowText = (container?.textContent || text).replace(/\s+/g, ' ').trim();
      rows.push({
        storeName: '',
        offerTitle: text,
        priceText: '',
        shopHref: href,
        rowText,
      });
    }

    return { noStores, rows };
  }, maxOffers);
}

function normalizeExtractedOfferRows(rows: RawPrisjaktOfferRow[]): RawPrisjaktOfferRow[] {
  return rows.map((row) => {
    if (row.storeName) return row;
    const parsed = parsePrisjaktAnchorOfferText(row.offerTitle);
    return {
      storeName: parsed.storeName,
      offerTitle: parsed.offerTitle,
      priceText: parsed.priceText,
      shopHref: row.shopHref,
      rowText: row.rowText,
    };
  });
}

export const prisjaktDiscoverySource: DiscoverySource = {
  name: 'Prisjakt.nu',
  sourceType: 'prisjakt',

  async discover(
    context: BrowserContext,
    productId: number,
    spec: ProductSpecification,
    queries: string[],
    budget: DiscoveryBudget
  ): Promise<DiscoverySourceOutput> {
    const page = await context.newPage();
    const candidates: DiscoveryCandidate[] = [];
    const rejections: CandidateRejectionRecord[] = [];
    const queriesRun: string[] = [];
    const visitedProductIds = new Set<string>();
    const discoveredAt = new Date().toISOString();

    const selectedQueries = queries.slice(0, budget.maxQueriesPerSource);

    try {
      for (const query of selectedQueries) {
        if (candidates.length >= budget.maxCandidatesPerSource) break;

        const searchUrl = buildPrisjaktSearchUrl(query);
        queriesRun.push(query);

        const response = await page.goto(searchUrl, {
          waitUntil: 'domcontentloaded',
          timeout: budget.navigationTimeoutMs,
        });
        const status = response ? response.status() : null;
        const headers = response ? await response.allHeaders() : {};
        const cfMitigated = headers['cf-mitigated'] || null;

        if (status && status >= 400) {
          const pageTitle = await page.title().catch(() => '');
          console.log(
            JSON.stringify({
              level: 'warn',
              event: 'prisjakt_navigation_diagnostic',
              requestedUrl: searchUrl,
              finalUrl: page.url(),
              httpStatus: status,
              pageTitle,
              cfMitigated,
              server: headers['server'] || null,
            })
          );
          const challengeHint = cfMitigated ? ` (cf-mitigated: ${cfMitigated})` : '';
          throw new Error(
            `Prisjakt search returned HTTP ${status}${challengeHint} for query "${query}"`
          );
        }

        await dismissPrisjaktCookies(page);
        await page
          .waitForSelector(
            '[data-test="SearchResultList"] li, a[href*="produkt.php"], a[href*="go-to-shop"]',
            { timeout: 7000 }
          )
          .catch(() => {});
        await scrollSearchResults(page, budget.maxScrollSteps);

        const pageTitle = await page.title().catch(() => '');
        const rawCards = await extractRawSearchCards(page);
        const cards = parsePrisjaktSearchCards(rawCards);
        const filtered = filterPrisjaktSearchCards(cards, spec, budget.maxListingsPerQuery, query);
        rejections.push(...filtered.rejections);

        console.log(
          JSON.stringify({
            level: 'info',
            event: 'prisjakt_search_diagnostic',
            requestedUrl: searchUrl,
            finalUrl: page.url(),
            httpStatus: status,
            pageTitle,
            cfMitigated,
            rawCardCount: rawCards.length,
            parsedCardCount: cards.length,
            productListingCount: filtered.productListings.length,
            directMerchantCardCount: filtered.directMerchantCards.length,
            rejectedCount: filtered.rejections.length,
            sampleRejections: filtered.rejections.slice(0, 5).map((r) => ({
              title: r.title,
              reason: r.reason,
            })),
          })
        );

        // 1. Direct merchant cards from search results (unverified candidates — resolved later!)
        for (const directCard of filtered.directMerchantCards) {
          if (candidates.length >= budget.maxCandidatesPerSource) break;
          const candidate = buildCandidateFromDirectCard(directCard, productId, query, discoveredAt);
          if (candidate) candidates.push(candidate);
        }

        // 2. Visit MULTIPLE relevant Prisjakt product listings
        for (const listing of filtered.productListings) {
          if (candidates.length >= budget.maxCandidatesPerSource) break;
          if (!listing.productUrl || !listing.prisjaktProductId) continue;
          if (visitedProductIds.has(listing.prisjaktProductId)) continue;
          visitedProductIds.add(listing.prisjaktProductId);

          if (budget.rateLimitMs > 0) {
            await page.waitForTimeout(budget.rateLimitMs);
          }

          const prodResp = await page.goto(listing.productUrl, {
            waitUntil: 'domcontentloaded',
            timeout: budget.navigationTimeoutMs,
          });
          const prodStatus = prodResp ? prodResp.status() : null;
          const prodHeaders = prodResp ? await prodResp.allHeaders() : {};
          if (prodStatus && prodStatus >= 400) {
            console.log(
              JSON.stringify({
                level: 'warn',
                event: 'prisjakt_product_diagnostic',
                requestedUrl: listing.productUrl,
                finalUrl: page.url(),
                httpStatus: prodStatus,
                cfMitigated: prodHeaders['cf-mitigated'] || null,
              })
            );
            // Stop further listing visits if Cloudflare begins challenging this session
            if (prodHeaders['cf-mitigated'] || prodStatus === 403 || prodStatus === 429) {
              break;
            }
            continue;
          }

          await dismissPrisjaktCookies(page);
          await page
            .waitForSelector('[data-test="PriceRow"], a[href*="/go-to-shop/"]', { timeout: 6000 })
            .catch(() => {});
          await page.waitForTimeout(800);

          const extracted = await extractRawOfferRows(page, budget.maxOffersPerListing);
          if (extracted.noStores) continue;

          const parsedOffers = parsePrisjaktOfferRows(normalizeExtractedOfferRows(extracted.rows));
          console.log(
            JSON.stringify({
              level: 'info',
              event: 'prisjakt_product_diagnostic',
              requestedUrl: listing.productUrl,
              finalUrl: page.url(),
              httpStatus: prodStatus,
              pageTitle: await page.title().catch(() => ''),
              extractedOfferCount: parsedOffers.length,
            })
          );

          for (const offer of parsedOffers) {
            if (candidates.length >= budget.maxCandidatesPerSource) break;
            candidates.push(
              buildCandidateFromPrisjaktOffer(listing, offer, productId, query, discoveredAt)
            );
          }
        }
      }

      return { candidates, queriesRun, rejections };
    } finally {
      await page.close();
    }
  },
};
