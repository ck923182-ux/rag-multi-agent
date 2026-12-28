import type { AgentResponse, AgentType } from "../agents/index.js";
import type { EvidenceCitation } from "../search/index.js";

import type { OrchestratorOutput } from "./orchestrator.types.js";

export interface SynthesizedSection {
  agentType: AgentType;
  title: string;
  status: AgentResponse["status"] | "skipped";
  content: string;
  confidence: number;
}

export interface SynthesizedResponse {
  query: string;
  tenantId: string;
  answer: string;
  sections: SynthesizedSection[];
  citations: EvidenceCitation[];
  overallConfidence: number;
  hasKnowledgeEvidence: boolean;
  isLowConfidence: boolean;
  usedFallback: boolean;
  needsHumanReview: boolean;
  synthesizer: string;
  generatedAt: string;
}

export interface SynthesizerProvider {
  readonly name: string;
  synthesize(output: OrchestratorOutput): Promise<SynthesizedResponse>;
}
