export interface WatchlistProduct {
  id: number;
  name: string;
  brand: string;
  modelKeywords: string;
  sizes: string[];
  negativeKeywords: string;
  targetPriceSek: number | null;
}

export interface ScrapedOffer {
  productId: number;
  storeName: string;
  storeCountry: 'SE' | 'NO' | 'DK' | 'EU';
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

export interface ExchangeRates {
  SEK: number;
  NOK: number;
  DKK: number;
  EUR: number;
}
