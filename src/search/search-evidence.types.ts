import type {
  ProductionSearchProfile,
  SearchSource,
  SearchStrategyName,
} from "../knowledge-base/search/index.js";

import type {
  QueryClassificationResult,
  QueryIntent,
} from "./query-classifier.types.js";
import type { SearchRankingResponse } from "./search-ranking.types.js";
import type {
  FallbackTrigger,
  SearchRetrievalResponse,
} from "./search-retrieval.types.js";
import type { SelectedSearchPlan } from "./strategy-selector.types.js";

export interface EvidenceBuildOptions {
  /** Maximum number of evidence items to include (1–100). Defaults to 5. */
  maxEvidenceItems?: number;
  /** Maximum character budget for formattedContext. Defaults to 12000. */
  maxContextCharacters?: number;
  /** Maximum character length for each item's excerpt. Defaults to 280. */
  maxExcerptCharacters?: number;
  /** Drop ranked results with confidence below this threshold (0–1). Defaults to 0. */
  minConfidence?: number;
  /** Mark output as low-confidence when overallConfidence is below this value (0–1). Defaults to 0.45. */
  lowConfidenceThreshold?: number;
  /** Optional caller tracing IDs. */
  agentId?: string;
  agentRunId?: string;
}

export interface EvidenceBuildInput {
  tenantId: string;
  query: string;
  ranking: SearchRankingResponse;
  classification?: QueryClassificationResult;
  plan?: SelectedSearchPlan;
  retrieval?: SearchRetrievalResponse;
  options?: EvidenceBuildOptions;
}

export interface EvidenceItem {
  citationId: string;
  citationLabel: string;
  rank: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  chunkIndex: number;
  content: string;
  excerpt: string;
  tokenCount: number | null;
  score: number;
  confidence: number;
  matchedBy: SearchStrategyName[];
  matchedQueries: string[];
  source: SearchSource;
}

export interface EvidenceCitation {
  citationId: string;
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  sourceType: string;
  sourceUrl: string | null;
  chunkIndex: number;
  confidence: number;
}

export interface EvidenceQuality {
  hasEvidence: boolean;
  isLowConfidence: boolean;
  overallConfidence: number;
  topConfidence: number;
  uniqueDocumentCount: number;
  strategiesUsed: SearchStrategyName[];
  usedFallback: boolean;
  truncated: boolean;
  filteredByConfidence: number;
}

export interface EvidenceMetadata {
  requestId?: string;
  intent?: QueryIntent;
  classificationConfidence?: number;
  plannedProfile?: ProductionSearchProfile;
  executedProfile?: ProductionSearchProfile;
  fallbackTrigger?: FallbackTrigger;
  retrievalLatencyMs?: number;
  totalCandidatesEvaluated: number;
  duplicatesRemoved: number;
  deferredByDiversity: number;
  agentId?: string;
  agentRunId?: string;
}

export interface SearchEvidenceOutput {
  schemaVersion: "1.0";
  tenantId: string;
  query: string;
  generatedAt: string;
  items: EvidenceItem[];
  citations: EvidenceCitation[];
  formattedContext: string;
  quality: EvidenceQuality;
  metadata: EvidenceMetadata;
}
