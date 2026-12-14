export interface Env {
  DB: D1Database;
  APP_PASSPHRASE?: string;
  SESSION_SECRET?: string;
  SCRAPER_API_SECRET?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO: string;
  GITHUB_WORKFLOW_FILE: string;
  GITHUB_REF: string;
  NTFY_SERVER: string;
  NTFY_TOPIC?: string;
  APP_TITLE: string;
}

export interface ProductRow {
  id: number;
  name: string;
  brand: string;
  model_keywords: string;
  sizes_json: string;
  negative_keywords: string;
  target_price_sek: number | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface OfferInput {
  productId: number;
  storeName: string;
  storeCountry: string;
  source: string;
  productTitle: string;
  matchedSize: string;
  priceOriginal: number;
  currency: string;
  shippingSek: number;
  totalSek: number;
  inStock: boolean;
  url: string;
}

export interface ScraperResultPayload {
  runId?: number;
  triggerSource: 'cron' | 'manual';
  status: 'completed' | 'failed';
  errorMessage?: string;
  offers: OfferInput[];
}

export interface ProductSummaryItem {
  productName: string;
  brand: string;
  bestTotalSek: number | null;
  previousBestSek: number | null;
  targetPriceSek: number | null;
  bestStore: string | null;
  matchedSize: string | null;
  bestUrl: string | null;
}
