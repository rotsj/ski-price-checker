import type { DiscoveryCandidate, DiscoveryProvenance } from '../domain/models.js';
import {
  canonicalizeUrl,
  inferCountryFromUrl,
  inferStoreNameFromUrl,
  isAggregatorRedirectUrl,
  unwrapRedirectUrlSync,
} from './url-normalizer.js';
import { findNordicStoreByHostname } from '../discovery/nordic-stores.js';

export type RedirectResolverFn = (rawUrl: string) => Promise<string>;

export async function defaultHttpRedirectResolver(rawUrl: string): Promise<string> {
  const unwrapped = unwrapRedirectUrlSync(rawUrl);
  if (!isAggregatorRedirectUrl(unwrapped)) {
    return unwrapped;
  }

  // Raw Node fetch() against Prisjakt /go-to-shop/ returns HTTP 403 (cf-mitigated: challenge),
  // whereas Playwright resolves the redirect cleanly using the browser session.
  try {
    const parsed = new URL(unwrapped);
    if (parsed.hostname.toLowerCase().includes('prisjakt.nu')) {
      return unwrapped;
    }
  } catch {
    return unwrapped;
  }

  try {
    const res = await fetch(unwrapped, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (res.url && !isAggregatorRedirectUrl(res.url)) {
      return res.url;
    }
    return res.url || unwrapped;
  } catch {
    // Keep original redirect URL so Playwright retailer extraction can still attempt navigation
    return unwrapped;
  }
}

function mergeProvenanceLists(
  a: DiscoveryProvenance[],
  b: DiscoveryProvenance[]
): DiscoveryProvenance[] {
  const seen = new Set<string>();
  const merged: DiscoveryProvenance[] = [];
  for (const item of [...a, ...b]) {
    const key = [
      item.source,
      item.sourceName,
      item.query,
      item.listingUrl || '',
      item.prisjaktProductId || '',
      item.aggregatorTitle || '',
    ].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

/**
 * Resolves redirect URLs to canonical retailer URLs and deduplicates candidates
 * without merging distinct product/variant URLs or losing discovery provenance.
 */
export async function resolveAndDeduplicateCandidates(
  candidates: DiscoveryCandidate[],
  resolveRedirect: RedirectResolverFn = defaultHttpRedirectResolver
): Promise<DiscoveryCandidate[]> {
  const resolvedList: DiscoveryCandidate[] = [];

  for (const candidate of candidates) {
    const startingUrl = candidate.resolvedUrl || candidate.rawUrl;
    let finalUrl = unwrapRedirectUrlSync(startingUrl);
    if (isAggregatorRedirectUrl(finalUrl)) {
      finalUrl = await resolveRedirect(finalUrl);
    }

    const canonical = canonicalizeUrl(finalUrl);
    let storeNameHint = candidate.storeNameHint;
    let storeCountryHint = candidate.storeCountryHint;

    try {
      const hostname = new URL(canonical).hostname;
      const known = findNordicStoreByHostname(hostname);
      if (known) {
        storeNameHint = known.name;
        storeCountryHint = known.country;
      } else if (!storeNameHint || /prisjakt|google shopping/i.test(storeNameHint)) {
        storeNameHint = inferStoreNameFromUrl(canonical);
        storeCountryHint = inferCountryFromUrl(canonical);
      }
    } catch {
      // ignore invalid URL
    }

    resolvedList.push({
      ...candidate,
      resolvedUrl: finalUrl,
      canonicalUrl: canonical,
      storeNameHint,
      storeCountryHint,
    });
  }

  // Deduplicate by canonical URL + productId while merging provenance
  const deduped = new Map<string, DiscoveryCandidate>();
  for (const c of resolvedList) {
    const key = `${c.productId}::${c.canonicalUrl || c.rawUrl}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, {
        ...c,
        candidateKey: key,
        provenance: [...c.provenance],
      });
      continue;
    }

    deduped.set(key, {
      ...existing,
      // Prefer a non-aggregator store name hint
      storeNameHint:
        existing.storeNameHint && !/prisjakt|google/i.test(existing.storeNameHint)
          ? existing.storeNameHint
          : c.storeNameHint || existing.storeNameHint,
      storeCountryHint: existing.storeCountryHint || c.storeCountryHint,
      titleHint: existing.titleHint.length >= c.titleHint.length ? existing.titleHint : c.titleHint,
      aggregatorPrice: existing.aggregatorPrice ?? c.aggregatorPrice,
      aggregatorCurrency: existing.aggregatorCurrency ?? c.aggregatorCurrency,
      provenance: mergeProvenanceLists(existing.provenance, c.provenance),
    });
  }

  return Array.from(deduped.values());
}
