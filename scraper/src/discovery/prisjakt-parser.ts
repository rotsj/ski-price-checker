import { parsePriceText } from '../currency.js';
import { isDiscoveryCandidateRelevant } from '../domain/matcher.js';
import type {
  CandidateRejectionRecord,
  CurrencyCode,
  DiscoveryCandidate,
} from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';

export const PRISJAKT_BASE_URL = 'https://www.prisjakt.nu';

export interface RawPrisjaktSearchCard {
  name: string;
  productHref?: string;
  shopHref?: string;
  priceText?: string;
  storeText?: string;
  grayedOut?: boolean;
  hasGoToShop?: boolean;
}

export interface PrisjaktSearchCard {
  prisjaktProductId: string | null;
  name: string;
  price: number | null;
  currency: CurrencyCode;
  productUrl: string | null;
  shopUrl: string | null;
  storeName: string;
  isDirectMerchantCard: boolean;
  grayedOut: boolean;
}

export interface RawPrisjaktOfferRow {
  storeName: string;
  offerTitle: string;
  priceText: string;
  shopHref: string;
  rowText?: string;
}

export interface PrisjaktProductOffer {
  storeName: string;
  offerTitle: string;
  price: number | null;
  currency: CurrencyCode;
  shopUrl: string;
  inStockHint: boolean | null;
}

/**
 * Builds Prisjakt's native search URL (`?search=<encoded>`), matching pre-redesign `e4402ac`
 * and Prisjakt's live web search route.
 */
export function buildPrisjaktSearchUrl(query: string): string {
  return `${PRISJAKT_BASE_URL}/search?search=${encodeURIComponent(query.trim())}`;
}

export function normalizePrisjaktUrl(href?: string): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return `${PRISJAKT_BASE_URL}${trimmed}`;
  }
  return `${PRISJAKT_BASE_URL}/${trimmed}`;
}

export function extractPrisjaktProductId(href?: string): string | null {
  if (!href) return null;
  const match = href.match(/[?&]p=(\d+)/);
  return match ? match[1] : null;
}

export function parsePrisjaktStoreName(rawStoreText?: string): string {
  if (!rawStoreText) return '';
  const cleaned = rawStoreText.replace(/\s+/g, ' ').trim();
  if (/^hos\s+/i.test(cleaned)) {
    return cleaned.slice(4).trim();
  }
  return cleaned;
}

