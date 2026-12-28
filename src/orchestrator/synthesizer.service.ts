import type { AgentType, KbTrackingData } from "../agents/index.js";
import type { EvidenceCitation } from "../search/index.js";

import type { OrchestratorOutput } from "./orchestrator.types.js";
import type {
  SynthesizedResponse,
  SynthesizedSection,
  SynthesizerProvider,
} from "./synthesizer.types.js";

const SECTION_TITLES: Record<AgentType, string> = {
  user_crm: "Customer & Order Details",
  product: "Product Information",
  inventory: "Inventory Status",
  customer_support: "Knowledge Base Support",
  kb_tracking: "KB Coverage Tracking",
};

const DISPLAY_ORDER: readonly AgentType[] = [
  "user_crm",
  "product",
  "inventory",
  "customer_support",
  "kb_tracking",
];

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Phase 7.5 — Deterministic Multi-Agent Response Synthesizer
 *
 * Combines outputs from all executed Phase 6 agents into one structured,
 * citation-backed SynthesizedResponse without calling an external LLM.
 * Implements SynthesizerProvider so Phase 10 (LLM Gateway) can swap in an
 * LLM-powered synthesizer seamlessly.
 */
export class DeterministicSynthesizer implements SynthesizerProvider {
  readonly name = "deterministic-synthesizer";

  async synthesize(output: OrchestratorOutput): Promise<SynthesizedResponse> {
    const sections: SynthesizedSection[] = [];
    const citations: EvidenceCitation[] = [];
    const seenChunkIds = new Set<string>();

    let hasKnowledgeEvidence = false;
    let isLowConfidence = false;
    let usedFallback = false;
    let hasUnansweredTracking = false;

    const primaryConfidences: number[] = [];

    const orderedSteps = [...output.stepResults].sort(
      (a, b) =>
        DISPLAY_ORDER.indexOf(a.agentType) - DISPLAY_ORDER.indexOf(b.agentType),
    );

    for (const step of orderedSteps) {
      const title = SECTION_TITLES[step.agentType];

      if (step.status === "skipped" || !step.response) {
        sections.push({
          agentType: step.agentType,
          title,
          status: step.status,
          content: step.skipReason ?? "Agent was skipped.",
          confidence: 0,
        });
        continue;
      }

      const { response } = step;

      if (response.evidence) {
        if (response.evidence.quality.hasEvidence) {
          hasKnowledgeEvidence = true;
        }
        if (response.evidence.quality.isLowConfidence) {
          isLowConfidence = true;
        }
        if (response.evidence.quality.usedFallback) {
          usedFallback = true;
        }

        for (const citation of response.evidence.citations) {
          if (!seenChunkIds.has(citation.chunkId)) {
            seenChunkIds.add(citation.chunkId);
            citations.push({ ...citation });
          }
        }
      }

      if (step.agentType === "kb_tracking") {
        const tracking = response.data as KbTrackingData | null | undefined;
        if (tracking?.eventType === "unanswered_query") {
          hasUnansweredTracking = true;
        }
      } else if (step.status !== "failed") {
        primaryConfidences.push(response.confidence);
      }

      let content = response.summary;
      if (
        step.agentType === "customer_support" &&
        response.evidence &&
        response.evidence.items.length > 0
      ) {
        const excerptLines = response.evidence.items
          .slice(0, 3)
          .map(
            (item) =>
              `- [${item.citationId}] ${item.source.documentTitle}: ${item.excerpt}`,
          );
        content = [response.summary, ...excerptLines].join("\n");
      } else if (step.status === "failed" && response.error) {
        content = `${response.summary} (${response.error})`;
      }

      sections.push({
        agentType: step.agentType,
        title,
        status: step.status,
        content,
        confidence: round4(response.confidence),
      });
    }

    const overallConfidence =
      primaryConfidences.length > 0
        ? round4(
            primaryConfidences.reduce((sum, value) => sum + value, 0) /
              primaryConfidences.length,
          )
        : 0;

    const needsHumanReview =
      output.status === "failed" ||
      output.status === "no_agents" ||
      hasUnansweredTracking ||
      (output.selectedAgents.includes("customer_support") &&
        (!hasKnowledgeEvidence || isLowConfidence));

    const answer = this.buildAnswer(output, sections);

    return {
      query: output.query,
      tenantId: output.tenantId,
      answer,
      sections,
      citations,
      overallConfidence,
      hasKnowledgeEvidence,
      isLowConfidence,
      usedFallback,
      needsHumanReview,
      synthesizer: this.name,
      generatedAt: new Date().toISOString(),
    };
  }

  private buildAnswer(
    output: OrchestratorOutput,
    sections: readonly SynthesizedSection[],
  ): string {
    if (output.status === "no_agents" || sections.length === 0) {
      return "No agents were available to process this query.";
    }

    if (output.status === "failed") {
      const errorSummary =
        output.errors.length > 0
          ? output.errors.join("; ")
          : "All executed agents failed.";
      return `Unable to answer the query right now. Errors: ${errorSummary}`;
    }

    const answerSections = sections.filter(
      (section) =>
        section.agentType !== "kb_tracking" && section.status !== "skipped",
    );

    if (answerSections.length === 0) {
      return "No primary agent response was produced for this query.";
    }

    return answerSections
      .map((section) => `## ${section.title}\n${section.content}`)
      .join("\n\n");
  }
}

export class SynthesizerService {
  constructor(
    private readonly provider: SynthesizerProvider = new DeterministicSynthesizer(),
  ) {}

  async synthesize(output: OrchestratorOutput): Promise<SynthesizedResponse> {
    return this.provider.synthesize(output);
  }
}

export const synthesizerService = new SynthesizerService();
