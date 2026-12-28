import { performance } from "node:perf_hooks";

import {
  queryClassifierService,
  searchEvidenceService,
  searchRankingService,
  searchRetrievalService,
  strategySelectorService,
} from "../search/index.js";

import type {
  EvidenceBuildOptions,
  QueryClassificationResult,
  QueryClassifierService,
  SearchEvidenceOutput,
  SearchEvidenceService,
  SearchRankingOptions,
  SearchRankingService,
  SearchRetrievalResponse,
  SearchRetrievalService,
  SelectedSearchPlan,
  StrategySelectionOptions,
  StrategySelectorService,
} from "../search/index.js";

import type {
  Agent,
  AgentRequest,
  AgentResponse,
  AgentStatus,
} from "./agent.types.js";

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 100;

export interface CustomerSupportData {
  classification: QueryClassificationResult;
  plan: SelectedSearchPlan;
  retrieval: SearchRetrievalResponse;
  evidence: SearchEvidenceOutput;
}

export interface CustomerSupportAgentDependencies {
  classifier?: Pick<QueryClassifierService, "classify">;
  strategySelector?: Pick<StrategySelectorService, "select">;
  retriever?: Pick<SearchRetrievalService, "retrieve">;
  ranker?: Pick<SearchRankingService, "rank">;
  evidenceBuilder?: Pick<SearchEvidenceService, "build">;
}

export interface CustomerSupportAgentOptions {
  defaultTopK?: number;
  strategyOptions?: StrategySelectionOptions;
  rankingOptions?: SearchRankingOptions;
  evidenceOptions?: EvidenceBuildOptions;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Phase 6.1 — Customer Support Agent
 *
 * Orchestrates the full Phase 5 Search Agent pipeline:
 *   5.2 Classify -> 5.3 Select Strategy -> 5.4 Retrieve -> 5.5 Rank -> 5.6 Evidence Output
 *
 * Returns a structured AgentResponse with grounded evidence and quality signals.
 * Answer generation via LLM is intentionally deferred to Phase 10 (LLM Gateway).
 */
export class CustomerSupportAgent implements Agent<CustomerSupportData> {
  readonly type = "customer_support" as const;

  private readonly classifier: Pick<QueryClassifierService, "classify">;
  private readonly strategySelector: Pick<StrategySelectorService, "select">;
  private readonly retriever: Pick<SearchRetrievalService, "retrieve">;
  private readonly ranker: Pick<SearchRankingService, "rank">;
  private readonly evidenceBuilder: Pick<SearchEvidenceService, "build">;
  private readonly options: CustomerSupportAgentOptions;

  constructor(
    deps: CustomerSupportAgentDependencies = {},
    options: CustomerSupportAgentOptions = {},
  ) {
    this.classifier = deps.classifier ?? queryClassifierService;
    this.strategySelector = deps.strategySelector ?? strategySelectorService;
    this.retriever = deps.retriever ?? searchRetrievalService;
    this.ranker = deps.ranker ?? searchRankingService;
    this.evidenceBuilder = deps.evidenceBuilder ?? searchEvidenceService;
    this.options = options;
  }

  async execute(
    request: AgentRequest,
  ): Promise<AgentResponse<CustomerSupportData>> {
    this.validateRequest(request);

    const startedAt = performance.now();
    const tenantId = request.tenantId.trim();
    const query = request.query.trim();
    const topK = request.topK ?? this.options.defaultTopK ?? DEFAULT_TOP_K;
    const warnings: string[] = [];

    try {
      // 1. Classify query intent (Phase 5.2).
      const classification = await this.classifier.classify(query);

      // 2. Choose search strategy plan (Phase 5.3).
      const plan = this.strategySelector.select(
        classification,
        this.options.strategyOptions,
      );

      // 3. Retrieve candidate chunks (Phase 5.4).
      const retrievalInput: {
        tenantId: string;
        query: string;
        plan: SelectedSearchPlan;
        topK: number;
        agentId?: string;
        agentRunId?: string;
      } = {
        tenantId,
        query,
        plan,
        topK,
      };
      if (request.agentId !== undefined) {
        retrievalInput.agentId = request.agentId;
      }
      if (request.agentRunId !== undefined) {
        retrievalInput.agentRunId = request.agentRunId;
      }
      const retrieval = await this.retriever.retrieve(retrievalInput);

      if (retrieval.usedPlanFallback) {
        warnings.push(
          `Search fallback activated (${retrieval.plannedProfile} -> ${retrieval.executedProfile}): ${retrieval.fallbackTrigger}.`,
        );
      }

      // 4. Rank, deduplicate, and diversify candidates (Phase 5.5).
      const ranking = this.ranker.rank(query, retrieval.candidates, {
        ...this.options.rankingOptions,
        topK,
      });

      // 5. Build citation-backed evidence package (Phase 5.6).
      const evidenceOptions: EvidenceBuildOptions = {
        ...this.options.evidenceOptions,
        maxEvidenceItems:
          this.options.evidenceOptions?.maxEvidenceItems ?? topK,
      };
      if (request.agentId !== undefined) {
        evidenceOptions.agentId = request.agentId;
      }
      if (request.agentRunId !== undefined) {
        evidenceOptions.agentRunId = request.agentRunId;
      }

      const evidence = this.evidenceBuilder.build({
        tenantId,
        query,
        ranking,
        classification,
        plan,
        retrieval,
        options: evidenceOptions,
      });

      if (evidence.quality.truncated) {
        warnings.push("Evidence output was truncated to fit budget limits.");
      }

      let status: AgentStatus = "completed";
      let summary: string;

      if (!evidence.quality.hasEvidence) {
        status = "needs_fallback";
        warnings.push("No relevant knowledge base evidence found.");
        summary = "No relevant knowledge base evidence found for this query.";
      } else if (evidence.quality.isLowConfidence) {
        status = "needs_fallback";
        warnings.push(
          `Evidence confidence is low (${evidence.quality.overallConfidence.toFixed(4)}).`,
        );
        summary = `Found ${evidence.items.length} low-confidence evidence item(s) across ${evidence.quality.uniqueDocumentCount} document(s).`;
      } else {
        summary = `Found ${evidence.items.length} grounded evidence item(s) across ${evidence.quality.uniqueDocumentCount} document(s).`;
      }

      return {
        agentType: this.type,
        status,
        tenantId,
        query,
        data: {
          classification,
          plan,
          retrieval,
          evidence,
        },
        evidence,
        summary,
        confidence: evidence.quality.overallConfidence,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      return {
        agentType: this.type,
        status: "failed",
        tenantId,
        query,
        data: null,
        summary: "Customer support agent failed to retrieve evidence.",
        confidence: 0,
        latencyMs: round2(performance.now() - startedAt),
        warnings,
        error: message,
      };
    }
  }

  private validateRequest(request: AgentRequest): void {
    if (!request.tenantId.trim()) {
      throw new Error("Tenant ID is required.");
    }

    if (!request.query.trim()) {
      throw new Error("Agent query cannot be empty.");
    }

    const topK = request.topK ?? this.options.defaultTopK ?? DEFAULT_TOP_K;
    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_TOP_K) {
      throw new Error(`topK must be an integer between 1 and ${MAX_TOP_K}.`);
    }
  }
}

export const customerSupportAgent = new CustomerSupportAgent();