export function parsePrisjaktSearchCards(rawCards: RawPrisjaktSearchCard[]): PrisjaktSearchCard[] {
  const results: PrisjaktSearchCard[] = [];
  const seen = new Set<string>();

  for (const raw of rawCards) {
    const name = (raw.name || '').replace(/\s+/g, ' ').trim();
    if (!name) continue;

    const productUrl = normalizePrisjaktUrl(raw.productHref);
    const shopUrl = normalizePrisjaktUrl(raw.shopHref);
    const pid = extractPrisjaktProductId(raw.productHref);
    const parsedPrice = raw.priceText ? parsePriceText(raw.priceText, 'SEK') : null;
    const storeName = parsePrisjaktStoreName(raw.storeText);
    const isDirectMerchantCard = Boolean(shopUrl && !pid);

    const dedupeKey = pid
      ? `pid:${pid}`
      : shopUrl
        ? `shop:${shopUrl}`
        : `name:${name.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({
      prisjaktProductId: pid,
      name,
      price: parsedPrice?.amount ?? null,
      currency: parsedPrice?.currency ?? 'SEK',
      productUrl,
      shopUrl,
      storeName,
      isDirectMerchantCard,
      grayedOut: Boolean(raw.grayedOut),
    });
  }

  return results;
}

export function inferPrisjaktRowStock(rowText?: string): boolean | null {
  if (!rowText) return null;
  if (/ej\s+i\s+lager|slut\s+i\s+lager|sluts[aå]ld|tillf[aä]lligt\s+slut|utg[aå]tt/i.test(rowText)) {
    return false;
  }
  if (/i\s+lager|leverans\s*:\s*\d|skickas\s+inom|finns\s+i\s+lager/i.test(rowText)) {
    return true;
  }
  return null;
}

export function parsePrisjaktOfferRows(rawRows: RawPrisjaktOfferRow[]): PrisjaktProductOffer[] {
  const offers: PrisjaktProductOffer[] = [];
  const seen = new Set<string>();

  for (const row of rawRows) {
    const shopUrl = normalizePrisjaktUrl(row.shopHref);
    if (!shopUrl || seen.has(shopUrl)) continue;
    seen.add(shopUrl);

    const parsed = row.priceText ? parsePriceText(row.priceText, 'SEK') : null;
    offers.push({
      storeName: (row.storeName || '').replace(/\s+/g, ' ').trim() || 'Prisjakt Merchant',
      offerTitle: (row.offerTitle || '').replace(/\s+/g, ' ').trim(),
      price: parsed?.amount ?? null,
      currency: parsed?.currency ?? 'SEK',
      shopUrl,
      inStockHint: inferPrisjaktRowStock(row.rowText),
    });
  }

  return offers;
}

export function parsePrisjaktAnchorOfferText(rawText: string): {
  storeName: string;
  offerTitle: string;
  priceText: string;
} {
  const cleaned = rawText
    .replace(/\s+/g, ' ')
    .replace(/(?:,\s*)?(?:Till butik)+$/i, '')
    .trim();
  const priceMatch = cleaned.match(/(\d[\d\s\u00a0.]*(?:,\d{1,2})?)\s*(?:kr|SEK|NOK|DKK|€|EUR)/i);
  const priceText = priceMatch ? priceMatch[0].trim() : '';

  // Remove the matched price segment before splitting so titles containing commas stay intact
  const withoutPrice = priceText
    ? cleaned.replace(priceText, '').replace(/,\s*,/g, ',').replace(/,\s*$/, '').trim()
    : cleaned;
  const parts = withoutPrice
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  const storeName = parts[0] || 'Prisjakt Merchant';
  const offerTitle = parts.length > 1 ? parts.slice(1).join(', ') : '';
  return { storeName, offerTitle, priceText };
}

/**
 * Selects relevant Prisjakt search cards using high-recall product-identity checks
 * (never discarding a card solely because Prisjakt lists size M when watching size L).
 * Processes MULTIPLE relevant listings rather than stopping at the first match.
 */
export function filterPrisjaktSearchCards(
  cards: PrisjaktSearchCard[],
  spec: ProductSpecification,
  maxListings: number,
  searchQuery?: string
): {
  productListings: PrisjaktSearchCard[];
  directMerchantCards: PrisjaktSearchCard[];
  rejections: CandidateRejectionRecord[];
} {
  const productListings: PrisjaktSearchCard[] = [];
  const directMerchantCards: PrisjaktSearchCard[] = [];
  const rejections: CandidateRejectionRecord[] = [];

  for (const card of cards) {
    const relevance = isDiscoveryCandidateRelevant(card.name, spec, searchQuery);
    if (!relevance.relevant) {
      rejections.push({
        url: card.productUrl || card.shopUrl || '',
        title: card.name,
        source: 'Prisjakt.nu',
        stage: 'discovery',
        reason: relevance.reason || 'Irrelevant at discovery',
      });
      continue;
    }

    if (card.isDirectMerchantCard && card.shopUrl) {
      directMerchantCards.push(card);
    } else if (card.productUrl && card.prisjaktProductId) {
      if (productListings.length < maxListings) {
        productListings.push(card);
      }
    }
  }

  return { productListings, directMerchantCards, rejections };
}

export function buildCandidateFromDirectCard(
  card: PrisjaktSearchCard,
  productId: number,
  query: string,
  discoveredAt: string
): DiscoveryCandidate | null {
  if (!card.shopUrl) return null;
  const inStockHint = card.grayedOut ? false : card.price !== null ? true : null;
  return {
    candidateKey: `prisjakt-direct:${card.shopUrl}`,
    productId,
    rawUrl: card.shopUrl,
    storeNameHint: card.storeName || 'Prisjakt Direct Merchant',
    storeCountryHint: 'SE',
    titleHint: card.name,
    aggregatorPrice: card.price,
    aggregatorCurrency: card.currency,
    aggregatorInStockHint: inStockHint,
    provenance: [
      {
        source: 'prisjakt',
        sourceName: 'Prisjakt.nu',
        query,
        discoveredAt,
        listingUrl: buildPrisjaktSearchUrl(query),
        aggregatorTitle: card.name,
        aggregatorPrice: card.price,
        aggregatorCurrency: card.currency,
        aggregatorInStockHint: inStockHint,
        merchantHint: card.storeName || undefined,
      },
    ],
  };
}

export function buildCandidateFromPrisjaktOffer(
  listing: PrisjaktSearchCard,
  offer: PrisjaktProductOffer,
  productId: number,
  query: string,
  discoveredAt: string
): DiscoveryCandidate {
  return {
    candidateKey: `prisjakt-offer:${offer.shopUrl}`,
    productId,
    rawUrl: offer.shopUrl,
    storeNameHint: offer.storeName,
    storeCountryHint: 'SE',
    titleHint: offer.offerTitle || listing.name,
    aggregatorPrice: offer.price,
    aggregatorCurrency: offer.currency,
    aggregatorInStockHint: offer.inStockHint,
    provenance: [
      {
        source: 'prisjakt',
        sourceName: 'Prisjakt.nu',
        query,
        discoveredAt,
        listingUrl: listing.productUrl || undefined,
        prisjaktProductId: listing.prisjaktProductId || undefined,
        aggregatorTitle: offer.offerTitle || listing.name,
        aggregatorPrice: offer.price,
        aggregatorCurrency: offer.currency,
        aggregatorInStockHint: offer.inStockHint,
        merchantHint: offer.storeName,
      },
    ],
  };
}
