const TRACKING_PARAM_PREFIXES = ['utm_', 'pj_', 'pk_', 'mc_', 'hsa_', 'gad_', 'klarna_', 'sfdr_'];
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'msclkid',
  'yclid',
  'dclid',
  'pjclid',
  'ref',
  'referrer',
  'source',
  'src',
  'affiliate',
  'aff_id',
  'campaign',
  'clickid',
  'click_id',
  'prisjakt',
  'pricerunner',
  'awc',
  'ep',
  'srsltid',
  // Shopify search and recommendation attribution changes between visits.
  '_pos',
  '_sid',
  '_ss',
  '_psq',
  '_v',
]);

/**
 * Unwraps known redirect wrapper URLs synchronously when the target URL is
 * encoded in a query parameter (e.g., Google `/url?q=...` or `adurl=...`).
 */
export function unwrapRedirectUrlSync(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.hostname.includes('google.') &&
      (parsed.pathname === '/url' || parsed.pathname.startsWith('/aclk'))
    ) {
      const target =
        parsed.searchParams.get('adurl') ||
        parsed.searchParams.get('q') ||
        parsed.searchParams.get('url');
      if (target && /^https?:\/\//i.test(target)) {
        return target;
      }
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * Produces a canonical retailer URL by stripping tracking query parameters while
 * explicitly preserving variant-identifying parameters (e.g., `variant`, `size`,
 * `sku`, `color`, `lens`, `id`, `option`) so distinct variants are never merged.
 */
export function canonicalizeUrl(rawUrl: string): string {
  const unwrapped = unwrapRedirectUrlSync(rawUrl);
  try {
    const u = new URL(unwrapped);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();

    if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) {
      u.port = '';
    }

    const keptParams: Array<[string, string]> = [];
    for (const [k, v] of u.searchParams.entries()) {
      const lower = k.toLowerCase();
      if (TRACKING_PARAMS.has(lower)) continue;
      if (TRACKING_PARAM_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
      keptParams.push([k, v]);
    }
    keptParams.sort(([a], [b]) => a.localeCompare(b));

    u.search = '';
    for (const [k, v] of keptParams) {
      u.searchParams.append(k, v);
    }

    // Normalize trailing slash on non-root paths
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }

    return u.toString();
  } catch {
    return unwrapped.trim();
  }
}

export function isAggregatorRedirectUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host.includes('prisjakt.nu') && u.pathname.includes('go-to-shop')) {
      return true;
    }
    if (host.includes('google.') && (u.pathname === '/url' || u.pathname.startsWith('/aclk'))) {
      return true;
    }
    if (
      host.includes('tradedoubler.') ||
      host.includes('awin1.') ||
      host.includes('adtraction.') ||
      host.includes('partner-ads.') ||
      host.includes('doubleclick.')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function inferStoreNameFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const base = host.split('.')[0] || host;
    return base.charAt(0).toUpperCase() + base.slice(1);
  } catch {
    return 'Unknown Store';
  }
}

export function inferCountryFromUrl(url: string): 'SE' | 'NO' | 'DK' | 'FI' | 'EU' {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith('.se') || host.includes('/se/')) return 'SE';
    if (host.endsWith('.no') || host.includes('/no/')) return 'NO';
    if (host.endsWith('.dk') || host.includes('/dk/')) return 'DK';
    if (host.endsWith('.fi') || host.includes('/fi/')) return 'FI';
    return 'EU';
  } catch {
    return 'SE';
  }
}
