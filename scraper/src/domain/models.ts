import type { ProductIdentifiers } from './spec.js';

export type CurrencyCode = 'SEK' | 'NOK' | 'DKK' | 'EUR';
export type CountryCode = 'SE' | 'NO' | 'DK' | 'FI' | 'EU';
export type DiscoverySourceId = 'prisjakt' | 'google_shopping' | 'google_search' | 'direct_store';
export type AvailabilityState = 'in_stock' | 'out_of_stock' | 'unknown';
export type ShippingStatus = 'free' | 'confirmed' | 'unknown';
export type DeliveryEligibility = 'yes' | 'no' | 'unknown';

export type ExtractionMechanism =
  | 'retailer_adapter'
  | 'embedded_state'
  | 'json_ld'
  | 'html'
  | 'playwright_interactive';

export type VerificationStatus =
  | 'verified_available'
  | 'verified_unavailable'
  | 'confirmed_mismatch'
  | 'unverified'
  | 'verification_failed'
  | 'stale';

export type PipelineRunStatus = 'completed' | 'partial_failure' | 'failed';

export interface ExchangeRates {
  SEK: number;
  NOK: number;
  DKK: number;
  EUR: number;
}

export interface DiscoveryProvenance {
  source: DiscoverySourceId;
  sourceName: string;
  query: string;
  discoveredAt: string;
  listingUrl?: string;
  prisjaktProductId?: string;
  aggregatorTitle?: string;
  aggregatorPrice?: number | null;
  aggregatorCurrency?: CurrencyCode | null;
  aggregatorInStockHint?: boolean | null;
  merchantHint?: string;
}

export interface DiscoveryCandidate {
  candidateKey: string;
  productId: number;
  rawUrl: string;
  resolvedUrl?: string;
  canonicalUrl?: string;
  storeNameHint?: string;
  storeCountryHint?: CountryCode;
  titleHint: string;
  aggregatorPrice?: number | null;
  aggregatorCurrency?: CurrencyCode | null;
  aggregatorInStockHint?: boolean | null;
  variantHint?: Record<string, string>;
  provenance: DiscoveryProvenance[];
}

export interface ShippingInfo {
  status: ShippingStatus;
  amountOriginal: number | null;
  currency: CurrencyCode | null;
  amountSek: number | null;
  deliveryEligible: DeliveryEligibility;
  evidenceText?: string;
}

export interface ExtractedVariant {
  variantId?: string;
  sku?: string;
  mpn?: string;
  gtin?: string;
  label?: string;
  url?: string;
  rawTitle?: string;
  attributes: Record<string, string | undefined>;
  priceOriginal: number | null;
  currency: CurrencyCode | null;
  availability: AvailabilityState;
  availabilityEvidence?: string;
  isDefault?: boolean;
  shipping?: ShippingInfo;
}

export interface SiblingVariantLink {
  url: string;
  label: string;
  attributeHint?: { key: string; value: string };
}

export interface ExtractedProduct {
  canonicalUrl: string;
  finalUrl: string;
  storeName: string;
  storeCountry: CountryCode;
  title: string;
  brand?: string;
  description?: string;
  breadcrumbs?: string[];
  productTypeHint?: string;
  identifiers?: ProductIdentifiers;
  attributes: Record<string, string | undefined>;
  variants: ExtractedVariant[];
  siblingLinks: SiblingVariantLink[];
  shipping: ShippingInfo;
  mechanismsUsed: ExtractionMechanism[];
  extractedAt: string;
}

export type AttributeEvaluationStatus = 'matched' | 'mismatch' | 'unknown';

export interface AttributeEvaluation {
  key: string;
  expected: string[];
  observed: string[];
  status: AttributeEvaluationStatus;
  matchedValue?: string;
}

export interface MatchEvaluation {
  isProductMatch: boolean;
  productIdentityStatus: 'matched' | 'mismatch' | 'unknown';
  productTypeStatus: 'matched' | 'mismatch' | 'excluded' | 'unknown';
  detectedProductType?: string;
  requiredAttributes: AttributeEvaluation[];
  preferredMatches: Array<{ key: string; value: string }>;
  preferenceScore: number;
  overallStatus: 'matched' | 'confirmed_mismatch' | 'unknown';
  rejectionReasons: string[];
  unknownReasons: string[];
}

export interface EvaluatedOffer {
  productId: number;
  offerKey: string;
  verificationStatus: VerificationStatus;
  storeName: string;
  storeCountry: CountryCode;
  source: DiscoverySourceId;
  productTitle: string;
  variantLabel: string;
  variantSku?: string;
  matchedAttributes: Record<string, string>;
  matchedSize: string;
  priceOriginal: number | null;
  currency: CurrencyCode | null;
  priceSek: number | null;
  shippingStatus: ShippingStatus;
  shippingSek: number | null;
  confirmedTotalSek: number | null;
  deliveryEligible: DeliveryEligibility;
  availability: AvailabilityState;
  inStock: boolean;
  preferenceScore: number;
  url: string;
  canonicalUrl: string;
  provenance: DiscoveryProvenance[];
  extractionMechanisms: ExtractionMechanism[];
  reasons: string[];
  errorMessage?: string;
  verifiedAt: string | null;
  checkedAt: string;
  stale?: boolean;
  staleReason?: string;
}

export interface SourceExecutionReport {
  source: string;
  sourceType: DiscoverySourceId;
  status: 'succeeded' | 'failed';
  queriesRun: string[];
  candidatesFound: number;
  candidatesRejectedAtDiscovery: number;
  durationMs: number;
  errorMessage?: string;
}

export interface CandidateRejectionRecord {
  url: string;
  title: string;
  source: string;
  stage: 'discovery' | 'resolution' | 'extraction' | 'matching' | 'verification';
  reason: string;
}

export interface ProductRunDiagnostics {
  productId: number;
  productName: string;
  queriesGenerated: string[];
  sources: SourceExecutionReport[];
  totalCandidatesDiscovered: number;
  uniqueCandidatesResolved: number;
  retailerPagesAttempted: number;
  retailerPagesFailed: number;
  variantsEvaluated: number;
  verifiedAvailableCount: number;
  verifiedUnavailableCount: number;
  unverifiedCount: number;
  confirmedMismatchCount: number;
  verificationFailedCount: number;
  rejections: CandidateRejectionRecord[];
  durationMs: number;
}

export interface PipelineRunResult {
  status: PipelineRunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  errorMessage?: string;
  offers: EvaluatedOffer[];
  diagnostics: ProductRunDiagnostics[];
}
