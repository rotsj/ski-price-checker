export * from './domain/spec.js';
export * from './domain/models.js';
export type { WatchlistProduct, ProductSpecification } from './domain/spec.js';

/**
 * Legacy flat offer payload shape retained for backward compatibility where needed.
 */
export interface ScrapedOffer {
  productId: number;
  storeName: string;
  storeCountry: 'SE' | 'NO' | 'DK' | 'FI' | 'EU';
  source: 'prisjakt' | 'google_shopping' | 'direct_store';
  productTitle: string;
  matchedSize: string;
  priceOriginal: number;
  currency: 'SEK' | 'NOK' | 'DKK' | 'EUR';
  shippingSek: number;
  totalSek: number;
  inStock: boolean;
  url: string;
}
