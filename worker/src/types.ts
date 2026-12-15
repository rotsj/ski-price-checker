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

export type AttributeValueConstraint = string | { anyOf: string[] };

export interface ProductSpecification {
  brand: string;
  productFamily?: string;
  model: string;
  productType?: string;
  required: Record<string, AttributeValueConstraint>;
  preferred?: Record<string, string[]>;
  excluded?: {
    productTypes?: string[];
    keywords?: string[];
    attributes?: Record<string, string[]>;
  };
  identifiers?: {
    sku?: string[];
    mpn?: string[];
    gtin?: string[];
  };
  destinationCountry?: 'SE' | 'NO' | 'DK' | 'FI';
}

export interface ProductRow {
  id: number;
  name: string;
  brand: string;
  model_keywords: string;
  sizes_json: string;
  negative_keywords: string;
  target_price_sek: number | null;
  spec_json?: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export type VerificationStatus =
  | 'verified_available'
  | 'verified_unavailable'
  | 'confirmed_mismatch'
  | 'unverified'
  | 'verification_failed'
  | 'stale';

export type PipelineRunStatus = 'completed' | 'partial_failure' | 'failed';

export interface EvaluatedOfferInput {
  productId: number;
  offerKey: string;
  verificationStatus: VerificationStatus;
  storeName: string;
  storeCountry: string;
  source: string;
  productTitle: string;
  variantLabel: string;
  variantSku?: string;
  matchedAttributes?: Record<string, string>;
  matchedSize?: string;
  priceOriginal: number | null;
  currency: string | null;
  priceSek: number | null;
  shippingStatus: 'free' | 'confirmed' | 'unknown';
  shippingSek: number | null;
  confirmedTotalSek: number | null;
  deliveryEligible: 'yes' | 'no' | 'unknown';
  availability: 'in_stock' | 'out_of_stock' | 'unknown';
  inStock: boolean;
  preferenceScore?: number;
  url: string;
  canonicalUrl: string;
  provenance?: unknown[];
  extractionMechanisms?: string[];
  reasons?: string[];
  errorMessage?: string;
  verifiedAt: string | null;
  checkedAt?: string;
  stale?: boolean;
  staleReason?: string;
}

/** Legacy offer input retained for backward compatibility. */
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
  status: PipelineRunStatus;
  errorMessage?: string;
  evaluatedOffers?: EvaluatedOfferInput[];
  diagnostics?: unknown[];
  offers?: OfferInput[];
}

export interface OfferEvaluationRow {
  id: number;
  run_id: number;
  product_id: number;
  offer_key: string;
  verification_status: VerificationStatus;
  store_name: string;
  store_country: string;
  source: string;
  product_title: string;
  variant_label: string;
  variant_sku: string | null;
  matched_attributes_json: string | null;
  matched_size: string;
  price_original: number | null;
  currency: string | null;
  price_sek: number | null;
  shipping_status: 'free' | 'confirmed' | 'unknown';
  shipping_sek: number | null;
  confirmed_total_sek: number | null;
  delivery_eligible: 'yes' | 'no' | 'unknown';
  availability: 'in_stock' | 'out_of_stock' | 'unknown';
  in_stock: number;
  preference_score: number;
  url: string;
  canonical_url: string;
  provenance_json: string | null;
  extraction_mechanisms_json: string | null;
  reasons_json: string | null;
  error_message: string | null;
  verified_at: string | null;
  stale_reason: string | null;
  checked_at: string;
}

export interface ProductSummaryItem {
  productName: string;
  brand: string;
  bestPriceSek: number | null;
  bestTotalSek: number | null;
  shippingStatus: 'free' | 'confirmed' | 'unknown';
  previousBestSek: number | null;
  targetPriceSek: number | null;
  bestStore: string | null;
  matchedSize: string | null;
  variantLabel: string | null;
  bestUrl: string | null;
  unverifiedCount: number;
  staleCount: number;
  failedCount: number;
  unavailableCount: number;
}
