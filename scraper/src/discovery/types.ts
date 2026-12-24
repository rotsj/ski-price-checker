import type { BrowserContext } from 'playwright';
import type {
  CandidateRejectionRecord,
  DiscoveryCandidate,
  DiscoverySourceId,
} from '../domain/models.js';
import type { ProductSpecification } from '../domain/spec.js';

export interface DiscoveryBudget {
  maxQueriesPerSource: number;
  maxScrollSteps: number;
  maxListingsPerQuery: number;
  maxOffersPerListing: number;
  maxCandidatesPerSource: number;
  navigationTimeoutMs: number;
  rateLimitMs: number;
}

export const DEFAULT_DISCOVERY_BUDGET: DiscoveryBudget = {
  maxQueriesPerSource: 2,
  maxScrollSteps: 8,
  maxListingsPerQuery: 5,
  maxOffersPerListing: 25,
  maxCandidatesPerSource: 35,
  navigationTimeoutMs: 20000,
  rateLimitMs: 400,
};

export interface DiscoverySourceOutput {
  candidates: DiscoveryCandidate[];
  queriesRun: string[];
  /** A later page failed after a successful search. Keep the earlier evidence. */
  errorMessage?: string;
  rejections: CandidateRejectionRecord[];
}

export interface DiscoverySource {
  readonly name: string;
  readonly sourceType: DiscoverySourceId;
  discover(
    context: BrowserContext,
    productId: number,
    spec: ProductSpecification,
    queries: string[],
    budget: DiscoveryBudget
  ): Promise<DiscoverySourceOutput>;
}
