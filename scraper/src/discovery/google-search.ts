import { isDiscoveryCandidateRelevant } from '../domain/matcher.js';
import type { DiscoveryCandidate } from '../domain/models.js';
import { isRetailerUrl } from '../../../shared/retailer-url.js';
import { canonicalizeUrl } from '../resolution/url-normalizer.js';
import type { DiscoverySource } from './types.js';

/**
 * Serper's organic search endpoint returns direct shop URLs. Shopping cards
 * often link back to Google. Never use a search snippet as price evidence.
 */
export function googleSearchSource(apiKey: string, international: boolean, request = fetch): DiscoverySource {
  const name = 'Google Search (Serper)';
  return {
    name,
    sourceType: 'google_search',
    async discover(_context, productId, spec, queries, budget) {
      const query = [
        queries[0], international ? 'shop Europe EUR' : 'köp', '-site:prisjakt.nu -site:pricerunner.se',
      ].join(' ');
      const response = await request('https://google.serper.dev/search', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(budget.navigationTimeoutMs),
        headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: query, gl: 'se', hl: international ? 'en' : 'sv', num: 10 }),
      });
      if (!response.ok) throw new Error(`Serper returned HTTP ${response.status}`);
      const result = await response.json();
      if (!Array.isArray(result?.organic)) throw new Error('Missing Serper organic results');

      const candidates: DiscoveryCandidate[] = [];
      const rejections = [];
      const seen = new Set<string>();
      for (const row of result.organic.slice(0, 10)) {
        if (candidates.length >= budget.maxCandidatesPerSource) break;
        if (typeof row?.link !== 'string' || typeof row.title !== 'string') continue;
        const url = row.link;
        const title = row.title;
        const key = canonicalizeUrl(url);
        if (seen.has(key)) continue;
        seen.add(key);
        const relevance = isDiscoveryCandidateRelevant(title, spec, queries[0]);
        if (!isRetailerUrl(url) || !relevance.relevant) {
          rejections.push({ url, title, source: name, stage: 'discovery' as const,
            reason: relevance.reason || 'Not a direct retailer URL' });
          continue;
        }
        candidates.push({
          candidateKey: key, productId, rawUrl: url, titleHint: title,
          provenance: [{ source: 'google_search', sourceName: name, query,
            discoveredAt: new Date().toISOString(), aggregatorTitle: title }],
        });
      }
      return { queriesRun: [query], candidates, rejections };
    },
  };
}
