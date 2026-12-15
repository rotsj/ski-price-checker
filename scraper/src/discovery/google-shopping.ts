import type { BrowserContext } from 'playwright';
import { parsePriceText } from '../currency.js';
import { isDiscoveryCandidateRelevant } from '../domain/matcher.js';
import type { CandidateRejectionRecord, DiscoveryCandidate } from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';
import type { DiscoveryBudget, DiscoverySource, DiscoverySourceOutput } from './types.js';

export const googleShoppingDiscoverySource: DiscoverySource = {
  name: 'Google Shopping SE',
  sourceType: 'google_shopping',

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
    const discoveredAt = new Date().toISOString();
    const selectedQueries = queries.slice(0, budget.maxQueriesPerSource);

    try {
      for (const query of selectedQueries) {
        if (candidates.length >= budget.maxCandidatesPerSource) break;
        queriesRun.push(query);

        const searchUrl = `https://www.google.se/search?tbm=shop&hl=sv&gl=se&q=${encodeURIComponent(query)}`;
        const response = await page.goto(searchUrl, {
          waitUntil: 'domcontentloaded',
          timeout: budget.navigationTimeoutMs,
        });
        if (response && response.status() >= 400) {
          throw new Error(`Google Shopping returned HTTP ${response.status()}`);
        }

        // Dismiss consent banner if present
        for (const sel of ['button:has-text("Godkänn alla")', 'button:has-text("Accept all")']) {
          try {
            const btn = page.locator(sel).first();
            if (await btn.isVisible({ timeout: 800 })) {
              await btn.click({ timeout: 1000 });
              break;
            }
          } catch {
            // ignore
          }
        }
        await page.waitForTimeout(1200);

        const rawCards = await page.evaluate(() => {
          const cards = Array.from(
            document.querySelectorAll(
              '.sh-dgr__content, .sh-dlr__list-result, [data-docid], .i0X6df'
            )
          );
          const list: Array<{ title: string; store: string; url: string; priceText: string }> = [];
          const seen = new Set<string>();
          for (const card of cards) {
            if (list.length >= 20) break;
            const title = (
              card.querySelector('h3, .tAxDx, [role="heading"]')?.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim();
            const store = (
              card.querySelector('.aULzUe, .IuHnof, .E5ocAb')?.textContent ||
              'Google Shopping Store'
            )
              .replace(/\s+/g, ' ')
              .trim();
            const priceText = (
              card.querySelector('.a8Pemb, .HRLxBb, [aria-label*="kr"]')?.textContent || ''
            ).trim();
            const linkEl = card.querySelector('a[href^="http"], a[href^="/url"]') as HTMLAnchorElement | null;
            const url = linkEl?.href || '';
            if (!url || !title || seen.has(url)) continue;
            seen.add(url);
            list.push({ title, store, url, priceText });
          }
          return list;
        });

        for (const card of rawCards) {
          if (candidates.length >= budget.maxCandidatesPerSource) break;
          const rel = isDiscoveryCandidateRelevant(card.title, spec);
          if (!rel.relevant) {
            rejections.push({
              url: card.url,
              title: card.title,
              source: 'Google Shopping SE',
              stage: 'discovery',
              reason: rel.reason || 'Irrelevant at discovery',
            });
            continue;
          }

          const parsedPrice = card.priceText ? parsePriceText(card.priceText, 'SEK') : null;
          candidates.push({
            candidateKey: `gshop:${card.url}`,
            productId,
            rawUrl: card.url,
            storeNameHint: card.store,
            storeCountryHint: 'SE',
            titleHint: card.title,
            aggregatorPrice: parsedPrice?.amount ?? null,
            aggregatorCurrency: parsedPrice?.currency ?? null,
            aggregatorInStockHint: null,
            provenance: [
              {
                source: 'google_shopping',
                sourceName: 'Google Shopping SE',
                query,
                discoveredAt,
                listingUrl: searchUrl,
                aggregatorTitle: card.title,
                aggregatorPrice: parsedPrice?.amount ?? null,
                aggregatorCurrency: parsedPrice?.currency ?? null,
                aggregatorInStockHint: null,
                merchantHint: card.store,
              },
            ],
          });
        }
      }

      return { candidates, queriesRun, rejections };
    } finally {
      await page.close();
    }
  },
};
